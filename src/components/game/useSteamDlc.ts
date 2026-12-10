import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SteamGameDlcsResult } from "../../types/steam";
import { steamCodeForUi } from "../../i18n/languages";

/**
 * Shared `steam_get_game_dlcs` fetch with a module-level cache keyed by
 * `${appId}:${lang}`. The DLC tab and the overview DLC card both need the
 * same catalog; without this each mounted surface fired its own request
 * (and a keep-mounted tabs change would multiply that). Concurrent callers
 * for the same key share one in-flight promise; a forced refresh bypasses
 * the cache and replaces the entry.
 */
const cache = new Map<string, SteamGameDlcsResult>();
const inFlight = new Map<string, Promise<SteamGameDlcsResult>>();

function cacheKey(appId: number, lang: string): string {
  return `${appId}:${lang}`;
}

export function fetchSteamDlc(
  appId: number,
  lang: string,
  force = false,
): Promise<SteamGameDlcsResult> {
  const key = cacheKey(appId, lang);
  if (!force) {
    const cached = cache.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = inFlight.get(key);
    if (pending) return pending;
  }
  const promise = invoke<SteamGameDlcsResult>("steam_get_game_dlcs", {
    appId,
    lang,
    forceRefresh: force || undefined,
  }).then((result) => {
    cache.set(key, result);
    inFlight.delete(key);
    return result;
  });
  // identity guard: a forced refresh may supersede this promise's slot
  promise.catch(() => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

/** Drop a cached catalog (e.g. after ownership mutations settle). */
export function invalidateSteamDlc(appId: number, lang?: string): void {
  if (lang) {
    cache.delete(cacheKey(appId, lang));
    return;
  }
  for (const key of [...cache.keys()]) {
    if (key.startsWith(`${appId}:`)) cache.delete(key);
  }
}

export interface UseSteamDlcResult {
  data: SteamGameDlcsResult | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  setData: React.Dispatch<React.SetStateAction<SteamGameDlcsResult | null>>;
  refresh: () => Promise<void>;
  load: (force?: boolean) => Promise<void>;
}

export function useSteamDlc(
  appId: number | null | undefined,
  langCode?: string,
): UseSteamDlcResult {
  const lang = steamCodeForUi(langCode);
  const [data, setData] = useState<SteamGameDlcsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const dataRef = useRef(data);
  dataRef.current = data;

  const load = useCallback(
    async (force = false) => {
      if (!appId) {
        setData(null);
        setLoading(false);
        return;
      }
      const request = ++requestRef.current;
      if (force) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const result = await fetchSteamDlc(appId, lang, force);
        if (requestRef.current === request) setData(result);
      } catch (err) {
        if (requestRef.current === request) {
          setError(String(err));
          if (!dataRef.current) setData(null);
        }
      } finally {
        if (requestRef.current === request) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [appId, lang],
  );

  useEffect(() => {
    setData(null);
    void load(false);
  }, [appId, lang, load]);

  const refresh = useCallback(() => load(true), [load]);

  return { data, loading, refreshing, error, setData, refresh, load };
}

export default useSteamDlc;
