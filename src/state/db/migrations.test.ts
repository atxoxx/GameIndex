/**
 * Migration-runner tests against fresh temporary SQLite databases.
 *
 * Every domain must reach its registry version from an empty file, with all
 * the DDL its migrations declare actually present. These exercise the real
 * `migrate(db, domain)` rather than the pure version-selection helpers.
 */
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MIGRATIONS,
  latestVersion,
  validateMigrationRegistry,
  type DbDomain,
} from "../../../electron/main/state/db/schema";
import { migrate } from "../../../electron/main/state/db/sqlite";

// `sqlite.ts` registers an Electron before-quit listener; a plain Vitest
// process has no Electron `app`, so provide a minimal one.
vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => process.cwd()) },
}));

const DOMAINS = Object.keys(MIGRATIONS) as DbDomain[];
const opened: Database.Database[] = [];

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  opened.push(db);
  return db;
}

afterEach(() => {
  while (opened.length > 0) opened.pop()?.close();
});

function recordedRows(db: Database.Database): { version: number }[] {
  return db
    .prepare("SELECT version FROM migrations ORDER BY version")
    .all() as { version: number }[];
}

function tableNames(db: Database.Database): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

/** Table names declared by a domain's DDL, independent of hardcoded lists. */
function declaredTables(domain: DbDomain): string[] {
  const names = new Set<string>();
  for (const migration of MIGRATIONS[domain]) {
    for (const statement of migration.statements) {
      for (const match of statement.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/gi)) {
        names.add(match[1]);
      }
    }
  }
  return [...names];
}

describe("migrate()", () => {
  it("applies every migration for every domain and records the latest version", () => {
    for (const domain of DOMAINS) {
      const db = freshDb();
      migrate(db, domain);

      expect(recordedRows(db).map((row) => row.version), domain).toEqual(
        MIGRATIONS[domain].map((migration) => migration.version),
      );
      expect(recordedRows(db).at(-1)?.version, domain).toBe(latestVersion(domain));

      const tables = tableNames(db);
      for (const table of declaredTables(domain)) {
        expect(tables.has(table), `${domain} is missing table ${table}`).toBe(true);
      }
    }
  });

  it("is idempotent when run again on an up-to-date file", () => {
    for (const domain of DOMAINS) {
      const db = freshDb();
      migrate(db, domain);
      const before = recordedRows(db);
      migrate(db, domain);
      expect(recordedRows(db), domain).toEqual(before);
    }
  });

  it("rejects a recorded version that disagrees with the registry", () => {
    const db = freshDb();
    migrate(db, "games");
    db.prepare("INSERT INTO migrations(version, applied_at) VALUES (?, ?)").run(
      latestVersion("games") + 97,
      Date.now(),
    );
    expect(() => migrate(db, "games")).toThrow(/incomplete/);
  });

  it("validates that the registry is contiguous from 1", () => {
    expect(() => validateMigrationRegistry()).not.toThrow();

    const original = [...MIGRATIONS.games];
    try {
      // Leave a gap after the latest version — MAX(version) could no longer
      // drive pendingMigrations(), so the registry must be rejected.
      MIGRATIONS.games.push({
        version: latestVersion("games") + 2,
        statements: ["SELECT 1"],
      });
      expect(() => validateMigrationRegistry()).toThrow(/contiguous/);
    } finally {
      MIGRATIONS.games.splice(0, MIGRATIONS.games.length, ...original);
    }
  });
});
