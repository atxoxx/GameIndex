/**
 * Web-game preferences: favourites, recently played and recent searches.
 *
 * Kept separate from the Ports/VR stores because these entries are portal
 * identities (`source:id`), not library games or port groups. The favourites
 * set reuses the generic local key-set; the two ordered lists need their own
 * small stores because they persist objects/strings with recency.
 */
import { useSyncExternalStore } from "react";

import type { WebGameSource, WebGameSummary } from "../types/webgames";
import { createLocalKeySet } from "./localKeySet";

export type WebGameSearchScope = WebGameSource | "all";

export function webGameKey(source: WebGameSource, id: string): string {
  return `${source}:${id}`;
}

/* ── Favourites ─────────────────────────────────────────────────────── */

const favourites = createLocalKeySet("gamelib.webgames.favourites.v1", 500);

export function isFavouriteWebGame(source: WebGameSource, id: string): boolean {
  return favourites.has(webGameKey(source, id));
}

export function useWebGameFavourite(
  source: WebGameSource,
  id: string,
): { isFavourite: boolean; toggle: () => void } {
  const membership = favourites.useMembership(webGameKey(source, id));
  return { isFavourite: membership.isMember, toggle: membership.toggle };
}

/** Live set of favourite `source:id` keys, for a filter. */
export function useFavouriteWebGames(): Set<string> {
  return favourites.useSet();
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
  recent = null;
  recentVersion += 1;
  recentSnapshot = null;
  searches = null;
  searchVersion += 1;
  searchSnapshot = null;
}
