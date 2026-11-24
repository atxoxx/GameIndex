import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { StoreGameSummary } from "../types/game";
import { STORE_SEARCH_DEBOUNCE_MS, STORE_SEARCH_SUGGESTION_LIMIT } from "../types/game";
import { fetchSharedStoreSearch } from "./useStoreCache";

const DEBOUNCE_MS = STORE_SEARCH_DEBOUNCE_MS;

/**
 * Debounced live search suggestions for the Store search bar. The remote
 * request is query-level: it shares the grid/command-palette page and slices
 * the requested number of rows locally.
 */
export function useSearchSuggestions(
  query: string,
  enabled = true,
  limit = STORE_SEARCH_SUGGESTION_LIMIT
) {
  const [suggestions, setSuggestions] = useState<StoreGameSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const reqId = useRef(0);

  useEffect(() => {
    const id = ++reqId.current;
    const q = query.trim();
    if (!enabled || q.length < 2) {
      setSuggestions([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const timer = setTimeout(() => {
      fetchSharedStoreSearch({
        query: q,
        limit,
        fetcher: (requestLimit) =>
          invoke<StoreGameSummary[]>("search_store_games", {
            query: q,
            offset: 0,
            limit: requestLimit,
          }),
      })
        .then((results) => {
          if (id !== reqId.current) return;
          setSuggestions(results.slice(0, limit));
          setLoading(false);
        })
        .catch(() => {
          if (id !== reqId.current) return;
          setSuggestions([]);
          setLoading(false);
        });
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [query, enabled, limit]);

  return { suggestions, loading };
}

/** Pure helper to derive suggestions from an already-fetched result list. */
export function deriveSearchSuggestions(
  results: StoreGameSummary[],
  limit = STORE_SEARCH_SUGGESTION_LIMIT
): StoreGameSummary[] {
  return results.slice(0, limit);
}
