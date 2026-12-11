import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { StoreCache, StoreCacheEntry, StoreGameSummary, GameMetadataResult } from "../types/game";
import {
  STORE_CACHE_TTL_MS,
  STORE_CACHE_VERSION,
  STORE_PAGE_SIZE,
  STORE_SEARCH_CACHE_TTL_MS,
} from "../types/game";

/** Empty cache factory — used as initial state and when cache is absent. */
function emptyCache(): StoreCache {
  return { version: STORE_CACHE_VERSION, categories: {}, detailCache: {} };
}

// ─── In-memory search cache (10 min TTL) ───────────────────────────────────
// A key represents one query/filter/offset page, independent of the caller's
// display limit and sort. Store suggestions, the grid, and the command palette
// therefore share the largest fetched page and slice it locally.

interface SearchCacheEntry {
  data: StoreGameSummary[];
  fetchedAt: number;
  requestedLimit: number;
  complete: boolean;
}

const searchMemoryCache = new Map<string, SearchCacheEntry>();
const MAX_SEARCH_CACHE_ENTRIES = 60;
const searchCacheListeners = new Set<() => void>();
const pendingSearchRequests = new Map<string, Promise<StoreGameSummary[]>>();

function notifySearchCache(): void {
  for (const listener of searchCacheListeners) listener();
}

/**
 * Compatibility signature: `limit` and `sort` are intentionally omitted from
 * the key. IGDB search ignores sort clauses, and a larger page can satisfy any
 * smaller local slice. Facets and offset still materially change the result.
 */
export function buildSearchCacheKey(
  query: string,
  _limit?: number,
  filtersKey?: string,
  _sort?: string | null,
  offset?: number
): string {
  return `q:${query.trim().toLowerCase()}|f:${filtersKey ?? ""}|o:${offset ?? 0}`;
}

/** Stable facet key; an unfiltered search shares the generic query entry. */
export function buildFiltersKey(filters: {
  genres?: string[];
  platforms?: number[];
  yearMin?: number | null;
  yearMax?: number | null;
  ratingMin?: number | null;
}): string {
  const genres = [...new Set(filters.genres ?? [])].sort();
  const platforms = [...new Set(filters.platforms ?? [])].sort((a, b) => a - b);
  const yearMin = filters.yearMin ?? null;
  const yearMax = filters.yearMax ?? null;
  const ratingMin = filters.ratingMin ?? null;
  if (
    genres.length === 0 &&
    platforms.length === 0 &&
    yearMin === null &&
    yearMax === null &&
    ratingMin === null
  ) {
    return "";
  }
  return JSON.stringify({ g: genres, p: platforms, yMin: yearMin, yMax: yearMax, rMin: ratingMin });
}

function freshSearchEntry(key: string): SearchCacheEntry | null {
  const entry = searchMemoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= STORE_SEARCH_CACHE_TTL_MS) {
    searchMemoryCache.delete(key);
    return null;
  }
  return entry;
}

export function getCachedSearch(key: string): StoreGameSummary[] | null {
  return freshSearchEntry(key)?.data ?? null;
}

/** Return a cached page only when it can satisfy the caller's required slice. */
export function getCachedSearchPage(key: string, requiredLimit = 0): StoreGameSummary[] | null {
  const entry = freshSearchEntry(key);
  if (!entry) return null;
  if (requiredLimit > entry.data.length && !entry.complete) return null;
  return entry.data;
}

export function setCachedSearch(
  key: string,
  data: StoreGameSummary[],
  requestedLimit = data.length
): void {
  // Re-inserting moves the key to the end, making eviction least-recently-set.
  searchMemoryCache.delete(key);
  searchMemoryCache.set(key, {
    data,
    fetchedAt: Date.now(),
    requestedLimit,
    complete: data.length < requestedLimit,
  });
  while (searchMemoryCache.size > MAX_SEARCH_CACHE_ENTRIES) {
    const oldest = searchMemoryCache.keys().next().value;
    if (oldest === undefined) break;
    searchMemoryCache.delete(oldest);
  }
  notifySearchCache();
}

export function clearSearchCache(): void {
  searchMemoryCache.clear();
  notifySearchCache();
}

export function isSearchCacheFresh(key: string): boolean {
  return freshSearchEntry(key) !== null;
}

/** Dedupe an arbitrary in-flight fetch by key. */
export function dedupedSearchFetch(
  key: string,
  fetcher: () => Promise<StoreGameSummary[]>
): Promise<StoreGameSummary[]> {
  const existing = pendingSearchRequests.get(key);
  if (existing) return existing;
  const pending = Promise.resolve()
    .then(fetcher)
    .finally(() => {
      pendingSearchRequests.delete(key);
    });
  pendingSearchRequests.set(key, pending);
  return pending;
}

export interface SharedStoreSearchRequest {
  query: string;
  limit: number;
  offset?: number;
  filtersKey?: string;
  /** Invoked with the shared page size, not the caller's display limit. */
  fetcher: (limit: number) => Promise<StoreGameSummary[]>;
}

/**
 * Query-level remote search shared by every Store surface. All normal callers
 * need at most one catalogue page, so the request is upgraded to the grid's
 * page size once and then sliced locally by suggestions/palette consumers.
 */
export function fetchSharedStoreSearch({
  query,
  limit,
  offset = 0,
  filtersKey = "",
  fetcher,
}: SharedStoreSearchRequest): Promise<StoreGameSummary[]> {
  const key = buildSearchCacheKey(query, limit, filtersKey, null, offset);
  const cached = getCachedSearchPage(key, limit);
  if (cached) return Promise.resolve(cached);

  const requestedLimit = Math.min(50, Math.max(STORE_PAGE_SIZE, limit));
  const pending = dedupedSearchFetch(key, () => fetcher(requestedLimit)).then((results) => {
    setCachedSearch(key, results, requestedLimit);
    return results;
  });
  return pending;
}

// ─── Persistent cache patches ──────────────────────────────────────────────

export const STORE_CATEGORY_CACHE_MAX_ENTRIES = 120;
export const STORE_DETAIL_CACHE_MAX_ENTRIES = 600;

interface StoreCacheEntryPatch<T> {
  data: T;
  fetchedAt: number;
}

export interface StoreCachePatchPayload {
  [key: string]: unknown;
  categories?: Record<string, StoreCacheEntryPatch<StoreGameSummary[]>>;
  detailCache?: Record<string, StoreCacheEntryPatch<GameMetadataResult>>;
  evictions?: {
    categories?: string[];
    details?: string[];
  };
}

function pruneCacheKeys<T>(map: Record<string, StoreCacheEntry<T>>, max: number): string[] {
  const keys = Object.keys(map);
  if (keys.length <= max) return [];
  keys.sort((a, b) => map[a].fetchedAt - map[b].fetchedAt);
  const evicted = keys.slice(0, keys.length - max);
  for (const key of evicted) delete map[key];
  return evicted;
}

/**
 * Hook for persisting the store browser cache to disk via the Electron backend.
 *
 * Category/detail refreshes use targeted `save_store_cache_patch` writes with
 * the same 120/600 client-side bounds as the backend. `saveCache` remains the
 * full-replacement/import path and `load_store_cache` remains the hydration
 * path.
 */
export function useStoreCache() {
  const [cache, setCache] = useState<StoreCache>(emptyCache);
  const cacheRef = useRef<StoreCache>(emptyCache());
  const loadPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);
  // A full replacement may finish before hydration. Do not let the older load
  // response overwrite it; patches wait for hydration before computing bounds.
  const publishedMutationRef = useRef(false);

  const publishCache = useCallback((next: StoreCache) => {
    cacheRef.current = next;
    if (mountedRef.current) setCache(next);
  }, []);

  const enqueuePersist = useCallback((task: () => Promise<void>): Promise<void> => {
    const pending = persistQueueRef.current.then(task);
    persistQueueRef.current = pending.catch(() => undefined);
    return pending;
  }, []);

  // ── Load cache from disk on mount ──────────────────────────────────────
  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    const loading = (async () => {
      try {
        const raw = await invoke<string>("load_store_cache");
        if (!active) return;
        if (raw) {
          try {
            const parsed: StoreCache = JSON.parse(raw);
            if (parsed.version !== STORE_CACHE_VERSION) {
              if (!publishedMutationRef.current) publishCache(emptyCache());
            } else if (!publishedMutationRef.current) {
              publishCache(parsed);
            }
          } catch {
            // Corrupt cache — start fresh.
            if (!publishedMutationRef.current) publishCache(emptyCache());
          }
        }
      } catch (err) {
        console.error("Failed to load store cache:", err);
      }
    })();
    loadPromiseRef.current = loading;
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [publishCache]);

  // ── Full replacement/import helper ─────────────────────────────────────
  const saveCache = useCallback(
    async (newCache: StoreCache) => {
      const payload: StoreCache = { ...newCache, version: STORE_CACHE_VERSION };
      // Block late hydration immediately, but publish in queue order so an
      // earlier patch cannot overwrite this replacement in memory.
      publishedMutationRef.current = true;
      await enqueuePersist(async () => {
        publishCache(payload);
        try {
          await invoke("save_store_cache", {
            data: JSON.stringify(payload),
          });
        } catch (err) {
          console.error("Failed to save store cache:", err);
        }
      });
    },
    [enqueuePersist, publishCache]
  );

  const isFresh = useCallback((entry: StoreCacheEntry<unknown> | undefined): boolean => {
    if (!entry || !entry.fetchedAt) return false;
    return Date.now() - entry.fetchedAt < STORE_CACHE_TTL_MS;
  }, []);

  const getCategoryCache = useCallback(
    (category: string): StoreGameSummary[] | null => {
      const entry = cacheRef.current.categories[category];
      return isFresh(entry) ? entry.data : null;
    },
    [isFresh]
  );

  // ── Targeted category upsert + bounded eviction ─────────────────────────
  const setCategoryCache = useCallback(
    async (category: string, games: StoreGameSummary[]) => {
      await enqueuePersist(async () => {
        await loadPromiseRef.current;
        const entry: StoreCacheEntry<StoreGameSummary[]> = { data: games, fetchedAt: Date.now() };
        const categories = { ...cacheRef.current.categories };
        // Move refreshed keys to the end so equal timestamps still evict the
        // least-recently-written entry first.
        delete categories[category];
        categories[category] = entry;
        const evicted = pruneCacheKeys(categories, STORE_CATEGORY_CACHE_MAX_ENTRIES);
        const next: StoreCache = { ...cacheRef.current, categories };
        publishedMutationRef.current = true;
        publishCache(next);
        const patch: StoreCachePatchPayload = {
          categories: { [category]: entry },
          evictions: { categories: evicted },
        };
        try {
          await invoke("save_store_cache_patch", patch);
        } catch (err) {
          console.error("Failed to patch store category cache:", err);
        }
      });
    },
    [enqueuePersist, publishCache]
  );

  const getDetailCache = useCallback((slug: string) => {
    const entry = cacheRef.current.detailCache[slug];
    return isFresh(entry) ? entry.data : null;
  }, [isFresh]);

  // ── Targeted detail upsert + bounded eviction ───────────────────────────
  const setDetailCache = useCallback(
    async (slug: string, data: GameMetadataResult) => {
      await enqueuePersist(async () => {
        await loadPromiseRef.current;
        const entry: StoreCacheEntry<GameMetadataResult> = { data, fetchedAt: Date.now() };
        const detailCache = { ...cacheRef.current.detailCache };
        delete detailCache[slug];
        detailCache[slug] = entry;
        const evicted = pruneCacheKeys(detailCache, STORE_DETAIL_CACHE_MAX_ENTRIES);
        const next: StoreCache = { ...cacheRef.current, detailCache };
        publishedMutationRef.current = true;
        publishCache(next);
        const patch: StoreCachePatchPayload = {
          detailCache: { [slug]: entry },
          evictions: { details: evicted },
        };
        try {
          await invoke("save_store_cache_patch", patch);
        } catch (err) {
          console.error("Failed to patch store detail cache:", err);
        }
      });
    },
    [enqueuePersist, publishCache]
  );

  // ── In-memory search cache helpers ──────────────────────────────────────
  const getSearchCache = useCallback((key: string): StoreGameSummary[] | null => {
    return getCachedSearch(key);
  }, []);

  const setSearchCache = useCallback((key: string, data: StoreGameSummary[]) => {
    setCachedSearch(key, data);
  }, []);

  const clearSearchCacheCb = useCallback(() => clearSearchCache(), []);
  const isSearchCacheFreshCb = useCallback(
    (key: string) => isSearchCacheFresh(key),
    []
  );

  return useMemo(
    () => ({
      cache,
      saveCache,
      isFresh,
      getCategoryCache,
      setCategoryCache,
      getDetailCache,
      setDetailCache,
      getSearchCache,
      setSearchCache,
      clearSearchCache: clearSearchCacheCb,
      isSearchCacheFresh: isSearchCacheFreshCb,
      buildSearchCacheKey,
      buildFiltersKey,
    }),
    [
      cache,
      saveCache,
      isFresh,
      getCategoryCache,
      setCategoryCache,
      getDetailCache,
      setDetailCache,
      getSearchCache,
      setSearchCache,
      clearSearchCacheCb,
      isSearchCacheFreshCb,
    ]
  );
}
