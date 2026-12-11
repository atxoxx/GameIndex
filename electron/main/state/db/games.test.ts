/**
 * Sparse library writes and narrow watcher reads against a temporary games.db.
 *
 * The raw-row assertions are deliberate: a patch must not decode/re-encode a
 * heavy column, even when that column contains valid JSON, and extra_json must
 * keep unknown fields while explicit nulls retain the codec's round-trip rules.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Game } from "../../../../src/types/game";
import { decodeGame, encodeGame, extraJsonOf } from "./gameRows";

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-games-store-"));

vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => userDataDir) },
  // libraryStore emits game-changed via ipc.emit, which iterates windows.
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

let db: Database.Database;
let games: typeof import("./games");
let library: typeof import("../libraryStore");
let commands: typeof import("../../commands/library");

beforeAll(async () => {
  const { openDb } = await import("./sqlite");
  db = openDb("games");
  games = await import("./games");
  library = await import("../libraryStore");
  commands = await import("../../commands/library");
});

afterAll(async () => {
  const { closeAllDatabases } = await import("./sqlite");
  closeAllDatabases();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

function game(id: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name: `Game ${id}`,
    path: `C:\\Games\\${id}.exe`,
    platform: "Local",
    installed: false,
    playTime: "0h",
    addedAt: 1,
    ...overrides,
  };
}

function rawRow(id: string): Record<string, unknown> | undefined {
  return db.prepare("SELECT * FROM games WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
}

function seedGame(id: string, overrides: Partial<Game> = {}): void {
  games.upsertGameRows([game(id, overrides)]);
}

describe("targeted game patches", () => {
  it("updates only supplied columns without selecting or rewriting heavy fields", () => {
    seedGame("patch-heavy", {
      description: "a large description".repeat(100),
      screenshots: ["one", "two"],
      videos: ["video"],
      similarGames: [{ id: 1, name: "Similar" } as NonNullable<Game["similarGames"]>[number]],
    });
    db.prepare(
      `UPDATE games
       SET screenshots_json = ?, videos_json = ?, similar_games_json = ?,
           releases_json = ?, igdb_reviews_json = ?, language_supports_json = ?,
           steam_achievements_json = ?, extra_json = ?, position = ?
       WHERE id = ?`,
    ).run(
      '["sentinel-screenshot"]',
      "{corrupt-heavy-json",
      '["sentinel-similar"]',
      '["sentinel-release"]',
      '["sentinel-review"]',
      '["sentinel-language"]',
      '["sentinel-achievement"]',
      '{"humbleGameId":"humble-1","custom":{"keep":true}}',
      37,
      "patch-heavy",
    );
    const before = rawRow("patch-heavy");
    const prepareSpy = vi.spyOn(db, "prepare");

    expect(games.patchGameRow("patch-heavy", { favorite: true, name: "Renamed" })).toBe(true);

    const sql = prepareSpy.mock.calls.map(([statement]) => String(statement));
    prepareSpy.mockRestore();
    const after = rawRow("patch-heavy");
    expect(after).toEqual({ ...before, name: "Renamed", favorite: 1 });
    expect(sql.some((statement) => /SELECT\s+\*/i.test(statement))).toBe(false);
    expect(sql.some((statement) => /screenshots_json|videos_json|similar_games_json/i.test(statement))).toBe(false);
    expect(sql.every((statement) => !/INSERT\s+INTO\s+games/i.test(statement))).toBe(true);
  });

  it("preserves unknown extra_json fields and moves explicit nulls through the codec rules", () => {
    seedGame("patch-extra");
    db.prepare("UPDATE games SET extra_json = ? WHERE id = ?").run(
      '{"humbleGameId":"humble-1","notes":null,"custom":{"keep":true}}',
      "patch-extra",
    );

    games.patchGameRow("patch-extra", { notes: "fresh", uplayGameId: "uplay-1" });
    expect(games.getGameRow("patch-extra")).toMatchObject({
      notes: "fresh",
      humbleGameId: "humble-1",
      uplayGameId: "uplay-1",
      custom: { keep: true },
    });
    expect(JSON.parse(String(rawRow("patch-extra")?.extra_json))).toEqual({
      humbleGameId: "humble-1",
      uplayGameId: "uplay-1",
      custom: { keep: true },
    });

    games.patchGameRow("patch-extra", { notes: null });
    expect(games.getGameRow("patch-extra")?.notes).toBeNull();
    expect(rawRow("patch-extra")?.notes).toBeNull();
    expect(JSON.parse(String(rawRow("patch-extra")?.extra_json))).toEqual({
      humbleGameId: "humble-1",
      uplayGameId: "uplay-1",
      custom: { keep: true },
      notes: null,
    });
  });

  it("matches full-codec results for nulls, invalid values, JSON and asset URLs", () => {
    const cases: Array<{ id: string; patch: Record<string, unknown> }> = [
      { id: "parity-null", patch: { notes: null } },
      { id: "parity-invalid", patch: { installed: "yes" } },
      { id: "parity-json-null", patch: { genres: null } },
      { id: "parity-required-null", patch: { name: null } },
      { id: "parity-asset", patch: { coverArtUrl: "asset://localhost/C%3A/cover.png" } },
      { id: "parity-extra", patch: { customFlag: false } },
    ];
    for (const { id, patch } of cases) {
      seedGame(id, { notes: "old", genres: ["RPG"] });
      const before = rawRow(id) as Record<string, unknown>;
      const next = { ...decodeGame(before), ...patch } as Game;
      const encoded = encodeGame(next);
      const expected = {
        ...before,
        ...encoded.values,
        extra_json: extraJsonOf(encoded),
      };

      games.patchGameRow(id, patch);

      expect(rawRow(id)).toEqual(expected);
    }
  });

  it("rolls the whole batch back when one patch fails", () => {
    seedGame("batch-a");
    seedGame("batch-b");
    const beforeA = rawRow("batch-a");
    const beforeB = rawRow("batch-b");
    db.exec(`
      CREATE TRIGGER fail_batch_patch BEFORE UPDATE ON games
      WHEN NEW.name = 'boom'
      BEGIN SELECT RAISE(ABORT, 'forced batch failure'); END;
    `);

    expect(() =>
      games.patchGameRows([
        { id: "batch-a", patch: { favorite: true } },
        { id: "batch-b", patch: { name: "boom" } },
      ]),
    ).toThrow("forced batch failure");
    expect(rawRow("batch-a")).toEqual(beforeA);
    expect(rawRow("batch-b")).toEqual(beforeB);
    db.exec("DROP TRIGGER fail_batch_patch");
  });

  it("registers an atomic batch command with the existing patch guard", () => {
    seedGame("command-a", { screenshots: ["keep-a"] });
    seedGame("command-b", { screenshots: ["keep-b"] });

    expect(
      commands.libraryCommands.patch_games_batch(
        {
          patches: [
            { id: "command-a", patch: { favorite: true, screenshots: ["erase"], id: "other" } },
            { id: "command-b", patch: { installed: true } },
          ],
        },
        { window: null, sender: null },
      ),
    ).toEqual({ written: 2, deleted: 0 });
    expect(games.getGameRow("command-a")).toMatchObject({
      id: "command-a",
      favorite: true,
      screenshots: ["keep-a"],
    });
    expect(games.getGameRow("command-b")).toMatchObject({
      id: "command-b",
      installed: true,
      screenshots: ["keep-b"],
    });
  });

  it("keeps full replacement and merge-by-id save behavior", () => {
    seedGame("full-a", { screenshots: ["heavy-a"], notes: "old" });
    seedGame("full-b", { videos: ["heavy-b"] });

    library.upsertGames([{ id: "full-a", name: "Summary rename", screenshots: undefined }]);
    expect(games.getGameRow("full-a")).toMatchObject({ name: "Summary rename", notes: "old", screenshots: ["heavy-a"] });

    const beforeReplacement = games.countGames();
    expect(
      library.replaceLibrary([game("full-c", { screenshots: ["replacement"] })]),
    ).toEqual({ written: 1, deleted: beforeReplacement });
    expect(games.listGameIds()).toEqual(new Set(["full-c"]));
    expect(games.getGameRow("full-c")?.screenshots).toEqual(["replacement"]);
  });
});

describe("store watcher projection", () => {
  it("selects only watcher fields and tolerates corrupt heavy columns", () => {
    games.deleteGameRows(["full-c"]);
    seedGame("watch-steam", {
      name: "Steam target",
      installed: true,
      steamAppId: 123,
      description: "not needed",
      screenshots: ["not needed"],
    });
    seedGame("watch-epic", {
      name: "Epic target",
      epicNamespace: "namespace",
      epicCatalogItemId: "catalog",
    });
    db.prepare("UPDATE games SET screenshots_json = ? WHERE id IN ('watch-steam', 'watch-epic')").run(
      "{corrupt",
    );
    const prepareSpy = vi.spyOn(db, "prepare");

    const rows = library.listStoreWatcherGames();

    expect(rows).toEqual([
      {
        id: "watch-steam",
        name: "Steam target",
        installed: true,
        steamAppId: 123,
      },
      {
        id: "watch-epic",
        name: "Epic target",
        installed: false,
        epicNamespace: "namespace",
        epicCatalogItemId: "catalog",
      },
    ]);
    const select = prepareSpy.mock.calls
      .map(([statement]) => String(statement))
      .find((statement) => /SELECT\s+id,\s*name,\s*installed/i.test(statement));
    expect(select).toBeDefined();
    expect(select).toContain("steam_app_id");
    expect(select).toContain("epic_namespace");
    expect(select).toContain("epic_catalog_item_id");
    expect(select).not.toMatch(/description|screenshots_json|extra_json|SELECT\s+\*/i);
    prepareSpy.mockRestore();
  });
});
