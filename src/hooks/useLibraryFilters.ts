import { useDeferredValue, useMemo, useRef } from "react";
import type { Game } from "../types/game";
import {
  useLibraryFilterState,
  useOptionalLibraryProjection,
} from "../context/LibraryFilterContext";
import { deriveLibraryProjection } from "./libraryProjection";
import {
  EMPTY_LIBRARY_FILTERS,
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

interface UseLibraryFiltersOptions {
  /** Completion timestamps for the `recently_completed` sort. */
  completedAtOf?: (gameId: string) => number | undefined;
}

/** Apply the consumer-specific ordering after the shared narrowing pass. */
function sortProjection(
  games: Game[],
  filters: LibraryFilters,
  completedAtOf?: (gameId: string) => number | undefined,
): Game[] {
  const query = filters.search.trim();
  if (!query) return sortGames(games, filters.sort, { completedAtOf });

  const tokens = tokenizeSearchQuery(query);
  // Pre-sort by the selected sort, then stable-sort by relevance so equal
  // scores keep the selected ordering for every sort (not just the handful
  // the old hand-written tie-break switch covered).
  const ranked = sortGames(games, filters.sort, { completedAtOf });
  const scores = new Map<string, number>();
  for (const game of ranked) {
    scores.set(game.id, getSearchRelevanceScore(game, query, tokens));
  }
  ranked.sort(
    (a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0),
  );
  return ranked;
}

/**
 * useLibraryFilters: filter state + derivation for the Library surface.
 *
 * The filter STATE (facets, sort, persistence) lives in the shared
 * `LibraryFilterContext`. The expensive narrowing/facet pass is also shared by
 * the provider's projection context, so the always-mounted Sidebar and the
 * Library page no longer walk the full library twice. Sorting stays local
 * because the Sidebar, Library, and Big Screen intentionally consume it
 * differently.
 *
 * The return shape is deliberately identical to the pre-context hook. A caller
 * that supplies a different games array (isolated tests or a specialised
 * surface) keeps the original local deferred derivation.
 */
export function useLibraryFilters(games: Game[], options: UseLibraryFiltersOptions = {}) {
  const state = useLibraryFilterState();
  const { filters, ...handlers } = state;
  const { completedAtOf } = options;

  const deferredGames = useDeferredValue(games);
  const deferredFilters = useDeferredValue(filters);
  const sharedProjection = useOptionalLibraryProjection();
  const canShareProjection = sharedProjection?.sourceGames === games;

  const localProjection = useMemo(() => {
    if (canShareProjection) return null;
    return deriveLibraryProjection(deferredGames, deferredFilters);
  }, [canShareProjection, deferredGames, deferredFilters]);

  const projection = canShareProjection ? sharedProjection : localProjection!;
  const snapshotFilters = canShareProjection
    ? sharedProjection.snapshotFilters
    : deferredFilters;
  const detailOnlyUpdate = canShareProjection
    ? sharedProjection.detailOnlyUpdate
    : false;

  const sortedCacheRef = useRef<{
    filters: LibraryFilters;
    completedAtOf?: (gameId: string) => number | undefined;
    result: Game[];
  } | null>(null);
  const filteredGames = useMemo(() => {
    const previous = sortedCacheRef.current;
    if (
      detailOnlyUpdate &&
      previous &&
      previous.filters === snapshotFilters &&
      previous.completedAtOf === completedAtOf
    ) {
      const byId = new Map(projection.games.map((game) => [game.id, game] as const));
      const refreshed = previous.result.map((game) => byId.get(game.id) ?? game);
      sortedCacheRef.current = {
        filters: snapshotFilters,
        completedAtOf,
        result: refreshed,
      };
      return refreshed;
    }
    const sorted = sortProjection(projection.games, snapshotFilters, completedAtOf);
    sortedCacheRef.current = {
      filters: snapshotFilters,
      completedAtOf,
      result: sorted,
    };
    return sorted;
  }, [projection.games, snapshotFilters, completedAtOf, detailOnlyUpdate]);

  const hasFilters = useMemo(
    () => hasActiveFilters(snapshotFilters),
    [snapshotFilters],
  );

  return {
    filters,
    filteredGames,
    availableGenres: projection.availableGenres,
    availablePlatforms: projection.availablePlatforms,
    hasFilters,
    ...handlers,
  };
}
