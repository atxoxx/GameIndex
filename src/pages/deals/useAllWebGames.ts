/**
 * Merged "All portals" feed for the Web games group.
 *
 * Four adapters are queried concurrently with the one field they share (the
 * search query) and each portal's own defaults; their rows are then folded
 * into one list. Everything after the merge - ordering and the portal filter -
 * is local, because no single portal can order another portal's games.
 *
 * Itch.io is intentionally not part of the merge: it has its own account-aware
 * feed and its own panel.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { usePersistedJson } from "../../hooks/usePersistedJson";
import {
  WEB_GAME_SOURCES,
  type WebGameSource,
  type WebGameSummary,
  type WebGamesFeed,
} from "../../types/webgames";
import {
  WEBGAMES_ALL_FILTER_KEY,
  defaultAllWebGamesFilters,
  type WebGamesFiltersState,
} from "./webgamesConstants";
import { webGameErrorInfo, type WebGameErrorInfo } from "./webGameErrors";
import { setWebGamePortalStatus } from "./webGameStatus";

const QUERY_DEBOUNCE_MS = 300;

const PORTAL_PRIORITY = new Map<WebGameSource, number>(
  WEB_GAME_SOURCES.map((source, index) => [source, index]),
);

interface PortalResult {
  games: WebGameSummary[];
  total: number | null;
  loading: boolean;
  error: string | null;
  errorInfo: WebGameErrorInfo | null;
  stale: boolean;
  fetchedAt: number | null;
}

type ResultMap = Record<WebGameSource, PortalResult>;

function emptyPortal(): PortalResult {
  return {
    games: [],
    total: null,
    loading: false,
    error: null,
    errorInfo: null,
    stale: false,
    fetchedAt: null,
  };
}

function emptyResults(): ResultMap {
  return WEB_GAME_SOURCES.reduce((map, source) => {
    map[source] = emptyPortal();
    return map;
  }, {} as ResultMap);
}

/* ── Merge helpers (exported for tests) ─────────────────────────────── */

/** Case/diacritic/punctuation-insensitive form used for matching only. */
export function normalizeWebGameTitle(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Titles are only merged when the author matches too; two studios can ship
 *  games with the same name. */
export function webGameMergeKey(game: WebGameSummary): string {
  return `${normalizeWebGameTitle(game.title)}|${normalizeWebGameTitle(game.author ?? "")}`;
}

/** How complete a portal's row is; the richest row becomes the primary one. */
function dataScore(game: WebGameSummary): number {
  return (
    (game.coverUrl ? 1 : 0) +
    (game.rating !== null ? 1 : 0) +
    (game.plays !== null ? 1 : 0) +
    (game.blurb ? 1 : 0)
  );
}

function richerOf(a: WebGameSummary, b: WebGameSummary): WebGameSummary {
  const scoreA = dataScore(a);
  const scoreB = dataScore(b);
  if (scoreA !== scoreB) return scoreA > scoreB ? a : b;
  const priorityA = PORTAL_PRIORITY.get(a.source) ?? Number.MAX_SAFE_INTEGER;
  const priorityB = PORTAL_PRIORITY.get(b.source) ?? Number.MAX_SAFE_INTEGER;
  return priorityA <= priorityB ? a : b;
}

function mergeGenres(a: string[], b: string[]): string[] {
  const merged = [...a];
  const seen = new Set(a.map((genre) => genre.trim().toLowerCase()));
  for (const genre of b) {
    const key = genre.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(genre);
  }
  return merged;
}

/** Dedupe portal rows by normalised title + author and fill `alsoOn`. */
export function mergeWebGames(games: WebGameSummary[]): WebGameSummary[] {
  const merged = new Map<string, WebGameSummary>();

  for (const game of games) {
    const key = webGameMergeKey(game);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...game, alsoOn: [...(game.alsoOn ?? [])] });
      continue;
    }

    const primary = richerOf(existing, game);
    const secondary = primary === existing ? game : existing;
    const sources = new Set<WebGameSource>([
      primary.source,
      ...(primary.alsoOn ?? []),
      secondary.source,
      ...(secondary.alsoOn ?? []),
    ]);
    sources.delete(primary.source);

    merged.set(key, {
      ...primary,
      // Keep the richest row's identity, but borrow anything it is missing.
      author: primary.author ?? secondary.author,
      coverUrl: primary.coverUrl ?? secondary.coverUrl,
      blurb: primary.blurb ?? secondary.blurb,
      rating: primary.rating ?? secondary.rating,
      ratingCount: primary.ratingCount ?? secondary.ratingCount,
      plays: primary.plays ?? secondary.plays,
      releasedAt: primary.releasedAt ?? secondary.releasedAt,
      genres: mergeGenres(primary.genres, secondary.genres),
      alsoOn: WEB_GAME_SOURCES.filter((source) => sources.has(source)),
    });
  }

  return [...merged.values()];
}

function releasedTime(game: WebGameSummary): number {
  if (!game.releasedAt) return Number.NEGATIVE_INFINITY;
  const time = new Date(game.releasedAt).getTime();
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

/** Client-side ordering for the merged list. */
export function sortMergedWebGames(
  games: WebGameSummary[],
  sort: string,
  locale?: string,
): WebGameSummary[] {
  const list = [...games];
  switch (sort) {
    case "mostPlayed":
      return list.sort(
        (a, b) => (b.plays ?? -1) - (a.plays ?? -1) || a.title.localeCompare(b.title, locale),
      );
    case "newest":
      return list.sort(
        (a, b) => releasedTime(b) - releasedTime(a) || a.title.localeCompare(b.title, locale),
      );
    case "az":
      return list.sort((a, b) => a.title.localeCompare(b.title, locale));
    case "topRated":
    default:
      return list.sort(
        (a, b) =>
          (b.rating ?? -1) - (a.rating ?? -1) ||
          (b.ratingCount ?? 0) - (a.ratingCount ?? 0) ||
          (b.plays ?? -1) - (a.plays ?? -1) ||
          a.title.localeCompare(b.title, locale),
      );
  }
}

/** Portal filter: a game matches when any portal listing it is selected. */
export function filterMergedByPortal(
  games: WebGameSummary[],
  portal: string,
): WebGameSummary[] {
  if (!portal || portal === "all") return games;
  return games.filter(
    (game) =>
      game.source === portal || (game.alsoOn ?? []).some((source) => source === portal),
  );
}

/* ── Hook ───────────────────────────────────────────────────────────── */

export function useAllWebGames(enabled: boolean, fallbackError: string) {
  const [filters, setFilters] = usePersistedJson<WebGamesFiltersState>(
    WEBGAMES_ALL_FILTER_KEY,
    defaultAllWebGamesFilters(),
  );

  const [query, setQuery] = useState(filters.query);
  useEffect(() => {
    const id = window.setTimeout(() => setQuery(filters.query), QUERY_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [filters.query]);

  const [results, setResults] = useState<ResultMap>(emptyResults);
  const [hasStarted, setHasStarted] = useState(false);

  const queryRef = useRef(query);
  queryRef.current = query;
  const previousEnabledRef = useRef(false);
  const fetchedQueryRef = useRef<string | null>(null);

  // Opening the merged view should honour what is in the filter document right
  // now (a "Search all portals" jump or a URL restore), not the debounced value
  // left over from the last visit.
  if (enabled && !previousEnabledRef.current) {
    queryRef.current = filters.query;
  }
  previousEnabledRef.current = enabled;

  const fallbackRef = useRef(fallbackError);
  fallbackRef.current = fallbackError;
  const requestsRef = useRef<Record<WebGameSource, number>>(
    WEB_GAME_SOURCES.reduce(
      (map, source) => {
        map[source] = 0;
        return map;
      },
      {} as Record<WebGameSource, number>,
    ),
  );

  const fetchPortal = useCallback(async (source: WebGameSource, refresh = false) => {
    const request = ++requestsRef.current[source];
    setResults((prev) => ({
      ...prev,
      [source]: { ...prev[source], loading: true, error: null, errorInfo: null },
    }));
    setWebGamePortalStatus(source, { loading: true, error: null });

    try {
      // Only the query travels; each adapter fills in its own defaults.
      const feed = await invoke<WebGamesFeed>("fetch_webgames", {
        source,
        query: {
          query: queryRef.current.trim(),
          page: 1,
          ...(refresh ? { refresh: true } : {}),
        },
      });
      if (request !== requestsRef.current[source]) return;
      const fetchedAt = feed.fetchedAt ?? Date.now();
      const stale = feed.stale === true;
      setResults((prev) => ({
        ...prev,
        [source]: {
          games: feed.games,
          total: feed.total,
          loading: false,
          error: null,
          errorInfo: null,
          stale,
          fetchedAt,
        },
      }));
      setWebGamePortalStatus(source, {
        loading: false,
        error: null,
        count: feed.games.length,
        total: feed.total,
        fetchedAt,
        stale,
      });
    } catch (err) {
      if (request !== requestsRef.current[source]) return;
      const info = webGameErrorInfo(err, fallbackRef.current);
      setResults((prev) => ({
        ...prev,
        [source]: {
          ...prev[source],
          loading: false,
          error: info.message,
          errorInfo: info,
          stale: prev[source].games.length > 0 ? true : prev[source].stale,
        },
      }));
      setWebGamePortalStatus(source, { loading: false, error: info.message });
    }
  }, []);

  const fetchAll = useCallback(() => {
    for (const source of WEB_GAME_SOURCES) void fetchPortal(source);
  }, [fetchPortal]);

  useEffect(() => {
    if (!enabled) return;
    setHasStarted(true);
    const requested = queryRef.current.trim();
    // The debounced state catching up with the value we just fetched (after an
    // enable, a URL restore or a "search all" jump) must not fetch twice.
    if (fetchedQueryRef.current === requested) return;
    fetchedQueryRef.current = requested;
    fetchAll();
  }, [enabled, query, fetchAll]);

  const reload = useCallback(
    (source?: WebGameSource) => {
      setHasStarted(true);
      if (source) void fetchPortal(source, true);
      else for (const item of WEB_GAME_SOURCES) void fetchPortal(item, true);
    },
    [fetchPortal],
  );

  const merged = useMemo(
    () => mergeWebGames(WEB_GAME_SOURCES.flatMap((source) => results[source].games)),
    [results],
  );

  const portalFiltered = useMemo(
    () => filterMergedByPortal(merged, filters.category),
    [merged, filters.category],
  );

  const games = useMemo(
    () => sortMergedWebGames(portalFiltered, filters.sort),
    [portalFiltered, filters.sort],
  );

  const firstError = useMemo(() => {
    if (merged.length > 0) return null;
    for (const source of WEB_GAME_SOURCES) {
      if (results[source].error) return results[source];
    }
    return null;
  }, [merged.length, results]);

  const anyLoading = WEB_GAME_SOURCES.some((source) => results[source].loading);
  const loading = enabled && merged.length === 0 && (anyLoading || !hasStarted);

  const fetchedAt = useMemo(() => {
    let latest: number | null = null;
    for (const source of WEB_GAME_SOURCES) {
      const value = results[source].fetchedAt;
      if (value !== null && (latest === null || value > latest)) latest = value;
    }
    return latest;
  }, [results]);

  const stale = WEB_GAME_SOURCES.some(
    (source) => results[source].stale && results[source].games.length > 0,
  );

  return {
    filters,
    setFilters,
    games,
    /** Rows left after the portal filter, before the controller's favourites cut. */
    total: portalFiltered.length,
    mergedTotal: merged.length,
    loading,
    error: firstError?.error ?? null,
    errorInfo: firstError?.errorInfo ?? null,
    stale,
    fetchedAt,
    reload,
    refreshAll: fetchAll,
    results,
  };
}

export type AllWebGamesController = ReturnType<typeof useAllWebGames>;
