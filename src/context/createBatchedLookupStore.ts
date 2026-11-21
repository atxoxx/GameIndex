import { useCallback, useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * The shared implementation behind the three per-card batched lookups
 * (CrackWatch, CheapShark prices, SteamGridDB art).
 *
 * Cards register a key, registrations inside a short coalescing window share
 * one backend round-trip, and results are published through per-key
 * `useSyncExternalStore` subscriptions: resolving a batch re-renders only the
 * cards that asked for those keys, not the whole grid.
 *
 * This is a module-level store (like `useStoreInstalls`) rather than a React
 * provider — the state is global, tiny, and read from distant parts of the
 * tree, so threading a Provider through the documented nesting order buys
 * nothing.
 */
export interface BatchedLookupStore<T, K> {
  /** Register a key for the next batch. Cached / in-flight keys are ignored. */
  request: (key: K) => void;
  /** Read a resolved value. `undefined` means not resolved yet, `null` means no data. */
  get: (key: K) => T | null | undefined;
  /** Subscribe to the resolution of exactly one key. */
  subscribe: (key: K, onStoreChange: () => void) => () => void;
}

/** Session cache bound. Entries with a live subscriber are never evicted. */
const MAX_CACHE_ENTRIES = 1000;

export function createBatchedLookupStore<T, K>(
  commandName: string,
  /** Maps a key to its property name in the backend's result record. */
  keyOf: (key: K) => string,
  debounceMs: number,
  /** Argument name the backend expects for the array of keys. */
  payloadKey = "gameNames",
  /** Optional global key so the singleton survives Vite HMR module re-evals. */
  persistKey?: string,
): BatchedLookupStore<T, K> {
  if (persistKey) {
    const carrier = globalThis as unknown as Record<string, BatchedLookupStore<T, K> | undefined>;
    const existing = carrier[persistKey];
    if (existing) return existing;
  }
  const cache = new Map<K, T | null>();
  const pending = new Set<K>();
  const inflight = new Set<K>();
  const listeners = new Map<K, Set<() => void>>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  function notify(key: K) {
    listeners.get(key)?.forEach((cb) => cb());
  }

  function flush() {
    timer = null;
    const keys = Array.from(pending);
    pending.clear();
    if (keys.length === 0) return;
    keys.forEach((key) => inflight.add(key));

    invoke<Record<string, T>>(commandName, { [payloadKey]: keys })
      .then((result) => {
        for (const key of keys) {
          cache.set(key, result?.[keyOf(key)] ?? null);
          inflight.delete(key);
          notify(key);
        }
        if (cache.size > MAX_CACHE_ENTRIES) {
          for (const key of cache.keys()) {
            if (cache.size <= MAX_CACHE_ENTRIES) break;
            if (listeners.has(key)) continue;
            cache.delete(key);
          }
        }
      })
      .catch(() => {
        // Mark as resolved-null so a failed lookup never hammers the endpoint.
        for (const key of keys) {
          if (!cache.has(key)) cache.set(key, null);
          inflight.delete(key);
          notify(key);
        }
      });
  }

  function request(key: K) {
    if (cache.has(key) || inflight.has(key) || pending.has(key)) return;
    pending.add(key);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  }

  function get(key: K) {
    return cache.get(key);
  }

  function subscribe(key: K, onStoreChange: () => void) {
    let set = listeners.get(key);
    if (!set) {
      set = new Set();
      listeners.set(key, set);
    }
    set.add(onStoreChange);
    return () => {
      set?.delete(onStoreChange);
      if (set?.size === 0) listeners.delete(key);
    };
  }

  const store: BatchedLookupStore<T, K> = { request, get, subscribe };
  if (persistKey) {
    const carrier = globalThis as unknown as Record<string, BatchedLookupStore<T, K> | undefined>;
    carrier[persistKey] = store;
  }
  return store;
}

/**
 * Hook adapter for a batched store. `isValidKey` replaces the ad-hoc guards
 * the old per-file hooks used (empty name, non-positive AppID, etc.).
 */
export function useBatchedLookup<T, K>(
  store: BatchedLookupStore<T, K> | null | undefined,
  key: K | null | undefined,
  isValidKey: (key: K) => boolean,
): T | null {
  const valid = Boolean(store) && key != null && isValidKey(key);

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      valid && store ? store.subscribe(key as K, onStoreChange) : () => {},
    [store, key, valid],
  );

  const getSnapshot = useCallback(
    () => (valid && store ? store.get(key as K) ?? null : null),
    [store, key, valid],
  );

  useEffect(() => {
    if (valid && store) store.request(key as K);
  }, [store, key, valid]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
