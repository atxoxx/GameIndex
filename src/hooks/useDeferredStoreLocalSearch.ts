import { useDeferredValue, useMemo } from "react";
import type { StoreGameSummary } from "../types/game";
import { localSearchGames } from "../utils/storeSearch";

/** Shared empty result so disabled/blank searches keep a stable reference. */
const EMPTY_RESULTS: StoreGameSummary[] = [];

/**
 * Keep raw input updates urgent while local relevance scoring trails them.
 * The returned rows always correspond to `deferredQuery`, never a half-typed
 * intermediate value.
 */
export function useDeferredStoreLocalSearch(
  games: StoreGameSummary[],
  query: string,
  enabled = true
): StoreGameSummary[] {
  const deferredQuery = useDeferredValue(query);
  return useMemo(() => {
    if (!enabled || !deferredQuery.trim()) return EMPTY_RESULTS;
    return localSearchGames(games, deferredQuery);
  }, [games, deferredQuery, enabled]);
}
