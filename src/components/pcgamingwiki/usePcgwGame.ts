import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PcgwGameResponse } from "../../types/pcgamingwiki";

export interface PcgwQuery {
  steamAppId?: number | null;
  title?: string | null;
  pageTitle?: string | null;
}

export type PcgwLoadStatus = "idle" | "loading" | "ready" | "error";

/** Session-level cache mirroring the backend's 7-day cache. */
const sessionCache = new Map<string, PcgwGameResponse>();
const inFlight = new Map<string, Promise<PcgwGameResponse>>();

function normalizeKey(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function pcgwQueryKey(query: PcgwQuery): string {
  const page = query.pageTitle?.trim();
  if (page) return `page:${normalizeKey(page)}`;
  if (query.steamAppId && query.steamAppId > 0) return `app:${query.steamAppId}`;
  const title = normalizeKey(query.title ?? "");
  return title ? `title:${title}` : "";
}

function requestPcgw(
  key: string,
  query: PcgwQuery,
  forceRefresh: boolean,
): Promise<PcgwGameResponse> {
  const flightKey = `${key}:${forceRefresh ? "refresh" : "read"}`;
  const existing = inFlight.get(flightKey);
  if (existing) return existing;
  const promise = invoke<PcgwGameResponse>("fetch_pcgamingwiki_game", {
    steamAppId:
      query.steamAppId && query.steamAppId > 0 ? query.steamAppId : null,
    title: query.title?.trim() || null,
    pageTitle: query.pageTitle?.trim() || null,
    forceRefresh,
  })
    .then((response) => {
      sessionCache.set(key, response);
      return response;
    })
    .finally(() => {
      if (inFlight.get(flightKey) === promise) inFlight.delete(flightKey);
    });
  inFlight.set(flightKey, promise);
  return promise;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface PcgwGameState {
  status: PcgwLoadStatus;
  response: PcgwGameResponse | null;
  error: string | null;
  refreshing: boolean;
  refresh: () => void;
}

export function usePcgwGame(query: PcgwQuery): PcgwGameState {
  const { steamAppId, title, pageTitle } = query;
  const key = pcgwQueryKey({ steamAppId, title, pageTitle });
  const [status, setStatus] = useState<PcgwLoadStatus>(() => {
    if (!key) return "ready";
    return sessionCache.has(key) ? "ready" : "loading";
  });
  const [response, setResponse] = useState<PcgwGameResponse | null>(() => {
    if (!key) return null;
    return sessionCache.get(key) ?? null;
  });
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!key) {
      setStatus("ready");
      setResponse(null);
      setError(null);
      setRefreshing(false);
      return;
    }
    const cached = sessionCache.get(key);
    if (cached) {
      setStatus("ready");
      setResponse(cached);
      setError(null);
      setRefreshing(false);
      return;
    }
    setStatus("loading");
    setResponse(null);
    setError(null);
    setRefreshing(false);
    requestPcgw(key, { steamAppId, title, pageTitle }, false)
      .then((next) => {
        if (cancelled) return;
        setResponse(next);
        setStatus("ready");
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(errorMessage(reason));
        setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [key, steamAppId, title, pageTitle]);

  const refresh = useCallback(() => {
    if (!key) return;
    setRefreshing(true);
    setError(null);
    requestPcgw(key, { steamAppId, title, pageTitle }, true)
      .then((next) => {
        setResponse(next);
        setStatus("ready");
        setRefreshing(false);
      })
      .catch((reason: unknown) => {
        setError(errorMessage(reason));
        setRefreshing(false);
        setStatus((current) => (current === "ready" ? "ready" : "error"));
      });
  }, [key, steamAppId, title, pageTitle]);

  return { status, response, error, refreshing, refresh };
}
