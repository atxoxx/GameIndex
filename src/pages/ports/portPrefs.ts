/**
 * Ports page preferences: favourites, hidden games, recently viewed and
 * "new since last visit".
 *
 * Favourites v2 stores `{ games, projects }`: game-level favourites (the
 * card star, keyed by the normalized game-title group key) keep working
 * exactly as before, while the detail modal can now star a single project
 * (keyed by `projectRepoKey`). The old v1 shape was a bare string array of
 * game keys under `gamelib.ports.favourites.v1`; it is migrated on first
 * load into the v2 `games` list.
 */
import { useSyncExternalStore } from "react";

import { createLocalKeySet, createLocalSeenSet } from "../../utils/localKeySet";
import { projectRepoKey } from "./portFormat";
import type { PortGameGroup } from "./portGroups";

const FAVOURITES_V1_KEY = "gamelib.ports.favourites.v1";
const FAVOURITES_V2_KEY = "gamelib.ports.favourites.v2";
const RECENT_KEY = "gamelib.ports.recent.v1";
const FAVOURITES_MAX = 500;
const RECENT_MAX = 50;

const hidden = createLocalKeySet("gamelib.ports.hidden.v1", 500);
const seen = createLocalSeenSet("gamelib.ports.seen.v1", 4000);

/** Re-exported so callers do not need to import portFormat for the key. */
export { projectRepoKey };

interface FavouriteStore {
  games: Set<string>;
  projects: Set<string>;
}

function readV1Favourites(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(FAVOURITES_V1_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function loadFavouriteStore(): FavouriteStore {
  if (typeof localStorage === "undefined") return { games: new Set(), projects: new Set() };
  try {
    const raw = localStorage.getItem(FAVOURITES_V2_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { games?: unknown; projects?: unknown };
      const toSet = (value: unknown): Set<string> =>
        new Set(
          (Array.isArray(value) ? value : []).filter(
            (entry): entry is string => typeof entry === "string",
          ),
        );
      return { games: toSet(parsed.games), projects: toSet(parsed.projects) };
    }
  } catch {
    /* fall through to the v1 migration */
  }
  // v1 migration: every stored entry was a game-level favourite.
  return { games: new Set(readV1Favourites()), projects: new Set() };
}

let favouriteState: FavouriteStore | null = null;
let favouriteVersion = 0;
let favouriteSnapshot: { version: number; state: FavouriteStore } | null = null;
const favouriteListeners = new Set<() => void>();

function favouriteLoad(): FavouriteStore {
  if (!favouriteState) favouriteState = loadFavouriteStore();
  return favouriteState;
}

function favouriteEmit(): void {
  favouriteVersion += 1;
  for (const listener of favouriteListeners) listener();
}

function favouritePersist(): void {
  if (!favouriteState || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      FAVOURITES_V2_KEY,
      JSON.stringify({
        games: [...favouriteState.games].slice(-FAVOURITES_MAX),
        projects: [...favouriteState.projects].slice(-FAVOURITES_MAX),
      }),
    );
  } catch {
    /* storage full/blocked: the in-memory store still works for this window */
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== FAVOURITES_V2_KEY && event.key !== FAVOURITES_V1_KEY) return;
    favouriteState = null;
    favouriteSnapshot = null;
    favouriteEmit();
  });
}

const subscribeFavourites = (listener: () => void): (() => void) => {
  favouriteListeners.add(listener);
  return () => {
    favouriteListeners.delete(listener);
  };
};

function favouriteSnapshotState(): FavouriteStore {
  if (!favouriteSnapshot || favouriteSnapshot.version !== favouriteVersion) {
    const loaded = favouriteLoad();
    favouriteSnapshot = {
      version: favouriteVersion,
      state: { games: new Set(loaded.games), projects: new Set(loaded.projects) },
    };
  }
  return favouriteSnapshot.state;
}

function setFavouriteMembership(
  bucket: "games" | "projects",
  key: string,
): boolean {
  const state = favouriteLoad();
  const next = new Set(state[bucket]);
  const added = !next.has(key);
  if (added) next.add(key);
  else next.delete(key);
  favouriteState = { ...state, [bucket]: next };
  favouritePersist();
  favouriteEmit();
  return added;
}

/** Game-level favourite keys (card star / page filter), v2 `games` list. */
export function readFavouritePorts(): Set<string> {
  return new Set(favouriteLoad().games);
}

export function isFavouritePort(key: string): boolean {
  return favouriteLoad().games.has(key);
}

/** Flip one game-level favourite and return its new state. */
export function toggleFavouritePort(key: string): boolean {
  return setFavouriteMembership("games", key);
}

/** Flip one project favourite and return its new state. */
export function toggleFavouriteProject(key: string): boolean {
  return setFavouriteMembership("projects", key);
}

interface PortFavouriteState {
  isFavourite: boolean;
  toggle: () => void;
}

/**
 * One card's game-level favourite state, live across every card and filter.
 *
 * The snapshot is this key's own boolean, not the store version: starring one
 * card must not re-render every other mounted card that happens to subscribe.
 * Booleans are value-stable snapshots, so React bails out when this key's
 * membership did not change.
 */
export function usePortFavourite(key: string): PortFavouriteState {
  const isFavourite = useSyncExternalStore(
    subscribeFavourites,
    () => favouriteLoad().games.has(key),
    () => favouriteLoad().games.has(key),
  );
  return {
    isFavourite,
    toggle: () => {
      toggleFavouritePort(key);
    },
  };
}

/** One project's favourite state, for the detail modal star. */
export function usePortProjectFavourite(key: string): PortFavouriteState {
  const isFavourite = useSyncExternalStore(
    subscribeFavourites,
    () => favouriteLoad().projects.has(key),
    () => favouriteLoad().projects.has(key),
  );
  return {
    isFavourite,
    toggle: () => {
      toggleFavouriteProject(key);
    },
  };
}

/** Live snapshot of both favourite buckets. */
export function useFavouritePortKeys(): FavouriteStore {
  return useSyncExternalStore(subscribeFavourites, favouriteSnapshotState, favouriteSnapshotState);
}

/** True when a group is favourited at game level or via any of its projects. */
export function isGroupFavourite(
  group: Pick<PortGameGroup, "key" | "projects">,
  favourites: FavouriteStore,
): boolean {
  if (favourites.games.has(group.key)) return true;
  return group.projects.some((project) => favourites.projects.has(projectRepoKey(project)));
}

/* -- Hidden games --------------------------------------------------------- */

export function hidePort(key: string): void {
  if (!hidden.has(key)) hidden.toggle(key);
}

export function unhidePort(key: string): void {
  if (hidden.has(key)) hidden.toggle(key);
}

/** Live set of hidden game keys. */
export function useHiddenPorts(): Set<string> {
  return hidden.useSet();
}

/* -- Recently viewed ------------------------------------------------------ */

function readRecentKeys(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

let recentState: string[] | null = null;
let recentVersion = 0;
const recentListeners = new Set<() => void>();

function recentLoad(): string[] {
  if (!recentState) recentState = readRecentKeys();
  return recentState;
}

function recentEmit(): void {
  recentVersion += 1;
  for (const listener of recentListeners) listener();
}

/** Record an opened game key at the front of the recent list. */
export function recordRecentlyViewedPort(key: string): void {
  if (!key) return;
  const next = [key, ...recentLoad().filter((entry) => entry !== key)].slice(0, RECENT_MAX);
  recentState = next;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      /* storage full/blocked */
    }
  }
  recentEmit();
}

/* -- New since last visit -------------------------------------------------- */

/** Keys in this catalog that were not present at the previous visit. */
export function computeNewPortKeys(keys: Iterable<string>): Set<string> {
  return seen.computeNew(keys);
}

/** Remember the current catalog so the next visit starts from a clean slate. */
export function markPortsSeen(keys: Iterable<string>): void {
  seen.mark(keys);
}
