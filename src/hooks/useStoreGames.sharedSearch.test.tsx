import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { StoreGameSummary } from "../types/game";
import { useCommandPaletteStoreSearch } from "../components/command-palette/useCommandPaletteStoreSearch";
import { useSearchSuggestions } from "./useSearchSuggestions";
import { useStoreGames } from "./useStoreGames";
import { clearSearchCache } from "./useStoreCache";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

const mockedInvoke = vi.mocked(invoke);

function games(count: number, start = 0): StoreGameSummary[] {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index + 1;
    return {
      id,
      name: `Game ${id}`,
      slug: `game-${id}`,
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
    };
  });
}

beforeEach(() => {
  clearSearchCache();
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation((command: string) => {
    if (command === "fetch_store_games") return Promise.resolve(games(3, 100));
    if (command === "search_store_games") return Promise.resolve(games(20));
    if (command === "load_store_cache") return Promise.resolve("");
    return Promise.resolve(null);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Store query-level search sharing", () => {
  it("uses one debounced remote page for the grid, suggestions, and command palette", async () => {
    const { result, rerender } = renderHook(
      ({ query }) => ({
        grid: useStoreGames(),
        suggestions: useSearchSuggestions(query),
        palette: useCommandPaletteStoreSearch(query, true),
      }),
      { initialProps: { query: "" } }
    );
    await waitFor(() => expect(result.current.grid.loading).toBe(false));

    vi.useFakeTimers();
    act(() => {
      rerender({ query: "hades" });
      result.current.grid.setSearchQuery("hades");
    });
    await act(async () => {
      vi.advanceTimersByTime(280);
      await Promise.resolve();
      await Promise.resolve();
    });

    const searches = mockedInvoke.mock.calls.filter(([command]) => command === "search_store_games");
    expect(searches).toHaveLength(1);
    expect(searches[0][1]).toMatchObject({ query: "hades", offset: 0, limit: 20 });
    expect(result.current.grid.games).toHaveLength(20);
    expect(result.current.suggestions.suggestions).toHaveLength(8);
    expect(result.current.palette.results).toHaveLength(12);
    expect(result.current.suggestions.loading).toBe(false);
    expect(result.current.palette.loading).toBe(false);
  });
});
