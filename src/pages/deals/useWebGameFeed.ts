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
import { webGameErrorInfo, type WebGameErrorInfo } from "./webGameErrors";
import { setWebGamePortalStatus } from "./webGameStatus";

const QUERY_DEBOUNCE_MS = 300;
const PAGE_SIZE_HINT = 40;
/** Query variants kept per portal so sort/genre/search flips paint instantly. */
const CACHE_QUERY_LIMIT = 5;
/** Games kept per query; beyond this the grid stops growing but the view is
 *  still told there is more, so the note stays honest without unbounded DOM. */
const MAX_RETAINED_GAMES = 300;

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
  errorInfo: WebGameErrorInfo | null;
  /** Page 2+ failure with rows already on screen; the same page can be retried. */
  loadMoreError: string | null;
  loadMoreErrorInfo: WebGameErrorInfo | null;
  stale: boolean;
  fetchedAt: number | null;
  /** True once a page was dropped to stay under `MAX_RETAINED_GAMES`. */
  capped: boolean;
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
  errorInfo: null,
  loadMoreError: null,
  loadMoreErrorInfo: null,
  stale: false,
  fetchedAt: null,
  capped: false,
  key: null,
};

/**
 * Small per-portal LRU of settled feeds.
 *
 * A single entry per portal kept flipping sort or genre from fetching again;
 * five is enough to cover the common "try top, played and new" loop while
 * still bounding memory across the five portals.
 */
const caches = new Map<WebGameSource, Map<string, FeedState>>();

function cacheGet(source: WebGameSource, key: string): FeedState | null {
  const entry = caches.get(source);
  if (!entry) return null;
  const state = entry.get(key);
  if (!state) return null;
  // Refresh recency.
  entry.delete(key);
  entry.set(key, state);
  return state;
}

function cacheSet(source: WebGameSource, key: string, state: FeedState): void {
  let entry = caches.get(source);
  if (!entry) {
    entry = new Map();
    caches.set(source, entry);
  }
  entry.delete(key);
  entry.set(key, state);
  while (entry.size > CACHE_QUERY_LIMIT) {
    const oldest = entry.keys().next();
    if (oldest.done) break;
    entry.delete(oldest.value);
  }
}

function clearSourceCache(source: WebGameSource): void {
  caches.delete(source);
}

function gameKey(game: WebGameSummary): string {
  return `${game.source}:${game.id}`;
}

function appendPage(previous: FeedState, feed: WebGamesFeed): FeedState {
  const seen = new Set(previous.games.map(gameKey));
  const fresh = feed.games.filter((game) => !seen.has(gameKey(game)));
  const combined = [...previous.games, ...fresh];
  const capped = combined.length > MAX_RETAINED_GAMES;
  const games = capped ? combined.slice(0, MAX_RETAINED_GAMES) : combined;
  return {
    ...previous,
    games,
    total: feed.total ?? previous.total ?? games.length,
    // At the cap we keep reporting "more" (the portal has more) but stop
    // growing the list; `loadMore` refuses once `capped` is set.
    hasMore: capped ? true : feed.hasMore,
    nextPage: feed.nextPage,
    loadingMore: false,
    error: null,
    errorInfo: null,
    loadMoreError: null,
    loadMoreErrorInfo: null,
    stale: feed.stale === true || previous.stale,
    fetchedAt: feed.fetchedAt ?? previous.fetchedAt ?? Date.now(),
    capped: previous.capped || capped,
  };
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
    const cached = cacheGet(source, key);
    return cached ?? { ...EMPTY, loading: true };
  });

  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const sourceRef = useRef(source);
  const requestRef = useRef(0);
  /** Set by `reload`; consumed by the page-1 request that follows it. */
  const refreshRef = useRef(false);
  const fallbackRef = useRef(fallbackError);
  fallbackRef.current = fallbackError;

  // Switching portal must not paint the previous portal's cards.
  useEffect(() => {
    if (sourceRef.current === source) return;
    sourceRef.current = source;
    const cached = cacheGet(source, key);
    setState(cached ?? { ...EMPTY, loading: true });
    setQuery(filters.query);
    // `filters.query` intentionally only read at the switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const loadPage = useCallback(
    async (page: number, refresh = false): Promise<WebGamesFeed> =>
      invoke<WebGamesFeed>("fetch_webgames", {
        source,
        // `refresh` is only sent by an explicit reload so the backend can
        // bypass its short list cache without making every page a fresh hit.
        query: { ...payloadRef.current, page, ...(refresh ? { refresh: true } : {}) },
      }),
    [source],
  );

  useEffect(() => {
    if (!enabled) return;
    if (state.key === key) return;

    const cached = cacheGet(source, key);
    if (cached) {
      // Invalidate any in-flight request from the previous portal/query:
      // its response would otherwise pass the request check below and
      // overwrite this cached feed with the previous portal's games.
      requestRef.current += 1;
      setState(cached);
      return;
    }

    const request = ++requestRef.current;
    const refresh = refreshRef.current;
    refreshRef.current = false;
    setState((prev) => ({ ...prev, loading: true, error: null, errorInfo: null }));
    setWebGamePortalStatus(source, { loading: true, error: null });

    void (async () => {
      try {
        const feed = await loadPage(1, refresh);
        if (request !== requestRef.current) return;
        const games = feed.games.slice(0, MAX_RETAINED_GAMES);
        const fetchedAt = feed.fetchedAt ?? Date.now();
        const next: FeedState = {
          games,
          total: feed.total,
          hasMore: feed.hasMore,
          nextPage: feed.nextPage,
          loading: false,
          loadingMore: false,
          error: null,
          errorInfo: null,
          loadMoreError: null,
          loadMoreErrorInfo: null,
          stale: feed.stale === true,
          fetchedAt,
          capped: feed.games.length > MAX_RETAINED_GAMES,
          key,
        };
        setState(next);
        setWebGamePortalStatus(source, {
          loading: false,
          error: null,
          count: games.length,
          total: next.total,
          fetchedAt,
          stale: next.stale,
        });
      } catch (err) {
        if (request !== requestRef.current) return;
        const info = webGameErrorInfo(err, fallbackRef.current);
        setState((prev) => {
          // A failed page 1 keeps whatever is already on screen and marks it
          // stale, instead of replacing a usable grid with a full-page error.
          if (prev.games.length > 0) {
            return {
              ...prev,
              loading: false,
              error: info.message,
              errorInfo: info,
              stale: true,
              key,
            };
          }
          return {
            ...EMPTY,
            loading: false,
            error: info.message,
            errorInfo: info,
            key,
          };
        });
        setWebGamePortalStatus(source, { loading: false, error: info.message });
      }
    })();
  }, [enabled, key, state.key, source, loadPage]);

  useEffect(() => {
    if (state.key && !state.loading && !state.loadingMore) {
      cacheSet(source, state.key, state);
    }
  }, [source, state]);

  const loadMore = useCallback(async () => {
    if (
      !state.hasMore ||
      !state.nextPage ||
      state.loading ||
      state.loadingMore ||
      state.capped
    ) {
      return;
    }
    const request = requestRef.current;
    setState((prev) => ({
      ...prev,
      loadingMore: true,
      loadMoreError: null,
      loadMoreErrorInfo: null,
    }));
    setWebGamePortalStatus(source, { loading: true });
    try {
      const feed = await loadPage(state.nextPage);
      if (request !== requestRef.current) return;
      const next = appendPage(state, feed);
      setState(next);
      setWebGamePortalStatus(source, {
        loading: false,
        error: null,
        count: next.games.length,
        total: next.total,
        fetchedAt: next.fetchedAt,
        stale: next.stale,
      });
    } catch (err) {
      if (request !== requestRef.current) return;
      const info = webGameErrorInfo(err, fallbackRef.current);
      // A failed later page keeps its rows, keeps `hasMore`/`nextPage` pointing
      // at the same page, and surfaces `loadMoreError` so the grid can offer a
      // Retry for that page instead of silently hiding Load more.
      setState((prev) => ({
        ...prev,
        loadingMore: false,
        stale: prev.games.length > 0 ? true : prev.stale,
        error: prev.games.length === 0 ? info.message : prev.error,
        errorInfo: prev.games.length === 0 ? info : prev.errorInfo,
        loadMoreError: info.message,
        loadMoreErrorInfo: info,
      }));
      setWebGamePortalStatus(source, { loading: false, error: info.message });
    }
  }, [
    state.hasMore,
    state.nextPage,
    state.loading,
    state.loadingMore,
    state.capped,
    state.games,
    state.total,
    state.stale,
    state.fetchedAt,
    loadPage,
    source,
  ]);

  const reload = useCallback(() => {
    clearSourceCache(source);
    // Explicit reload (toolbar refresh or the health strip's retry): the next
    // page-1 request carries `refresh: true` so the backend skips its cache.
    refreshRef.current = true;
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
    errorInfo: state.errorInfo,
    loadMoreError: state.loadMoreError,
    loadMoreErrorInfo: state.loadMoreErrorInfo,
    stale: state.stale,
    fetchedAt: state.fetchedAt,
    capped: state.capped,
    hasMore: state.hasMore,
    loadMore,
    reload,
    pageSizeHint: PAGE_SIZE_HINT,
  };
}
