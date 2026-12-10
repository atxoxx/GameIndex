/**
 * Web-game preferences: favourites, recently played and recent searches.
 *
 * Kept separate from the Ports/VR stores because these entries are portal
 * identities (`source:id`), not library games or port groups. Favourites are
 * stored as snapshot entries so the Favourites view can render cards even
 * when the game is not on the current feed page; the two ordered lists need
 * their own small stores because they persist objects/strings with recency.
 *
 * Hidden games (detail/card "hide" actions) are a plain key set persisted
 * under `gamelib.webgames.hidden.v1`:
 *   const { hiddenKeys, hide, unhide, clearHidden } = useWebGameHidden();
 *   hideWebGame(key) / unhideWebGame(key) / clearHiddenWebGames() — standalone.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";

import type { WebGameSource, WebGameSummary } from "../types/webgames";
import { createLocalKeySet } from "./localKeySet";

/** "itch" is its own browse tab scope (its searches file under "itch", not "all"). */
export type WebGameSearchScope = WebGameSource | "all" | "itch";

export function webGameKey(source: WebGameSource, id: string): string {
  return `${source}:${id}`;
}

/* ── Favourites ─────────────────────────────────────────────────────── */

/**
 * Snapshot-backed favourites. Each entry is `{ key, summary }` where `key` is
 * the `source:id` identity and `summary` is the card snapshot captured when
 * the game was favourited (null for entries migrated from the old string[]
 * shape, which render a bare card and resolve through the detail view).
 * Stored newest-first under the same key the old string set used.
 */
export interface WebGameFavouriteEntry {
  key: string;
  summary: WebGameSummary | null;
}

const FAVOURITES_KEY = "gamelib.webgames.favourites.v1";
const FAVOURITES_MAX = 2000;

let favouriteEntries: WebGameFavouriteEntry[] | null = null;
let favouriteVersion = 0;
let favouriteSnapshot: { version: number; list: WebGameFavouriteEntry[] } | null = null;
const favouriteListeners = new Set<Listener>();

function parseFavouriteEntry(value: unknown): WebGameFavouriteEntry | null {
  if (typeof value === "string") {
    return value ? { key: value, summary: null } : null;
  }
  if (!value || typeof value !== "object") return null;
  const entry = value as Partial<WebGameFavouriteEntry>;
  if (typeof entry.key !== "string" || !entry.key) return null;
  return {
    key: entry.key,
    summary: isValidSummary(entry.summary) ? entry.summary : null,
  };
}

function loadFavourites(): WebGameFavouriteEntry[] {
  if (favouriteEntries) return favouriteEntries;
  const stored = readJson<unknown>(FAVOURITES_KEY, []);
  const seen = new Set<string>();
  const list: WebGameFavouriteEntry[] = [];
  if (Array.isArray(stored)) {
    for (const raw of stored) {
      const entry = parseFavouriteEntry(raw);
      if (!entry || seen.has(entry.key)) continue;
      seen.add(entry.key);
      list.push(entry);
    }
  }
  favouriteEntries = list.slice(0, FAVOURITES_MAX);
  return favouriteEntries;
}

function emitFavourites(): void {
  favouriteVersion += 1;
  for (const listener of favouriteListeners) listener();
}

function subscribeFavourites(listener: Listener): () => void {
  favouriteListeners.add(listener);
  return () => {
    favouriteListeners.delete(listener);
  };
}

function favouritesSnapshot(): WebGameFavouriteEntry[] {
  if (!favouriteSnapshot || favouriteSnapshot.version !== favouriteVersion) {
    favouriteSnapshot = { version: favouriteVersion, list: [...loadFavourites()] };
  }
  return favouriteSnapshot.list;
}

function saveFavourites(): void {
  writeJson(FAVOURITES_KEY, favouriteEntries ?? []);
  emitFavourites();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== FAVOURITES_KEY) return;
    favouriteEntries = null;
    favouriteSnapshot = null;
    emitFavourites();
  });
}

/** Toggle a favourite from its card snapshot; returns the new favourite state. */
export function toggleWebGameFavourite(summary: WebGameSummary): boolean {
  const key = webGameKey(summary.source, summary.id);
  const list = loadFavourites();
  if (list.some((entry) => entry.key === key)) {
    favouriteEntries = list.filter((entry) => entry.key !== key);
    saveFavourites();
    return false;
  }
  favouriteEntries = [{ key, summary }, ...list].slice(0, FAVOURITES_MAX);
  saveFavourites();
  return true;
}

/** Add a bare favourite (no snapshot) — for migrated/legacy toggle callers. */
function addBareWebGameFavourite(key: string): void {
  const list = loadFavourites();
  if (list.some((entry) => entry.key === key)) return;
  favouriteEntries = [{ key, summary: null }, ...list].slice(0, FAVOURITES_MAX);
  saveFavourites();
}

export function removeWebGameFavourite(key: string): void {
  const list = loadFavourites();
  if (!list.some((entry) => entry.key === key)) return;
  favouriteEntries = list.filter((entry) => entry.key !== key);
  saveFavourites();
}

/** Membership test by `source:id` key. */
export function isWebGameFavourite(key: string): boolean {
  return loadFavourites().some((entry) => entry.key === key);
}

export interface WebGameFavourites {
  entries: WebGameFavouriteEntry[];
  keys: Set<string>;
  toggle: (summary: WebGameSummary) => boolean;
  isFavourite: (key: string) => boolean;
}

/** Live favourites: snapshot entries, their key set, and toggle/membership helpers. */
export function useWebGameFavourites(): WebGameFavourites {
  const entries = useSyncExternalStore(
    subscribeFavourites,
    favouritesSnapshot,
    favouritesSnapshot,
  );
  const keys = useMemo(() => new Set(entries.map((entry) => entry.key)), [entries]);
  const isFavourite = useCallback(
    (key: string) => entries.some((entry) => entry.key === key),
    [entries],
  );
  return { entries, keys, toggle: toggleWebGameFavourite, isFavourite };
}

/* Backward-compatible exports (card/detail/page callers predating snapshots). */

export function isFavouriteWebGame(source: WebGameSource, id: string): boolean {
  return isWebGameFavourite(webGameKey(source, id));
}

/**
 * Single-game favourite state. `toggle` accepts the card summary so the
 * snapshot is stored; called with no argument it toggles a bare entry.
 */
export function useWebGameFavourite(
  source: WebGameSource,
  id: string,
): { isFavourite: boolean; toggle: (summary?: WebGameSummary) => void } {
  useSyncExternalStore(subscribeFavourites, favouritesSnapshot, favouritesSnapshot);
  const key = webGameKey(source, id);
  const toggle = useCallback(
    (summary?: WebGameSummary) => {
      // Legacy callers pass their click handler straight in (`onClick={toggle}`);
      // only a real summary snapshot toggles with data, anything else is bare.
      if (summary && isValidSummary(summary)) toggleWebGameFavourite(summary);
      else if (isWebGameFavourite(key)) removeWebGameFavourite(key);
      else addBareWebGameFavourite(key);
    },
    [key],
  );
  return { isFavourite: isWebGameFavourite(key), toggle };
}

/** Live set of favourite `source:id` keys, for a filter. */
export function useFavouriteWebGames(): Set<string> {
  return useWebGameFavourites().keys;
}

/* ── Hidden games ───────────────────────────────────────────────────── */

const hiddenGames = createLocalKeySet("gamelib.webgames.hidden.v1", 2000);

/** Hide one game by its `source:id` key (cards and the detail view). */
export function hideWebGame(key: string): void {
  hiddenGames.add(key);
}

/** Undo a hide for one game by its `source:id` key. */
export function unhideWebGame(key: string): void {
  hiddenGames.remove(key);
}

/** Forget every hidden game. */
export function clearHiddenWebGames(): void {
  hiddenGames.clear();
}

export function isWebGameHidden(key: string): boolean {
  return hiddenGames.has(key);
}

export interface WebGameHidden {
  hiddenKeys: Set<string>;
  hide: (key: string) => void;
  unhide: (key: string) => void;
  clearHidden: () => void;
}

/** Live hidden set (`gamelib.webgames.hidden.v1`) with hide/unhide/clear helpers. */
export function useWebGameHidden(): WebGameHidden {
  const hiddenKeys = hiddenGames.useSet();
  return {
    hiddenKeys,
    hide: hideWebGame,
    unhide: unhideWebGame,
    clearHidden: clearHiddenWebGames,
  };
}

/* ── Recently played ────────────────────────────────────────────────── */

const RECENT_KEY = "gamelib.webgames.recent.v1";
const RECENT_MAX = 40;

export interface RecentWebGame {
  game: WebGameSummary;
  playedAt: number;
}

type Listener = () => void;

function readJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage disabled: the in-memory store still works for this window */
  }
}

function isValidSummary(value: unknown): value is WebGameSummary {
  if (!value || typeof value !== "object") return false;
  const game = value as Partial<WebGameSummary>;
  return (
    typeof game.source === "string" &&
    typeof game.id === "string" &&
    typeof game.title === "string"
  );
}

let recent: RecentWebGame[] | null = null;
let recentVersion = 0;
let recentSnapshot: { version: number; list: RecentWebGame[] } | null = null;
const recentListeners = new Set<Listener>();

function loadRecent(): RecentWebGame[] {
  if (recent) return recent;
  const stored = readJson<unknown>(RECENT_KEY, []);
  const list = Array.isArray(stored)
    ? stored.filter(
        (entry): entry is RecentWebGame =>
          !!entry &&
          typeof entry === "object" &&
          isValidSummary((entry as RecentWebGame).game) &&
          typeof (entry as RecentWebGame).playedAt === "number",
      )
    : [];
  recent = list.slice(0, RECENT_MAX);
  return recent;
}

function emitRecent(): void {
  recentVersion += 1;
  for (const listener of recentListeners) listener();
}

function subscribeRecent(listener: Listener): () => void {
  recentListeners.add(listener);
  return () => {
    recentListeners.delete(listener);
  };
}

function recentListSnapshot(): RecentWebGame[] {
  if (!recentSnapshot || recentSnapshot.version !== recentVersion) {
    recentSnapshot = { version: recentVersion, list: [...loadRecent()] };
  }
  return recentSnapshot.list;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== RECENT_KEY) return;
    recent = null;
    recentSnapshot = null;
    emitRecent();
  });
}

/** Record a game when the player starts it. Moves an existing entry to the top. */
export function rememberWebGamePlayed(game: WebGameSummary): void {
  const key = webGameKey(game.source, game.id);
  const next = loadRecent().filter(
    (entry) => webGameKey(entry.game.source, entry.game.id) !== key,
  );
  next.unshift({ game, playedAt: Date.now() });
  recent = next.slice(0, RECENT_MAX);
  writeJson(RECENT_KEY, recent);
  emitRecent();
}

export function useRecentWebGames(): RecentWebGame[] {
  return useSyncExternalStore(subscribeRecent, recentListSnapshot, recentListSnapshot);
}

/** Drop one recents entry by its `source:id` key (the rail's per-item remove). */
export function removeWebGameRecent(key: string): void {
  const list = loadRecent();
  if (!list.some((entry) => webGameKey(entry.game.source, entry.game.id) === key)) return;
  recent = list.filter(
    (entry) => webGameKey(entry.game.source, entry.game.id) !== key,
  );
  writeJson(RECENT_KEY, recent);
  emitRecent();
}

/** Empty the recents rail. */
export function clearRecentWebGames(): void {
  if (loadRecent().length === 0) return;
  recent = [];
  writeJson(RECENT_KEY, recent);
  emitRecent();
}

/** Most recent game, optionally restricted to one portal. */
export function getMostRecentWebGame(source?: WebGameSource): WebGameSummary | null {
  const list = loadRecent();
  const entry = source ? list.find((item) => item.game.source === source) : list[0];
  return entry?.game ?? null;
}

/* ── Recent searches ────────────────────────────────────────────────── */

const SEARCH_KEY = "gamelib.webgames.searches.v1";
const SEARCH_MAX = 8;

type SearchDoc = Record<string, string[]>;
let searches: SearchDoc | null = null;
let searchVersion = 0;
let searchSnapshot: { version: number; doc: SearchDoc } | null = null;
const searchListeners = new Set<Listener>();

function loadSearches(): SearchDoc {
  if (searches) return searches;
  const stored = readJson<unknown>(SEARCH_KEY, {});
  const doc: SearchDoc = {};
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const [scope, list] of Object.entries(stored as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      doc[scope] = list.filter((entry): entry is string => typeof entry === "string").slice(0, SEARCH_MAX);
    }
  }
  searches = doc;
  return searches;
}

function emitSearches(): void {
  searchVersion += 1;
  for (const listener of searchListeners) listener();
}

function subscribeSearches(listener: Listener): () => void {
  searchListeners.add(listener);
  return () => {
    searchListeners.delete(listener);
  };
}

function searchDocSnapshot(): SearchDoc {
  if (!searchSnapshot || searchSnapshot.version !== searchVersion) {
    searchSnapshot = { version: searchVersion, doc: { ...loadSearches() } };
  }
  return searchSnapshot.doc;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== SEARCH_KEY) return;
    searches = null;
    searchSnapshot = null;
    emitSearches();
  });
}

/** Remember a submitted search for one portal (or the merged view). */
export function rememberWebGameSearch(scope: WebGameSearchScope, query: string): void {
  const value = query.trim();
  if (value.length < 2) return;
  const doc = loadSearches();
  const lower = value.toLowerCase();
  const list = (doc[scope] ?? []).filter((entry) => entry.toLowerCase() !== lower);
  list.unshift(value);
  doc[scope] = list.slice(0, SEARCH_MAX);
  searches = doc;
  writeJson(SEARCH_KEY, doc);
  emitSearches();
}

export function useRecentWebGameSearches(scope: WebGameSearchScope): string[] {
  const doc = useSyncExternalStore(subscribeSearches, searchDocSnapshot, searchDocSnapshot);
  return doc[scope] ?? [];
}

export function clearWebGameSearches(scope?: WebGameSearchScope): void {
  const doc = loadSearches();
  if (scope) delete doc[scope];
  else for (const key of Object.keys(doc)) delete doc[key];
  searches = doc;
  writeJson(SEARCH_KEY, doc);
  emitSearches();
}

/** Test hook: forget the in-memory recents/searches (storage is left alone). */
export function resetWebGamePrefsForTests(): void {
  favouriteEntries = null;
  favouriteVersion += 1;
  favouriteSnapshot = null;
  recent = null;
  recentVersion += 1;
  recentSnapshot = null;
  searches = null;
  searchVersion += 1;
  searchSnapshot = null;
}
