/**
 * Read-time Store cache pruning must delete the same keys it removes from the
 * warm document. Otherwise a later targeted upsert calculates evictions from
 * the pruned map and leaves older SQLite rows to reappear after reopening.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GameMetadataResult, StoreGameSummary } from "../../../../src/types/game";

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-store-pruning-"));

vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => userDataDir) },
}));

vi.mock("../../features/metadata/igdb", () => ({
  fetchIgdbGameBySlug: vi.fn(),
  fetchIgdbStoreGames: vi.fn(),
  fetchRandomIgdbStoreGames: vi.fn(),
}));

let sqlite: typeof import("./sqlite");
let repository: typeof import("./storeCache");
let store: typeof import("../../features/stores/storeCache");
let igdb: typeof import("../../features/metadata/igdb");
let db: Database.Database;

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

beforeAll(async () => {
  sqlite = await import("./sqlite");
  db = sqlite.openDb("store_cache");
  repository = await import("./storeCache");

  // Bypass the renderer full-save validator, which already bounds its input,
  // to model an oversized database left by older data or an import.
  const categories: Record<string, { data: StoreGameSummary[]; fetchedAt: number }> = {};
  const detailCache: Record<string, { data: GameMetadataResult; fetchedAt: number }> = {};
  for (let index = 0; index < 122; index += 1) {
    categories[`category-${index}`] = {
      data: [summary(`category-${index}`)],
      fetchedAt: index,
    };
  }
  for (let index = 0; index < 602; index += 1) {
    detailCache[`detail-${index}`] = { data: detail(`detail-${index}`), fetchedAt: index };
  }
  repository.replaceStoreCacheEntries({ categories, detailCache });

  igdb = await import("../../features/metadata/igdb");
  store = await import("../../features/stores/storeCache");
});

afterAll(() => {
  sqlite.closeAllDatabases();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

describe("store cache read-time pruning", () => {
  it("persists read evictions so later targeted writes cannot leave orphan rows", async () => {
    const first = JSON.parse(store.loadStoreCacheRaw()) as {
      categories: Record<string, unknown>;
      detailCache: Record<string, unknown>;
    };
    expect(Object.keys(first.categories)).toHaveLength(120);
    expect(Object.keys(first.detailCache)).toHaveLength(600);
    expect(first.categories["category-0"]).toBeUndefined();
    expect(first.categories["category-1"]).toBeUndefined();
    expect(first.detailCache["detail-0"]).toBeUndefined();
    expect(first.detailCache["detail-1"]).toBeUndefined();

    vi.mocked(igdb.fetchIgdbStoreGames).mockResolvedValueOnce([summary("later-game")]);
    vi.mocked(igdb.fetchIgdbGameBySlug).mockResolvedValueOnce(detail("later-detail") as never);
    await store.fetchStoreGames({ category: "later", offset: 0, limit: 1 });
    await store.getStoreGameDetail("later-detail");

    // Close the connection and reset module caches to model a cold restart.
    sqlite.closeAllDatabases();
    vi.resetModules();
    sqlite = await import("./sqlite");
    igdb = await import("../../features/metadata/igdb");
    store = await import("../../features/stores/storeCache");
    db = sqlite.openDb("store_cache");

    const reopened = JSON.parse(store.loadStoreCacheRaw()) as typeof first;
    const categoryRows = db
      .prepare("SELECT category FROM store_cache WHERE page = 0 ORDER BY category")
      .all() as Array<{ category: string }>;
    const detailRows = db
      .prepare("SELECT slug FROM store_detail ORDER BY slug")
      .all() as Array<{ slug: string }>;

    expect(Object.keys(reopened.categories)).toHaveLength(120);
    expect(Object.keys(reopened.detailCache)).toHaveLength(600);
    expect(categoryRows.map((row) => row.category).sort()).toEqual(
      Object.keys(reopened.categories).sort(),
    );
    expect(detailRows.map((row) => row.slug).sort()).toEqual(
      Object.keys(reopened.detailCache).sort(),
    );
    expect(reopened.categories["category-0"]).toBeUndefined();
    expect(reopened.categories["category-1"]).toBeUndefined();
    expect(reopened.detailCache["detail-0"]).toBeUndefined();
    expect(reopened.detailCache["detail-1"]).toBeUndefined();
  });
});
