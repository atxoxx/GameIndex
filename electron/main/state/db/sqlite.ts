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
import fs from "node:fs";
import path from "node:path";
import { emit } from "../../ipc";
import { recordBreadcrumb } from "../../features/diagnostics/crashLog";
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

// ── Health / recovery bookkeeping (diagnostics snapshot) ─────────────────────

export interface DbHealth {
  domain: DbDomain;
  /** `quick_check` result cached at open ("ok", a failure string, or "unknown"). */
  integrity: string;
  openedAt: number;
  bytes: number;
  walBytes: number;
}

export interface DatabaseRecovery {
  domain: DbDomain;
  quarantinedTo: string;
  integrityCheck: string;
  at: number;
}

const dbHealth = new Map<DbDomain, DbHealth>();
const databaseRecoveries: DatabaseRecovery[] = [];

function fileSizeOrZero(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** Best-effort `PRAGMA integrity_check` on a fresh read-only connection. */
function integrityCheckFile(file: string): string {
  let probe: SqliteDatabase | null = null;
  try {
    probe = new Database(file, { readonly: true });
    const rows = probe.prepare("PRAGMA integrity_check").all() as Array<
      Record<string, unknown>
    >;
    const values = rows
      .map((row) => String(Object.values(row)[0] ?? ""))
      .filter(Boolean);
    return values.length > 0 ? values.join("; ").slice(0, 200) : "ok";
  } catch (error) {
    return `unavailable: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200);
  } finally {
    try {
      probe?.close();
    } catch {
      /* ignore */
    }
  }
}

function quickCheck(db: SqliteDatabase): string {
  try {
    const rows = db.pragma("quick_check") as Array<Record<string, unknown>>;
    const values = rows
      .map((row) => String(Object.values(row)[0] ?? ""))
      .filter(Boolean);
    return values.length > 0 ? values.join("; ").slice(0, 200) : "ok";
  } catch (error) {
    return `failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200);
  }
}

function recordHealth(domain: DbDomain, file: string, integrity: string): void {
  dbHealth.set(domain, {
    domain,
    integrity,
    openedAt: Date.now(),
    bytes: fileSizeOrZero(file),
    walBytes: fileSizeOrZero(`${file}-wal`),
  });
}

/** Per-domain health snapshot for diagnostics (integrity cached at open). */
export function getDbHealth(): DbHealth[] {
  return [...dbHealth.values()];
}

/** Recoveries performed this process lifetime (most recent last). */
export function getDatabaseRecoveries(): DatabaseRecovery[] {
  return [...databaseRecoveries];
}

/** Basenames of quarantined / pre-migration snapshot files in the db dir. */
export function listQuarantinedDatabaseFiles(): string[] {
  try {
    const dir = path.dirname(databasePath("kv"));
    return fs
      .readdirSync(dir)
      .filter((name) => name.includes(".corrupt-") || name.includes(".pre-migration-"))
      .sort();
  } catch {
    return [];
  }
}

/** WAL-checkpoint every open domain database (shutdown + diagnostics). */
export function checkpointAllDbs(): void {
  for (const [domain, db] of connections) {
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
    } catch (error) {
      console.error(`[db] checkpoint ${domain} failed:`, error);
    }
  }
}

const MAX_PRE_MIGRATION_SNAPSHOTS = 2;

/**
 * Snapshot `<db>` to `<db>.pre-migration-<version>-<ts>` before migrations are
 * applied to an existing database, keeping only the newest two per domain.
 * Best effort: a failed snapshot never blocks the migration itself.
 */
function snapshotBeforeMigration(db: SqliteDatabase, domain: DbDomain): void {
  const file = (db as { name?: unknown }).name;
  if (typeof file !== "string" || !file || file === ":memory:") return;
  try {
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) return;
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
    } catch {
      /* snapshot still copies the main file below */
    }
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) return;
    const snapshot = `${file}.pre-migration-${latestVersion(domain)}-${Date.now()}`;
    fs.copyFileSync(file, snapshot);
    recordBreadcrumb("db", `pre-migration snapshot for ${domain}: ${path.basename(snapshot)}`);
    // Prune older snapshots for this domain (newest 2 by mtime win).
    const dir = path.dirname(file);
    const base = path.basename(file);
    const prefix = `${base}.pre-migration-`;
    const entries = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .map((name) => {
        const full = path.join(dir, name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          /* vanished */
        }
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const stale of entries.slice(MAX_PRE_MIGRATION_SNAPSHOTS)) {
      try {
        fs.rmSync(stale.full, { force: true });
      } catch {
        /* best effort */
      }
    }
  } catch (error) {
    recordBreadcrumb(
      "db",
      `pre-migration snapshot for ${domain} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Move `<db>`, `<db>-wal`, `<db>-shm` aside to `.corrupt-<ts>` siblings. */
function quarantineDatabaseFiles(file: string, timestamp: number): string | null {
  let main: string | null = null;
  for (const suffix of ["", "-wal", "-shm"] as const) {
    const source = `${file}${suffix}`;
    const target = `${source}.corrupt-${timestamp}`;
    try {
      if (!fs.existsSync(source)) continue;
      fs.renameSync(source, target);
      if (suffix === "") main = target;
    } catch (error) {
      console.error(`[db] could not quarantine ${source}:`, error);
    }
  }
  return main;
}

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
    snapshotBeforeMigration(db, domain);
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
  const configureAndMigrate = (handle: SqliteDatabase): string => {
    handle.pragma("journal_mode = WAL");
    handle.pragma("synchronous = NORMAL");
    handle.pragma("busy_timeout = 5000");
    handle.pragma("foreign_keys = ON");
    migrate(handle, domain);
    const integrity = quickCheck(handle);
    if (integrity !== "ok") {
      throw new Error(`[db] ${domain}: quick_check failed: ${integrity}`);
    }
    return integrity;
  };

  let db: SqliteDatabase | null = null;
  let integrity = "unknown";
  try {
    db = new Database(file);
    integrity = configureAndMigrate(db);
  } catch (error) {
    // Never cache/leave a half-initialised connection: every retry would
    // otherwise hold another handle to the same locked or corrupt file.
    if (db !== null) {
      try {
        db.close();
      } catch {
        /* the connection was already unusable */
      }
      db = null;
    }

    // ── Recovery: quarantine the unreadable files and recreate fresh ──────
    // The corrupt bytes are preserved as `.corrupt-<ts>` siblings (never
    // deleted), a fresh migrated database takes their place, and the
    // recovery is breadcrumbed + broadcast so the renderer can tell the
    // user their library file was rebuilt (contract: `database:recovered`).
    const existed = (() => {
      try {
        return fs.existsSync(file) && fs.statSync(file).size > 0;
      } catch {
        return false;
      }
    })();
    const causeMessage = error instanceof Error ? error.message : String(error);
    if (!existed) {
      throw error instanceof DatabaseOpenError
        ? error
        : new DatabaseOpenError(domain, file, error);
    }
    const integrityResult = integrityCheckFile(file);
    const quarantinedTo = quarantineDatabaseFiles(file, Date.now());
    recordBreadcrumb(
      "db",
      `recovering ${domain} database after open/migrate failure (${causeMessage}); integrity_check: ${integrityResult}; quarantinedTo: ${quarantinedTo ?? "none"}`,
    );
    try {
      db = new Database(file);
      integrity = configureAndMigrate(db);
    } catch (recreateError) {
      if (db !== null) {
        try {
          db.close();
        } catch {
          /* ignore */
        }
        db = null;
      }
      throw new DatabaseOpenError(domain, file, recreateError);
    }
    const recovery: DatabaseRecovery = {
      domain,
      quarantinedTo: quarantinedTo ?? file,
      integrityCheck: integrityResult,
      at: Date.now(),
    };
    databaseRecoveries.push(recovery);
    recordBreadcrumb(
      "db",
      `recovered ${domain} database (quarantinedTo: ${recovery.quarantinedTo}; integrity_check: ${integrityResult})`,
    );
    try {
      emit("database:recovered", {
        domain: recovery.domain,
        quarantinedTo: recovery.quarantinedTo,
      });
    } catch (emitError) {
      console.error(`[db] database:recovered emit for ${domain} failed:`, emitError);
    }
    integrity = integrityResult === "ok" ? "ok" : integrity;
  }

  connections.set(domain, db);
  recordHealth(domain, file, integrity);
  runBootstrap(domain);
  return db;
}

/**
 * Element-wise equality for bound-parameter tuples with the same semantics as
 * comparing `JSON.stringify(a) === JSON.stringify(b)` (the diff signature the
 * codecs used), without copying and escaping every value — payload columns
 * can be tens of KB. Inside a JSON array, `undefined`/functions/symbols and
 * non-finite numbers serialize to `null`, so they normalize to `null` here;
 * `-0` already compares equal to `0` with `===`, matching JSON. Non-scalar
 * pairs (objects, arrays, bigint) fall back to the JSON comparison so their
 * semantics are preserved exactly.
 */
export function boundParamsEqual(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return JSON.stringify(a) === JSON.stringify(b);
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    let xn: unknown = x;
    if (
      xn === undefined ||
      typeof xn === "function" ||
      typeof xn === "symbol" ||
      (typeof xn === "number" && !Number.isFinite(xn))
    ) {
      xn = null;
    }
    let yn: unknown = y;
    if (
      yn === undefined ||
      typeof yn === "function" ||
      typeof yn === "symbol" ||
      (typeof yn === "number" && !Number.isFinite(yn))
    ) {
      yn = null;
    }
    if (xn === yn) continue;
    if (
      typeof xn === "bigint" ||
      typeof yn === "bigint" ||
      (xn !== null && typeof xn === "object") ||
      (yn !== null && typeof yn === "object")
    ) {
      return JSON.stringify(a) === JSON.stringify(b);
    }
    return false;
  }
  return true;
}

/** Cached prepared statement for a domain connection. */
export function prepare(domain: DbDomain, sql: string): SqliteStatement {
  // Fast path: once a domain is bootstrapped, `openDb()` would only return
  // the cached connection (its bootstrap memo would no-op), so skip both
  // calls on this per-statement hot path. Anything not yet bootstrapped
  // goes through `openDb()` exactly as before.
  const cachedDb = connections.get(domain);
  const db = cachedDb && bootstrapped.has(domain) ? cachedDb : openDb(domain);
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
