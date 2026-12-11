/**
 * Phase 2 renderer-facing cache commands against temporary SQLite domains.
 * These exercise argument validation, command return contracts, repository
 * atomicity, key preservation, eviction, and untouched-row identity together.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CommandContext } from "../ipc";
import { flushAllSqliteStores } from "../state/sqliteStore";
import type {
  GameAchievementData,
  GameMetadataResult,
  StoreGameSummary,
} from "../../../src/types/game";

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-cache-commands-"));

vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => userDataDir) },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: vi.fn((value: string) => Buffer.from(value)),
    decryptString: vi.fn((value: Buffer) => value.toString()),
  },
  shell: { openExternal: vi.fn() },
  session: { fromPartition: vi.fn() },
}));

vi.mock("../ipc", () => ({
  registerCommands: vi.fn(),
  emit: vi.fn(),
}));

vi.mock("../features/metadata/igdb", () => ({
  fetchIgdbGameBySlug: vi.fn(),
  fetchIgdbStoreGames: vi.fn(),
  fetchRandomIgdbStoreGames: vi.fn(),
}));

let achievementCommands: typeof import("./achievements").achievementCommands;
let storeCommands: typeof import("./stores").storeCommands;
let achievements: typeof import("../features/achievements/store");
let storeCache: typeof import("../features/stores/storeCache");
let sqlite: typeof import("../state/db/sqlite");
let achievementDb: Database.Database;
let storeDb: Database.Database;

const context: CommandContext = { window: null, sender: null };

beforeAll(async () => {
  sqlite = await import("../state/db/sqlite");
  achievementDb = sqlite.openDb("achievements");
  storeDb = sqlite.openDb("store_cache");
  achievements = await import("../features/achievements/store");
  storeCache = await import("../features/stores/storeCache");
  achievementCommands = (await import("./achievements")).achievementCommands;
  storeCommands = (await import("./stores")).storeCommands;
});

afterAll(() => {
  sqlite.closeAllDatabases();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

function achievementData(apiName: string, unlockTime = 100): GameAchievementData {
  return {
    steamAppId: 10,
    achievements: [
      {
        apiName,
        displayName: apiName,
        description: "",
        icon: "",
        iconGray: "",
        achieved: true,
        unlockTime,
        percent: 50,
      },
    ],
    total: 1,
    unlocked: 1,
    locked: 0,
    lastSynced: 1000,
    source: "steam",
  };
}

function summary(slug: string): StoreGameSummary {
  return {
    id: 1,
    name: `Game ${slug}`,
    slug,
    summary: "summary",
    rating: 80,
    aggregatedRating: 85,
    coverUrl: null,
    logoUrl: null,
    genres: ["RPG"],
    platforms: ["PC"],
    firstReleaseDate: "2026-01-01",
    totalRatingCount: 10,
    hypes: 2,
  };
}

function detail(slug: string): GameMetadataResult {
  return {
    title: `Detail ${slug}`,
    description: "description",
    developer: null,
    publisher: null,
    releaseDate: null,
    genres: [],
    images: { icon: null, cover: null, hero: null, banner: null, logo: null },
    sourceUrl: `https://example.test/${slug}`,
    sourceName: "Example",
  };
}

function achievementRow(gameId: string): Record<string, unknown> | undefined {
  return achievementDb.prepare("SELECT rowid, * FROM achievements_cache WHERE game_id = ?").get(gameId) as
    | Record<string, unknown>
    | undefined;
}

function categoryRow(key: string): Record<string, unknown> | undefined {
  return storeDb.prepare("SELECT rowid, * FROM store_cache WHERE category = ? AND page = 0").get(key) as
    | Record<string, unknown>
    | undefined;
}

function detailRow(slug: string): Record<string, unknown> | undefined {
  return storeDb.prepare("SELECT rowid, * FROM store_detail WHERE slug = ?").get(slug) as
    | Record<string, unknown>
    | undefined;
}

describe("save_achievements_batch command", () => {
  it("returns the written count, leaves other rows untouched, and preserves single/full saves", () => {
    achievements.saveGamePayload(
      "command-achievement-keep",
      JSON.stringify(achievementData("KEEP")),
    );
    achievements.saveGamePayload(
      "command-achievement-skip",
      JSON.stringify(achievementData("SKIP")),
    );
    const beforeKeep = achievementRow("command-achievement-keep");
    const beforeSkip = achievementRow("command-achievement-skip");

    const written = achievementCommands.save_achievements_batch(
      {
        entries: [
          {
            gameId: "command-achievement-one",
            data: JSON.stringify(achievementData("ONE")),
          },
          {
            gameId: "command-achievement-two",
            data: JSON.stringify(achievementData("TWO")),
          },
          {
            gameId: "command-achievement-skip",
            data: JSON.stringify({
              ...achievementData("SKIP"),
              achievements: [],
              total: 0,
              unlocked: 0,
              locked: 0,
            }),
          },
        ],
      },
      context,
    );

    expect(written).toBe(2);
    expect(achievementRow("command-achievement-one")?.payload_json).toContain("ONE");
    expect(achievementRow("command-achievement-two")?.payload_json).toContain("TWO");
    expect(achievementRow("command-achievement-keep")).toEqual(beforeKeep);
    expect(achievementRow("command-achievement-skip")).toEqual(beforeSkip);

    expect(
      achievementCommands.save_achievement(
        { gameId: "command-achievement-single", data: JSON.stringify(achievementData("SINGLE")) },
        context,
      ),
    ).toBeNull();
    expect(achievementRow("command-achievement-single")?.payload_json).toContain("SINGLE");

    achievements.replaceCacheFromPayload(
      JSON.stringify({
        games: {
          "command-achievement-one": achievementData("ONE", 900),
          "command-achievement-replacement": achievementData("REPLACEMENT"),
        },
      }),
    );
    // Full-blob writes coalesce in sqliteStore; flush before raw-row checks.
    flushAllSqliteStores();
    expect(achievementRow("command-achievement-two")).toBeUndefined();
    expect(achievementRow("command-achievement-keep")).toBeUndefined();
    expect(achievementRow("command-achievement-skip")).toBeUndefined();
    expect(achievementRow("command-achievement-single")).toBeUndefined();
    expect(achievements.getCachedGame("command-achievement-one")?.achievements[0].unlockTime).toBe(
      900,
    );
    expect(achievementRow("command-achievement-replacement")?.payload_json).toContain("REPLACEMENT");

    achievements.replaceCacheFromPayload(JSON.stringify({ games: {} }));
    flushAllSqliteStores();
    expect(achievementRow("command-achievement-replacement")).toBeUndefined();
    expect(achievements.cachePayload()).toEqual({ games: {} });
  });

  it("validates the whole batch before writing any row", () => {
    achievements.saveGamePayload(
      "command-achievement-validate-keep",
      JSON.stringify(achievementData("KEEP")),
    );
    const beforeKeep = achievementRow("command-achievement-validate-keep");

    expect(() =>
      achievementCommands.save_achievements_batch(
        {
          entries: [
            {
              gameId: "command-achievement-valid-first",
              data: JSON.stringify(achievementData("FIRST")),
            },
            { gameId: "command-achievement-invalid", data: "{broken" },
          ],
        },
        context,
      ),
    ).toThrow('Could not parse the achievement payload for "command-achievement-invalid"');
    expect(achievementRow("command-achievement-valid-first")).toBeUndefined();
    expect(achievementRow("command-achievement-validate-keep")).toEqual(beforeKeep);

    expect(() =>
      achievementCommands.save_achievements_batch({ entries: [{ gameId: "", data: "{}" }] }, context),
    ).toThrow('Missing "gameId"');
    expect(() =>
      achievementCommands.save_achievements_batch(
        { entries: [{ gameId: "command-achievement-null", data: "null" }] },
        context,
      ),
    ).toThrow("is not an object");
    expect(achievementRow("command-achievement-null")).toBeUndefined();
  });

  it("rolls back earlier rows when the repository transaction fails", () => {
    achievements.saveGamePayload(
      "command-achievement-atomic",
      JSON.stringify(achievementData("OLD", 100)),
    );
    const before = achievementRow("command-achievement-atomic");
    achievementDb.exec(`
      CREATE TRIGGER fail_command_achievement BEFORE INSERT ON achievements_cache
      WHEN NEW.game_id = 'command-achievement-bad'
      BEGIN SELECT RAISE(ABORT, 'forced command achievement failure'); END;
    `);

    try {
      expect(() =>
        achievementCommands.save_achievements_batch(
          {
            entries: [
              {
                gameId: "command-achievement-atomic",
                data: JSON.stringify(achievementData("NEW", 900)),
              },
              { gameId: "command-achievement-bad", data: JSON.stringify(achievementData("BAD")) },
            ],
          },
          context,
        ),
      ).toThrow("forced command achievement failure");
      expect(achievementRow("command-achievement-atomic")).toEqual(before);
      expect(achievementRow("command-achievement-bad")).toBeUndefined();
    } finally {
      achievementDb.exec("DROP TRIGGER fail_command_achievement");
    }
  });
});

describe("save_store_cache_patch command", () => {
  it("preserves renderer/backend keys and fetchedAt while applying evictions atomically", () => {
    storeCache.saveStoreCacheRaw(
      JSON.stringify({
        categories: {
          "renderer-category-key": { data: [summary("renderer-old")], fetchedAt: 100 },
          "v3|cat|all||||||0|20": { data: [summary("backend-old")], fetchedAt: 200 },
          "category-evict": { data: [summary("evict")], fetchedAt: 300 },
        },
        detailCache: {
          "renderer-slug": { data: detail("renderer-old"), fetchedAt: 400 },
          "detail-keep": { data: detail("keep"), fetchedAt: 500 },
          "detail-evict": { data: detail("evict"), fetchedAt: 600 },
        },
      }),
    );
    const beforeBackendCategory = categoryRow("v3|cat|all||||||0|20");
    const beforeKeepDetail = detailRow("detail-keep");

    const result = storeCommands.save_store_cache_patch(
      {
        categories: {
          "renderer-category-key": { data: [summary("renderer-new")], fetchedAt: 700 },
          "v3|search|hades|f:|s:|o:0|l:20": { data: [summary("backend-new")], fetchedAt: 800 },
        },
        detailCache: {
          "renderer-slug": { data: detail("renderer-new"), fetchedAt: 900 },
        },
        evictions: {
          categories: ["category-evict"],
          details: ["detail-evict"],
        },
      },
      context,
    );

    expect(result).toEqual({ categories: 2, details: 1 });
    expect(categoryRow("renderer-category-key")).toMatchObject({ fetched_at: 700 });
    expect(JSON.parse(String(categoryRow("renderer-category-key")?.payload_json))).toEqual([
      summary("renderer-new"),
    ]);
    expect(categoryRow("v3|search|hades|f:|s:|o:0|l:20")).toMatchObject({ fetched_at: 800 });
    expect(detailRow("renderer-slug")).toMatchObject({ fetched_at: 900 });
    expect(JSON.parse(String(detailRow("renderer-slug")?.payload_json))).toEqual(detail("renderer-new"));
    expect(categoryRow("category-evict")).toBeUndefined();
    expect(detailRow("detail-evict")).toBeUndefined();
    expect(categoryRow("v3|cat|all||||||0|20")).toEqual(beforeBackendCategory);
    expect(detailRow("detail-keep")).toEqual(beforeKeepDetail);

    const loaded = JSON.parse(storeCache.loadStoreCacheRaw()) as {
      categories: Record<string, { fetchedAt: number }>;
      detailCache: Record<string, { fetchedAt: number }>;
    };
    expect(loaded.categories["renderer-category-key"].fetchedAt).toBe(700);
    expect(loaded.categories["v3|search|hades|f:|s:|o:0|l:20"].fetchedAt).toBe(800);
    expect(loaded.detailCache["renderer-slug"].fetchedAt).toBe(900);
  });

  it("uses one full-save-style Date.now fallback for omitted fetchedAt values", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_234_567);
    try {
      expect(
        storeCommands.save_store_cache_patch(
          {
            categories: { "fallback-category": { data: [summary("fallback")] } },
            detailCache: { "fallback-detail": { data: detail("fallback") } },
          },
          context,
        ),
      ).toEqual({ categories: 1, details: 1 });
      expect(categoryRow("fallback-category")?.fetched_at).toBe(1_234_567);
      expect(detailRow("fallback-detail")?.fetched_at).toBe(1_234_567);
    } finally {
      now.mockRestore();
    }
  });

  it("rejects an invalid later entry before writing or evicting anything", () => {
    storeCache.saveStoreCacheRaw(
      JSON.stringify({
        categories: {
          "patch-validation-keep": { data: [summary("keep")], fetchedAt: 100 },
          "patch-validation-evict": { data: [summary("evict")], fetchedAt: 200 },
        },
        detailCache: {
          "patch-validation-detail-keep": { data: detail("keep"), fetchedAt: 300 },
        },
      }),
    );
    const beforeKeep = categoryRow("patch-validation-keep");
    const beforeEvict = categoryRow("patch-validation-evict");
    const beforeDetail = detailRow("patch-validation-detail-keep");

    expect(() =>
      storeCommands.save_store_cache_patch(
        {
          categories: {
            "patch-validation-new": { data: [summary("new")], fetchedAt: 400 },
          },
          detailCache: {
            "patch-validation-bad": { data: "not an object", fetchedAt: 500 },
          },
          evictions: {
            categories: ["patch-validation-evict"],
            details: ["patch-validation-detail-keep"],
          },
        },
        context,
      ),
    ).toThrow('detail "patch-validation-bad" needs a `data` object');
    expect(categoryRow("patch-validation-new")).toBeUndefined();
    expect(categoryRow("patch-validation-keep")).toEqual(beforeKeep);
    expect(categoryRow("patch-validation-evict")).toEqual(beforeEvict);
    expect(detailRow("patch-validation-detail-keep")).toEqual(beforeDetail);
  });
});
