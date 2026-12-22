import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { searchDownloadsStream, type SearchHints } from "../../../context/SourceContext";
import type {
  DownloadSearchResult,
  SearchProgressEvent,
  SearchSourceDescriptor,
  SearchSourceStatus,
} from "../../../types/plugins";
import type { DisplayMatch } from "../types";
import { mergeDuplicateResults, stableMatchId } from "../helpers";
import { detailKeyOf, mergeDetailResult } from "./wizardModel";

export interface WizardSearchProgress {
  completed: number;
  total: number;
  activeSource: string;
  isDone: boolean;
}

export interface UseWizardSearchOptions {
  gameName: string;
  steamAppId?: number;
  hints: SearchHints;
  timeoutMessage: string;
}

export interface UseWizardSearchResult {
  matches: DisplayMatch[];
  sources: SearchSourceDescriptor[];
  statuses: Record<string, SearchSourceStatus>;
  progress: WizardSearchProgress | null;
  searching: boolean;
  notice: string | null;
  searchError: string | null;
  backendQuery: string;
  setBackendQuery: (value: string) => void;
  runSearch: (customQuery?: string) => void;
  retrySource: (sourceId: string) => void;
  cancelSearch: () => void;
  applyDetail: (matchId: string, detail: DownloadSearchResult) => void;
}

function isDiagnosticRow(row: DownloadSearchResult): boolean {
  return Boolean(
    row.error ||
      row.notice ||
      row.id?.startsWith("error:") ||
      row.id?.startsWith("notice:"),
  );
}

function rowBelongsToSource(
  row: DownloadSearchResult,
  sourceId: string,
  sourceName: string,
): boolean {
  if (sourceId === "sources" || sourceId === "__sources") {
    return row.provider !== "plugin";
  }
  return (
    row.pluginId === sourceId ||
    row.sourceId === sourceId ||
    (Boolean(sourceName) && row.sourceName === sourceName)
  );
}

function fallbackStatus(
  descriptor: SearchSourceDescriptor,
  searching: boolean,
): SearchSourceStatus {
  return {
    ...descriptor,
    status: searching ? "searching" : "empty",
  };
}

export function useWizardSearch({
  gameName,
  steamAppId,
  hints,
  timeoutMessage,
}: UseWizardSearchOptions): UseWizardSearchResult {
  const [matches, setMatches] = useState<DisplayMatch[]>([]);
  const [sources, setSources] = useState<SearchSourceDescriptor[]>([]);
  const [statuses, setStatuses] = useState<Record<string, SearchSourceStatus>>({});
  const [progress, setProgress] = useState<WizardSearchProgress | null>(null);
  const [searching, setSearching] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [backendQuery, setBackendQueryState] = useState(gameName);

  const gameNameRef = useRef(gameName);
  const appIdRef = useRef(steamAppId);
  const hintsRef = useRef(hints);
  const timeoutMessageRef = useRef(timeoutMessage);
  const backendQueryRef = useRef(gameName);
  const sourcesRef = useRef<SearchSourceDescriptor[]>([]);
  gameNameRef.current = gameName;
  appIdRef.current = steamAppId;
  hintsRef.current = hints;
  timeoutMessageRef.current = timeoutMessage;
  sourcesRef.current = sources;

  const accumulatedRawRef = useRef<DownloadSearchResult[]>([]);
  const publishTimerRef = useRef<number | null>(null);
  const lastPublishAtRef = useRef(0);
  const searchGenerationRef = useRef(0);
  const searchIdRef = useRef<string | null>(null);
  const searchTimeoutRef = useRef<number | null>(null);
  const detailOverridesRef = useRef<Map<string, DownloadSearchResult>>(new Map());

  const clearPublishTimer = useCallback(() => {
    if (publishTimerRef.current !== null) {
      window.clearTimeout(publishTimerRef.current);
      publishTimerRef.current = null;
    }
  }, []);

  const publish = useCallback((rawRows: DownloadSearchResult[], force = false): void => {
    if (!force) {
      const now = Date.now();
      if (now - lastPublishAtRef.current < 200) {
        if (publishTimerRef.current === null) {
          publishTimerRef.current = window.setTimeout(() => {
            publishTimerRef.current = null;
            publish(accumulatedRawRef.current, true);
          }, 200);
        }
        return;
      }
    }
    clearPublishTimer();
    lastPublishAtRef.current = Date.now();

    const noticeRow = rawRows.find((row) => row.notice || row.id?.startsWith("notice:"));
    if (noticeRow) setNotice(noticeRow.notice ?? noticeRow.description ?? "");
    const visible = rawRows.filter((row) => !isDiagnosticRow(row));
    const merged = mergeDuplicateResults(visible).map((row) => {
      const base: DisplayMatch = { ...row, id: stableMatchId(row) };
      const override = detailOverridesRef.current.get(detailKeyOf(base));
      if (!override) return base;
      return mergeDetailResult(base, { ...override, id: base.id } as DisplayMatch);
    });
    startTransition(() => setMatches(merged));
  }, [clearPublishTimer]);

  const setStatus = useCallback((status: SearchSourceStatus): void => {
    setStatuses((prev) => ({ ...prev, [status.sourceId]: status }));
  }, []);

  const settleSearchingStatuses = useCallback((): void => {
    setStatuses((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        if (next[key].status === "searching") {
          next[key] = { ...next[key], status: "empty" };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const cancelCurrent = useCallback(
    (clearProgress: boolean): void => {
      searchGenerationRef.current += 1;
      const id = searchIdRef.current;
      searchIdRef.current = null;
      if (id) {
        void invoke("search_downloads_stream", {
          searchId: id,
          cancel: true,
          query: backendQueryRef.current || gameNameRef.current,
        }).catch(() => {});
      }
      if (searchTimeoutRef.current !== null) {
        window.clearTimeout(searchTimeoutRef.current);
        searchTimeoutRef.current = null;
      }
      clearPublishTimer();
      if (clearProgress) {
        setProgress(null);
        settleSearchingStatuses();
      }
      setSearching(false);
    },
    [clearPublishTimer, settleSearchingStatuses],
  );

  const startSearch = useCallback(
    async (customQuery?: string, sourceIds?: string[]): Promise<void> => {
      const query = (customQuery ?? backendQueryRef.current).trim() || gameNameRef.current;
      const targeted = Boolean(sourceIds && sourceIds.length > 0);
      const generation = ++searchGenerationRef.current;
      const isStale = () => generation !== searchGenerationRef.current;
      lastPublishAtRef.current = 0;
      clearPublishTimer();

      const previousId = searchIdRef.current;
      if (previousId) {
        void invoke("search_downloads_stream", {
          searchId: previousId,
          cancel: true,
          query,
        }).catch(() => {});
      }
      const searchId = `wizard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      searchIdRef.current = searchId;

      setSearchError(null);
      setSearching(true);

      if (targeted) {
        const targetId = sourceIds![0];
        const descriptor = sourcesRef.current.find((source) => source.sourceId === targetId);
        const targetName = descriptor?.sourceName ?? targetId;
        accumulatedRawRef.current = accumulatedRawRef.current.filter(
          (row) => !rowBelongsToSource(row, targetId, targetName),
        );
        publish(accumulatedRawRef.current, true);
        setStatus({
          sourceId: targetId,
          sourceName: targetName,
          provider: descriptor?.provider ?? (targetId === "sources" ? "source" : "plugin"),
          platformCategory: descriptor?.platformCategory,
          status: "searching",
        });
        setProgress((prev) => ({
          completed: Math.max(0, (prev?.total ?? 1) - 1),
          total: prev?.total ?? 1,
          activeSource: targetName,
          isDone: false,
        }));
      } else {
        accumulatedRawRef.current = [];
        setMatches([]);
        setNotice(null);
        setStatuses({});
        setSources([]);
        setProgress(null);
      }

      if (searchTimeoutRef.current !== null) {
        window.clearTimeout(searchTimeoutRef.current);
        searchTimeoutRef.current = null;
      }
      const timeout = window.setTimeout(() => {
        if (isStale()) return;
        searchTimeoutRef.current = null;
        void invoke("search_downloads_stream", {
          searchId,
          cancel: true,
          query,
        }).catch(() => {});
        setSearchError(timeoutMessageRef.current);
        settleSearchingStatuses();
        setSearching(false);
        setProgress((prev) => (prev ? { ...prev, isDone: true } : prev));
      }, 90_000);
      searchTimeoutRef.current = timeout;

      const onProgress = (event: SearchProgressEvent): void => {
        if (isStale()) return;
        if (event.sources && event.sources.length > 0) {
          if (targeted) {
            setSources((prev) => {
              const byId = new Map(prev.map((source) => [source.sourceId, source]));
              for (const descriptor of event.sources ?? []) {
                byId.set(descriptor.sourceId, descriptor);
              }
              return Array.from(byId.values());
            });
          } else {
            setSources(event.sources);
          }
          setStatuses((prev) => {
            const next = { ...prev };
            for (const descriptor of event.sources ?? []) {
              if (!next[descriptor.sourceId]) {
                next[descriptor.sourceId] = fallbackStatus(descriptor, true);
              }
            }
            return next;
          });
        }
        if (event.sourceStatuses && event.sourceStatuses.length > 0) {
          setStatuses((prev) => {
            const next = { ...prev };
            for (const status of event.sourceStatuses ?? []) {
              next[status.sourceId] = status;
            }
            return next;
          });
        }
        setProgress({
          completed: event.completedSources,
          total: event.totalSources,
          activeSource:
            event.sourceStatuses?.find((status) => status.status === "searching")
              ?.sourceName ?? event.sourceName,
          isDone: event.isDone,
        });
        if (event.newResults && event.newResults.length > 0) {
          accumulatedRawRef.current.push(...event.newResults);
          publish(accumulatedRawRef.current);
        }
        if (event.isDone) {
          setSearching(false);
        }
      };

      try {
        const result = await searchDownloadsStream(
          query,
          appIdRef.current,
          onProgress,
          hintsRef.current,
          searchId,
          targeted ? { sourceIds } : undefined,
        ).catch((error: unknown) => {
          console.error("[DownloadWizard] search failed:", error);
          if (!isStale()) setSearchError(String(error));
          return [] as DownloadSearchResult[];
        });
        if (isStale()) return;

        if (targeted) {
          const targetId = sourceIds![0];
          const descriptor = sourcesRef.current.find((source) => source.sourceId === targetId);
          const targetName = descriptor?.sourceName ?? targetId;
          const rest = accumulatedRawRef.current.filter(
            (row) => !rowBelongsToSource(row, targetId, targetName),
          );
          const realCount = result.filter((row) => !isDiagnosticRow(row)).length;
          accumulatedRawRef.current = [...rest, ...result];
          publish(accumulatedRawRef.current, true);
          setStatuses((prev) => {
            const previousStatus = prev[targetId];
            return {
              ...prev,
              [targetId]:
                previousStatus?.status === "error"
                  ? previousStatus
                  : {
                      sourceId: targetId,
                      sourceName: targetName,
                      provider:
                        descriptor?.provider ?? (targetId === "sources" ? "source" : "plugin"),
                      platformCategory: descriptor?.platformCategory,
                      status: realCount > 0 ? "ok" : "empty",
                      resultCount: realCount,
                    },
            };
          });
        } else {
          if (result.length > 0) {
            accumulatedRawRef.current = result;
          }
          publish(accumulatedRawRef.current, true);
        }
        setProgress((prev) =>
          prev
            ? { ...prev, isDone: true }
            : { completed: 1, total: 1, activeSource: "", isDone: true },
        );
        settleSearchingStatuses();
        setSearching(false);
      } catch (error) {
        if (isStale()) return;
        console.error("[DownloadWizard] search error:", error);
        setSearchError(String(error));
        settleSearchingStatuses();
        setSearching(false);
        setProgress((prev) => (prev ? { ...prev, isDone: true } : prev));
      } finally {
        window.clearTimeout(timeout);
        if (searchTimeoutRef.current === timeout) searchTimeoutRef.current = null;
        if (searchIdRef.current === searchId) searchIdRef.current = null;
      }
    },
    [clearPublishTimer, publish, setStatus, settleSearchingStatuses],
  );

  const runSearch = useCallback(
    (customQuery?: string): void => {
      if (customQuery !== undefined) {
        backendQueryRef.current = customQuery;
        setBackendQueryState(customQuery);
      }
      void startSearch(customQuery);
    },
    [startSearch],
  );

  const retrySource = useCallback(
    (sourceId: string): void => {
      void startSearch(undefined, [sourceId]);
    },
    [startSearch],
  );

  const cancelSearch = useCallback((): void => {
    cancelCurrent(true);
  }, [cancelCurrent]);

  const setBackendQuery = useCallback((value: string): void => {
    backendQueryRef.current = value;
    setBackendQueryState(value);
  }, []);

  const applyDetail = useCallback((matchId: string, detail: DownloadSearchResult): void => {
    setMatches((prev) => {
      const index = prev.findIndex((match) => match.id === matchId);
      if (index < 0) return prev;
      const existing = prev[index];
      detailOverridesRef.current.set(detailKeyOf(existing), detail);
      const merged = mergeDetailResult(existing, { ...detail, id: existing.id } as DisplayMatch);
      const next = [...prev];
      next[index] = merged;
      return next;
    });
  }, []);

  // Initial search + re-run when the game changes.
  useEffect(() => {
    backendQueryRef.current = gameName;
    setBackendQueryState(gameName);
    void startSearch(gameName);
    return () => {
      cancelCurrent(false);
      if (searchTimeoutRef.current !== null) {
        window.clearTimeout(searchTimeoutRef.current);
        searchTimeoutRef.current = null;
      }
      clearPublishTimer();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameName]);

  return {
    matches,
    sources,
    statuses,
    progress,
    searching,
    notice,
    searchError,
    backendQuery,
    setBackendQuery,
    runSearch,
    retrySource,
    cancelSearch,
    applyDetail,
  };
}
