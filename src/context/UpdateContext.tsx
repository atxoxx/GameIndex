import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useLanguage } from "./LanguageContext";

const LS_AUTO_CHECK_UPDATES = "gamelib.auto_check_updates";

export type InstallMode =
  | "nsis"
  | "portable"
  | "appimage"
  | "deb"
  | "dev"
  | "unsupported";

/** Resolved by `updater_install_info`: how this build receives updates. */
export interface UpdaterInstallInfo {
  mode: InstallMode;
  /** Exact `latest.json` platforms key to request; null when none exists. */
  target: string | null;
}

const INSTALL_MODES: readonly InstallMode[] = [
  "nsis",
  "portable",
  "appimage",
  "deb",
  "dev",
  "unsupported",
];

export function isInstallMode(value: unknown): value is InstallMode {
  return typeof value === "string" && INSTALL_MODES.includes(value as InstallMode);
}

/** Installed bundles update through `tauri-plugin-updater`; portable uses
 * the custom download/swap path. Dev/unsupported builds have no channel. */
export function isPluginManaged(mode: InstallMode): boolean {
  return mode === "nsis" || mode === "appimage" || mode === "deb";
}

export function installModeLabelKey(mode: InstallMode): string {
  switch (mode) {
    case "portable":
      return "updater.modePortable";
    case "nsis":
      return "updater.modeInstalled";
    case "appimage":
      return "updater.modeAppImage";
    case "deb":
      return "updater.modeDeb";
    case "unsupported":
      return "updater.modeUnsupported";
    default:
      return "updater.modeDev";
  }
}

/** Explainer shown next to an available update; null for modes that never
 * surface one (dev/unsupported). */
export function installModeHintKey(mode: InstallMode): string | null {
  switch (mode) {
    case "portable":
      return "updater.portableHint";
    case "nsis":
      return "updater.installedHint";
    case "appimage":
      return "updater.appimageHint";
    case "deb":
      return "updater.debHint";
    default:
      return null;
  }
}

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "ready"
  | "error"
  | "restarting";

export interface UpdateInfo {
  version: string;
  body?: string;
  date?: string;
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
}

export interface UpdateContextValue {
  installMode: InstallMode;
  autoCheckUpdates: boolean;
  setAutoCheckUpdates: (enabled: boolean) => void;
  status: UpdateStatus;
  updateInfo: UpdateInfo | null;
  error: string | null;
  progress: UpdateProgress;
  lastCheckedAt: number | null;
  checkForUpdates: (manual?: boolean) => Promise<void>;
  installUpdate: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  applyUpdate: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  skipVersion: () => void;
  snoozeUpdate: (hours?: number) => void;
  showModal: boolean;
  setShowModal: (show: boolean) => void;
  showUpdateNotification: boolean;
  dismissUpdateNotification: () => void;
  openUpdateModal: () => void;
}

// Tagged events the Rust `portable_update_download` command emits over a Channel.
type PortableDownloadEvent =
  | { event: "Started"; data: { contentLength?: number } }
  | { event: "Progress"; data: { downloaded: number; total?: number } }
  | { event: "Finished"; data: null };

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0s";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

const UpdateContext = createPersistentContext<UpdateContextValue | null>("__gamelib_update_context__", null);

export function UpdateProvider({ children }: { children: ReactNode }) {
  const { t } = useLanguage();
  // Latest translator behind a ref: keying `checkForUpdates` (and the
  // hourly auto-check effect that depends on it) on `t` would tear down
  // and re-arm the timer — firing a fresh check 3s later — on every
  // language switch. Error copy still resolves in the active language.
  const tRef = useRef(t);
  tRef.current = t;

  const [installInfo, setInstallInfo] = useState<UpdaterInstallInfo | null>(null);
  // Until `updater_install_info` resolves the safe default has no channel,
  // so an early auto-check can never request another platform's artifact.
  const installMode: InstallMode = installInfo?.mode ?? "dev";
  const [autoCheckUpdates, setAutoCheckUpdatesState] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(LS_AUTO_CHECK_UPDATES);
      return raw !== null ? raw === "true" : true;
    } catch {
      return true;
    }
  });

  const [status, setStatus] = useState<UpdateStatus>("idle");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<UpdateProgress>({
    downloaded: 0,
    total: 0,
    percent: 0,
    speedBytesPerSec: 0,
    etaSeconds: null,
  });
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [showModal, setShowModal] = useState<boolean>(false);
  // Non-intrusive banner shown when an auto-check finds an update; the
  // modal is reserved for manual checks and user-invoked views.
  const [showUpdateNotification, setShowUpdateNotification] = useState(false);

  // Raw plugin-updater Update object; kept `any` (the plugin's TS surface is unstable).
  const [updateObj, setUpdateObj] = useState<any>(null);

  // Portable artifact details from the update manifest + staged download path.
  const [portableUrl, setPortableUrl] = useState<string | null>(null);
  const [portableSignature, setPortableSignature] = useState<string | null>(null);
  const [portableSha256, setPortableSha256] = useState<string | null>(null);
  const [portableSize, setPortableSize] = useState<number | null>(null);
  const [portableFileName, setPortableFileName] = useState<string | null>(null);
  const [stagedPath, setStagedPath] = useState<string | null>(null);

  // Last progress event (ts/bytes) + smoothed speed (EMA, alpha 0.3).
  const speedRef = useRef({ lastTime: 0, lastBytes: 0, ema: 0 });

  // Mirrors `status` for the hourly auto-check guard, without making the
  // callback's identity depend on the state (which would re-arm the timer).
  const statusRef = useRef<UpdateStatus>("idle");
  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const setAutoCheckUpdates = useCallback((enabled: boolean) => {
    setAutoCheckUpdatesState(enabled);
    try {
      localStorage.setItem(LS_AUTO_CHECK_UPDATES, String(enabled));
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Resolve how this build receives updates on mount. Each mode maps to
  // exactly one published artifact, so Linux never requests the Windows
  // installer (or vice versa).
  useEffect(() => {
    invoke<UpdaterInstallInfo>("updater_install_info")
      .then((info) => {
        if (!isInstallMode(info?.mode)) return;
        setInstallInfo({
          mode: info.mode,
          target: typeof info.target === "string" ? info.target : null,
        });
      })
      .catch(() => {
        // Command unavailable (dev/stub) — stay in the no-channel default.
      });
  }, []);

  const clearUpdate = useCallback(() => {
    setUpdateObj(null);
    setUpdateInfo(null);
    setPortableUrl(null);
    setPortableSignature(null);
    setPortableSha256(null);
    setPortableSize(null);
    setPortableFileName(null);
    setStagedPath(null);
    setShowUpdateNotification(false);
  }, []);

  const checkForUpdates = useCallback(
    async (manual = false) => {
      // Background (auto) checks skip out when a result is already known
      // or a check/install is in flight, so the hourly timer doesn't
      // re-notify or flicker the banner while an update is on screen.
      if (!manual) {
        const inFlight: UpdateStatus[] = [
          "checking",
          "available",
          "downloading",
          "ready",
          "restarting",
        ];
        if (inFlight.includes(statusRef.current)) {
          return;
        }
      }

      setStatus("checking");
      setError(null);
      setLastCheckedAt(Date.now());

      // Dev builds ship no updater artifacts.
      if (!installInfo || installInfo.mode === "dev") {
        clearUpdate();
        setStatus("up-to-date");
        return;
      }

      // Bundles without a published artifact (e.g. a bare Linux binary)
      // cannot self-update. Manual checks explain why, auto-checks stay quiet.
      if (!installInfo.target) {
        clearUpdate();
        if (manual) {
          setError(tRef.current("updater.errorNoArtifact"));
          setStatus("error");
        } else {
          setStatus("up-to-date");
        }
        return;
      }

      const { target, mode } = installInfo;
      const isPortable = mode === "portable";

      try {
        const { check } = await import("@tauri-apps/plugin-updater");
        const update = await check({ target });

        if (update && update.available) {
          // Auto-checks respect persisted user gates; manual checks bypass them.
          if (!manual && isPortable) {
            try {
              if (localStorage.getItem("gamelib.skipped_version") === update.version) {
                clearUpdate();
                setStatus("up-to-date");
                return;
              }
              const snoozedUntil = Number(
                localStorage.getItem("gamelib.update_snoozed_until") ?? 0,
              );
              if (snoozedUntil > 0 && Date.now() < snoozedUntil) {
                clearUpdate();
                setStatus("up-to-date");
                return;
              }
            } catch {
              // Ignore storage errors
            }
          }

          setUpdateObj(update);
          setUpdateInfo({
            version: update.version,
            body: update.body || undefined,
            date: update.date || undefined,
          });

          // Extract the portable artifact (url + hash) from the raw manifest.
          if (isPortable) {
            const manifest = update.rawJson as {
              platforms?: Record<
                string,
                {
                  url?: string;
                  signature?: string;
                  sha256?: string | null;
                  size?: number | null;
                  fileName?: string | null;
                }
              >;
            };
            const artifact = manifest.platforms?.[target];
            const hash = artifact?.sha256 ?? artifact?.signature ?? null;
            if (artifact?.url && hash) {
              setPortableUrl(artifact.url);
              setPortableSignature(artifact.signature ?? hash);
              setPortableSha256(hash);
              setPortableSize(typeof artifact.size === "number" ? artifact.size : null);
              setPortableFileName(artifact.fileName ?? null);
            } else {
              setStatus("error");
              setError(tRef.current("updater.errorNoArtifact"));
              return;
            }
          }

          setStatus("available");
          if (manual) {
            setShowModal(true);
            setShowUpdateNotification(false);
          } else {
            setShowUpdateNotification(true);
          }
        } else {
          clearUpdate();
          setStatus("up-to-date");
        }
      } catch (e: any) {
        console.warn("[AutoUpdater] Check failed:", e);
        const errMsg = typeof e === "string" ? e : e?.message || "Failed to check for updates";

        // GitHub has no published release/latest.json yet (404/invalid JSON).
        if (
          errMsg.includes("Could not fetch a valid release JSON") ||
          errMsg.includes("404") ||
          errMsg.includes("NotFound")
        ) {
          clearUpdate();
          setStatus("up-to-date");
          if (manual) setError("No release published on GitHub yet.");
        } else if (
          errMsg.includes("TargetsNotFound") ||
          errMsg.includes("targets not found") ||
          errMsg.includes("no artifact")
        ) {
          // Release exists but carries no artifact for this install type.
          clearUpdate();
          setStatus("up-to-date");
        } else {
          setError(errMsg);
          setStatus("error");
        }
      }
    },
    [installInfo, clearUpdate],
  );

  // Shared portable download: drives progress + speed/ETA, stages the file on success.
  const portableDownload = useCallback(async (): Promise<string | null> => {
    if (!portableUrl || !portableSignature) return null;
    setStatus("downloading");
    setError(null);
    setProgress({ downloaded: 0, total: 0, percent: 0, speedBytesPerSec: 0, etaSeconds: null });
    speedRef.current = { lastTime: 0, lastBytes: 0, ema: 0 };

    const channel = new Channel<PortableDownloadEvent>((event) => {
      if (event.event === "Started") {
        const total = event.data.contentLength ?? 0;
        setProgress((p) => ({ ...p, total }));
      } else if (event.event === "Progress") {
        const now = Date.now();
        const total = event.data.total ?? 0;
        const downloaded = event.data.downloaded;
        const ref = speedRef.current;

        let speed = ref.ema;
        if (ref.lastTime > 0 && now > ref.lastTime) {
          const deltaBytes = downloaded - ref.lastBytes;
          const deltaSecs = (now - ref.lastTime) / 1000;
          const instant = deltaBytes / deltaSecs;
          speed = ref.ema === 0 ? instant : ref.ema * 0.7 + instant * 0.3;
        }
        ref.lastTime = now;
        ref.lastBytes = downloaded;
        ref.ema = speed;

        const percent = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
        const etaSeconds = speed > 0 && total > downloaded ? (total - downloaded) / speed : null;
        setProgress({ downloaded, total, percent, speedBytesPerSec: speed, etaSeconds });
      } else if (event.event === "Finished") {
        setProgress((p) => ({ ...p, percent: 100 }));
      }
    });

    try {
      const result = await invoke<{ path: string; sizeBytes: number }>(
        "portable_update_download",
        {
          url: portableUrl,
          signature: portableSignature,
          sha256: portableSha256,
          sizeBytes: portableSize,
          fileName: portableFileName,
          onEvent: channel,
        },
      );
      setStagedPath(result.path);
      if (result.sizeBytes > 0) {
        setProgress((p) => ({ ...p, total: result.sizeBytes, percent: 100 }));
      }
      return result.path;
    } catch (e: any) {
      const errMsg = typeof e === "string" ? e : e?.message || "";
      if (errMsg.includes("cancelled")) {
        setStatus("up-to-date");
      } else if (errMsg.includes("verification")) {
        setStatus("error");
        setError(tRef.current("updater.errorVerification"));
      } else {
        setStatus("error");
        setError(errMsg);
      }
      return null;
    }
  }, [portableUrl, portableSignature, portableSha256, portableSize, portableFileName]);

  const portableApply = useCallback((path: string) => {
    setStatus("restarting");
    // Fire-and-forget: the app process exits shortly after.
    void invoke("portable_update_apply", { stagedPath: path, relaunch: true }).catch(() => {});
  }, []);

  const installUpdate = useCallback(async () => {
    if (isPluginManaged(installMode)) {
      if (!updateObj) return;
      setStatus("downloading");
      setError(null);
      setProgress({ downloaded: 0, total: 0, percent: 0, speedBytesPerSec: 0, etaSeconds: null });

      try {
        let downloaded = 0;
        let total = 0;

        await updateObj.downloadAndInstall((event: any) => {
          if (event.event === "Started") {
            total = event.data?.contentLength || event.data?.total || 0;
          } else if (event.event === "Progress") {
            // The Tauri plugin reports deltas; the Electron updater reports the
            // absolute transferred byte count, so prefer that when present.
            const absolute = event.data?.downloaded;
            downloaded =
              typeof absolute === "number"
                ? absolute
                : downloaded + (event.data?.chunkLength || 0);
            if (typeof event.data?.total === "number" && event.data.total > 0) {
              total = event.data.total;
            }
            const percent =
              total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
            setProgress({ downloaded, total, percent, speedBytesPerSec: 0, etaSeconds: null });
          } else if (event.event === "Finished") {
            setProgress({
              downloaded: total,
              total,
              percent: 100,
              speedBytesPerSec: 0,
              etaSeconds: null,
            });
          }
        });

        setStatus("ready");
        try {
          const { relaunch } = await import("@tauri-apps/plugin-process");
          await relaunch();
        } catch {
          window.location.reload();
        }
      } catch (e: any) {
        console.error("[AutoUpdater] Download/Install failed:", e);
        const errMsg =
          typeof e === "string" ? e : e?.message || "Failed to download and install update";
        setError(errMsg);
        setStatus("error");
      }
      return;
    }

    // portable: download, then apply immediately.
    if (!updateObj || !portableUrl) return;
    const path = await portableDownload();
    if (path) portableApply(path);
  }, [installMode, updateObj, portableUrl, portableDownload, portableApply]);

  const downloadUpdate = useCallback(async () => {
    if (isPluginManaged(installMode)) {
      // The plugin buffers the whole artifact in memory; a background
      // download isn't supported, so fall back to install-now.
      await installUpdate();
      return;
    }
    if (!updateObj || !portableUrl) return;
    await portableDownload();
  }, [installMode, updateObj, portableUrl, installUpdate, portableDownload]);

  const applyUpdate = useCallback(async () => {
    if (isPluginManaged(installMode)) {
      // Dead-but-harmless on Windows (the installer already relaunched);
      // required on Linux, where the plugin replaced the bundle in place.
      try {
        const { relaunch } = await import("@tauri-apps/plugin-process");
        await relaunch();
      } catch {
        window.location.reload();
      }
      return;
    }
    if (stagedPath) portableApply(stagedPath);
  }, [installMode, stagedPath, portableApply]);

  const cancelDownload = useCallback(async () => {
    if (installMode === "portable") {
      try {
        await invoke("portable_update_cancel");
      } catch {
        // Already finished or cancelled.
      }
      setStatus("idle");
    }
    // plugin-managed: no-op (the download is in-memory inside downloadAndInstall).
  }, [installMode]);

  const dismissUpdateNotification = useCallback(() => {
    setShowUpdateNotification(false);
  }, []);

  const openUpdateModal = useCallback(() => {
    setShowUpdateNotification(false);
    setShowModal(true);
  }, []);

  const skipVersion = useCallback(() => {
    if (!updateInfo?.version) return;
    try {
      localStorage.setItem("gamelib.skipped_version", updateInfo.version);
    } catch {
      // Ignore storage errors
    }
    setShowModal(false);
    setShowUpdateNotification(false);
    setStatus("up-to-date");
  }, [updateInfo]);

  const snoozeUpdate = useCallback((hours = 24) => {
    try {
      localStorage.setItem(
        "gamelib.update_snoozed_until",
        String(Date.now() + hours * 3600_000),
      );
    } catch {
      // Ignore storage errors
    }
    setShowModal(false);
    setShowUpdateNotification(false);
    setStatus("up-to-date");
  }, []);

  useEffect(() => {
    if (!autoCheckUpdates) return;

    // First check fires shortly after launch (so `installMode` has
    // resolved), then re-check hourly in the background for new releases.
    let interval: number | undefined;
    const initial = window.setTimeout(() => {
      void checkForUpdates(false);
      interval = window.setInterval(() => {
        // Skip the hourly re-check while the window is hidden (minimized
        // to the tray): there is no UI to surface an update on, and the
        // fetch wakes the network and JSON parsing for nothing. The next
        // visible tick catches up.
        if (document.hidden) return;
        void checkForUpdates(false);
      }, 60 * 60 * 1000);
    }, 3000);

    return () => {
      window.clearTimeout(initial);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, [autoCheckUpdates, checkForUpdates]);

  const contextValue = useMemo(() => ({
    installMode,
    autoCheckUpdates,
    setAutoCheckUpdates,
    status,
    updateInfo,
    error,
    progress,
    lastCheckedAt,
    checkForUpdates,
    installUpdate,
    downloadUpdate,
    applyUpdate,
    cancelDownload,
    skipVersion,
    snoozeUpdate,
    showModal,
    setShowModal,
    showUpdateNotification,
    dismissUpdateNotification,
    openUpdateModal,
  }), [
    installMode,
    autoCheckUpdates,
    setAutoCheckUpdates,
    status,
    updateInfo,
    error,
    progress,
    lastCheckedAt,
    checkForUpdates,
    installUpdate,
    downloadUpdate,
    applyUpdate,
    cancelDownload,
    skipVersion,
    snoozeUpdate,
    showModal,
    setShowModal,
    showUpdateNotification,
    dismissUpdateNotification,
    openUpdateModal,
  ]);

  return (
    <UpdateContext.Provider value={contextValue}>
      {children}
    </UpdateContext.Provider>
  );
}

export function useUpdate() {
  const ctx = useContext(UpdateContext);
  if (!ctx) {
    throw new Error("useUpdate must be used within an UpdateProvider");
  }
  return ctx;
}
