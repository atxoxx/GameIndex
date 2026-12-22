import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { DownloadSearchResult, PluginDetailResponse } from "../../../types/plugins";
import type { DisplayMatch } from "../types";
import { detailKeyOf } from "./wizardModel";

export interface UseReleaseDetailOptions {
  match: DisplayMatch | null;
  active: boolean;
  query: string;
  aliases: string[];
  releaseYear: number | null;
  onDetail: (matchId: string, detail: DownloadSearchResult) => void;
}

export interface UseReleaseDetailResult {
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Lazily resolve one selected release's plugin detail (size/version/mirrors).
 * Results are cached per detail identity; failures are retryable without
 * blocking a release that already has an actionable link.
 */
export function useReleaseDetail({
  match,
  active,
  query,
  aliases,
  releaseYear,
  onDetail,
}: UseReleaseDetailOptions): UseReleaseDetailResult {
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [errorByKey, setErrorByKey] = useState<Map<string, string>>(() => new Map());

  const attemptedRef = useRef<Set<string>>(new Set());
  const appliedRef = useRef<Set<string>>(new Set());
  const cacheRef = useRef<Map<string, DownloadSearchResult>>(new Map());
  const inflightRef = useRef<Map<string, Promise<void>>>(new Map());
  const onDetailRef = useRef(onDetail);
  const queryRef = useRef(query);
  const aliasesRef = useRef(aliases);
  const releaseYearRef = useRef(releaseYear);
  const matchRef = useRef(match);
  onDetailRef.current = onDetail;
  queryRef.current = query;
  aliasesRef.current = aliases;
  releaseYearRef.current = releaseYear;
  matchRef.current = match;

  const hasPluginDetail = Boolean(match?.pluginId && match.pluginId !== "gameindex-browser");
  const currentKey = hasPluginDetail && match ? detailKeyOf(match) : null;

  const request = useCallback((target: DisplayMatch, force = false): void => {
    if (!target.pluginId || target.pluginId === "gameindex-browser") return;
    const key = detailKeyOf(target);
    const cached = cacheRef.current.get(key);
    if (!force && cached) {
      if (appliedRef.current.has(key)) return;
      appliedRef.current.add(key);
      onDetailRef.current(target.id, cached);
      return;
    }
    if (!force && (attemptedRef.current.has(key) || inflightRef.current.has(key))) {
      return;
    }
    attemptedRef.current.add(key);
    if (force) appliedRef.current.delete(key);
    setErrorByKey((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
    setLoadingKey(key);

    const task = (async () => {
      try {
        const response = await invoke<PluginDetailResponse>("plugins_resolve_detail", {
          pluginId: target.pluginId,
          resultId: target.pluginResultId ?? null,
          result: target,
          query: queryRef.current,
          aliases: aliasesRef.current.length > 0 ? aliasesRef.current : null,
          releaseYear: releaseYearRef.current,
        });
        if (response.result) {
          cacheRef.current.set(key, response.result);
          appliedRef.current.add(key);
          onDetailRef.current(target.id, response.result);
        } else if (response.error) {
          setErrorByKey((prev) => new Map(prev).set(key, response.error ?? ""));
        }
      } catch (error) {
        setErrorByKey((prev) =>
          new Map(prev).set(key, error instanceof Error ? error.message : String(error)),
        );
      } finally {
        inflightRef.current.delete(key);
        setLoadingKey((prev) => (prev === key ? null : prev));
      }
    })();
    inflightRef.current.set(key, task);
  }, []);

  useEffect(() => {
    if (!active || !currentKey) return;
    const target = matchRef.current;
    if (!target?.pluginId) return;
    request(target);
    // Only kick off a lookup when the selected release identity or step changes;
    // the match object itself is replaced on every detail merge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, currentKey, request]);

  const retry = useCallback((): void => {
    const target = matchRef.current;
    if (!target?.pluginId || target.pluginId === "gameindex-browser") return;
    const key = detailKeyOf(target);
    cacheRef.current.delete(key);
    appliedRef.current.delete(key);
    request(target, true);
  }, [request]);

  return {
    loading: currentKey !== null && loadingKey === currentKey,
    error: currentKey ? errorByKey.get(currentKey) ?? null : null,
    retry,
  };
}
