import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import type {
  ResolverCaptureConfirmationRequest,
  ResolverCaptureListUpdate,
  ResolverCaptureView,
  ResolverTorrentSelectionRequest,
} from "../../../../shared/resolver";

export interface ResolverSessionInfo {
  sessionId: string;
  status: "opening" | "capturing" | "done" | "error";
  partsCaptured: number;
}

export interface ResolverCaptureEntry {
  request: ResolverCaptureConfirmationRequest;
  capture: ResolverCaptureView;
}

export interface UseResolverSessionOptions {
  gameName: string;
  gameId?: string;
  gamePoster?: string;
  savePath: string | null;
  autoExtract: boolean;
  webviewContentFilter: boolean;
  onSavePathChange: (path: string) => void;
  onAutoExtractChange: (value: boolean) => void;
  onTorrentHandoff: (payload: ResolverTorrentSelectionRequest) => void;
  onFinished: () => void;
  onClose: () => void;
  onSessionEnded: (payload: { partsCaptured: number; cancelled: boolean }) => void;
}

export interface ResolverSessionApi {
  session: ResolverSessionInfo | null;
  capture: ResolverCaptureEntry | null;
  captureQueue: ResolverCaptureEntry[];
  captureBusy: boolean;
  captureError: string | null;
  hasCapture: boolean;
  openBrowserResolver: (url: string, sourceName: string) => Promise<void>;
  closeResolver: () => Promise<void>;
  focusResolver: () => Promise<void>;
  selectCapture: (captureId: string) => void;
  confirmCapture: () => Promise<void>;
  dismissCapture: () => Promise<void>;
  retryCapture: () => Promise<void>;
  changeFolder: () => Promise<void>;
  toggleAutoExtract: () => Promise<void>;
  showInFolder: () => Promise<void>;
  done: () => void;
  advanceAfterTorrentHandoff: () => "torrent" | "capture" | null;
}

export function useResolverSession({
  gameName,
  gameId,
  gamePoster,
  savePath,
  autoExtract,
  webviewContentFilter,
  onSavePathChange,
  onAutoExtractChange,
  onTorrentHandoff,
  onFinished,
  onClose,
  onSessionEnded,
}: UseResolverSessionOptions): ResolverSessionApi {
  const { t } = useLanguage();
  const { showToast } = useToast();

  const [session, setSession] = useState<ResolverSessionInfo | null>(null);
  const [captureQueue, setCaptureQueue] = useState<ResolverCaptureEntry[]>([]);
  const [activeCaptureId, setActiveCaptureId] = useState<string | null>(null);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);

  const queueRef = useRef<ResolverCaptureEntry[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const sessionRef = useRef<ResolverSessionInfo | null>(null);
  const busyRef = useRef(false);
  const openingRef = useRef(false);
  const detachedSessionIdsRef = useRef<Set<string>>(new Set());
  const retryCaptureIdRef = useRef<string | null>(null);
  const torrentHandoffQueueRef = useRef<ResolverTorrentSelectionRequest[]>([]);
  const activeTorrentHandoffIdRef = useRef<string | null>(null);

  const savePathRef = useRef(savePath);
  const autoExtractRef = useRef(autoExtract);
  const gameNameRef = useRef(gameName);
  const gameIdRef = useRef(gameId);
  const gamePosterRef = useRef(gamePoster);
  const webviewContentFilterRef = useRef(webviewContentFilter);
  const onSavePathChangeRef = useRef(onSavePathChange);
  const onAutoExtractChangeRef = useRef(onAutoExtractChange);
  const onTorrentHandoffRef = useRef(onTorrentHandoff);
  const onFinishedRef = useRef(onFinished);
  const onCloseRef = useRef(onClose);
  const onSessionEndedRef = useRef(onSessionEnded);

  savePathRef.current = savePath;
  autoExtractRef.current = autoExtract;
  gameNameRef.current = gameName;
  gameIdRef.current = gameId;
  gamePosterRef.current = gamePoster;
  webviewContentFilterRef.current = webviewContentFilter;
  onSavePathChangeRef.current = onSavePathChange;
  onAutoExtractChangeRef.current = onAutoExtractChange;
  onTorrentHandoffRef.current = onTorrentHandoff;
  onFinishedRef.current = onFinished;
  onCloseRef.current = onClose;
  onSessionEndedRef.current = onSessionEnded;

  queueRef.current = captureQueue;
  activeIdRef.current = activeCaptureId;
  sessionRef.current = session;

  const capture = useMemo(
    () => captureQueue.find((entry) => entry.capture.id === activeCaptureId) ?? null,
    [captureQueue, activeCaptureId],
  );
  const captureRef = useRef<ResolverCaptureEntry | null>(null);
  captureRef.current = capture;

  const activateCapture = useCallback((captureId: string | null): void => {
    activeIdRef.current = captureId;
    setActiveCaptureId(captureId);
  }, []);

  const replaceQueue = useCallback((next: ResolverCaptureEntry[]): void => {
    queueRef.current = next;
    setCaptureQueue(next);
  }, []);

  const removeCapture = useCallback(
    (captureId: string): boolean => {
      const next = queueRef.current.filter((entry) => entry.capture.id !== captureId);
      if (next.length === queueRef.current.length) return false;
      replaceQueue(next);
      if (activeIdRef.current === captureId) {
        activateCapture(next[0]?.capture.id ?? null);
      }
      return next.length > 0;
    },
    [activateCapture, replaceQueue],
  );

  const presentTorrent = useCallback((payload: ResolverTorrentSelectionRequest): void => {
    torrentHandoffQueueRef.current = torrentHandoffQueueRef.current.filter(
      (item) => item.captureId !== payload.captureId,
    );
    activeTorrentHandoffIdRef.current = payload.captureId;
    onTorrentHandoffRef.current(payload);
  }, []);

  const advanceAfterTorrentHandoff = useCallback((): "torrent" | "capture" | null => {
    activeTorrentHandoffIdRef.current = null;
    const nextTorrent = torrentHandoffQueueRef.current[0];
    if (nextTorrent) {
      presentTorrent(nextTorrent);
      return "torrent";
    }
    const next = queueRef.current[0];
    if (next) {
      activateCapture(next.capture.id);
      return "capture";
    }
    return null;
  }, [activateCapture, presentTorrent]);

  const finishOperation = useCallback((): void => {
    const next = advanceAfterTorrentHandoff();
    if (next) return;
    onFinishedRef.current();
  }, [advanceAfterTorrentHandoff]);

  useEffect(() => {
    let disposed = false;
    const pendingUnlisteners: Array<Promise<() => void>> = [];

    pendingUnlisteners.push(
      listen<{
        sessionId: string;
        filename?: string;
        partIndex?: number;
        partsCaptured?: number;
      }>("download-intercepted", (event) => {
        if (disposed || event.payload.sessionId !== sessionRef.current?.sessionId) return;
        const p = event.payload;
        setSession((prev) => {
          if (!prev || prev.sessionId !== p.sessionId) return prev;
          return {
            ...prev,
            status: "capturing",
            partsCaptured: p.partsCaptured ?? p.partIndex ?? prev.partsCaptured + 1,
          };
        });
        if (p.filename) {
          showToast(t("downloadModal.resolverCaptured", { filename: p.filename }), "success");
        }
      }),
    );

    pendingUnlisteners.push(
      listen<ResolverCaptureConfirmationRequest>(
        "resolver-capture-confirmation-requested",
        (event) => {
          if (disposed || event.payload.sessionId !== sessionRef.current?.sessionId) return;
          const payload = event.payload;
          const existing = queueRef.current;
          const next = existing.some((entry) => entry.capture.id === payload.capture.id)
            ? existing.map((entry) =>
                entry.capture.id === payload.capture.id
                  ? { request: payload, capture: payload.capture }
                  : entry,
              )
            : [...existing, { request: payload, capture: payload.capture }];
          replaceQueue(next);
          if (!activeIdRef.current) activateCapture(payload.capture.id);
          setCaptureError(null);
          setSession((prev) => (prev ? { ...prev, status: "capturing" } : prev));
        },
      ),
    );

    pendingUnlisteners.push(
      listen<ResolverCaptureListUpdate>("resolver-capture-updated", (event) => {
        if (disposed || event.payload.sessionId !== sessionRef.current?.sessionId) return;
        if (event.payload.savePath) {
          savePathRef.current = event.payload.savePath;
          onSavePathChangeRef.current(event.payload.savePath);
        }
        if (event.payload.autoExtract !== undefined) {
          autoExtractRef.current = event.payload.autoExtract;
          onAutoExtractChangeRef.current(event.payload.autoExtract);
        }
        const next = queueRef.current.flatMap((entry) => {
          const found = event.payload.captures.find(
            (candidate) =>
              candidate.id === entry.capture.id ||
              (entry.capture.groupKey && candidate.groupKey === entry.capture.groupKey),
          );
          const request = {
            ...entry.request,
            savePath: event.payload.savePath ?? entry.request.savePath,
            autoExtract: event.payload.autoExtract ?? entry.request.autoExtract,
          };
          if (found) return [{ request, capture: found }];
          return retryCaptureIdRef.current === entry.capture.id
            ? [{ request, capture: entry.capture }]
            : [];
        });
        replaceQueue(next);
        if (
          activeIdRef.current &&
          !next.some((entry) => entry.capture.id === activeIdRef.current)
        ) {
          activateCapture(next[0]?.capture.id ?? null);
        }
      }),
    );

    pendingUnlisteners.push(
      listen<ResolverTorrentSelectionRequest>(
        "resolver-torrent-selection-requested",
        (event) => {
          if (disposed || event.payload.sessionId !== sessionRef.current?.sessionId) return;
          const payload = event.payload;
          removeCapture(payload.captureId);
          const queued = torrentHandoffQueueRef.current.some(
            (item) => item.captureId === payload.captureId,
          )
            ? torrentHandoffQueueRef.current
            : [...torrentHandoffQueueRef.current, payload];
          torrentHandoffQueueRef.current = queued;
          if (!activeTorrentHandoffIdRef.current) {
            presentTorrent(payload);
          }
        },
      ),
    );

    pendingUnlisteners.push(
      listen<{
        sessionId: string;
        partsCaptured?: number;
        cancelled?: boolean;
      }>("resolver-session-ended", (event) => {
        if (disposed || event.payload.sessionId !== sessionRef.current?.sessionId) return;
        const p = event.payload;
        setSession(null);
        replaceQueue([]);
        activateCapture(null);
        torrentHandoffQueueRef.current.forEach((payload) => {
          void invoke("torrent_remove", { id: payload.downloadId, deleteFiles: true }).catch((e) =>
            console.error("Failed to clean up resolver torrent after browser close:", e),
          );
        });
        torrentHandoffQueueRef.current = [];
        activeTorrentHandoffIdRef.current = null;
        setCaptureError(null);
        onSessionEndedRef.current({
          partsCaptured: p.partsCaptured ?? 0,
          cancelled: Boolean(p.cancelled),
        });
        if (p.cancelled && (p.partsCaptured ?? 0) === 0) {
          showToast(t("downloadModal.resolverNoCapture"), "info");
        }
      }),
    );

    return () => {
      disposed = true;
      void Promise.all(pendingUnlisteners).then((stops) => {
        stops.forEach((stop) => stop());
      });
    };
  }, [activateCapture, presentTorrent, removeCapture, replaceQueue, showToast, t]);

  useEffect(() => {
    return () => {
      torrentHandoffQueueRef.current.forEach((payload) => {
        void invoke("torrent_remove", { id: payload.downloadId, deleteFiles: true }).catch((error) =>
          console.error("[DownloadWizard] failed to clean queued torrent handoff:", error),
        );
      });
      torrentHandoffQueueRef.current = [];
      const sessionId = sessionRef.current?.sessionId;
      if (!sessionId || detachedSessionIdsRef.current.has(sessionId)) return;
      void invoke("close_download_resolver", { sessionId }).catch((error) => {
        console.error("[DownloadWizard] close owned resolver failed:", error);
      });
    };
  }, []);

  const openBrowserResolver = useCallback(
    async (url: string, sourceName: string): Promise<void> => {
      if (!url || openingRef.current) return;
      openingRef.current = true;
      try {
        const res = await invoke<{
          sessionId: string;
          ok: boolean;
          reused?: boolean;
          navigated?: boolean;
          partsCaptured?: number;
          message?: string;
        }>("open_download_resolver", {
          url,
          gameName: gameNameRef.current,
          gameId: gameIdRef.current ?? null,
          gamePoster: gamePosterRef.current ?? null,
          savePath: savePathRef.current ?? null,
          autoExtract: autoExtractRef.current,
          sourceName: sourceName || "Browser Resolver",
          contentFilter: webviewContentFilterRef.current,
        });
        if (!res.ok) {
          showToast(t("downloadModal.resolverAlreadyOpen"), "info");
          return;
        }
        if (res.reused && sessionRef.current?.sessionId === res.sessionId) {
          showToast(t("downloadModal.resolverAlreadyOpen"), "info");
          return;
        }
        setSession({
          sessionId: res.sessionId,
          status: "opening",
          partsCaptured: res.partsCaptured ?? 0,
        });
        showToast(t("downloadModal.resolverOpened"), "info");
      } catch (error) {
        console.error("[DownloadWizard] resolver open failed:", error);
        setSession(null);
        showToast(t("downloadModal.resolverError", { error: String(error) }), "error");
      } finally {
        openingRef.current = false;
      }
    },
    [showToast, t],
  );

  const closeResolver = useCallback(async (): Promise<void> => {
    const sessionId = sessionRef.current?.sessionId;
    if (!sessionId) return;
    try {
      await invoke("close_download_resolver", { sessionId });
    } catch (error) {
      console.error("[DownloadWizard] close resolver failed:", error);
    }
  }, []);

  const focusResolver = useCallback(async (): Promise<void> => {
    const sessionId = sessionRef.current?.sessionId;
    if (!sessionId) return;
    try {
      await invoke("resolver_focus_session", { sessionId });
    } catch (error) {
      console.error("[DownloadWizard] focus resolver failed:", error);
    }
  }, []);

  const selectCapture = useCallback(
    (captureId: string): void => {
      if (!queueRef.current.some((entry) => entry.capture.id === captureId)) return;
      activateCapture(captureId);
      setCaptureError(null);
    },
    [activateCapture],
  );

  const dismissCapture = useCallback(async (): Promise<void> => {
    const pending = captureRef.current;
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    setCaptureBusy(true);
    try {
      await invoke("resolver_dismiss_session_capture", {
        sessionId: pending.request.sessionId,
        captureId: pending.capture.id,
      });
      removeCapture(pending.capture.id);
      setCaptureError(null);
      await invoke("resolver_focus_session", { sessionId: pending.request.sessionId });
    } catch (error) {
      if (captureRef.current?.capture.id === pending.capture.id) {
        setCaptureError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      busyRef.current = false;
      setCaptureBusy(false);
    }
  }, [removeCapture]);

  const confirmCapture = useCallback(async (): Promise<void> => {
    const pending = captureRef.current;
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    setCaptureBusy(true);
    setCaptureError(null);
    try {
      await invoke("resolver_confirm_session_capture", {
        sessionId: pending.request.sessionId,
        captureId: pending.capture.id,
      });
      const isFileCapture =
        pending.capture.kind === "file" || pending.capture.kind === "multipart";
      if (isFileCapture && !activeTorrentHandoffIdRef.current) {
        await invoke("resolver_detach_session", {
          sessionId: pending.request.sessionId,
        });
        detachedSessionIdsRef.current.add(pending.request.sessionId);
        showToast(
          t("downloadModal.downloadingDirect", {
            fileName: pending.capture.filename,
            source: pending.capture.host || pending.capture.filename,
          }),
          "success",
        );
        if (torrentHandoffQueueRef.current.length > 0) {
          finishOperation();
        } else {
          onCloseRef.current();
        }
        return;
      }
      replaceQueue(
        queueRef.current.map((entry) =>
          entry.capture.id === pending.capture.id
            ? { ...entry, request: { ...entry.request, paused: false, started: false } }
            : entry,
        ),
      );
    } catch (error) {
      if (captureRef.current?.capture.id === pending.capture.id) {
        setCaptureError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      busyRef.current = false;
      setCaptureBusy(false);
    }
  }, [finishOperation, replaceQueue, showToast, t]);

  const retryCapture = useCallback(async (): Promise<void> => {
    const pending = captureRef.current;
    if (!pending || busyRef.current) return;
    const matchesPending = (candidate: ResolverCaptureView): boolean =>
      candidate.id === pending.capture.id ||
      (Boolean(pending.capture.groupKey) && candidate.groupKey === pending.capture.groupKey);
    busyRef.current = true;
    retryCaptureIdRef.current = pending.capture.id;
    setCaptureBusy(true);
    setCaptureError(null);
    try {
      const capture = await invoke<ResolverCaptureView | null>(
        "resolver_retry_session_capture",
        { sessionId: pending.request.sessionId, captureId: pending.capture.id },
      );
      const current = captureRef.current?.capture;
      if (!current || !matchesPending(current)) return;
      if (!capture) {
        setCaptureError(t("downloadModal.resolverNotRetryable"));
        return;
      }
      const next = queueRef.current.map((entry) =>
        matchesPending(entry.capture)
          ? {
              request: { ...entry.request, capture, paused: false, started: false },
              capture,
            }
          : entry,
      );
      replaceQueue(next);
      activateCapture(capture.id);
    } catch (error) {
      const current = captureRef.current?.capture;
      if (current && matchesPending(current)) {
        setCaptureError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      retryCaptureIdRef.current = null;
      busyRef.current = false;
      setCaptureBusy(false);
    }
  }, [activateCapture, replaceQueue, t]);

  const changeFolder = useCallback(async (): Promise<void> => {
    const pending = captureRef.current;
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    setCaptureBusy(true);
    setCaptureError(null);
    try {
      const nextPath = await invoke<string>("resolver_set_session_save_path", {
        sessionId: pending.request.sessionId,
      });
      replaceQueue(
        queueRef.current.map((entry) =>
          entry.request.sessionId === pending.request.sessionId
            ? { ...entry, request: { ...entry.request, savePath: nextPath } }
            : entry,
        ),
      );
      savePathRef.current = nextPath;
      onSavePathChangeRef.current(nextPath);
    } catch (error) {
      setCaptureError(error instanceof Error ? error.message : String(error));
    } finally {
      busyRef.current = false;
      setCaptureBusy(false);
    }
  }, [replaceQueue]);

  const toggleAutoExtract = useCallback(async (): Promise<void> => {
    const pending = captureRef.current;
    if (!pending || busyRef.current) return;
    const nextAutoExtract = !pending.request.autoExtract;
    busyRef.current = true;
    setCaptureBusy(true);
    setCaptureError(null);
    try {
      await invoke("resolver_set_session_auto_extract", {
        sessionId: pending.request.sessionId,
        autoExtract: nextAutoExtract,
      });
      replaceQueue(
        queueRef.current.map((entry) =>
          entry.request.sessionId === pending.request.sessionId
            ? { ...entry, request: { ...entry.request, autoExtract: nextAutoExtract } }
            : entry,
        ),
      );
      autoExtractRef.current = nextAutoExtract;
      onAutoExtractChangeRef.current(nextAutoExtract);
    } catch (error) {
      setCaptureError(error instanceof Error ? error.message : String(error));
    } finally {
      busyRef.current = false;
      setCaptureBusy(false);
    }
  }, [replaceQueue]);

  const showInFolder = useCallback(async (): Promise<void> => {
    const pending = captureRef.current;
    if (!pending) return;
    try {
      await invoke("open_folder", { path: pending.request.savePath });
    } catch (error) {
      setCaptureError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const done = useCallback((): void => {
    const pending = captureRef.current;
    if (!pending || busyRef.current) return;
    const hasMore = removeCapture(pending.capture.id);
    setCaptureError(null);
    if (!hasMore) onCloseRef.current();
  }, [removeCapture]);

  return {
    session,
    capture,
    captureQueue,
    captureBusy,
    captureError,
    hasCapture: capture !== null,
    openBrowserResolver,
    closeResolver,
    focusResolver,
    selectCapture,
    confirmCapture,
    dismissCapture,
    retryCapture,
    changeFolder,
    toggleAutoExtract,
    showInFolder,
    done,
    advanceAfterTorrentHandoff,
  };
}
