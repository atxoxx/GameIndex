/**
 * Store cache granularity against a temporary store_cache.db.
 *
 * Backend catalogue keys and renderer-supplied keys coexist unchanged. Fetching
 * one backend page/detail must not rewrite the other rows, while the renderer's
 * full-blob save remains a true replacement/import path.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GameMetadataResult, StoreGameSummary } from "../../../../src/types/game";
import { flushAllSqliteStores } from "../sqliteStore";

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-store-cache-"));

vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => userDataDir) },
}));

vi.mock("../../features/metadata/igdb", () => ({
  fetchIgdbGameBySlug: vi.fn(),
  fetchIgdbStoreGames: vi.fn(),
  fetchRandomIgdbStoreGames: vi.fn(),
}));

let db: Database.Database;
let store: typeof import("../../features/stores/storeCache");
let repository: typeof import("./storeCache");
let igdb: typeof import("../../features/metadata/igdb");

beforeAll(async () => {
  const { openDb } = await import("./sqlite");
  db = openDb("store_cache");
  repository = await import("./storeCache");
  igdb = await import("../../features/metadata/igdb");
  store = await import("../../features/stores/storeCache");
});

afterAll(async () => {
  const { closeAllDatabases } = await import("./sqlite");
  closeAllDatabases();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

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

function categoryRow(key: string): Record<string, unknown> | undefined {
  return db.prepare("SELECT rowid, * FROM store_cache WHERE category = ? AND page = 0").get(key) as
    | Record<string, unknown>
    | undefined;
}

function detailRow(slug: string): Record<string, unknown> | undefined {
  return db.prepare("SELECT rowid, * FROM store_detail WHERE slug = ?").get(slug) as
    | Record<string, unknown>
    | undefined;
}

function seedRendererCache(): void {
  store.saveStoreCacheRaw(
    JSON.stringify({
      version: 3,
      categories: {
        "renderer-category-key": { data: [summary("renderer-game")], fetchedAt: 100 },
      },
      detailCache: {
        "renderer-slug": { data: detail("renderer-slug"), fetchedAt: 200 },
      },
    }),
  );
  // Full-blob writes coalesce in sqliteStore (150ms debounce); flush so the
  // seeded rows are actually in SQLite before tests capture/compare them.
  flushAllSqliteStores();
}

describe("targeted store cache writes", () => {
  it("upserts a backend category and detail without touching renderer-keyed rows", async () => {
    seedRendererCache();
    const beforeCategory = categoryRow("renderer-category-key");
    const beforeDetail = detailRow("renderer-slug");
    vi.mocked(igdb.fetchIgdbStoreGames).mockResolvedValueOnce([summary("backend-game")]);
    vi.mocked(igdb.fetchIgdbGameBySlug).mockResolvedValueOnce(detail("backend-slug") as never);

    expect(await store.fetchStoreGames({ category: "all", offset: 0, limit: 1 })).toEqual([
      summary("backend-game"),
    ]);
    expect(await store.getStoreGameDetail("backend-slug")).toEqual(detail("backend-slug"));

    expect(categoryRow("renderer-category-key")).toEqual(beforeCategory);
    expect(detailRow("renderer-slug")).toEqual(beforeDetail);
    const loaded = JSON.parse(store.loadStoreCacheRaw()) as {
      categories: Record<string, unknown>;
      detailCache: Record<string, unknown>;
    };
    expect(loaded.categories["renderer-category-key"]).toEqual({
      data: [summary("renderer-game")],
      fetchedAt: 100,
    });
    expect(loaded.detailCache["renderer-slug"]).toEqual({
      data: detail("renderer-slug"),
      fetchedAt: 200,
    });
    const backendKeys = Object.keys(loaded.categories).filter((key) => key !== "renderer-category-key");
    expect(backendKeys).toHaveLength(1);
    expect(backendKeys[0]).toMatch(/^v\d+\|cat\|all\|/);
    expect(backendKeys[0]).toContain("|0|1");
    expect(loaded.detailCache["backend-slug"]).toBeDefined();
  });

  it("rolls back a category upsert and its evictions when the write fails", () => {
    seedRendererCache();
    const before = categoryRow("renderer-category-key");
    db.exec(`
      CREATE TRIGGER fail_store_category BEFORE INSERT ON store_cache
      WHEN NEW.category = 'bad-category'
      BEGIN SELECT RAISE(ABORT, 'forced store failure'); END;
    `);

    expect(() =>
      repository.upsertStoreCacheCategory(
        "bad-category",
        { data: [summary("bad")], fetchedAt: 300 },
        ["renderer-category-key"],
      ),
    ).toThrow("forced store failure");
    expect(categoryRow("renderer-category-key")).toEqual(before);
    expect(categoryRow("bad-category")).toBeUndefined();
    db.exec("DROP TRIGGER fail_store_category");
  });

  it("rolls a repository batch back across category/detail upserts and evictions", () => {
    seedRendererCache();
    const beforeCategory = categoryRow("renderer-category-key");
    const beforeDetail = detailRow("renderer-slug");
    db.exec(`
      CREATE TRIGGER fail_store_detail_batch BEFORE INSERT ON store_detail
      WHEN NEW.slug = 'bad-detail'
      BEGIN SELECT RAISE(ABORT, 'forced store detail failure'); END;
    `);

    try {
      expect(() =>
        repository.patchStoreCacheEntries({
          categories: {
            "new-category": { data: [summary("new")], fetchedAt: 300 },
          },
          details: {
            "bad-detail": { data: detail("bad-detail"), fetchedAt: 400 },
          },
          evictions: {
            categories: ["renderer-category-key"],
            details: ["renderer-slug"],
          },
        }),
      ).toThrow("forced store detail failure");
      expect(categoryRow("new-category")).toBeUndefined();
      expect(detailRow("bad-detail")).toBeUndefined();
      expect(categoryRow("renderer-category-key")).toEqual(beforeCategory);
      expect(detailRow("renderer-slug")).toEqual(beforeDetail);
    } finally {
      db.exec("DROP TRIGGER fail_store_detail_batch");
    }

    expect(
      repository.patchStoreCacheEntries({
        categories: {
          "new-category": { data: [summary("new")], fetchedAt: 300 },
        },
        details: {
          "new-detail": { data: detail("new-detail"), fetchedAt: 400 },
        },
        evictions: {
          categories: ["renderer-category-key"],
          details: ["renderer-slug"],
        },
      }),
    ).toEqual({ categories: 1, details: 1 });
    expect(categoryRow("renderer-category-key")).toBeUndefined();
    expect(detailRow("renderer-slug")).toBeUndefined();
  });

  it("keeps the renderer full-blob save as a replacement/import path", () => {
    seedRendererCache();

    store.saveStoreCacheRaw(
      JSON.stringify({
        version: 3,
        categories: {
          "replacement-key": { data: [summary("replacement")], fetchedAt: 400 },
        },
        detailCache: {
          "replacement-slug": { data: detail("replacement-slug"), fetchedAt: 500 },
        },
      }),
    );

    // Full-blob writes coalesce in sqliteStore; flush before raw-row checks.
    flushAllSqliteStores();
    expect(categoryRow("renderer-category-key")).toBeUndefined();
    expect(detailRow("renderer-slug")).toBeUndefined();
    expect(categoryRow("replacement-key")?.fetched_at).toBe(400);
    expect(detailRow("replacement-slug")?.fetched_at).toBe(500);
    expect(JSON.parse(store.loadStoreCacheRaw())).toEqual({
      categories: {
        "replacement-key": { data: [summary("replacement")], fetchedAt: 400 },
      },
      detailCache: {
        "replacement-slug": { data: detail("replacement-slug"), fetchedAt: 500 },
      },
    });
  });
});
