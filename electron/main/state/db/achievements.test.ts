/**
 * Achievement cache granularity against a temporary achievements.db.
 *
 * Full codec saves pin import/replacement behavior; targeted upserts must leave
 * unrelated rows byte-for-byte intact and a failed provider batch must roll back
 * every row it already touched.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Achievement, GameAchievementData } from "../../../../src/types/game";
import { flushAllSqliteStores } from "../sqliteStore";

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-achievements-store-"));

vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => userDataDir) },
}));

let db: Database.Database;
let codecs: typeof import("./codecs");
let repository: typeof import("./achievements");
let achievements: typeof import("../../features/achievements/store");

beforeAll(async () => {
  const { openDb } = await import("./sqlite");
  db = openDb("achievements");
  codecs = await import("./codecs");
  repository = await import("./achievements");
  achievements = await import("../../features/achievements/store");
});

afterAll(async () => {
  const { closeAllDatabases } = await import("./sqlite");
  closeAllDatabases();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

function achievement(apiName: string, achieved: boolean, unlockTime = 0): Achievement {
  return {
    apiName,
    displayName: apiName,
    description: "",
    icon: "",
    iconGray: "",
    achieved,
    unlockTime,
    percent: 50,
  };
}

function data(achievements: Achievement[], overrides: Partial<GameAchievementData> = {}): GameAchievementData {
  const unlocked = achievements.filter((entry) => entry.achieved).length;
  return {
    steamAppId: 10,
    achievements,
    total: achievements.length,
    unlocked,
    locked: achievements.length - unlocked,
    lastSynced: 1000,
    source: "steam",
    ...overrides,
  };
}

function rawRow(gameId: string): Record<string, unknown> | undefined {
  return db.prepare("SELECT rowid, * FROM achievements_cache WHERE game_id = ?").get(gameId) as
    | Record<string, unknown>
    | undefined;
}

function seed(games: Record<string, GameAchievementData>): void {
  codecs.achievementsCacheCodec.save("achievements", { version: 1, games });
}

describe("targeted achievement cache writes", () => {
  it("upserts one game without rewriting unrelated payloads and keeps the never-relock union", () => {
    seed({
      "ach-one": data([achievement("ONE", true, 100)]),
      "ach-two": data([achievement("TWO", true, 200)]),
      "ach-three": data([achievement("THREE", false)]),
    });
    const beforeTwo = rawRow("ach-two");
    const beforeThree = rawRow("ach-three");
    expect(achievements.getCachedGame("ach-one")?.unlocked).toBe(1);

    const merged = achievements.upsertGame(
      "ach-one",
      data([achievement("ONE", true, 300), achievement("NEW", true, 400)]),
    );

    expect(merged.achievements.map((entry) => [entry.apiName, entry.unlockTime])).toEqual([
      ["ONE", 100],
      ["NEW", 400],
    ]);
    expect(rawRow("ach-two")).toEqual(beforeTwo);
    expect(rawRow("ach-three")).toEqual(beforeThree);
    expect(achievements.getCachedGame("ach-one")).toEqual(merged);

    const beforeEmptySkip = rawRow("ach-one");
    achievements.upsertGame("ach-one", data([]));
    expect(rawRow("ach-one")).toEqual(beforeEmptySkip);
  });

  it("rolls back a transactional batch when one row fails", () => {
    seed({
      "batch-one": data([achievement("ONE", true, 100)]),
      "batch-two": data([achievement("TWO", true, 200)]),
    });
    const beforeOne = rawRow("batch-one");
    const beforeTwo = rawRow("batch-two");
    db.exec(`
      CREATE TRIGGER fail_achievement_batch BEFORE INSERT ON achievements_cache
      WHEN NEW.game_id = 'achievement-bad'
      BEGIN SELECT RAISE(ABORT, 'forced achievement failure'); END;
    `);

    expect(() =>
      achievements.upsertGames([
        { gameId: "batch-one", payload: data([achievement("ONE", true, 900)]) },
        { gameId: "achievement-bad", payload: data([achievement("BAD", true, 1)]) },
      ]),
    ).toThrow("forced achievement failure");
    expect(rawRow("batch-one")).toEqual(beforeOne);
    expect(rawRow("batch-two")).toEqual(beforeTwo);
    expect(rawRow("achievement-bad")).toBeUndefined();
    db.exec("DROP TRIGGER fail_achievement_batch");

    const result = achievements.upsertGames([
      { gameId: "batch-one", payload: data([achievement("ONE", true, 900)]) },
      { gameId: "batch-two", payload: data([achievement("TWO", true, 800)]) },
    ]);
    expect(Object.keys(result).sort()).toEqual(["batch-one", "batch-two"]);
    expect(rawRow("batch-one")?.payload_json).not.toBe(beforeOne?.payload_json);
    expect(rawRow("batch-two")?.payload_json).not.toBe(beforeTwo?.payload_json);
  });

  it("reports repository batch writes and rolls every row back on failure", () => {
    seed({
      "repo-one": data([achievement("ONE", true, 100)]),
      "repo-keep": data([achievement("KEEP", true, 200)]),
    });
    const beforeOne = rawRow("repo-one");
    const beforeKeep = rawRow("repo-keep");
    db.exec(`
      CREATE TRIGGER fail_repo_achievement BEFORE INSERT ON achievements_cache
      WHEN NEW.game_id = 'repo-bad'
      BEGIN SELECT RAISE(ABORT, 'forced repository achievement failure'); END;
    `);

    try {
      expect(() =>
        repository.upsertAchievementCachePayloads([
          {
            gameId: "repo-one",
            data: data([achievement("ONE", true, 900)]) as unknown as Record<string, unknown>,
          },
          {
            gameId: "repo-bad",
            data: data([achievement("BAD", true, 1)]) as unknown as Record<string, unknown>,
          },
        ]),
      ).toThrow("forced repository achievement failure");
      expect(rawRow("repo-one")).toEqual(beforeOne);
      expect(rawRow("repo-keep")).toEqual(beforeKeep);
      expect(rawRow("repo-bad")).toBeUndefined();
    } finally {
      db.exec("DROP TRIGGER fail_repo_achievement");
    }

    expect(
      repository.upsertAchievementCachePayloads([
        {
          gameId: "repo-one",
          data: data([achievement("ONE", true, 900)]) as unknown as Record<string, unknown>,
        },
        {
          gameId: "repo-two",
          data: data([achievement("TWO", true, 800)]) as unknown as Record<string, unknown>,
        },
      ]),
    ).toBe(2);
    expect(rawRow("repo-keep")).toEqual(beforeKeep);
  });

  it("replaces the full cache from non-empty payloads without merging absent games", () => {
    seed({
      "bulk-keep": data([achievement("KEEP", true, 10)]),
      "bulk-update": data([achievement("UPDATE", true, 20)]),
    });
    const replacement = data([
      achievement("UPDATE", true, 30),
      achievement("EXTRA", false),
    ]);

    achievements.replaceCacheFromPayload(
      JSON.stringify({
        games: {
          "bulk-update": replacement,
        },
      }),
    );

    // Full-blob writes coalesce in sqliteStore; flush before raw-row checks.
    flushAllSqliteStores();
    expect(rawRow("bulk-keep")).toBeUndefined();
    expect(achievements.getCachedGame("bulk-update")?.achievements).toEqual(replacement.achievements);
    expect(achievements.getCachedGame("bulk-update")?.achievements[0].unlockTime).toBe(30);
    expect(Object.keys(achievements.cachePayload().games)).toEqual(["bulk-update"]);
  });

  it("retains full codec replacement and explicit empty-cache clearing", () => {
    codecs.achievementsCacheCodec.save("achievements", {
      version: 1,
      games: { "full-null": null },
    });
    expect(rawRow("full-null")?.payload_json).toBe("null");
    expect(codecs.achievementsCacheCodec.load("achievements")).toEqual({ version: 1, games: {} });

    seed({
      "full-keep": data([achievement("KEEP", true, 1)]),
      "full-drop": data([achievement("DROP", true, 2)]),
    });
    seed({ "full-new": data([achievement("NEW", true, 3)], { source: "manual", providerId: "p1" }) });

    expect(rawRow("full-keep")).toBeUndefined();
    expect(rawRow("full-drop")).toBeUndefined();
    expect(rawRow("full-new")).toMatchObject({ source: "manual", provider_id: "p1" });
    expect(codecs.achievementsCacheCodec.load("achievements")).toEqual({
      version: 1,
      games: { "full-new": data([achievement("NEW", true, 3)], { source: "manual", providerId: "p1" }) },
    });

    achievements.replaceCacheFromPayload(JSON.stringify({ games: {} }));
    flushAllSqliteStores();
    expect(rawRow("full-new")).toBeUndefined();
    expect(achievements.cachePayload()).toEqual({ games: {} });
  });

  it("deletes one cached game without rewriting the others", () => {
    seed({
      "delete-one": data([achievement("ONE", true, 1)]),
      "delete-two": data([achievement("TWO", true, 2)]),
    });
    const beforeTwo = rawRow("delete-two");

    achievements.deleteCachedGame("delete-one");

    expect(rawRow("delete-one")).toBeUndefined();
    expect(rawRow("delete-two")).toEqual(beforeTwo);
  });
});
