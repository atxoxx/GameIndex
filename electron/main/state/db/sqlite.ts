/**
 * Thin SQLite layer shared by every library domain.
 *
 * Responsibilities, and nothing else:
 *  • one cached `better-sqlite3` connection per domain file, opened with WAL,
 *    `synchronous = NORMAL` and a busy timeout so a reader never blocks a write;
 *  • an idempotent, per-domain version runner backed by a `migrations` table;
 *  • prepared-statement caching (`prepare()`), because the row writes here run
 *    in tight loops over thousands of games;
 *  • the generic `kv_store` helpers other features use for small state.
 *
 * The databases live under `<userData>/db/` (see `lib/paths.ts`), which keeps
 * them apart from any legacy Tauri-era `*.db` at the root of the app-data dir.
 */
import { app } from "electron";
import Database from "better-sqlite3";
import { dbPath } from "../../lib/paths";
import {
  DB_FILES,
  latestVersion,
  pendingMigrations,
  validateMigrationRegistry,
  type DbDomain,
} from "./schema";

// A corrupt registry can silently skip migrations; fail fast at load.
validateMigrationRegistry();

export type SqliteDatabase = Database.Database;
export type SqliteStatement = Database.Statement;
export type SqlRow = Record<string, unknown>;

const connections = new Map<DbDomain, SqliteDatabase>();
const statements = new WeakMap<SqliteDatabase, Map<string, SqliteStatement>>();

/** Absolute path of a domain's database file (creates `<userData>/db/`). */
export function databasePath(domain: DbDomain): string {
  return dbPath(DB_FILES[domain]);
}

/** Typed failure for an unusable domain connection (open or migration). */
export class DatabaseOpenError extends Error {
  readonly domain: DbDomain;
  readonly file: string;
  readonly cause: unknown;

  constructor(domain: DbDomain, file: string, cause: unknown) {
    super(
      `cannot open the ${domain} database at ${file} — check that the folder is writable and the file is not locked by another program (${
        cause instanceof Error ? cause.message : String(cause)
      })`,
    );
    this.name = "DatabaseOpenError";
    this.domain = domain;
    this.file = file;
    this.cause = cause;
  }
}

function recordedVersion(db: SqliteDatabase): number {
  const row = db.prepare("SELECT MAX(version) AS version FROM migrations").get() as
    | { version: number | bigint | null }
    | undefined;
  const value = Number(row?.version ?? 0);
  return Number.isFinite(value) ? value : 0;
}

/**
 * Bring an injected connection up to the latest schema for `domain`.
 *
 * Exported so migration behaviour can be tested against a temporary database
 * without touching `<userData>/db`. Applies every pending version in one
 * transaction, then verifies the recorded version matches the registry — a
 * mismatch means a migration silently failed and must not be cached as ready.
 */
export function migrate(db: SqliteDatabase, domain: DbDomain): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const pending = pendingMigrations(domain, recordedVersion(db));
  if (pending.length > 0) {
    // One transaction for the whole batch: a half-applied domain file is worse
    // than a startup error, and SQLite DDL is transactional.
    const run = db.transaction(() => {
      const record = db.prepare(
        "INSERT INTO migrations(version, applied_at) VALUES (?, ?)",
      );
      for (const migration of pending) {
        for (const statement of migration.statements) db.exec(statement);
        record.run(migration.version, Date.now());
      }
    });
    run();
  }

  const expected = latestVersion(domain);
  const recorded = recordedVersion(db);
  if (recorded !== expected) {
    throw new Error(
      `[db] ${domain}: migration incomplete — recorded version ${recorded}, expected ${expected}`,
    );
  }
}

// ── One-time bootstrap hook ──────────────────────────────────────────────────
//
// `sqlite.ts` deliberately knows nothing about legacy JSON/imports (that would
// be a circular import: importLegacy → sqlite). The barrel (`./index`) registers
// the real bootstrap here; `openDb`/`prepare` then trigger it internally so the
// many `ensureStorage()` call sites no longer have to drive startup. A re-entry
// guard is essential because the importer itself reads/writes through `prepare`.
type BootstrapHook = (domain: DbDomain) => void;

let bootstrapHook: BootstrapHook | null = null;
let bootstrapping = false;
const bootstrapped = new Set<DbDomain>();

/** Register the one-time bootstrap performed after a connection opens. */
export function setBootstrap(hook: BootstrapHook | null): void {
  bootstrapHook = hook;
}

function runBootstrap(domain: DbDomain): void {
  // Only run once per domain. Without the memo, every prepare()/openDb() would
  // re-enter the (synchronous, filesystem-heavy) bootstrap wrapper, stalling
  // the main process on each game-detail read.
  if (bootstrapping || bootstrapHook === null || bootstrapped.has(domain)) return;
  bootstrapping = true;
  try {
    bootstrapHook(domain);
    bootstrapped.add(domain);
  } finally {
    bootstrapping = false;
  }
}

/** Run the registered bootstrap on demand (used by the legacy `ensureStorage`). */
export function triggerBootstrap(domain: DbDomain): void {
  runBootstrap(domain);
}

/**
 * Open (or reuse) the connection for a domain and bring its schema up to date.
 *
 * A `DatabaseOpenError` is thrown (with the domain and file attached) if the
 * file cannot be opened or a migration fails. The freshly opened connection is
 * closed before rethrowing so a retried boot cannot leak handles.
 */
export function openDb(domain: DbDomain): SqliteDatabase {
  const cached = connections.get(domain);
  if (cached) {
    runBootstrap(domain);
    return cached;
  }

  const file = databasePath(domain);
  let db: SqliteDatabase | null = null;
  try {
    db = new Database(file);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("busy_timeout = 5000");
    db.pragma("foreign_keys = ON");
    migrate(db, domain);
  } catch (error) {
    // Never cache/leave a half-initialised connection: every retry would
    // otherwise hold another handle to the same locked or corrupt file.
    if (db !== null) {
      try {
        db.close();
      } catch {
        /* the connection was already unusable */
      }
    }
    throw error instanceof DatabaseOpenError
      ? error
      : new DatabaseOpenError(domain, file, error);
  }

  connections.set(domain, db);
  runBootstrap(domain);
  return db;
}

/** Cached prepared statement for a domain connection. */
export function prepare(domain: DbDomain, sql: string): SqliteStatement {
  const db = openDb(domain);
  let cache = statements.get(db);
  if (!cache) {
    cache = new Map();
    statements.set(db, cache);
  }
  const cached = cache.get(sql);
  if (cached) return cached;
  const statement = db.prepare(sql);
  cache.set(sql, statement);
  return statement;
}

/** Run a mutation in a transaction on an already-open connection. */
export function withTransaction<T>(db: SqliteDatabase, run: () => T): T {
  return db.transaction(run)();
}

/** True when a table exists in an arbitrary (including legacy) connection. */
export function hasTable(db: SqliteDatabase, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name?: string } | undefined;
  return Boolean(row?.name);
}

/** Quote a SQLite identifier (table, column or schema name) for use in SQL. */
export function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Column names of a table, read through `PRAGMA table_info`.
 *
 * `schema` selects an attached database (`main` when omitted); the table name
 * is always quoted so a scanner can introspect arbitrary on-disk files safely.
 * Returns an empty array for a table that does not exist.
 */
export function describeTable(
  db: SqliteDatabase,
  options: { schema?: string; table: string },
): string[] {
  const pragma = options.schema
    ? `PRAGMA ${quoteIdentifier(options.schema)}.table_info(${quoteIdentifier(options.table)})`
    : `PRAGMA table_info(${quoteIdentifier(options.table)})`;
  const rows = db.prepare(pragma).all() as { name?: unknown }[];
  return rows
    .map((row) => (typeof row.name === "string" ? row.name : ""))
    .filter((name) => name.length > 0);
}

/** Column names of a table, read through `PRAGMA table_info`. */
export function tableColumns(db: SqliteDatabase, table: string): Set<string> {
  if (!hasTable(db, table)) return new Set();
  return new Set(describeTable(db, { table }));
}

/** Apply WAL checkpoint + close every open domain connection (used on quit). */
export function closeAllDatabases(): void {
  for (const [domain, db] of connections) {
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
    } catch (error) {
      console.error(`[db] checkpoint ${domain} failed:`, error);
    }
    try {
      db.close();
    } catch (error) {
      console.error(`[db] close ${domain} failed:`, error);
    }
    statements.delete(db);
  }
  connections.clear();
}

// ── Generic key/value store (kv.db) ─────────────────────────────────────────

/** Unset keys read back as `null`. Values are opaque strings (JSON by convention). */
export function kvGet(key: string): string | null {
  const row = prepare("kv", "SELECT v FROM kv_store WHERE k = ?").get(key) as
    | { v?: string }
    | undefined;
  return typeof row?.v === "string" ? row.v : null;
}

export function kvSet(key: string, value: string): void {
  prepare(
    "kv",
    `INSERT INTO kv_store(k, v, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at`,
  ).run(key, value, Math.floor(Date.now() / 1000));
}

export function kvDelete(key: string): void {
  prepare("kv", "DELETE FROM kv_store WHERE k = ?").run(key);
}

/** Convenience for stored objects: corrupt JSON reads back as `null`. */
export function kvGetJson<T>(key: string): T | null {
  const raw = kvGet(key);
  if (raw === null || raw.length === 0) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function kvSetJson(key: string, value: unknown): void {
  kvSet(key, JSON.stringify(value));
}

/**
 * Flush/close everything when the app quits. Registered once at module load so
 * no caller has to remember it; `flushLibrarySync`/`flushSessionsSync` also
 * call it explicitly (idempotent).
 */
// In a plain Node/Vitest process `electron` exports a path string, so `app`
// is undefined; the guard keeps this module importable without Electron.
if (app && typeof app.on === "function") {
  app.on("before-quit", () => {
    closeAllDatabases();
  });
}
