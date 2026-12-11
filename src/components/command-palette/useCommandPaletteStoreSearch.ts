import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { StoreGameSummary } from "../../types/game";
import { STORE_SEARCH_DEBOUNCE_MS } from "../../types/game";
import { fetchSharedStoreSearch } from "../../hooks/useStoreCache";

export const COMMAND_PALETTE_STORE_SEARCH_LIMIT = 12;

/** Remote Store rows for the command palette, using the shared query cache. */
export function useCommandPaletteStoreSearch(query: string, enabled: boolean) {
  const [results, setResults] = useState<StoreGameSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reqId = useRef(0);

  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    const id = ++reqId.current;
    const q = query.trim();
    if (!enabled || q.length < 2) {
      setResults([]);
      setLoading(false);
      setError(false);
      return;
    }

    setError(false);
    setLoading(true);
    const timer = setTimeout(() => {
      fetchSharedStoreSearch({
        query: q,
        limit: COMMAND_PALETTE_STORE_SEARCH_LIMIT,
        fetcher: (requestLimit) =>
          invoke<StoreGameSummary[]>("search_store_games", {
            query: q,
            offset: 0,
            limit: requestLimit,
          }),
      })
        .then((rows) => {
          if (id !== reqId.current) return;
          setResults(rows.slice(0, COMMAND_PALETTE_STORE_SEARCH_LIMIT));
          setError(false);
          setLoading(false);
        })
        .catch(() => {
          if (id !== reqId.current) return;
          setResults([]);
          setError(true);
          setLoading(false);
        });
    }, STORE_SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [query, enabled, attempt]);

  return { results, loading, error, retry };
}
