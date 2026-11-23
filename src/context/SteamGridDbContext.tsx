import { useEffect, type ReactNode } from "react";
import type { SgdbAssets } from "../types/steamgriddb";
import {
  createBatchedLookupStore,
  useBatchedLookup,
} from "./createBatchedLookupStore";

/**
 * Batched SteamGridDB artwork lookups.
 *
 * The per-AppID debounce/cache/listener state used to live in a Provider's
 * refs. It is global and tiny, so it now lives in a module-level store just
 * like prices and CrackWatch; fine-grained `useSyncExternalStore`
 * subscriptions mean resolving a batch re-renders only the cards for those
 * AppIDs.
 */
const sgdbStore = createBatchedLookupStore<SgdbAssets, number>(
  "sgdb_get_assets_batch",
  (appId) => String(appId),
  150,
  "steamAppIds",
  "__gamelib_sgdb_store__",
);

/** Subscribe one surface (card, sidebar item, hero) to a Steam AppID's art. */
export function useSgdb(appId: number | null | undefined): SgdbAssets | null {
  return useBatchedLookup(sgdbStore, appId, (value) => value > 0);
}

/** Original export name, kept so existing importers need no changes. */
export function useSteamGridArt(
  appId: number | null | undefined,
): SgdbAssets | null {
  return useSgdb(appId);
}

/**
 * @deprecated Lookups are a module-level store now; this component renders
 * `children` unchanged and only exists so older import sites keep compiling.
 */
export function SteamGridDbProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

const prefetchCache = new Set<string>();
const prefetchQueue: string[] = [];
let prefetchActive = 0;
const MAX_CONCURRENT_PREFETCH = 1;
const MAX_PREFETCH_CACHE = 12;
/** Hard cap on the pending queue. Spotlight rotations can enqueue far more
 *  distinct assets than the cache holds; without a bound the array (and the
 *  `includes` scan) grew for the life of the session. */
const MAX_PREFETCH_QUEUE = 16;

function processPrefetchQueue() {
  while (prefetchActive < MAX_CONCURRENT_PREFETCH && prefetchQueue.length > 0) {
    const url = prefetchQueue.shift()!;
    if (prefetchCache.has(url)) continue;
    prefetchCache.add(url);
    prefetchActive++;
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    const finish = (success: boolean) => {
      if (!success) prefetchCache.delete(url);
      img.onload = null;
      img.onerror = null;
      prefetchActive--;
      processPrefetchQueue();
    };
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
  }
}

function schedulePrefetch(url: string) {
  if (prefetchCache.has(url) || prefetchQueue.includes(url)) return;
  if (prefetchCache.size >= MAX_PREFETCH_CACHE) {
    // Evict the oldest entry instead of dropping the whole cache: the heroes
    // rotate their spotlight every few seconds, so a wholesale clear made the
    // same animated assets re-download and re-decode on every rotation.
    const oldest = prefetchCache.values().next().value;
    if (oldest) prefetchCache.delete(oldest);
  }
  // Drop the oldest queued URL when full: it will simply be scheduled again
  // if its artwork is still on screen, which is cheaper than an unbounded
  // backlog of stale assets.
  while (prefetchQueue.length >= MAX_PREFETCH_QUEUE) prefetchQueue.shift();
  prefetchQueue.push(url);
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(() => processPrefetchQueue(), { timeout: 3000 });
  } else {
    setTimeout(processPrefetchQueue, 200);
  }
}

/**
 * Warm a small number of animated assets during idle time. The animated image
 * is still mounted by the card only while hovered, keeping decoded frame
 * buffers out of memory for the rest of the grid.
 */
export function usePrefetchImage(url: string | null | undefined): void {
  useEffect(() => {
    if (!url) return;
    schedulePrefetch(url);
  }, [url]);
}
