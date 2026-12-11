// React context for the download feature.
//
// Wraps the Tauri commands exposed by `src-tauri/src/torrent_engine.rs`:
//
//   * `torrent_add(magnetUri, savePath, gameId, sourceName)` — enqueue
//   * `torrent_pause(id)` / `torrent_resume(id)` — control
//   * `torrent_remove(id, deleteFiles)` — drop from the queue
//   * `torrent_get_all()` — snapshot of every torrent
//   * `torrent_select_save_path()` — open a folder picker dialog
//
// The Rust side spawns a background task on app boot that polls
// `librqbit` every 2 s and emits a `download-progress` event with
// the full `Vec<TorrentDownload>`. We listen for that here so the
// progress panel re-renders without the React tree having to deal
// with per-torrent event streams.
//
// We DO also do a one-shot `torrent_get_all()` on mount, in case
// the engine was already initialised when the context mounts (it
// shouldn't be, since the provider wraps the routes and the
// engine is init'd in the lib.rs `setup` closure — but the
// extra call costs nothing and shields us from future
// refactors that change that ordering).
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  hydrateDebridKey,
  persistDebridKey,
  readLegacyDebridKey,
  setLegacyDebridKey,
} from "../utils/debridKey";
import { useToast } from "./ToastContext";
import { useLanguage } from "./LanguageContext";
import { createCommitCoalescer } from "../utils/coalesce";
import { afterShellRevealed } from "../utils/reveal";
import {
  DEFAULT_DOWNLOAD_SETTINGS,
  DEFAULT_SCHEDULER_CONFIG,
  getStatusError,
  isActiveStatus,
  isCompletedStatus,
  type TorrentDownload,
  type DownloadStatus,
  type DownloadHistory,
  type DownloadProgressEvent,
  type DownloadProgressRow,
  type SchedulerConfig,
  type DownloadSettings,
  type PostAction,
  type TorrentDetail,
} from "../types/download";

/** Bandwidth-limit configuration. Values in kbps; 0 = unlimited. */
export interface DownloadSpeedLimits {
  downloadEnabled: boolean;
  downloadValue: number; // kbps
  uploadEnabled: boolean;
  uploadValue: number; // kbps
  disableUpload: boolean;
}

/**
 * The one-shot snapshot returned by `download_get_all_settings`.
 *
 * The main process (`electron/main/features/downloads/state.ts`) is the
 * authoritative owner of every engine-affecting download setting; this shape
 * is the only read path the renderer uses on startup. Values mirror the
 * main-process `DownloadsState` document.
 */
interface DownloadSettingsSnapshot {
  settings: DownloadSettings;
  scheduler: SchedulerConfig;
  seedAfterComplete: boolean;
  seedRatioLimit: number;
  seedTimeLimitMinutes: number;
  speedLimits: {
    downloadKbps: number | null;
    uploadKbps: number | null;
    disableUpload: boolean;
  };
  transportUtp: boolean;
  debridProvider: string;
}

/** Convert main's `null = unlimited` limits into the UI's enabled/value pair. */
function speedLimitsFromSnapshot(snapshot: DownloadSettingsSnapshot): DownloadSpeedLimits {
  const downloadValue = snapshot.speedLimits?.downloadKbps ?? 0;
  const uploadValue = snapshot.speedLimits?.uploadKbps ?? 0;
  return {
    downloadEnabled: downloadValue > 0,
    downloadValue,
    uploadEnabled: uploadValue > 0,
    uploadValue,
    disableUpload: Boolean(snapshot.speedLimits?.disableUpload),
  };
}

interface DownloadContextValue {
  /** All downloads, sorted (active first, completed at the bottom). */
  downloads: TorrentDownload[];
  /** Convenience: only active downloads. */
  activeDownloads: TorrentDownload[];
  /** Convenience: only completed downloads. */
  completedDownloads: TorrentDownload[];
  /**
   * Persistent download history (every completed or removed download,
   * including partials), newest first. Kept in sync with the backend's
   * `download_history` table via `refreshHistory`.
   */
  history: DownloadHistory[];
  /** True while a `download_history_get` round trip is in flight. */
  historyLoading: boolean;
  /** Number of downloads in `activeDownloads`. */
  activeCount: number;
  /** True until the initial `torrent_get_all` resolves. */
  loading: boolean;
  /**
   * Enqueue a new download. Returns the full `TorrentDownload`
   * record that the Rust engine created. The context also merges
   * it into local state immediately so the modal, the popover
   * badge, and the Downloads page all update without waiting
   * for the next 2 s progress tick. The background poller will
   * reconcile live stats (downloaded bytes, speed, peers) on
   * its next tick.
   */
  addDownload: (
    magnetUri: string,
    savePath: string,
    gameId?: string | null,
    sourceName?: string,
    autoExtract?: boolean,
    listOnly?: boolean,
    referer?: string | null,
    gamePoster?: string | null,
    postActions?: PostAction[] | null,
  ) => Promise<TorrentDownload>;
  addDirectDownload: (
    url: string,
    savePath: string,
    gameId?: string | null,
    sourceName?: string,
    autoExtract?: boolean,
    uris?: string[],
    useDebrid?: boolean,
    referer?: string | null,
    gamePoster?: string | null,
    postActions?: PostAction[] | null,
    checksums?: { algo: string; value: string }[] | null,
  ) => Promise<TorrentDownload>;
  /**
   * Upload a magnet to the configured debrid provider, then download
   * the resolved link over HTTP. Requires an AllDebrid/TorBox key in
   * Settings → Downloads; throws when none is configured.
   */
  addDebridDownload: (
    magnet: string,
    savePath: string,
    gameId?: string | null,
    sourceName?: string,
    autoExtract?: boolean,
    gamePoster?: string | null,
    onlyFiles?: number[] | null,
    postActions?: PostAction[] | null,
  ) => Promise<TorrentDownload>;
  startSelectedDownload: (
    id: string,
    onlyFiles: number[],
    autoExtract: boolean,
    postActions?: PostAction[] | null,
  ) => Promise<void>;
  updateDirectDownloadUrl: (id: string, url: string) => Promise<void>;
  pauseDownload: (id: string) => Promise<void>;
  resumeDownload: (id: string) => Promise<void>;
  /**
   * Pause every active (non-completed) torrent. Returns the
   * number of torrents that were (re)paused. Backend
   * implementation lives in `torrent_engine::pause_all`.
   */
  pauseAll: () => Promise<number>;
  /** Mirror of `pauseAll` for paused torrents. */
  resumeAll: () => Promise<number>;
  /** Remove a download. Pass `deleteFiles=true` to also wipe the downloaded bytes. */
  removeDownload: (id: string, deleteFiles?: boolean) => Promise<void>;
  /** Open the system folder picker. Returns null on cancel. */
  selectSavePath: () => Promise<string | null>;
  /** Force a one-shot refresh from the engine. Rarely needed — the
   *  `download-progress` event keeps state in sync. */
  refresh: () => Promise<void>;
  /** Reload the persistent download history from the backend. */
  refreshHistory: () => Promise<void>;
  updateSelectedFiles: (id: string, onlyFiles: number[]) => Promise<void>;
  openDownloadFolder: (id: string) => Promise<void>;
  /** Globally enable/disable seeding after completion. */
  setSeedConfig: (enabled: boolean) => Promise<void>;
  /** Stop/start seeding for a single torrent. */
  setSeeding: (id: string, seed: boolean) => Promise<void>;
  /** Whether new torrents seed after completion (mirrors the backend pref). */
  seedAfterComplete: boolean;
  /** Current bandwidth-limit configuration (single source of truth). */
  speedLimits: DownloadSpeedLimits;
  /** Persist a bandwidth-limit configuration (state + localStorage + backend). */
  setSpeedLimits: (next: DownloadSpeedLimits) => Promise<void>;
  /** Default download folder ("" = not configured). */
  defaultDownloadPath: string;
  setDefaultDownloadPath: (next: string) => void;
  /** Whether to ask for a save path even when a default is configured. */
  alwaysAskPath: boolean;
  setAlwaysAskPath: (next: boolean) => void;
  /** Whether completed downloads show an in-app toast. */
  notifyComplete: boolean;
  setNotifyComplete: (next: boolean) => void;
  /** Whether completed downloads also fire an OS notification. */
  notifyOs: boolean;
  setNotifyOs: (next: boolean) => void;
  debridProvider: string;
  setDebridProvider: (next: string) => void;
  debridApiKey: string;
  setDebridApiKey: (next: string) => void;
  /** Global scheduler configuration (window, concurrency cap, bandwidth rules). */
  schedulerConfig: SchedulerConfig;
  /** Persist a scheduler configuration to state + backend. */
  setSchedulerConfig: (next: SchedulerConfig) => Promise<void>;
  /**
   * Pin a download's start time (Unix seconds), or clear it with `null`.
   * Setting a time in the future leaves the download queued until the
   * scheduler reaches it.
   */
  scheduleDownload: (id: string, startAt: number | null) => Promise<void>;
  /** Retry a single failed download (clears the error and re-queues it). */
  retryDownload: (id: string) => Promise<void>;
  /** Retry every failed download; resolves with how many were re-queued. */
  retryAllFailed: () => Promise<number>;
  /** Set a download's queue priority (higher starts sooner under a cap). */
  setPriority: (id: string, priority: number) => Promise<void>;
  /** Global seed caps (ratio / time after completion). */
  seedLimits: DownloadSeedLimits;
  /** Persist new global seed caps. */
  setSeedLimits: (next: DownloadSeedLimits) => Promise<void>;
  /**
   * Engine-wide download preferences: multi-connection downloads and the
   * default post-action list. Owned by the Rust engine (persisted in the
   * `kv` store under `download_settings`); localStorage is only the
   * instant-hydration mirror for the first paint.
   */
  downloadSettings: DownloadSettings;
  /** Persist new engine-wide download preferences (state + backend). */
  setDownloadSettings: (next: DownloadSettings) => Promise<void>;
  /**
   * Fetch the full detail snapshot for one torrent (peer breakdown, peer
   * list, trackers, files). Rejects when the torrent is not active in the
   * engine — the detail modal renders that as a hint rather than an error.
   */
  getTorrentDetail: (id: string) => Promise<TorrentDetail>;
  /** Whether the uTP listener is enabled (takes effect on next app start). */
  transportUtp: boolean;
  /** Persist the uTP transport preference. */
  setTransportUtp: (next: boolean) => Promise<void>;
}

/** Global seed-stop caps. `0` disables either cap. */
export interface DownloadSeedLimits {
  /** Stop seeding once uploaded/downloaded reaches this ratio. */
  ratio: number;
  /** Stop seeding this many minutes after completion. */
  minutes: number;
}

// Persist the React context instance across Vite HMR module re-evaluations so
// lazy-loaded page chunks never lose their Provider instance.
const globalDownloadObj = globalThis as unknown as {
  __gamelib_download_context__?: React.Context<DownloadContextValue | null>;
};
const DownloadContext =
  globalDownloadObj.__gamelib_download_context__ ??
  (globalDownloadObj.__gamelib_download_context__ = createContext<DownloadContextValue | null>(null));

// Narrow context carrying only the active-download count. Kept separate
// from `DownloadContext` so badge-style consumers re-render when the
// number changes rather than on every 2 s progress tick.
const globalActiveCountObj = globalThis as unknown as {
  __gamelib_active_download_count_context__?: React.Context<number>;
};
const ActiveDownloadCountContext =
  globalActiveCountObj.__gamelib_active_download_count_context__ ??
  (globalActiveCountObj.__gamelib_active_download_count_context__ = createContext<number>(0));

// Discord presence only needs the rows that can produce a "downloading"
// activity. Keeping them out of both the full live list and completed/history
// updates means presence does not re-render for work it can never broadcast.
const globalPresenceDownloadsObj = globalThis as unknown as {
  __gamelib_presence_downloads_context__?: React.Context<TorrentDownload[]>;
};
const PresenceDownloadsContext =
  globalPresenceDownloadsObj.__gamelib_presence_downloads_context__ ??
  (globalPresenceDownloadsObj.__gamelib_presence_downloads_context__ =
    createContext<TorrentDownload[]>([]));

// ── Split surfaces ─────────────────────────────────────────────────────
//
// A progress tick changes the live list, and a React context commit re-renders
// *every* consumer of that context. The wide `DownloadContext` therefore used
// to re-render the download popover, the command palette, the bandwidth
// recorder (always mounted) and any open settings row once per engine tick.
//
// The live list, the settings and the actions are published separately:
//   • actions  — identity never changes (all callbacks are stable), so
//                menus/rows that only call into the feature never re-render;
//   • settings — changes only when the user edits a preference;
//   • live     — the only surface that moves with progress.
// `useDownloads()` still merges all three, so existing call sites keep their
// exact API; new or hot consumers should take the narrower hooks below.
const globalDownloadSplitObj = globalThis as unknown as {
  __gamelib_download_live_context__?: React.Context<DownloadLiveValue | null>;
  __gamelib_download_settings_context__?: React.Context<DownloadSettingsValue | null>;
  __gamelib_download_actions_context__?: React.Context<DownloadActionsValue | null>;
};
const DownloadLiveContext =
  globalDownloadSplitObj.__gamelib_download_live_context__ ??
  (globalDownloadSplitObj.__gamelib_download_live_context__ = createContext<DownloadLiveValue | null>(null));
const DownloadSettingsContext =
  globalDownloadSplitObj.__gamelib_download_settings_context__ ??
  (globalDownloadSplitObj.__gamelib_download_settings_context__ =
    createContext<DownloadSettingsValue | null>(null));
const DownloadActionsContext =
  globalDownloadSplitObj.__gamelib_download_actions_context__ ??
  (globalDownloadSplitObj.__gamelib_download_actions_context__ =
    createContext<DownloadActionsValue | null>(null));

// The persistent ledger gets its own narrow surface for the same reason as
// the count context above: `history` only changes when a download finishes
// or is removed, so history-only consumers (the History tab, source
// reliability) must not re-render on every live progress tick.
const globalDownloadHistoryObj = globalThis as unknown as {
  __gamelib_download_history_context__?: React.Context<DownloadHistoryValue | null>;
};
const DownloadHistoryContext =
  globalDownloadHistoryObj.__gamelib_download_history_context__ ??
  (globalDownloadHistoryObj.__gamelib_download_history_context__ =
    createContext<DownloadHistoryValue | null>(null));

/** The progress-driven slice: everything that changes on an engine tick. */
export type DownloadLiveValue = Pick<
  DownloadContextValue,
  | "downloads"
  | "activeDownloads"
  | "completedDownloads"
  | "history"
  | "historyLoading"
  | "activeCount"
  | "loading"
>;

/** Persistent ledger slice; changes only when history (re)loads. */
export type DownloadHistoryValue = Pick<
  DownloadContextValue,
  "history" | "historyLoading" | "loading"
>;

/** User preferences; changes only when a setting is edited. */
export type DownloadSettingsValue = Pick<
  DownloadContextValue,
  | "seedAfterComplete"
  | "speedLimits"
  | "defaultDownloadPath"
  | "alwaysAskPath"
  | "notifyComplete"
  | "notifyOs"
  | "debridProvider"
  | "debridApiKey"
  | "schedulerConfig"
  | "seedLimits"
  | "downloadSettings"
  | "transportUtp"
>;

/** Commands; the object identity is stable for the provider's lifetime. */
export type DownloadActionsValue = Pick<
  DownloadContextValue,
  | "addDownload"
  | "addDirectDownload"
  | "addDebridDownload"
  | "startSelectedDownload"
  | "updateDirectDownloadUrl"
  | "pauseDownload"
  | "resumeDownload"
  | "pauseAll"
  | "resumeAll"
  | "removeDownload"
  | "selectSavePath"
  | "refresh"
  | "refreshHistory"
  | "updateSelectedFiles"
  | "openDownloadFolder"
  | "setSeedConfig"
  | "setSeeding"
  | "setSpeedLimits"
  | "setDefaultDownloadPath"
  | "setAlwaysAskPath"
  | "setNotifyComplete"
  | "setNotifyOs"
  | "setDebridProvider"
  | "setDebridApiKey"
  | "setSchedulerConfig"
  | "scheduleDownload"
  | "retryDownload"
  | "retryAllFailed"
  | "setPriority"
  | "setSeedLimits"
  | "setDownloadSettings"
  | "getTorrentDetail"
  | "setTransportUtp"
>;

/** Initial empty-list render value for SSR / pre-hydrate. */
const EMPTY_DOWNLOADS: TorrentDownload[] = [];

/**
 * Fire an OS-level notification via the Web Notifications API (which
 * works inside the Tauri webview). Best-effort: requests permission
 * on first use and silently no-ops if the user denies it or the API
 * is unavailable. We keep this on the web API rather than adding the
 * Tauri notification plugin so no extra Rust registration / capability
 * wiring is required.
 */
function fireOsNotification(title: string, body: string): void {
  try {
    if (typeof Notification === "undefined") return;
    if (Notification.permission === "granted") {
      new Notification(title, { body });
    } else if (Notification.permission !== "denied") {
      void Notification.requestPermission().then((perm) => {
        if (perm === "granted") {
          new Notification(title, { body });
        }
      });
    }
  } catch (err) {
    console.debug("[DownloadContext] OS notification failed:", err);
  }
}

/**
 * Sort: active downloads first (most recently added at the top of
 * that group), completed next (newest first). This matches what
 * the Rust `list()` does so the panel ordering is consistent
 * with whatever the engine itself thinks the order is.
 */
function sortDownloads(a: TorrentDownload, b: TorrentDownload): number {
  const aActive = isActiveStatus(a.status);
  const bActive = isActiveStatus(b.status);
  if (aActive && !bActive) return -1;
  if (!aActive && bActive) return 1;
  return b.addedAt - a.addedAt;
}

/** Keep in sync with the presence builder's advertised download kinds. */
const PRESENCE_DOWNLOAD_STATUS_KINDS = new Set([
  "downloading",
  "fetchingMetadata",
  "queued",
]);

function sameDownloadRows(
  left: readonly TorrentDownload[],
  right: readonly TorrentDownload[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Boundary guard for untrusted progress payloads: an entry is only usable
 * if it carries a `status` object with a string `kind`. Anything else would
 * make the derived-state sort/filter helpers dereference `status.kind` on
 * undefined during render, so such entries never reach state.
 */
function hasUsableStatus(entry: unknown): entry is DownloadProgressRow {
  if (!entry || typeof entry !== "object") return false;
  const status = (entry as { status?: unknown }).status;
  return (
    !!status &&
    typeof status === "object" &&
    typeof (status as { kind?: unknown }).kind === "string"
  );
}

/** A progress row after merging: always carries the file list plus wire revision hints. */
type ProgressRow = TorrentDownload & {
  filesRevision?: number;
  fileProgressRevision?: number;
};

/** Shared empty list so rows first seen without files allocate nothing. */
const EMPTY_FILES: TorrentDownload["files"] = [];

/**
 * Merge summary-only progress rows with the file lists we already hold.
 *
 * Structural events carry a full `files` array. Routine byte ticks carry
 * compact `fileProgress` patches, which are applied to the cached list without
 * replacing unchanged file objects. Replacing the cached list with
 * `undefined`/`[]` would blank the expanded file list and every derived
 * per-file value.
 *
 * Sources, in order: the last event row for the id (freshest, and updated
 * synchronously inside this handler), then the committed state (which also
 * carries rows inserted by command wrappers or a `torrent_get_all` refresh
 * that never went through the event path). A list is only ever cleared when
 * the engine sends `files: []` explicitly. Keeping the previous array when
 * there is no patch preserves object identity for memoized rows.
 */
function mergeProgressRows(
  incoming: DownloadProgressRow[],
  prevRows: { current: Map<string, ProgressRow> },
  cachedRows: TorrentDownload[],
): ProgressRow[] {
  let cachedById: Map<string, TorrentDownload> | null = null;
  return incoming.map((row) => {
    const { files: incomingFiles, fileProgress, ...summary } = row;
    let files = incomingFiles;
    if (!files) {
      const fromEvent = prevRows.current.get(row.id)?.files;
      if (fromEvent && fromEvent.length > 0) files = fromEvent;
      else {
        cachedById ??= new Map(cachedRows.map((cached) => [cached.id, cached]));
        const fromState = cachedById.get(row.id)?.files;
        files = fromEvent ?? fromState ?? EMPTY_FILES;
      }
    }
    if (fileProgress?.length && files.length > 0) {
      let patched: TorrentDownload["files"] | null = null;
      for (const patch of fileProgress) {
        if (!Array.isArray(patch) || patch.length < 3) continue;
        const index = patch[0];
        const downloaded = patch[1];
        const progress = patch[2];
        if (!Number.isInteger(index) || index < 0 || index >= files.length) continue;
        if (!Number.isFinite(downloaded) || !Number.isFinite(progress)) continue;
        const current = files[index];
        const nextDownloaded = Math.max(0, Math.min(current.size, downloaded));
        const nextProgress = Math.max(0, Math.min(1, progress));
        if (current.downloaded === nextDownloaded && current.progress === nextProgress) continue;
        patched ??= files.slice();
        patched[index] = {
          ...current,
          downloaded: nextDownloaded,
          progress: nextProgress,
        };
      }
      if (patched) files = patched;
    }
    return { ...summary, files };
  });
}

function downloadsEqual(a: TorrentDownload, b: TorrentDownload): boolean {
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.downloaded !== b.downloaded ||
    a.totalSize !== b.totalSize ||
    a.progress !== b.progress ||
    a.downloadSpeed !== b.downloadSpeed ||
    a.uploadSpeed !== b.uploadSpeed ||
    a.peers !== b.peers ||
    a.seeds !== b.seeds ||
    a.status.kind !== b.status.kind ||
    a.sourceUri !== b.sourceUri ||
    (a.queuePosition ?? -1) !== (b.queuePosition ?? -1) ||
    a.kind !== b.kind ||
    a.extracted !== b.extracted ||
    a.autoExtract !== b.autoExtract ||
    a.savePath !== b.savePath ||
    a.gameId !== b.gameId ||
    a.gamePoster !== b.gamePoster ||
    a.sourceName !== b.sourceName ||
    a.addedAt !== b.addedAt ||
    a.completedAt !== b.completedAt ||
    a.peakSpeed !== b.peakSpeed ||
    a.debridCached !== b.debridCached ||
    a.shouldSeed !== b.shouldSeed ||
    a.magnetUri !== b.magnetUri ||
    a.scheduledStartAt !== b.scheduledStartAt ||
    a.priority !== b.priority ||
    a.uploaded !== b.uploaded ||
    a.postActionStatus !== b.postActionStatus ||
    a.averageSpeed !== b.averageSpeed ||
    a.debridProvider !== b.debridProvider ||
    a.automationPaused !== b.automationPaused
  ) {
    return false;
  }
  if (a.status.kind === "error" && b.status.kind === "error" && a.status.message !== b.status.message) {
    return false;
  }
  if ((a.uris?.length ?? 0) !== (b.uris?.length ?? 0)) return false;
  // Identity fast path: merged rows reuse the previous files/uris arrays, so a
  // per-tick compare of a 5 000-file torrent's list is skipped entirely.
  if (a.uris && b.uris && a.uris !== b.uris) {
    for (let j = 0; j < a.uris.length; j++) {
      if (a.uris[j] !== b.uris[j]) return false;
    }
  }
  if ((a.files?.length ?? 0) !== (b.files?.length ?? 0)) return false;
  if (a.files && b.files && a.files !== b.files) {
    for (let j = 0; j < a.files.length; j++) {
      const fa = a.files[j];
      const fb = b.files[j];
      if (
        fa.name !== fb.name ||
        fa.size !== fb.size ||
        fa.selected !== fb.selected ||
        fa.progress !== fb.progress ||
        fa.downloaded !== fb.downloaded
      ) {
        return false;
      }
    }
  }
  // Post-actions are write-once (add-time or settings sync); a JSON
  // fingerprint is simpler than a field walk and these arrays are tiny. The
  // identity check skips the stringify for the common tick where the merged row
  // carries the previous array unchanged.
  if (a.postActions !== b.postActions) {
    const ap = a.postActions ? JSON.stringify(a.postActions) : "";
    const bp = b.postActions ? JSON.stringify(b.postActions) : "";
    if (ap !== bp) return false;
  }
  return true;
}

function areDownloadsEqual(a: TorrentDownload[], b: TorrentDownload[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!downloadsEqual(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Exponential moving average for a single speed sample. BitTorrent transfers
 * are bursty, so the raw once-per-second librqbit sample flickers between
 * pieces — smoothing keeps the displayed speed (and ETA) from appearing to
 * collapse to zero between bursts. `prev` is the previous smoothed value for
 * this download; returns 0 (snapped) when below `floor`.
 */
function smoothSpeed(
  raw: number,
  prev: number | undefined,
  alpha: number,
  floor: number,
): number {
  const previous = prev ?? 0;
  const smoothed = alpha * raw + (1 - alpha) * previous;
  return smoothed < floor ? 0 : smoothed;
}

/** How much weight the newest speed sample carries (0.4 = 40 % new, 60 % decay). */
const SPEED_ALPHA = 0.4;
/** Below this many bytes/s the smoothed speed is snapped to exactly 0. */
const SPEED_FLOOR = 1;

/**
 * Replace each entry's raw `downloadSpeed`/`uploadSpeed` with EWMA-smoothed
 * values, keyed by download id. Only actively-transferring records
 * (downloading / fetching metadata / seeding) keep a smoothed value; paused,
 * completed and errored records show exactly 0 and drop their smoothed state.
 * Entries that leave the snapshot are pruned so the map doesn't grow.
 *
 * Unchanged entries reuse the previous tick's object identity (see
 * `prevRows`): every engine event produces fresh row objects, and without
 * the reuse a single moving download would hand all ~30 `useDownloads`
 * subscribers + every memoized row a new identity per second, each paying
 * a re-render even though their content never changed.
 */
function smoothSnapshot(
  snapshot: ProgressRow[],
  speedState: { current: Map<string, { down: number; up: number }> },
  prevRows: { current: Map<string, ProgressRow> },
): ProgressRow[] {
  const liveIds = new Set<string>();
  const smoothed = snapshot.map((d) => {
    liveIds.add(d.id);
    const prevRow = prevRows.current.get(d.id);
    const prev = speedState.current.get(d.id);
    const transferring =
      d.status.kind === "downloading" ||
      d.status.kind === "fetchingMetadata" ||
      d.status.kind === "seeding";
    const down = transferring
      ? smoothSpeed(d.downloadSpeed, prev?.down, SPEED_ALPHA, SPEED_FLOOR)
      : 0;
    const up = transferring
      ? smoothSpeed(d.uploadSpeed, prev?.up, SPEED_ALPHA, SPEED_FLOOR)
      : 0;
    if (transferring) {
      speedState.current.set(d.id, { down, up });
    } else {
      speedState.current.delete(d.id);
    }
    const candidate: ProgressRow = { ...d, downloadSpeed: down, uploadSpeed: up };
    if (prevRow && downloadsEqual(prevRow, candidate)) {
      // Same content as the tick before: keep the reference so memoized
      // rows bail out instead of re-rendering.
      return prevRow;
    }
    prevRows.current.set(d.id, candidate);
    return candidate;
  });
  for (const id of speedState.current.keys()) {
    if (!liveIds.has(id)) speedState.current.delete(id);
  }
  for (const id of prevRows.current.keys()) {
    if (!liveIds.has(id)) prevRows.current.delete(id);
  }
  return smoothed;
}

export function DownloadProvider({ children }: { children: ReactNode }) {
  const [downloads, setDownloads] = useState<TorrentDownload[]>(EMPTY_DOWNLOADS);
  const [history, setHistory] = useState<DownloadHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  // ── Settings ownership ────────────────────────────────────────────────
  // The main process (SQLite, via `state.ts`) is the SINGLE authoritative
  // owner of every engine-affecting download setting: speed limits, seeding,
  // transport, scheduler, debrid provider and the core download settings.
  // The localStorage values below are only NON-AUTHORITATIVE first-paint
  // hints — they are overwritten by `download_get_all_settings` on mount and
  // are never pushed back into the engine. Writes go through commands only.
  // Only genuinely local UI prefs (default/ask path, notify flags) live solely
  // in localStorage.
  const [seedAfterComplete, setSeedAfterComplete] = useState(
    () => localStorage.getItem("gamelib-seed-after-complete") === "true",
  );
  const [transportUtp, setTransportUtpState] = useState(
    () => localStorage.getItem("gamelib-transport-utp") === "true",
  );
  const [speedLimits, setSpeedLimitsState] = useState<DownloadSpeedLimits>(() => ({
    downloadEnabled: localStorage.getItem("gamelib-dl-limit-download-enabled") === "true",
    downloadValue: parseInt(localStorage.getItem("gamelib-dl-limit-download-value") || "0", 10),
    uploadEnabled: localStorage.getItem("gamelib-dl-limit-upload-enabled") === "true",
    uploadValue: parseInt(localStorage.getItem("gamelib-dl-limit-upload-value") || "0", 10),
    disableUpload: localStorage.getItem("gamelib-dl-limit-disable-upload") === "true",
  }));
  const [defaultDownloadPath, setDefaultDownloadPathState] = useState<string>(
    () => localStorage.getItem("gamelib-default-download-path") || "",
  );
  const [alwaysAskPath, setAlwaysAskPathState] = useState<boolean>(
    () => localStorage.getItem("gamelib-download-always-ask-path") !== "false",
  );
  const [notifyComplete, setNotifyCompleteState] = useState<boolean>(
    () => localStorage.getItem("gamelib-download-notify-complete") !== "false",
  );
  const [notifyOs, setNotifyOsState] = useState<boolean>(
    () => localStorage.getItem("gamelib-download-notify-os") === "true",
  );
  const [debridProvider, setDebridProviderState] = useState<string>(
    () => localStorage.getItem("gamelib-debrid-provider") || "none",
  );
  const [debridApiKey, setDebridApiKeyState] = useState<string>(() => readLegacyDebridKey());
  const [schedulerConfig, setSchedulerConfigState] = useState<SchedulerConfig>(() => {
    const raw = localStorage.getItem("gamelib-download-scheduler");
    if (!raw) return DEFAULT_SCHEDULER_CONFIG;
    try {
      return { ...DEFAULT_SCHEDULER_CONFIG, ...(JSON.parse(raw) as Partial<SchedulerConfig>) };
    } catch {
      return DEFAULT_SCHEDULER_CONFIG;
    }
  });
  const [seedLimits, setSeedLimitsState] = useState<DownloadSeedLimits>(() => ({
    ratio: parseFloat(localStorage.getItem("gamelib-seed-ratio-limit") || "0") || 0,
    minutes: parseInt(localStorage.getItem("gamelib-seed-time-limit") || "0", 10) || 0,
  }));
  const [downloadSettings, setDownloadSettingsState] = useState<DownloadSettings>(() => {
    const raw = localStorage.getItem("gamelib-download-settings");
    if (!raw) return DEFAULT_DOWNLOAD_SETTINGS;
    try {
      return { ...DEFAULT_DOWNLOAD_SETTINGS, ...(JSON.parse(raw) as Partial<DownloadSettings>) };
    } catch {
      return DEFAULT_DOWNLOAD_SETTINGS;
    }
  });
  const { showToast } = useToast();
  const { t } = useLanguage();
  // Keep a stable ref to the latest list so the `download-progress`
  // event handler (which we register once on mount) doesn't capture
  // a stale snapshot.
  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;

  // Stable refs so callbacks registered once (the `download-progress`
  // listener, the startup effect, and the command wrappers) always read
  // the latest preference values without taking them as dependencies
  // and re-subscribing.
  const speedLimitsRef = useRef(speedLimits);
  speedLimitsRef.current = speedLimits;
  const notifyPrefsRef = useRef({ notifyComplete, notifyOs });
  notifyPrefsRef.current = { notifyComplete, notifyOs };
  const debridRef = useRef({ provider: debridProvider, apiKey: debridApiKey });
  debridRef.current = { provider: debridProvider, apiKey: debridApiKey };
  const defaultPathRef = useRef({ defaultDownloadPath, alwaysAskPath });
  defaultPathRef.current = { defaultDownloadPath, alwaysAskPath };

  // Track the last-seen status kind per download id so we can detect
  // the "not-completed → completed" transition and surface a
  // completion toast (and, when enabled, an OS notification). We seed
  // this from the first snapshot so pre-completed downloads present
  // at boot don't fire a spurious "finished" toast.
  const statusKindsRef = useRef<Map<string, DownloadStatus["kind"]>>(new Map());
  const seededStatusRef = useRef(false);
  // Cheap snapshot fingerprint so unchanged 2s ticks skip the deep-compare
  // + completion-scan entirely. The engine emits every 2s even when nothing
  // moved (idle seed, paused, a stalled torrent), so most ticks are no-ops;
  // this is what keeps the poll loop from doing O(n·m) work every tick.
  const lastSnapshotSigRef = useRef<string | null>(null);
  // Per-download EWMA state used to smooth the live byte/sec samples the
  // engine emits every second. BitTorrent transfers are bursty, so the raw
  // librqbit sample flickers between pieces; smoothing keeps the speed
  // column (and ETA) from appearing to collapse to zero between bursts.
  const speedStateRef = useRef<Map<string, { down: number; up: number }>>(new Map());
  // Latest smoothed row per download id, used by `smoothSnapshot` to hand
  // unchanged rows back their previous object identity (memoized rows can
  // then bail out of re-renders during active transfers).
  const prevRowsRef = useRef<Map<string, ProgressRow>>(new Map());

  // Hydration is scheduled after shell reveal/idle, while the progress
  // subscription above stays live immediately. A real event makes the later
  // one-shot queue snapshot redundant (and potentially older), so remember
  // whether one has arrived.
  const progressSeenRef = useRef(false);
  // User edits made while the deferred settings/key reads are in flight must
  // win over an older snapshot response. Track each settings group separately
  // so editing one preference does not discard the main process's authoritative
  // values for all the others.
  type HydratedSetting =
    | "speedLimits"
    | "seedAfterComplete"
    | "seedLimits"
    | "transportUtp"
    | "schedulerConfig"
    | "downloadSettings"
    | "debridProvider";
  const editedSettingsRef = useRef(new Set<HydratedSetting>());
  const debridKeyRevisionRef = useRef(0);
  // StrictMode runs effect setup/cleanup/setup on the same provider instance.
  // Share one hydration promise across those setups so keychain decrypt and
  // the startup snapshots are constructed once, not once per effect pass.
  const hydrationPromiseRef = useRef<Promise<void> | null>(null);
  const hydratedMountedRef = useRef(false);

  /**
   * Compare an incoming list against the last-seen statuses and fire
   * a completion notification for each download that just finished.
   * Idempotent per-id: once a download is recorded as completed we
   * won't notify again unless it leaves and re-enters the completed
   * state.
   */
  const refreshHistoryRef = useRef<() => Promise<void>>(async () => {});
  const notifyCompletions = useCallback(
    (incoming: TorrentDownload[]) => {
      const prev = statusKindsRef.current;
      // First snapshot: seed without notifying so we don't announce
      // downloads that were already done when the app launched.
      if (!seededStatusRef.current) {
        for (const d of incoming) prev.set(d.id, d.status.kind);
        seededStatusRef.current = true;
        return;
      }

      const { notifyComplete: notifyEnabled, notifyOs: osNotifyEnabled } =
        notifyPrefsRef.current;

      for (const d of incoming) {
        const before = prev.get(d.id);
        const now = d.status.kind;
        if (now === "completed" && before !== undefined && before !== "completed") {
          if (notifyEnabled) {
            showToast(t("download.complete", { name: d.name }), "success");
            if (osNotifyEnabled) {
              fireOsNotification(t("download.completeTitle"), d.name);
            }
          }
          void refreshHistoryRef.current();
        }
        prev.set(d.id, now);
      }

      // Drop ids that are no longer present so the map doesn't grow
      // unbounded across long sessions with lots of removals.
      if (prev.size > incoming.length) {
        const liveIds = new Set(incoming.map((d) => d.id));
        for (const id of Array.from(prev.keys())) {
          if (!liveIds.has(id)) prev.delete(id);
        }
      }
    },
    [showToast, t],
  );

  // Stable ref to the latest notifier so the mount effect (which
  // registers the event listener exactly once) can call it without
  // taking it as a dependency and re-subscribing.
  const notifyCompletionsRef = useRef(notifyCompletions);
  notifyCompletionsRef.current = notifyCompletions;

  // ── Progress subscription (boot-critical) ──────────────────────────
  // Subscribe immediately so downloads that finish while the shell is still
  // hidden are not missed. Settings/keychain/queue/history hydration is a
  // separate deferred effect below.
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let cancelled = false;

    // One commit per frame for the progress stream, and quiet while the window
    // is hidden. The engine already dedupes identical snapshots, but a burst
    // (several torrents changing at once, or a scheduler resume) used to run one
    // React commit per event, sweeping every `useDownloads()` consumer. Values
    // are whole snapshots, so only the newest is kept — nothing replays later.
    const progressCommits = createCommitCoalescer<TorrentDownload[]>(
      (snapshot) => {
        setDownloads((prev) => (areDownloadsEqual(prev, snapshot) ? prev : snapshot));
      },
      { deferWhileHidden: true },
    );

    void (async () => {
      try {
        const unlistenFn = await listen<DownloadProgressEvent>("download-progress", (event) => {
          if (cancelled || !Array.isArray(event.payload)) return;
          // Sanitise at the boundary before the payload reaches any derived
          // state. A payload that contains entries but none of them usable is
          // treated as malformed (ignored) rather than as an empty queue, so a
          // bad tick can't wipe out a valid list.
          const usable = event.payload.filter(hasUsableStatus);
          if (event.payload.length > 0 && usable.length === 0) return;
          progressSeenRef.current = true;
          // Summary-only ticks omit `files` to avoid shipping the whole file
          // list twice a second; merge compact file-progress patches with the
          // last row per id so consumers always see a complete, current row.
          const snapshot = smoothSnapshot(
            mergeProgressRows(usable, prevRowsRef, downloadsRef.current),
            speedStateRef,
            prevRowsRef,
          );
          // Skip the identical-snapshot case before doing any work: a
          // byte-identical payload (idle seed / paused / stalled) needs no
          // completion scan and no deep compare. The file revision joins the
          // fingerprint so a structural file-list change is never skipped
          // even when the summary counters happen to match.
          // The fingerprint must cover every scalar the row readers (and
          // `downloadsEqual`) can observe — counters alone miss changes that
          // arrive on their own, e.g. a schedule being set on a held download
          // (`scheduleDownload` has no optimistic update, so the tick is its
          // only delivery), extraction finishing, or an error message being
          // refined. A field missing here makes the tick below return early
          // and the change is dropped until some counter happens to move.
          const sig = snapshot
            .map(
              (d) =>
                `${d.id}:${d.status.kind}:${d.status.kind === "error" ? d.status.message : ""}:${d.downloaded}:${d.totalSize}:${d.progress}:${d.downloadSpeed}:${d.uploadSpeed}:${d.peers}:${d.seeds}:${d.filesRevision ?? -1}:${d.fileProgressRevision ?? -1}:${d.files.length}:${d.kind}:${d.sourceUri}:${d.queuePosition ?? -1}:${d.extracted ?? ""}:${d.autoExtract ?? ""}:${d.savePath}:${d.peakSpeed ?? -1}:${d.averageSpeed ?? -1}:${d.debridCached ?? ""}:${d.shouldSeed ?? ""}:${d.magnetUri ?? ""}:${d.scheduledStartAt ?? -1}:${d.priority ?? -1}:${d.uploaded ?? -1}:${d.postActionStatus ?? ""}:${d.debridProvider ?? ""}:${d.automationPaused ?? ""}`,
            )
            .join("|");
          if (sig === lastSnapshotSigRef.current) return;
          lastSnapshotSigRef.current = sig;
          notifyCompletionsRef.current(snapshot);
          // Completion toasts/OS notifications above stay immediate: they are
          // user-facing even while the window is minimized. Only the React
          // state commit is coalesced/deferred.
          progressCommits.push(snapshot);
          setLoading(false);
        });
        if (cancelled) {
          unlistenFn();
          return;
        }
        unlisten = unlistenFn;
      } catch (err) {
        // The `listen` call itself failed (shouldn't happen). Log and continue
        // so the deferred hydration still has a chance to populate the queue.
        console.error("[DownloadContext] listen failed:", err);
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      progressCommits.cancel();
      if (unlisten) unlisten();
    };
  }, []);

  // ── Command wrappers ───────────────────────────────────────────────
  const addDownload = useCallback(
    async (
      magnetUri: string,
      savePath: string,
      gameId: string | null | undefined = null,
      sourceName: string = "Unknown",
      autoExtract?: boolean,
      listOnly?: boolean,
      referer?: string | null,
      gamePoster?: string | null,
      postActions?: PostAction[] | null,
    ): Promise<TorrentDownload> => {
      const newDownload = await invoke<TorrentDownload>("torrent_add", {
        magnetUri,
        savePath,
        gameId: gameId ?? null,
        gamePoster: gamePoster ?? null,
        sourceName,
        autoExtract: autoExtract ?? false,
        listOnly: listOnly ?? false,
        referer: referer ?? null,
        postActions: postActions ?? null,
      });
      // Optimistic merge: insert (or replace) the new record so the
      // UI updates within milliseconds of `torrent_add` returning,
      // not up to 2 s later when the background poller next ticks.
      // The poller will overwrite our placeholder fields with the
      // live stats on the next emission.
      setDownloads((prev) => {
        const without = prev.filter((d) => d.id !== newDownload.id);
        return [newDownload, ...without];
      });
      return newDownload;
    },
    [],
  );

  const addDirectDownload = useCallback(
    async (
      url: string,
      savePath: string,
      gameId: string | null = null,
      sourceName = "Direct Download",
      autoExtract = false,
      uris: string[] = [],
      useDebrid?: boolean,
      referer?: string | null,
      gamePoster?: string | null,
      postActions?: PostAction[] | null,
      checksums?: { algo: string; value: string }[] | null,
    ): Promise<TorrentDownload> => {
      const id = `dd_${Math.random().toString(36).substring(2, 11)}`;
      
      let downloadUrl = url;
      const debridProvider = debridRef.current.provider;
      const debridApiKey = debridRef.current.apiKey;

      // `useDebrid` is an explicit opt-in from the download modal's
      // AllDebrid toggle. When it's omitted entirely, keep the legacy
      // auto-unrestrict behaviour so existing callers (the manual link
      // bar) keep working without passing a flag.
      const shouldUnrestrict =
        useDebrid === true ||
        (useDebrid === undefined && debridProvider !== "none" && !!debridApiKey);

      if (shouldUnrestrict) {
        if (debridProvider !== "none" && debridApiKey) {
          try {
            downloadUrl = await invoke<string>("debrid_unrestrict_link", {
              provider: debridProvider,
              apikey: debridApiKey,
              url,
            });
            console.log("[DownloadContext] Unrestricted link successfully:", downloadUrl);
          } catch (e) {
            console.warn(
              `[DownloadContext] Debrid unrestrict failed (${debridProvider}), falling back to native hoster resolver:`,
              e,
            );
          }
        }
      }


      let finalSavePath = savePath;
      if (downloadUrl !== url) {
        try {
          const urlObj = new URL(downloadUrl);
          const lastSeg = urlObj.pathname.substring(urlObj.pathname.lastIndexOf('/') + 1);
          if (lastSeg && lastSeg.includes('.')) {
            const dir = savePath.substring(0, savePath.lastIndexOf('/'));
            const safeFile = lastSeg.replace(/[:*?"<>|\\/]/g, "").trim();
            finalSavePath = `${dir}/${safeFile}`;
          }
        } catch (err) {
          console.error("Failed to parse unlocked URL filename:", err);
        }
      }

      const newDownload = await invoke<TorrentDownload>("direct_download_start", {
        id,
        url: downloadUrl,
        savePath: finalSavePath,
        gameId,
        gamePoster: gamePoster ?? null,
        sourceName,
        autoExtract,
        uris,
        referer: referer ?? null,
        postActions: postActions ?? null,
        checksums: checksums ?? null,
      });
      setDownloads((prev) => {
        const without = prev.filter((d) => d.id !== newDownload.id);
        return [newDownload, ...without];
      });
      return newDownload;
    },
    [],
  );

  const addDebridDownload = useCallback(
    async (
      magnet: string,
      savePath: string,
      gameId: string | null = null,
      sourceName = "Debrid",
      autoExtract = false,
      gamePoster?: string | null,
      onlyFiles?: number[] | null,
      postActions?: PostAction[] | null,
    ): Promise<TorrentDownload> => {
      const debridProvider = debridRef.current.provider;
      const debridApiKey = debridRef.current.apiKey;
      if (debridProvider === "none" || !debridApiKey) {
        throw new Error(
          "No debrid provider configured. Set an API key in Settings → Downloads.",
        );
      }
      const id = `db_${Math.random().toString(36).substring(2, 11)}`;
      const newDownload = await invoke<TorrentDownload>("debrid_download_start", {
        id,
        magnet,
        savePath,
        gameId,
        gamePoster: gamePoster ?? null,
        sourceName,
        provider: debridProvider,
        apikey: debridApiKey,
        autoExtract,
        onlyFiles: onlyFiles ?? null,
        postActions: postActions ?? null,
      });
      setDownloads((prev) => {
        const without = prev.filter((d) => d.id !== newDownload.id);
        return [newDownload, ...without];
      });
      return newDownload;
    },
    [],
  );

  const startSelectedDownload = useCallback(
    async (
      id: string,
      onlyFiles: number[],
      autoExtract: boolean,
      postActions?: PostAction[] | null,
    ): Promise<void> => {
      await invoke("torrent_start_selected", {
        id,
        onlyFiles,
        autoExtract,
        postActions: postActions ?? null,
      });
    },
    [],
  );

  const updateDirectDownloadUrl = useCallback(
    async (id: string, url: string): Promise<void> => {
      await invoke("direct_download_update_url", { id, newUrl: url });
      setDownloads((prev) =>
        prev.map((d) => (d.id === id ? { ...d, sourceUri: url } : d))
      );
    },
    [],
  );

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<TorrentDownload[]>("torrent_get_all");
      if (Array.isArray(list)) {
        // Seed the row cache with this full snapshot so subsequent
        // summary-only progress ticks keep the files it just fetched.
        prevRowsRef.current = new Map(list.map((row) => [row.id, row]));
        setDownloads(list);
        // The snapshot this replaces may be older than the last progress
        // tick (the two channels race). Clearing the fingerprint forces the
        // next tick to re-deliver instead of early-returning on a signature
        // that matches the pre-refresh state, which would strand the UI on
        // this possibly-stale list for as long as the counters stay static.
        lastSnapshotSigRef.current = null;
      }
    } catch (err) {
      // Engine not initialised yet. Ignore — the next progress event
      // will populate state.
      console.debug("[DownloadContext] refresh skipped:", err);
    }
  }, []);

  // Generation guard for concurrent history reloads (completion notify,
  // tab-mount refresh and remove all fire these): only the newest request
  // may commit, so a slow older response cannot overwrite fresher rows or
  // clear the loading flag while the newest request is still in flight.
  const historyLoadSeqRef = useRef(0);
  const refreshHistory = useCallback(async () => {
    const seq = ++historyLoadSeqRef.current;
    setHistoryLoading(true);
    try {
      const rows = await invoke<DownloadHistory[]>("download_history_get");
      if (seq === historyLoadSeqRef.current && Array.isArray(rows)) setHistory(rows);
    } catch (err) {
      // The history table may not exist yet on very first boot (the
      // backend creates it lazily). Non-fatal — the modal just shows
      // live downloads until the next refresh.
      console.error("[DownloadContext] download_history_get failed:", err);
    } finally {
      if (seq === historyLoadSeqRef.current) setHistoryLoading(false);
    }
  }, []);

  // Row actions must not capture progress state (or even a particular callback
  // instance). Ref-forwarding keeps pause/resume/remove/retry identities stable
  // for memoized completed and paused rows as the live list changes.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  refreshHistoryRef.current = refreshHistory;

  // One-shot startup hydration, constructed once per provider instance. The
  // scheduler below may register twice under StrictMode; both passes attach to
  // this same promise instead of repeating the keychain decrypt or snapshots.
  const startHydration = useCallback((): Promise<void> => {
    if (hydrationPromiseRef.current) return hydrationPromiseRef.current;

    const promise = (async () => {
      // Capture before the first await: a key edited while the settings
      // snapshot is pending must invalidate the older keychain response too.
      const keyRevision = debridKeyRevisionRef.current;
      // ── PULL every engine-affecting setting from the single authoritative
      // owner (the main process / SQLite). ─────────────────────────────────
      // localStorage is only a non-authoritative first-paint cache. Changes
      // travel back through `download_set_*`; startup syncs main → renderer.
      try {
        const remote = await invoke<DownloadSettingsSnapshot>("download_get_all_settings");
        if (hydratedMountedRef.current && remote && typeof remote === "object") {
          const applySetting = (key: HydratedSetting, apply: () => void) => {
            if (!editedSettingsRef.current.has(key)) apply();
          };

          // Speed limits (main stores `null` for "unlimited").
          applySetting("speedLimits", () => {
            const limits = speedLimitsFromSnapshot(remote);
            setSpeedLimitsState(limits);
            localStorage.setItem("gamelib-dl-limit-download-enabled", String(limits.downloadEnabled));
            localStorage.setItem("gamelib-dl-limit-download-value", String(limits.downloadValue));
            localStorage.setItem("gamelib-dl-limit-upload-enabled", String(limits.uploadEnabled));
            localStorage.setItem("gamelib-dl-limit-upload-value", String(limits.uploadValue));
            localStorage.setItem("gamelib-dl-limit-disable-upload", String(limits.disableUpload));
          });

          // Seeding (after-complete flag + global ratio/time caps).
          applySetting("seedAfterComplete", () => {
            const seedAfter = Boolean(remote.seedAfterComplete);
            setSeedAfterComplete(seedAfter);
            localStorage.setItem("gamelib-seed-after-complete", String(seedAfter));
          });
          applySetting("seedLimits", () => {
            const caps = {
              ratio: remote.seedRatioLimit ?? 0,
              minutes: remote.seedTimeLimitMinutes ?? 0,
            };
            setSeedLimitsState(caps);
            localStorage.setItem("gamelib-seed-ratio-limit", String(caps.ratio));
            localStorage.setItem("gamelib-seed-time-limit", String(caps.minutes));
          });

          // Transport preference.
          applySetting("transportUtp", () => {
            const utp = Boolean(remote.transportUtp);
            setTransportUtpState(utp);
            localStorage.setItem("gamelib-transport-utp", String(utp));
          });

          // Scheduler configuration.
          applySetting("schedulerConfig", () => {
            const scheduler = { ...DEFAULT_SCHEDULER_CONFIG, ...(remote.scheduler ?? {}) };
            setSchedulerConfigState(scheduler);
            localStorage.setItem("gamelib-download-scheduler", JSON.stringify(scheduler));
          });

          // Core download settings (multi-connection, segments, post actions).
          applySetting("downloadSettings", () => {
            const settings = { ...DEFAULT_DOWNLOAD_SETTINGS, ...(remote.settings ?? {}) };
            setDownloadSettingsState(settings);
            localStorage.setItem("gamelib-download-settings", JSON.stringify(settings));
          });

          // Debrid provider. The key itself is resolved below by
          // `hydrateDebridKey`, which also migrates the legacy plaintext copy.
          applySetting("debridProvider", () => {
            const prov = remote.debridProvider || "none";
            setDebridProviderState(prov);
            localStorage.setItem("gamelib-debrid-provider", prov);
          });
        }
      } catch (e) {
        console.debug("[DownloadContext] download settings snapshot unavailable:", e);
      }

      // Resolve the debrid API key: OS/keychain first, falling back to — and
      // migrating away from — the legacy plaintext localStorage copy. Nothing
      // is pushed to main here; its manager remains the engine-side owner.
      try {
        const key = await hydrateDebridKey(invoke);
        if (
          hydratedMountedRef.current &&
          debridKeyRevisionRef.current === keyRevision
        ) {
          setDebridApiKeyState(key);
        }
      } catch (e) {
        console.error("Failed to resolve initial debrid key:", e);
      }

      // A live progress event is newer than any one-shot snapshot. If one has
      // already arrived, skip the read entirely; if one arrives while the read
      // is in flight, discard the older response.
      if (!progressSeenRef.current) {
        try {
          const initial = await invoke<TorrentDownload[]>("torrent_get_all");
          if (
            hydratedMountedRef.current &&
            !progressSeenRef.current &&
            Array.isArray(initial)
          ) {
            const smoothed = smoothSnapshot(initial, speedStateRef, prevRowsRef);
            notifyCompletionsRef.current(smoothed);
            setDownloads(smoothed);
          }
        } catch (err) {
          // Common during the very first second of app boot before the engine
          // init task has run. The progress stream remains the fallback.
          console.debug("[DownloadContext] initial get_all skipped:", err);
        } finally {
          if (hydratedMountedRef.current) setLoading(false);
        }
      }

      // Load persistent history so completed/removed downloads still count
      // after they leave the active list. Best-effort on a fresh profile.
      if (hydratedMountedRef.current) await refreshHistory();
    })();

    hydrationPromiseRef.current = promise;
    return promise;
  }, [refreshHistory]);

  // ── Deferred startup hydration ──────────────────────────────────────
  useEffect(() => {
    hydratedMountedRef.current = true;
    let cancelReveal: (() => void) | void;

    cancelReveal = afterShellRevealed(() => {
      if (hydratedMountedRef.current) void startHydration();
    });

    return () => {
      hydratedMountedRef.current = false;
      if (typeof cancelReveal === "function") cancelReveal();
    };
  }, [startHydration]);

  const pauseDownload = useCallback(
    async (id: string) => {
      // Optimistic flip so the pause button becomes a resume button
      // instantly instead of waiting for the next 1 s progress tick.
      setDownloads((prev) =>
        prev.map((d) =>
          d.id === id
            ? { ...d, status: { kind: "paused" }, downloadSpeed: 0, uploadSpeed: 0 }
            : d,
        ),
      );
      try {
        await invoke("torrent_pause", { id });
      } catch (err) {
        void refreshRef.current();
        throw err;
      }
    },
    [],
  );

  const resumeDownload = useCallback(
    async (id: string) => {
      setDownloads((prev) =>
        prev.map((d) =>
          d.id === id ? { ...d, status: { kind: "downloading" }, downloadSpeed: 0 } : d,
        ),
      );
      try {
        await invoke("torrent_resume", { id });
      } catch (err) {
        void refreshRef.current();
        throw err;
      }
    },
    [],
  );

  const pauseAll = useCallback(async (): Promise<number> => {
    return await invoke<number>("torrent_pause_all");
  }, []);

  const resumeAll = useCallback(async (): Promise<number> => {
    return await invoke<number>("torrent_resume_all");
  }, []);

  const removeDownload = useCallback(
    async (id: string, deleteFiles = false) => {
      // Optimistic removal so the row disappears immediately; the
      // backend reconciles on the next tick.
      setDownloads((prev) => prev.filter((d) => d.id !== id));
      try {
        await invoke("torrent_remove", { id, deleteFiles });
        // The backend now records the removal in `download_history`;
        // reload so the stats modal reflects it right away.
        await refreshHistoryRef.current();
      } catch (err) {
        void refreshRef.current();
        throw err;
      }
    },
    [],
  );

  const selectSavePath = useCallback(async (): Promise<string | null> => {
    return await invoke<string | null>("torrent_select_save_path");
  }, []);

  // Write path for engine-affecting settings (speed/seed/transport/scheduler/
  // core settings/debrid): the IPC command is the authoritative write; the
  // localStorage writes below are only a synchronous first-paint cache mirror.
  // These are never read back as the source of truth — startup always PULLs
  // from main via `download_get_all_settings`.
  const setSpeedLimits = useCallback(async (next: DownloadSpeedLimits) => {
    editedSettingsRef.current.add("speedLimits");
    setSpeedLimitsState(next);
    localStorage.setItem("gamelib-dl-limit-download-enabled", String(next.downloadEnabled));
    localStorage.setItem("gamelib-dl-limit-download-value", String(next.downloadValue));
    localStorage.setItem("gamelib-dl-limit-upload-enabled", String(next.uploadEnabled));
    localStorage.setItem("gamelib-dl-limit-upload-value", String(next.uploadValue));
    localStorage.setItem("gamelib-dl-limit-disable-upload", String(next.disableUpload));
    try {
      await invoke("torrent_set_speed_limits", {
        downloadLimitKbps:
          next.downloadEnabled && next.downloadValue > 0 ? next.downloadValue : null,
        uploadLimitKbps:
          next.uploadEnabled && next.uploadValue > 0 ? next.uploadValue : null,
        disableUpload: next.disableUpload,
      });
    } catch (e) {
      console.warn("[DownloadContext] Failed to apply speed limits:", e);
    }
  }, []);

  // Genuinely local UI prefs — these have no main-process counterpart and
  // intentionally live only in localStorage.
  const setDefaultDownloadPath = useCallback((next: string) => {
    setDefaultDownloadPathState(next);
    if (!next) {
      localStorage.removeItem("gamelib-default-download-path");
    } else {
      localStorage.setItem("gamelib-default-download-path", next);
    }
  }, []);

  const setAlwaysAskPath = useCallback((next: boolean) => {
    setAlwaysAskPathState(next);
    localStorage.setItem("gamelib-download-always-ask-path", String(next));
  }, []);

  const setNotifyComplete = useCallback((next: boolean) => {
    setNotifyCompleteState(next);
    localStorage.setItem("gamelib-download-notify-complete", String(next));
  }, []);

  const setNotifyOs = useCallback((next: boolean) => {
    setNotifyOsState(next);
    localStorage.setItem("gamelib-download-notify-os", String(next));
  }, []);

  const setDebridProvider = useCallback((next: string) => {
    editedSettingsRef.current.add("debridProvider");
    setDebridProviderState(next);
    localStorage.setItem("gamelib-debrid-provider", next);
    void invoke("download_set_debrid_config", {
      provider: next,
      apikey: debridRef.current.apiKey,
    }).catch((e) => {
      console.warn("[DownloadContext] Failed to sync debrid provider:", e);
    });
  }, []);

  const setDebridApiKey = useCallback((next: string) => {
    debridKeyRevisionRef.current += 1;
    setDebridApiKeyState(next);
    void (async () => {
      // Durable copy goes to the OS keychain; the plaintext localStorage flag
      // is only a fallback for environments without one (web dev, private
      // mode). A verified keychain write clears the legacy mirror.
      const persisted = await persistDebridKey(invoke, next);
      if (persisted) {
        setLegacyDebridKey("");
      } else {
        setLegacyDebridKey(next);
      }
      await invoke("download_set_debrid_config", {
        provider: debridRef.current.provider,
        apikey: next,
      });
    })().catch((e) => {
      console.warn("[DownloadContext] Failed to sync debrid apikey:", e);
    });
  }, []);

  const updateSelectedFiles = useCallback(
    async (id: string, onlyFiles: number[]): Promise<void> => {
      // Optimistic flip so the per-file checkboxes respond immediately;
      // the backend recomputes totalSize on the next progress tick.
      setDownloads((prev) =>
        prev.map((d) =>
          d.id === id
            ? {
                ...d,
                files: d.files.map((f, i) => ({ ...f, selected: onlyFiles.includes(i) })),
              }
            : d,
        ),
      );
      // Debrid downloads filter their resolved file list on the backend;
      // torrents update librqbit's live selection directly.
      const kind = downloadsRef.current.find((d) => d.id === id)?.kind;
      if (kind === "debrid") {
        await invoke("debrid_update_only_files", { id, onlyFiles });
      } else {
        await invoke("torrent_update_only_files", { id, onlyFiles });
      }
    },
    [],
  );

  const openDownloadFolder = useCallback(async (id: string) => {
    await invoke("torrent_open_folder", { id });
  }, []);

  const setSeedConfig = useCallback(async (enabled: boolean) => {
    editedSettingsRef.current.add("seedAfterComplete");
    localStorage.setItem("gamelib-seed-after-complete", String(enabled));
    setSeedAfterComplete(enabled);
    await invoke("download_set_seed_config", { seedAfterComplete: enabled });
  }, []);

  const setSeeding = useCallback(async (id: string, seed: boolean) => {
    await invoke("download_set_seeding", { id, seed });
  }, []);

  const getTorrentDetail = useCallback(async (id: string) => {
    return await invoke<TorrentDetail>("download_torrent_detail", { id });
  }, []);

  const setTransportUtp = useCallback(async (next: boolean) => {
    editedSettingsRef.current.add("transportUtp");
    localStorage.setItem("gamelib-transport-utp", String(next));
    setTransportUtpState(next);
    await invoke("download_set_transport", { utp: next });
  }, []);

  const setSchedulerConfig = useCallback(async (next: SchedulerConfig) => {
    editedSettingsRef.current.add("schedulerConfig");
    setSchedulerConfigState(next);
    localStorage.setItem("gamelib-download-scheduler", JSON.stringify(next));
    await invoke("scheduler_set_config", { config: next });
  }, []);

  const scheduleDownload = useCallback(async (id: string, startAt: number | null) => {
    await invoke("download_set_schedule", { id, startAt });
  }, []);

  const retryDownload = useCallback(
    async (id: string) => {
      // Optimistic flip so the row leaves the error state immediately.
      setDownloads((prev) =>
        prev.map((d) =>
          d.id === id
            ? { ...d, status: { kind: "queued" }, downloadSpeed: 0, uploadSpeed: 0 }
            : d,
        ),
      );
      try {
        await invoke("download_retry", { id });
      } catch (err) {
        void refreshRef.current();
        throw err;
      }
    },
    [],
  );

  const retryAllFailed = useCallback(async (): Promise<number> => {
    const count = await invoke<number>("download_retry_all");
    await refreshRef.current();
    return count;
  }, []);

  const setPriority = useCallback(async (id: string, priority: number) => {
    setDownloads((prev) =>
      prev.map((d) => (d.id === id ? { ...d, priority } : d)),
    );
    await invoke("download_set_priority", { id, priority });
  }, []);

  const setSeedLimits = useCallback(async (next: DownloadSeedLimits) => {
    editedSettingsRef.current.add("seedLimits");
    setSeedLimitsState(next);
    localStorage.setItem("gamelib-seed-ratio-limit", String(next.ratio));
    localStorage.setItem("gamelib-seed-time-limit", String(next.minutes));
    try {
      await invoke("download_set_seed_limits", {
        ratio: next.ratio,
        minutes: next.minutes,
      });
    } catch (e) {
      console.warn("[DownloadContext] Failed to apply seed limits:", e);
    }
  }, []);

  const setDownloadSettings = useCallback(async (next: DownloadSettings) => {
    editedSettingsRef.current.add("downloadSettings");
    setDownloadSettingsState(next);
    localStorage.setItem("gamelib-download-settings", JSON.stringify(next));
    try {
      const applied = await invoke<DownloadSettings>("download_set_settings", {
        settings: next,
      });
      if (applied && typeof applied === "object") {
        setDownloadSettingsState(applied);
        localStorage.setItem("gamelib-download-settings", JSON.stringify(applied));
      }
    } catch (e) {
      console.warn("[DownloadContext] Failed to apply download settings:", e);
    }
  }, []);

  // ── Derived state ──────────────────────────────────────────────────
  // Each derived list keeps its previous array identity while its rows are
  // the same objects in the same order (the same trick `presenceDownloads`
  // below uses). A tick that only moves an *active* download would
  // otherwise hand `completedDownloads` a fresh array every 2 s, which
  // invalidates every memo keyed on it — e.g. the download modal's
  // already-downloaded index, and with it every memoized result row.
  const sortedRaw = useMemo(() => [...downloads].sort(sortDownloads), [downloads]);
  const sortedRef = useRef<TorrentDownload[]>(sortedRaw);
  if (!sameDownloadRows(sortedRef.current, sortedRaw)) {
    sortedRef.current = sortedRaw;
  }
  const sorted = sortedRef.current;
  const activeDownloadsRaw = useMemo(
    () => sorted.filter((d) => isActiveStatus(d.status)),
    [sorted],
  );
  const activeDownloadsRef = useRef<TorrentDownload[]>(activeDownloadsRaw);
  if (!sameDownloadRows(activeDownloadsRef.current, activeDownloadsRaw)) {
    activeDownloadsRef.current = activeDownloadsRaw;
  }
  const activeDownloads = activeDownloadsRef.current;
  const completedDownloadsRaw = useMemo(
    () => sorted.filter((d) => isCompletedStatus(d.status)),
    [sorted],
  );
  const completedDownloadsRef = useRef<TorrentDownload[]>(completedDownloadsRaw);
  if (!sameDownloadRows(completedDownloadsRef.current, completedDownloadsRaw)) {
    completedDownloadsRef.current = completedDownloadsRaw;
  }
  const completedDownloads = completedDownloadsRef.current;
  const activeCount = activeDownloads.length;

  const presenceCandidates = useMemo(
    () =>
      sorted.filter((download) =>
        PRESENCE_DOWNLOAD_STATUS_KINDS.has(download.status.kind),
      ),
    [sorted],
  );
  const presenceDownloadsRef = useRef<TorrentDownload[]>(presenceCandidates);
  if (!sameDownloadRows(presenceDownloadsRef.current, presenceCandidates)) {
    presenceDownloadsRef.current = presenceCandidates;
  }
  const presenceDownloads = presenceDownloadsRef.current;

  const liveValue = useMemo<DownloadLiveValue>(
    () => ({
      downloads: sorted,
      activeDownloads,
      completedDownloads,
      history,
      historyLoading,
      activeCount,
      loading,
    }),
    [sorted, activeDownloads, completedDownloads, history, historyLoading, activeCount, loading],
  );

  const historyValue = useMemo<DownloadHistoryValue>(
    () => ({ history, historyLoading, loading }),
    [history, historyLoading, loading],
  );

  const settingsValue = useMemo<DownloadSettingsValue>(
    () => ({
      seedAfterComplete,
      speedLimits,
      defaultDownloadPath,
      alwaysAskPath,
      notifyComplete,
      notifyOs,
      debridProvider,
      debridApiKey,
      schedulerConfig,
      seedLimits,
      downloadSettings,
      transportUtp,
    }),
    [
      seedAfterComplete,
      speedLimits,
      defaultDownloadPath,
      alwaysAskPath,
      notifyComplete,
      notifyOs,
      debridProvider,
      debridApiKey,
      schedulerConfig,
      seedLimits,
      downloadSettings,
      transportUtp,
    ],
  );

  // Every callback below is a stable `useCallback`, so this object is built
  // once per provider and never re-renders a consumer that only calls commands.
  const actionsValue = useMemo<DownloadActionsValue>(
    () => ({
      addDownload,
      addDirectDownload,
      addDebridDownload,
      startSelectedDownload,
      updateDirectDownloadUrl,
      pauseDownload,
      resumeDownload,
      pauseAll,
      resumeAll,
      removeDownload,
      selectSavePath,
      refresh,
      refreshHistory,
      updateSelectedFiles,
      openDownloadFolder,
      setSeedConfig,
      setSeeding,
      setSpeedLimits,
      setDefaultDownloadPath,
      setAlwaysAskPath,
      setNotifyComplete,
      setNotifyOs,
      setDebridProvider,
      setDebridApiKey,
      setSchedulerConfig,
      scheduleDownload,
      retryDownload,
      retryAllFailed,
      setPriority,
      setSeedLimits,
      setDownloadSettings,
      getTorrentDetail,
      setTransportUtp,
    }),
    [
      addDownload,
      addDirectDownload,
      addDebridDownload,
      startSelectedDownload,
      updateDirectDownloadUrl,
      pauseDownload,
      resumeDownload,
      pauseAll,
      resumeAll,
      removeDownload,
      selectSavePath,
      refresh,
      refreshHistory,
      updateSelectedFiles,
      openDownloadFolder,
      setSeedConfig,
      setSeeding,
      setSpeedLimits,
      setDefaultDownloadPath,
      setAlwaysAskPath,
      setNotifyComplete,
      setNotifyOs,
      setDebridProvider,
      setDebridApiKey,
      setSchedulerConfig,
      scheduleDownload,
      retryDownload,
      retryAllFailed,
      setPriority,
      setSeedLimits,
      setDownloadSettings,
      getTorrentDetail,
      setTransportUtp,
    ],
  );

  // Merged view for the original `useDownloads()` API. Existing call sites keep
  // working unchanged; hot consumers adopt the narrow hooks instead.
  const value = useMemo<DownloadContextValue>(
    () => ({ ...liveValue, ...settingsValue, ...actionsValue }),
    [liveValue, settingsValue, actionsValue],
  );

  return (
    <DownloadContext.Provider value={value}>
      <DownloadLiveContext.Provider value={liveValue}>
        <DownloadSettingsContext.Provider value={settingsValue}>
          <DownloadActionsContext.Provider value={actionsValue}>
            <ActiveDownloadCountContext.Provider value={activeCount}>
              <PresenceDownloadsContext.Provider value={presenceDownloads}>
                <DownloadHistoryContext.Provider value={historyValue}>
                  {children}
                </DownloadHistoryContext.Provider>
              </PresenceDownloadsContext.Provider>
            </ActiveDownloadCountContext.Provider>
          </DownloadActionsContext.Provider>
        </DownloadSettingsContext.Provider>
      </DownloadLiveContext.Provider>
    </DownloadContext.Provider>
  );
}

/**
 * Consume the download context. Throws if no provider is mounted,
 * which is the same convention every other context in this app
 * follows (GameContext, WishlistContext, ToastContext).
 */
export function useDownloads(): DownloadContextValue {
  const ctx = useContext(DownloadContext);
  if (!ctx) {
    throw new Error("useDownloads must be used within a DownloadProvider");
  }
  return ctx;
}

/**
 * Lightweight hook for callers that only need the active-download
 * count (e.g. the TopNav badge). Subscribes to the narrow count-only
 * context, so it re-renders only when the number actually changes and
 * not on every 2 s progress tick. Returns 0 when no provider is mounted.
 */
export function useActiveDownloadCount(): number {
  return useContext(ActiveDownloadCountContext);
}

/**
 * Commands only (identity-stable). Menus, rows and modals that just pause /
 * resume / remove a download should use this instead of `useDownloads()` so an
 * unrelated progress tick cannot re-render them.
 */
export function useDownloadActions(): DownloadActionsValue {
  const ctx = useContext(DownloadActionsContext);
  if (!ctx) {
    throw new Error("useDownloadActions must be used within a DownloadProvider");
  }
  return ctx;
}

/**
 * Preferences only. A settings screen that edits speed limits or seeding uses
 * this so the live progress stream never re-renders its form.
 */
export function useDownloadSettings(): DownloadSettingsValue {
  const ctx = useContext(DownloadSettingsContext);
  if (!ctx) {
    throw new Error("useDownloadSettings must be used within a DownloadProvider");
  }
  return ctx;
}

/**
 * Live list only. This is the one surface a progress tick invalidates; keep it
 * to components that actually paint rows or totals.
 */
export function useDownloadLive(): DownloadLiveValue {
  const ctx = useContext(DownloadLiveContext);
  if (!ctx) {
    throw new Error("useDownloadLive must be used within a DownloadProvider");
  }
  return ctx;
}

/**
 * Persistent-ledger slice only. Re-renders when history (or the initial
 * loading flag) changes, not on live progress ticks — the History tab and
 * source-reliability derivation consume history exclusively.
 */
export function useDownloadHistory(): DownloadHistoryValue {
  const ctx = useContext(DownloadHistoryContext);
  if (!ctx) {
    throw new Error("useDownloadHistory must be used within a DownloadProvider");
  }
  return ctx;
}

/**
 * Presence-only download slice. Re-renders for advertised work (downloading,
 * fetching metadata, queued) but not for completed items or history changes.
 * Returns an empty list outside a provider so presence remains inert in tests.
 */
export function usePresenceDownloads(): TorrentDownload[] {
  return useContext(PresenceDownloadsContext);
}

// Re-export the status helpers so existing call sites can pull
// them from the same module as the rest of the download API.
export { getStatusError, isActiveStatus, isCompletedStatus };
export type { DownloadStatus, TorrentDownload };
