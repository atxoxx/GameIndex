import { useDeferredValue, useMemo } from "react";
import type { Game } from "../types/game";
import { gameDisplayName, parsePlayTime } from "../types/game";
import { useLibraryFilterState } from "../context/LibraryFilterContext";
import { compareText } from "../utils/textCompare";
import {
  EMPTY_LIBRARY_FILTERS,
  filterGames,
  getSearchRelevanceScore,
  hasActiveFilters,
  sortGames,
  SORT_LABEL_KEYS,
  SORT_OPTIONS,
  tokenizeSearchQuery,
  type LibraryFilters,
  type LibrarySort,
  type LibraryStatus,
} from "./libraryFilters";

export {
  EMPTY_LIBRARY_FILTERS,
  SORT_LABEL_KEYS,
  SORT_OPTIONS,
  type LibraryFilters,
  type LibrarySort,
  type LibraryStatus,
};

export interface UseLibraryFiltersOptions {
  /** Completion timestamps for the `recently_completed` sort. */
  completedAtOf?: (gameId: string) => number | undefined;
}

/**
 * useLibraryFilters: filter state + derivation for the Library surface.
 *
 * The filter STATE (facets, sort, persistence) lives in the shared
 * `LibraryFilterContext`, so every consumer — the app Sidebar's game
 * list and the Library page — reads and writes the same live state.
 * This hook adds the per-consumer derivations that depend on the
 * `games` array it's called with:
 *   - **filteredGames** — narrowed + sorted game list
 *   - **availableGenres** / **availablePlatforms** — unique facet
 *     values from the source array (populate the filter drawer)
 *   - **hasFilters** — true when any facet is active
 *
 * The return shape is deliberately identical to the pre-context hook so
 * swapping the implementation didn't ripple through callers.
 */
export function useLibraryFilters(games: Game[], options: UseLibraryFiltersOptions = {}) {
  const state = useLibraryFilterState();
  const { filters, ...handlers } = state;
  const { completedAtOf } = options;

  // Defer the expensive derivations (search narrowing + sorting over the
  // whole library) behind React's `useDeferredValue`: keystrokes update
  // `filters` on the urgent path so the search box stays perfectly
  // responsive, while the narrowing/sorting memos below recompute at idle
  // priority and the grid lags by at most a frame or two. Facet lists
  // (genres/platforms) stay urgent — they don't depend on the query and are
  // cheap.
  const deferredFilters = useDeferredValue(filters);

  // The library array also changes on every enrichment patch / size probe
  // (hundreds per sync). Defer it for the narrowing+sorting derivation so a
  // patch can't force a full re-filter inside the urgent render while the user
  // is scrolling or typing; facets stay on the urgent array below.
  const deferredGames = useDeferredValue(games);

  // Build unique, sorted facet lists from the source array so the drawer
  // only shows values that actually exist in the user's library.
  const availableGenres = useMemo(() => {
    const set = new Set<string>();
    for (const game of games) {
      if (game.genres) {
        for (const g of game.genres) {
          if (g) set.add(g);
        }
      }
    }
    return Array.from(set).sort(compareText);
  }, [games]);

  const availablePlatforms = useMemo(() => {
    const set = new Set<string>();
    for (const game of games) {
      if (game.platform) set.add(game.platform);
    }
    return Array.from(set).sort(compareText);
  }, [games]);

  const filteredGames = useMemo(() => {
    const narrowed = filterGames(deferredGames, deferredFilters);
    const q = deferredFilters.search.trim();
    if (q) {
      const tokens = tokenizeSearchQuery(q);
      // Relevance first, then existing sort as tie-breaker (FTS ranking)
      const ranked = [...narrowed];
      const scores = new Map<string, number>();
      for (const g of ranked) {
        scores.set(g.id, getSearchRelevanceScore(g, q, tokens));
      }
      const playtimes = deferredFilters.sort === "most_played" ? new Map<string, number>() : null;
      if (playtimes) {
        for (const g of ranked) playtimes.set(g.id, parsePlayTime(g.playTime));
      }
      ranked.sort((a, b) => {
        const sa = scores.get(a.id) ?? 0;
        const sb = scores.get(b.id) ?? 0;
        if (sb !== sa) return sb - sa;
        switch (deferredFilters.sort) {
          case "alphabetical":
            return compareText(gameDisplayName(a), gameDisplayName(b));
          case "date_added":
            return (b.addedAt ?? 0) - (a.addedAt ?? 0);
          case "most_played":
            return (playtimes?.get(b.id) ?? 0) - (playtimes?.get(a.id) ?? 0);
          case "recently_played":
            return (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0);
          case "recently_completed":
            return (completedAtOf?.(b.id) ?? 0) - (completedAtOf?.(a.id) ?? 0);
          case "rating": {
            const ra = a.igdbRating ?? a.criticRating ?? 0;
            const rb = b.igdbRating ?? b.criticRating ?? 0;
            return rb - ra;
          }
          default:
            return 0;
        }
      });
      return ranked;
    }
    return sortGames(narrowed, deferredFilters.sort, { completedAtOf });
  }, [deferredGames, deferredFilters, completedAtOf]);

  const hasFilters = useMemo(
    () => hasActiveFilters(deferredFilters),
    [deferredFilters]
  );

  return {
    filters,
    filteredGames,
    availableGenres,
    availablePlatforms,
    hasFilters,
    ...handlers,
  };
}
