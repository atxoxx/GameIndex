import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreGameSummary } from "../types/game";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import {
  buildFiltersKey,
  buildSearchCacheKey,
  clearSearchCache,
  fetchSharedStoreSearch,
} from "./useStoreCache";

const mockedInvoke = vi.mocked(invoke);

function games(count: number): StoreGameSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: `Game ${index + 1}`,
    slug: `game-${index + 1}`,
    summary: null,
    rating: null,
    aggregatedRating: null,
    coverUrl: null,
    logoUrl: null,
    genres: [],
    platforms: [],
    firstReleaseDate: null,
    totalRatingCount: 0,
    hypes: 0,
  }));
}

function request(query: string, limit: number, filtersKey = "") {
  return fetchSharedStoreSearch({
    query,
    limit,
    filtersKey,
    fetcher: (requestLimit) =>
      mockedInvoke<StoreGameSummary[]>("search_store_games", {
        query,
        limit: requestLimit,
      }),
  });
}

beforeEach(() => {
  clearSearchCache();
  mockedInvoke.mockReset();
});

describe("shared Store search requests", () => {
  it("coalesces suggestion, palette, and grid demand into one largest page", async () => {
    const rows = games(20);
    mockedInvoke.mockResolvedValue(rows);

    const [suggestions, palette, grid] = await Promise.all([
      request("elden ring", 8),
      request("elden ring", 12),
      request("elden ring", 20),
    ]);

    expect(mockedInvoke).toHaveBeenCalledTimes(1);
    expect(mockedInvoke.mock.calls[0][1]).toMatchObject({ query: "elden ring", limit: 20 });
    expect(suggestions.slice(0, 8)).toHaveLength(8);
    expect(palette.slice(0, 12)).toHaveLength(12);
    expect(grid).toHaveLength(20);
  });

  it("serves later consumers from the query-level cache", async () => {
    mockedInvoke.mockResolvedValue(games(20));

    await request("hades", 8);
    await request("hades", 20);

    expect(mockedInvoke).toHaveBeenCalledTimes(1);
  });

  it("reuses a complete short page instead of requesting a larger empty tail", async () => {
    mockedInvoke.mockResolvedValue(games(3));

    expect(await request("short result", 20)).toHaveLength(3);
    expect(await request("short result", 8)).toHaveLength(3);
    expect(mockedInvoke).toHaveBeenCalledTimes(1);
  });

  it("keeps facet-specific keys but does not split search keys by sort or limit", () => {
    expect(buildSearchCacheKey("Hades", 8, "", "rating", 0)).toBe(
      buildSearchCacheKey("hades", 20, "", "name", 0)
    );
    expect(buildSearchCacheKey("hades", 20, buildFiltersKey({ genres: ["RPG"] }), null, 0)).not.toBe(
      buildSearchCacheKey("hades", 20, "", null, 0)
    );
    expect(buildFiltersKey({ genres: [], platforms: [], yearMin: null })).toBe("");
  });

  it("issues a separate request when facets materially change results", async () => {
    mockedInvoke.mockResolvedValue(games(20));

    await request("hades", 20);
    await request("hades", 20, buildFiltersKey({ genres: ["RPG"] }));

    expect(mockedInvoke).toHaveBeenCalledTimes(2);
  });
});
