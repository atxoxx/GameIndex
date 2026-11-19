import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { usePersistedJson } from "../../hooks/usePersistedJson";
import type { WebGameSource, WebGameSummary, WebGamesFeed } from "../../types/webgames";
import { WEB_GAME_SOURCES } from "../../types/webgames";
import {
  WEBGAMES_FILTER_KEY,
  buildWebGamesQuery,
  defaultWebGamesFilters,
  type WebGamesFiltersState,
} from "./webgamesConstants";

const QUERY_DEBOUNCE_MS = 300;
const PAGE_SIZE_HINT = 40;

type WebGamesFilterDocument = Record<WebGameSource, WebGamesFiltersState>;

function defaultDocument(): WebGamesFilterDocument {
  return WEB_GAME_SOURCES.reduce((doc, source) => {
    doc[source] = defaultWebGamesFilters(source);
    return doc;
  }, {} as WebGamesFilterDocument);
}

interface FeedState {
  games: WebGameSummary[];
  total: number | null;
  hasMore: boolean;
  nextPage: number | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  key: string | null;
}

const EMPTY: FeedState = {
  games: [],
  total: null,
  hasMore: false,
  nextPage: null,
  loading: false,
  loadingMore: false,
  error: null,
  key: null,
};

/** Last settled feed per portal, so returning from a game page keeps the grid. */
const caches = new Map<WebGameSource, { key: string; state: FeedState }>();

function message(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return fallback;
}

/**
 * Portal feed: page 1 plus the source's own pagination.
 *
 * Every portal is reported through the same command, so the hook stays generic;
 * the per-source facets live in `webgamesConstants`. FoundPlay answers with a
 * top-N list and simply never reports `hasMore`.
 */
export function useWebGameFeed(source: WebGameSource, enabled: boolean, fallbackError: string) {
  const [doc, setDoc] = usePersistedJson<WebGamesFilterDocument>(
    WEBGAMES_FILTER_KEY,
    defaultDocument(),
  );
  const filters = doc[source] ?? defaultWebGamesFilters(source);

  const setFilters = useCallback(
    (next: WebGamesFiltersState | ((prev: WebGamesFiltersState) => WebGamesFiltersState)) => {
      setDoc((prev) => {
        const current = prev[source] ?? defaultWebGamesFilters(source);
        const resolved = typeof next === "function" ? next(current) : next;
        return { ...prev, [source]: resolved };
      });
    },
    [setDoc, source],
  );

  const [query, setQuery] = useState(filters.query);
  useEffect(() => {
    const id = window.setTimeout(() => setQuery(filters.query), QUERY_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [filters.query]);

  const payload = useMemo(
    () => ({ ...buildWebGamesQuery(filters), query }),
    [filters, query],
  );

  const [nonce, setNonce] = useState(0);
  const key = `${source}|${JSON.stringify(payload)}#${nonce}`;

  const [state, setState] = useState<FeedState>(() => {
    const cached = caches.get(source);
    return cached && cached.key === key ? cached.state : { ...EMPTY, loading: true };
  });

  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const sourceRef = useRef(source);
  const requestRef = useRef(0);

  // Switching portal must not paint the previous portal's cards.
  useEffect(() => {
    if (sourceRef.current === source) return;
    sourceRef.current = source;
    const cached = caches.get(source);
    setState(cached ? cached.state : { ...EMPTY, loading: true });
    setQuery(filters.query);
    // `filters.query` intentionally only read at the switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const loadPage = useCallback(
    async (page: number): Promise<WebGamesFeed> =>
      invoke<WebGamesFeed>("fetch_webgames", {
        source,
        query: { ...payloadRef.current, page },
      }),
    [source],
  );

  useEffect(() => {
    if (!enabled) return;
    if (state.key === key) return;

    const cached = caches.get(source);
    if (cached && cached.key === key) {
      setState(cached.state);
      return;
    }

    const request = ++requestRef.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));

    void (async () => {
      try {
        const feed = await loadPage(1);
        if (request !== requestRef.current) return;
        setState({
          games: feed.games,
          total: feed.total,
          hasMore: feed.hasMore,
          nextPage: feed.nextPage,
          loading: false,
          loadingMore: false,
          error: null,
          key,
        });
      } catch (err) {
        if (request !== requestRef.current) return;
        setState({
          ...EMPTY,
          loading: false,
          error: message(err, fallbackError),
          key: null,
        });
      }
    })();
  }, [enabled, key, state.key, source, loadPage, fallbackError]);

  useEffect(() => {
    if (state.key && !state.loading && !state.loadingMore) {
      caches.set(source, { key: state.key, state });
    }
  }, [source, state]);

  const loadMore = useCallback(async () => {
    if (!state.hasMore || !state.nextPage || state.loading || state.loadingMore) return;
    const request = requestRef.current;
    setState((prev) => ({ ...prev, loadingMore: true }));
    try {
      const feed = await loadPage(state.nextPage);
      if (request !== requestRef.current) return;
      setState((prev) => {
        const seen = new Set(prev.games.map((game) => game.id));
        const fresh = feed.games.filter((game) => !seen.has(game.id));
        const games = [...prev.games, ...fresh];
        return {
          ...prev,
          games,
          total: feed.total ?? prev.total ?? games.length,
          hasMore: feed.hasMore,
          nextPage: feed.nextPage,
          loadingMore: false,
        };
      });
    } catch (err) {
      if (request !== requestRef.current) return;
      setState((prev) => ({
        ...prev,
        loadingMore: false,
        error: prev.games.length === 0 ? message(err, fallbackError) : prev.error,
      }));
    }
  }, [state.hasMore, state.nextPage, state.loading, state.loadingMore, loadPage, fallbackError]);

  const reload = useCallback(() => {
    caches.delete(source);
    setNonce((current) => current + 1);
  }, [source]);

  return {
    filters,
    setFilters,
    games: state.games,
    total: state.total ?? state.games.length,
    loading: state.loading,
    loadingMore: state.loadingMore,
    error: state.error,
    hasMore: state.hasMore,
    loadMore,
    reload,
    pageSizeHint: PAGE_SIZE_HINT,
  };
}

export type WebGameFeedController = ReturnType<typeof useWebGameFeed>;
