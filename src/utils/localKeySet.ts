/**
 * Small localStorage-backed string sets with a live React view.
 *
 * Two independent features need the same behaviour — a favourites set and a
 * "remember what the user has seen" set — with different storage keys. This
 * factory keeps one implementation: a module store (so every mounted card
 * updates from one toggle), a `useSyncExternalStore` hook, a storage-event
 * listener for other windows, and a hard size bound so a long-lived install
 * cannot grow the blob forever.
 */
import { useSyncExternalStore } from "react";

type Listener = () => void;

function readStringArray(key: string): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function writeStringArray(key: string, values: Iterable<string>, max: number): void {
  if (typeof localStorage === "undefined") return;
  try {
    const list = [...values].slice(-max);
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* storage full/blocked: the in-memory store still works for this window */
  }
}

export interface LocalKeySet {
  read(): Set<string>;
  has(key: string): boolean;
  /** Flip one key and return its new membership state. */
  toggle(key: string): boolean;
  /** Add one key; returns true when it was not already present. */
  add(key: string): boolean;
  /** Remove one key; returns true when it was present. */
  remove(key: string): boolean;
  /** Drop every key. */
  clear(): void;
  /** Live set for a filter. */
  useSet(): Set<string>;
  /** One item's membership with a toggle. */
  useMembership(key: string): { isMember: boolean; toggle: () => void };
}

export function createLocalKeySet(storageKey: string, max: number): LocalKeySet {
  let current: Set<string> | null = null;
  let version = 0;
  let snapshot: { version: number; set: Set<string> } | null = null;
  const listeners = new Set<Listener>();

  const load = (): Set<string> => {
    if (current) return current;
    current = new Set(readStringArray(storageKey));
    return current;
  };

  const emit = (): void => {
    version += 1;
    for (const listener of listeners) listener();
  };

  if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.key !== storageKey) return;
      current = null;
      snapshot = null;
      emit();
    });
  }

  const subscribe = (listener: Listener): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const setSnapshot = (): Set<string> => {
    if (!snapshot || snapshot.version !== version) {
      snapshot = { version, set: new Set(load()) };
    }
    return snapshot.set;
  };

  const versionSnapshot = (): number => version;

  return {
    read: () => new Set(load()),
    has: (key) => load().has(key),
    toggle: (key) => {
      const next = new Set(load());
      const added = !next.has(key);
      if (added) next.add(key);
      else next.delete(key);
      current = next;
      writeStringArray(storageKey, next, max);
      emit();
      return added;
    },
    add: (key) => {
      const loaded = load();
      if (loaded.has(key)) return false;
      const next = new Set(loaded);
      next.add(key);
      current = next;
      writeStringArray(storageKey, next, max);
      emit();
      return true;
    },
    remove: (key) => {
      const loaded = load();
      if (!loaded.has(key)) return false;
      const next = new Set(loaded);
      next.delete(key);
      current = next;
      writeStringArray(storageKey, next, max);
      emit();
      return true;
    },
    clear: () => {
      if (load().size === 0) return;
      current = new Set();
      writeStringArray(storageKey, current, max);
      emit();
    },
    useSet: () => useSyncExternalStore(subscribe, setSnapshot, setSnapshot),
    useMembership: (key) => {
      useSyncExternalStore(subscribe, versionSnapshot, versionSnapshot);
      return {
        isMember: load().has(key),
        toggle: () => {
          const next = new Set(load());
          if (next.has(key)) next.delete(key);
          else next.add(key);
          current = next;
          writeStringArray(storageKey, next, max);
          emit();
        },
      };
    },
  };
}

export interface LocalSeenSet {
  /** Keys not present at the previous visit. Empty on a first-ever visit. */
  computeNew(keys: Iterable<string>): Set<string>;
  /** Record the current keys as seen. */
  mark(keys: Iterable<string>): void;
}

export function createLocalSeenSet(storageKey: string, max: number): LocalSeenSet {
  const read = (): Set<string> => new Set(readStringArray(storageKey));

  return {
    computeNew: (keys) => {
      const seen = read();
      // First ever visit: everything is "new" only in a meaningless sense.
      // Treat the current catalog as the baseline instead of badging it all.
      if (seen.size === 0) return new Set();
      const fresh = new Set<string>();
      for (const key of keys) {
        if (!seen.has(key)) fresh.add(key);
      }
      return fresh;
    },
    mark: (keys) => {
      const seen = read();
      for (const key of keys) seen.add(key);
      writeStringArray(storageKey, seen, max);
    },
  };
}
