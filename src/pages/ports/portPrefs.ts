/**
 * Ports page preferences: favourite ports and "new since last visit".
 *
 * Both the page (favourites filter) and the cards (star button, NEW badge)
 * read this store, so it lives on its own instead of in either component.
 * Values are per-user UI state, small enough for localStorage, and mirrored
 * in a module store so every card on screen updates from one toggle.
 */
import { useSyncExternalStore } from "react";

const FAVOURITES_KEY = "gamelib.ports.favourites.v1";
/** Entries remembered per visit; a catalog is ~1000 rows, so this holds history. */
const SEEN_KEY = "gamelib.ports.seen.v1";
const SEEN_MAX = 4000;
const FAVOURITES_MAX = 500;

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

/* ── Favourites ─────────────────────────────────────────────────────── */

let favourites: Set<string> | null = null;
let favouritesVersion = 0;
let favouritesSnapshot: { version: number; set: Set<string> } | null = null;
const favouriteListeners = new Set<Listener>();

function loadFavourites(): Set<string> {
  if (favourites) return favourites;
  favourites = new Set(readStringArray(FAVOURITES_KEY));
  return favourites;
}

function emitFavourites(): void {
  favouritesVersion += 1;
  for (const listener of favouriteListeners) listener();
}

if (typeof window !== "undefined") {
  // Another window (detail popout, overlay) may change the list.
  window.addEventListener("storage", (event) => {
    if (event.key !== FAVOURITES_KEY) return;
    favourites = null;
    favouritesSnapshot = null;
    emitFavourites();
  });
}

export function readFavouritePorts(): Set<string> {
  return new Set(loadFavourites());
}

export function isFavouritePort(key: string): boolean {
  return loadFavourites().has(key);
}

/** Flip one port and return its new state. */
export function toggleFavouritePort(key: string): boolean {
  const next = new Set(loadFavourites());
  const added = !next.has(key);
  if (added) next.add(key);
  else next.delete(key);
  favourites = next;
  writeStringArray(FAVOURITES_KEY, next, FAVOURITES_MAX);
  emitFavourites();
  return added;
}

function subscribeFavourites(listener: Listener): () => void {
  favouriteListeners.add(listener);
  return () => {
    favouriteListeners.delete(listener);
  };
}

function favouritesSetSnapshot(): Set<string> {
  if (!favouritesSnapshot || favouritesSnapshot.version !== favouritesVersion) {
    favouritesSnapshot = { version: favouritesVersion, set: new Set(loadFavourites()) };
  }
  return favouritesSnapshot.set;
}

const favouritesVersionSnapshot = (): number => favouritesVersion;

/** Live set of favourite port keys, for the page's filter. */
export function useFavouritePorts(): Set<string> {
  return useSyncExternalStore(
    subscribeFavourites,
    favouritesSetSnapshot,
    favouritesSetSnapshot,
  );
}

export interface PortFavouriteState {
  isFavourite: boolean;
  toggle: () => void;
}

/** One card's favourite state. */
export function usePortFavourite(key: string): PortFavouriteState {
  useSyncExternalStore(
    subscribeFavourites,
    favouritesVersionSnapshot,
    favouritesVersionSnapshot,
  );
  return {
    isFavourite: isFavouritePort(key),
    toggle: () => {
      toggleFavouritePort(key);
    },
  };
}

/* ── New since last visit ───────────────────────────────────────────── */

function readSeen(): Set<string> {
  return new Set(readStringArray(SEEN_KEY));
}

/** Keys in this catalog that were not present at the previous visit. */
export function computeNewPortKeys(keys: Iterable<string>): Set<string> {
  const seen = readSeen();
  // First ever visit: everything is "new" only in a meaningless sense. Treat
  // the current catalog as the baseline so the whole grid is not badged NEW.
  if (seen.size === 0) return new Set();
  const fresh = new Set<string>();
  for (const key of keys) {
    if (!seen.has(key)) fresh.add(key);
  }
  return fresh;
}

/** Remember the current catalog so the next visit starts from a clean slate. */
export function markPortsSeen(keys: Iterable<string>): void {
  const seen = readSeen();
  for (const key of keys) seen.add(key);
  writeStringArray(SEEN_KEY, seen, SEEN_MAX);
}
