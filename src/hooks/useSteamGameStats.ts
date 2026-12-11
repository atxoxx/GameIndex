import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SteamGameStats } from "../types/game";

/**
 * useSteamGameStats
 *
 *  React hook that fetches the combined `get_steam_game_stats` payload
 *  for a single Steam appid. The payload includes developer / publisher /
 *  release date / price (the `details` block) and the aggregate review
 *  breakdown (the `reviews` block). Each block degrades independently —
 *  a Steam hiccup on `appdetails` blanks only its own fields, leaving
 *  the reviews intact.
 *
 *  Shared between the Game page's stat cards:
 *   - `InfoKpiCard`      (the 4th KPI tile showing price)
 *   - `RatingsKpiCard` / `GameQuickStatsBar` (review score)
 *
 *  The Rust backend caches `appdetails` for 24h, so it's safe for both
 *  consumers to call this hook simultaneously — the second call returns
 *  from cache and never re-hits Steam.
 *
 *  Behavior
 *  ────────
 *  - `appId` of `undefined` returns `null` data and does no fetching.
 *  - `refresh()` re-runs the request without blanking the current data,
 *    so the drawer can show a spinner over live numbers instead of a
 *    skeleton. It resolves when the request settles.
 *  - Stale responses are dropped via a request id, which also covers the
 *    case where a manual refresh races an appid change.
 */

export interface UseSteamGameStatsResult {
  data: SteamGameStats | null;
  isLoading: boolean;
  /** Last fetch error message, or `null`. */
  error: string | null;
  /** Re-fetch in the background. Resolves when the request settles. */
  refresh: () => Promise<void>;
}

/* ── Shared per-appid cache ─────────────────────────────────────────
 * The game page mounts this hook three times for the same appid (info
 * KPI, ratings KPI, quick stats bar). Without a shared cache each mount
 * issued its own IPC call and kept its own copy of the payload; with it,
 * every consumer on the page shares one result object and one request.
 *
 * The payload is small (details + review aggregates), but the map is
 * still a hard-bounded LRU so browsing many store pages cannot grow it
 * without limit. The Rust side already caches `appdetails` for 24h, so
 * serving a session hit here matches the old backend-cache behavior.
 */
const STATS_CACHE_MAX = 24;
const statsCache = new Map<number, SteamGameStats>();
const statsInFlight = new Map<number, Promise<SteamGameStats>>();

function readCachedStats(appId: number): SteamGameStats | null {
  const cached = statsCache.get(appId);
  if (!cached) return null;
  statsCache.delete(appId);
  statsCache.set(appId, cached);
  return cached;
}

function writeCachedStats(appId: number, data: SteamGameStats): void {
  statsCache.delete(appId);
  statsCache.set(appId, data);
  while (statsCache.size > STATS_CACHE_MAX) {
    const oldest = statsCache.keys().next().value;
    if (oldest === undefined) break;
    statsCache.delete(oldest);
  }
}

/** Fetch once per appid; concurrent consumers join the same promise. */
function requestStats(appId: number): Promise<SteamGameStats> {
  const existing = statsInFlight.get(appId);
  if (existing) return existing;

  const promise = invoke<SteamGameStats>("get_steam_game_stats", {
    appId,
  }).then((result) => {
    writeCachedStats(appId, result);
    return result;
  });

  statsInFlight.set(appId, promise);
  const cleanup = () => {
    if (statsInFlight.get(appId) === promise) statsInFlight.delete(appId);
  };
  void promise.then(cleanup, cleanup);
  return promise;
}

export function useSteamGameStats(
  appId: number | undefined
): UseSteamGameStatsResult {
  const [data, setData] = useState<SteamGameStats | null>(() =>
    appId ? readCachedStats(appId) : null
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const load = useCallback(
    async (showLoading: boolean, force = false) => {
      if (!appId) {
        setData(null);
        setError(null);
        setIsLoading(false);
        return;
      }

      const requestId = ++requestIdRef.current;

      // Shared cache first — a second surface mounting for the same game
      // reuses the already-fetched payload instead of re-querying.
      if (!force) {
        const cached = readCachedStats(appId);
        if (cached) {
          setData(cached);
          setError(null);
          setIsLoading(false);
          return;
        }
      }

      if (showLoading) setIsLoading(true);
      setError(null);

      try {
        const result = await requestStats(appId);
        if (requestIdRef.current !== requestId) return;
        setData(result);
      } catch (err) {
        if (requestIdRef.current !== requestId) return;
        console.warn(
          `[useSteamGameStats] stats fetch failed for appid ${appId}:`,
          err
        );
        setError(String(err));
      } finally {
        if (requestIdRef.current === requestId) setIsLoading(false);
      }
    },
    [appId]
  );

  useEffect(() => {
    requestIdRef.current += 1;
    if (!appId) {
      setData(null);
      setError(null);
      setIsLoading(false);
      return;
    }
    // A different game must not show the previous game's facts while the
    // request is in flight — unless the new appid is already cached.
    const cached = readCachedStats(appId);
    if (cached) {
      setData(cached);
      setError(null);
      setIsLoading(false);
      return;
    }
    setData(null);
    void load(true);
    return () => {
      // Invalidate any in-flight response from this appid.
      requestIdRef.current += 1;
    };
  }, [appId, load]);

  const refresh = useCallback(async () => {
    await load(false, true);
  }, [load]);

  return useMemo(() => ({ data, isLoading, error, refresh }), [data, isLoading, error, refresh]);
}

/**
 * Format a price-overview cents value into a human-readable string.
 * Renders as "Free" when `isFree`, falls back to a plain `N.NN` number
 * when no currency symbol matches the small map below.
 *
 * Shared between the drawer's context facts and the InfoKpiCard's 4th
 * KPI tile.
 */
export function formatSteamPrice(
  cents: number | null | undefined,
  currency: string | null | undefined,
  isFree: boolean | null | undefined
): string {
  if (isFree) return "Free";
  if (cents == null || cents <= 0) return "—";
  const major = cents / 100;
  const symbols: Record<string, string> = {
    USD: "$",
    EUR: "€",
    GBP: "£",
    JPY: "¥",
    CNY: "¥",
    RUB: "₽",
    BRL: "R$",
    AUD: "A$",
    CAD: "C$",
  };
  const symbol = currency ? symbols[currency] ?? "" : "";
  return `${symbol}${major.toFixed(2)}`;
}
