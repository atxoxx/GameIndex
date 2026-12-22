import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Activity,
  Bell,
  Camera,
  Circle,
  Clapperboard,
  Clock,
  Cpu,
  Download,
  Gauge,
  MemoryStick,
  Mic,
  Monitor,
  MonitorPlay,
  Sliders,
  StickyNote,
  Thermometer,
  Timer,
  Trophy,
  Video,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import {
  DEFAULT_OVERLAY_SETTINGS,
  PANEL_WIDGETS,
  TICKER_WIDGETS,
  normalizeOverlaySettings,
  type AudioDeviceList,
  type ClipInfo,
  type OverlayCorner,
  type OverlaySettings,
} from "../../context/OverlayContext";
import { Button, Skeleton } from "../../components/ui";
import { TICKER_LAYOUTS, DENSITY_OPTIONS, normalizeDensity, normalizeTickerLayout } from "../../components/overlay/overlayLayout";
import {
  OverlayFieldChips,
  OverlayFieldSlider,
  OverlayFieldToggle,
} from "../../components/overlay/settings/fields";
import {
  capabilityNoteKey,
  type OverlayCapabilities,
} from "../../components/overlay/overlayCapabilities";
import { OverlayIcon } from "./settingsIcons";
import SettingsSection from "./SettingsSection";
import SettingsToggleCard from "./SettingsToggleCard";
import "../../styles/overlay-settings.css";

/** Recorder engine status returned by `capture_get_engine`. */
interface CaptureEngineStatus {
  supported: boolean;
  /** Raw ffmpeg probe result; absent in older mocks/builds. */
  ffmpegSupported?: boolean;
  backend: "ffmpeg" | "electron" | "wgc" | null;
  ffmpeg: string | null;
  ffprobe: string | null;
  version: string | null;
  reason: string | null;
  source: "settings" | "managed" | "bundled" | "path" | null;
  configuredPath: string | null;
  managedDir: string | null;
  canInstall: boolean;
  platform: "windows" | "linux" | "macos" | "other";
  installing: boolean;
  captureExclusion: boolean;
  systemAudio: boolean;
  hardwareEncoder: string | null;
  updateAvailable: boolean;
}

/** Payload of the `capture:ffmpeg-progress` event. */
interface FfmpegInstallProgress {
  phase: string;
  receivedBytes?: number;
  totalBytes?: number;
  percent?: number;
  url?: string;
  /** Bytes already on disk when a partial download is resumed. */
  resumedFrom?: number;
}

const ENGINE_SOURCE_KEYS: Record<string, string> = {
  settings: "settings.overlay.engineSourceSettings",
  managed: "settings.overlay.engineSourceManaged",
  bundled: "settings.overlay.engineSourceBundled",
  path: "settings.overlay.engineSourcePath",
};

/** Folder settings that have a native "Browse…" picker. */
const FOLDER_TITLE_KEYS = {
  screenshotFolder: "settings.overlay.screenshotFolder",
  videoFolder: "settings.overlay.videoFolder",
} as const;

type FolderField = keyof typeof FOLDER_TITLE_KEYS;

/** Explicit i18n keys per background mode (kept static so audit:i18n sees them). */
const BG_KEYS: Record<"glass" | "solid" | "dim", string> = {
  glass: "overlay.settings.bgGlass",
  solid: "overlay.settings.bgSolid",
  dim: "overlay.settings.bgDim",
};

const TICKER_LABELS: Record<string, string> = {
  fps: "overlay.metric.fps",
  cpu: "overlay.metric.cpu",
  gpu: "overlay.metric.gpu",
  cpuTemp: "overlay.metric.cpuTemp",
  gpuTemp: "overlay.metric.gpuTemp",
  ram: "overlay.metric.ram",
  sparkline: "overlay.ticker.sparkline",
  session: "overlay.widget.session",
  mic: "overlay.ticker.mic",
  record: "overlay.ticker.record",
  replay: "overlay.ticker.replay",
  screenshot: "overlay.action.screenshot",
  // New keys: English literals (no i18n entries yet).
  gameName: "settings.overlay.tickerGameName",
  sessionClock: "settings.overlay.tickerSessionClock",
  wallClock: "settings.overlay.tickerWallClock",
  frametime: "settings.overlay.tickerFrametime",
  vram: "settings.overlay.tickerVram",
  downloadSpeed: "settings.overlay.tickerDownloadSpeed",
};

function tickerSettingLabel(key: string, t: (k: string) => string): string {
  const entry = TICKER_LABELS[key];
  if (!entry) return key;
  return entry.startsWith("overlay.") || entry.startsWith("settings.") ? t(entry) : entry;
}

const PANEL_LABELS: Record<string, string> = {
  session: "overlay.widget.session",
  performance: "overlay.widget.performance",
  achievements: "overlay.widget.achievements",
  downloads: "overlay.widget.downloads",
  notifications: "overlay.widget.notifications",
  notes: "overlay.widget.notes",
  captures: "overlay.widget.captures",
  recording: "overlay.widget.recording",
  timer: "overlay.widget.timer",
  settings: "overlay.widget.settings",
  guides: "settings.overlay.panelGuides",
};

function tickerIcon(key: string) {
  switch (key) {
    case "fps":
      return <Gauge />;
    case "cpu":
      return <Cpu />;
    case "gpu":
      return <Monitor />;
    case "cpuTemp":
    case "gpuTemp":
      return <Thermometer />;
    case "ram":
      return <MemoryStick />;
    case "sparkline":
      return <Activity />;
    case "mic":
      return <Mic />;
    case "record":
      return <Circle />;
    case "replay":
      return <Clapperboard />;
    case "screenshot":
      return <Camera />;
    default:
      return <Clock />;
  }
}

function panelIcon(key: string) {
  switch (key) {
    case "performance":
      return <Activity />;
    case "achievements":
      return <Trophy />;
    case "downloads":
      return <Download />;
    case "notifications":
      return <Bell />;
    case "notes":
      return <StickyNote />;
    case "captures":
      return <Camera />;
    case "recording":
      return <Video />;
    case "timer":
      return <Timer />;
    case "settings":
      return <Sliders />;
    default:
      return <Clock />;
  }
}

const CORNERS: { id: OverlayCorner; labelKey: string }[] = [
  { id: "top-left", labelKey: "settings.overlay.corner.topLeft" },
  { id: "top-right", labelKey: "settings.overlay.corner.topRight" },
  { id: "bottom-left", labelKey: "settings.overlay.corner.bottomLeft" },
  { id: "bottom-right", labelKey: "settings.overlay.corner.bottomRight" },
];

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "OS"]);

/** Build a Tauri accelerator string from a keydown, or null for modifiers. */
function acceleratorFromEvent(event: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Super");
  const key = event.key === " " ? "Space" : event.key;
  if (!key) return null;
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join("+");
}

/** Format a clip duration as `m:ss` for the inline test-recording result. */
function formatClipDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** Friendly name for the encoder ffmpeg reported (e.g. `h264_nvenc`). */
function encoderLabel(encoder: string): string {
  const id = encoder.toLowerCase();
  if (id.includes("nvenc")) return "NVENC";
  if (id.includes("qsv")) return "Quick Sync";
  if (id.includes("amf")) return "AMF";
  if (id.includes("videotoolbox")) return "VideoToolbox";
  if (id.includes("vaapi")) return "VA-API";
  if (id.includes("264")) return "x264";
  return encoder;
}

/**
 * OverlayTab — Settings → Overlay. Configures the in-game HUD: the master
 * toggle, the global hotkey, screen corner, opacity, and which widgets the
 * ticker and panel show. Discrete edits autosave through
 * `overlay_save_settings`; the hotkey goes through `overlay_set_hotkey` so a
 * conflicting binding is surfaced instead of silently persisted.
 */
export default function OverlayTab() {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const [settings, setSettings] = useState<OverlaySettings | null>(null);
  const [audioDevices, setAudioDevices] = useState<AudioDeviceList>({
    output: [],
    input: [],
  });
  const [nativeBlurSupported, setNativeBlurSupported] = useState(false);
  const [capabilities, setCapabilities] = useState<OverlayCapabilities | null>(
    null,
  );
  const [recordingField, setRecordingField] = useState<
    "toggle" | "screenshot" | "video" | "replay" | null
  >(null);
  const [engine, setEngine] = useState<CaptureEngineStatus | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);
  const [installActive, setInstallActive] = useState(false);
  const [ffmpegProgress, setFfmpegProgress] =
    useState<FfmpegInstallProgress | null>(null);
  const [testClipBusy, setTestClipBusy] = useState(false);
  const [testClip, setTestClip] = useState<ClipInfo | null>(null);
  const [folderPicking, setFolderPicking] = useState<FolderField | null>(null);
  const hydratedRef = useRef(false);
  const applyHotkeyRef = useRef<(accelerator: string) => void>(() => {});
  // Local edits not yet persisted. The backend broadcasts `overlay:settings`
  // on every save (including the in-HUD settings widget and `set_hotkey`),
  // and this tab holds a full-settings snapshot — without tracking our own
  // pending edits an HUD edit could be reverted by our stale autosave, or
  // our autosave could clobber something the user just changed here.
  const pendingRef = useRef<Partial<OverlaySettings>>({});
  // JSON of the last payload we sent, so the broadcast echo of our own save
  // is recognized instead of scheduling a redundant re-save.
  const lastSentRef = useRef<string | null>(null);

  const update = useCallback((patch: Partial<OverlaySettings>) => {
    pendingRef.current = { ...pendingRef.current, ...patch };
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const toggleWidget = useCallback(
    (field: "tickerWidgets" | "panelWidgets", key: string, on: boolean) => {
      setSettings((prev) => {
        if (!prev) return prev;
        const current = prev[field];
        const next = on
          ? Array.from(new Set([...current, key]))
          : current.filter((k) => k !== key);
        pendingRef.current = { ...pendingRef.current, [field]: next };
        return { ...prev, [field]: next };
      });
    },
    [],
  );

  // Load once; keep defaults if the backend is unavailable.
  useEffect(() => {
    let disposed = false;
    invoke<OverlaySettings>("overlay_get_settings")
      .then((value) => {
        if (!disposed) setSettings(normalizeOverlaySettings(value));
      })
      .catch((err) => {
        if (disposed) return;
        setSettings(DEFAULT_OVERLAY_SETTINGS);
        showToast(
          t("settings.overlay.loadFailed", { error: String(err) }),
          "error",
        );
      });
    return () => {
      disposed = true;
    };
  }, [showToast, t]);

  // Enumerate audio endpoints for the device dropdowns.
  useEffect(() => {
    let disposed = false;
    invoke<AudioDeviceList>("capture_list_audio_devices")
      .then((list) => {
        if (!disposed && list) {
          setAudioDevices({
            output: list.output ?? [],
            input: list.input ?? [],
          });
        }
      })
      .catch(() => {
        /* unsupported platform */
      });
    return () => {
      disposed = true;
    };
  }, []);

  // Recorder engine (ffmpeg) status + install progress. The status is
  // best-effort: a non-Electron dev build simply has no command.
  useEffect(() => {
    let disposed = false;
    const fetchEngine = () => {
      invoke<CaptureEngineStatus>("capture_get_engine")
        .then((value) => {
          if (!disposed && value) setEngine(value);
        })
        .catch(() => {
          /* no Tauri runtime */
        });
    };
    fetchEngine();
    // The update check is deliberately non-blocking in the backend (a slow
    // mirror must not delay Settings), so ask once more after it lands.
    const updateProbe = window.setTimeout(fetchEngine, 3_000);
    let unlisten: (() => void) | undefined;
    try {
      listen<FfmpegInstallProgress>("capture:ffmpeg-progress", (event) => {
        if (!disposed) setFfmpegProgress(event.payload ?? null);
      })
        .then((fn) => {
          if (disposed) {
            fn();
            return;
          }
          unlisten = fn;
        })
        .catch(() => {
          /* no Tauri runtime */
        });
    } catch {
      /* no Tauri runtime */
    }
    return () => {
      disposed = true;
      window.clearTimeout(updateProbe);
      unlisten?.();
    };
  }, []);

  const installEngine = useCallback(() => {
    setInstallActive(true);
    setFfmpegProgress(null);
    invoke<CaptureEngineStatus>("capture_install_ffmpeg")
      .then((value) => {
        if (value) setEngine(value);
      })
      .catch((err) => showToast(String(err), "error"))
      .finally(() => {
        setInstallActive(false);
        setFfmpegProgress(null);
      });
  }, [showToast]);

  const pickEngine = useCallback(() => {
    setEngineBusy(true);
    invoke<CaptureEngineStatus | null>("capture_pick_ffmpeg_path")
      .then((value) => {
        // A cancelled dialog leaves the current engine untouched.
        if (value) {
          setEngine(value);
          // Keep the tab's settings snapshot in step: the next autosave sends
          // the whole payload and would otherwise write back the old path.
          update({ videoFfmpegPath: value.configuredPath });
        }
      })
      .catch((err) => showToast(String(err), "error"))
      .finally(() => setEngineBusy(false));
  }, [showToast, update]);

  const setEnginePath = useCallback(
    (path: string | null) => {
      setEngineBusy(true);
      invoke<CaptureEngineStatus>("capture_set_ffmpeg_path", { path })
        .then((value) => {
          if (value) {
            setEngine(value);
            update({ videoFfmpegPath: value.configuredPath });
          }
        })
        .catch((err) => showToast(String(err), "error"))
        .finally(() => setEngineBusy(false));
    },
    [showToast, update],
  );

  const recheckEngine = useCallback(() => {
    setEngineBusy(true);
    invoke<CaptureEngineStatus>("capture_recheck_ffmpeg")
      .then((value) => {
        if (value) setEngine(value);
      })
      .catch((err) => showToast(String(err), "error"))
      .finally(() => setEngineBusy(false));
  }, [showToast]);

  // Record a real short take so the user can confirm the encoder, audio and
  // output folder before their first actual gameplay recording.
  const recordTestClip = useCallback(() => {
    setTestClipBusy(true);
    invoke<ClipInfo | null>("capture_record_test_clip", { seconds: 5 })
      .then((clip) => {
        if (clip) setTestClip(clip);
      })
      .catch((err) => showToast(String(err), "error"))
      .finally(() => setTestClipBusy(false));
  }, [showToast]);

  const openTestClipFolder = useCallback(
    (path: string) => {
      void invoke("capture_open_clip_folder", { path }).catch((err) =>
        showToast(String(err), "error"),
      );
    },
    [showToast],
  );

  // Native folder picker for the capture output directories. A cancelled
  // dialog returns null and leaves the current value untouched.
  const browseFolder = useCallback(
    (field: FolderField, current: string | null) => {
      setFolderPicking(field);
      invoke<string | null>("overlay_pick_directory", {
        title: t(FOLDER_TITLE_KEYS[field]),
        defaultPath: current || null,
      })
        .then((path) => {
          if (path) update({ [field]: path } as Partial<OverlaySettings>);
        })
        .catch((err) => showToast(String(err), "error"))
        .finally(() => setFolderPicking(null));
    },
    [showToast, t, update],
  );

  // Whether the platform offers a native window backdrop (real blur).
  useEffect(() => {
    let disposed = false;
    invoke<OverlayCapabilities>("overlay_capabilities")
      .then((value) => {
        if (!disposed && value) setCapabilities(value);
      })
      .catch(() => {
        /* no Tauri runtime / older build */
      });
    invoke<boolean>("overlay_native_blur_supported")
      .then((value) => {
        if (!disposed) setNativeBlurSupported(Boolean(value));
      })
      .catch(() => {
        /* no Tauri runtime */
      });
    return () => {
      disposed = true;
    };
  }, []);

  // Capture-hotkey bindings are best-effort in the backend; surface a failure
  // instead of leaving the user wondering why the key does nothing.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    try {
      listen<{ accelerator?: string }>("overlay:hotkey-error", (event) => {
        showToast(
          t("settings.overlay.captureHotkeyFailed", {
            accelerator: event.payload?.accelerator ?? "",
          }),
          "error",
        );
      })
        .then((fn) => {
          if (cancelled) {
            fn();
            return;
          }
          unlisten = fn;
        })
        .catch(() => {
          /* no Tauri runtime */
        });
    } catch {
      /* no Tauri runtime */
    }
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [showToast, t]);

  // Debounced autosave for every discrete edit (skip the initial hydrate).
  useEffect(() => {
    if (!settings) return;
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      return;
    }
    // The broadcast of our own just-persisted payload arrives back as a state
    // update; re-saving it would only generate one more round-trip.
    if (lastSentRef.current !== null && lastSentRef.current === JSON.stringify(settings)) {
      return;
    }
    const snapshot = settings;
    const timer = setTimeout(() => {
      lastSentRef.current = JSON.stringify(snapshot);
      pendingRef.current = {};
      void invoke("overlay_save_settings", { settings: snapshot }).catch((err) =>
        showToast(
          t("settings.overlay.saveFailed", { error: String(err) }),
          "error",
        ),
      );
    }, 500);
    return () => clearTimeout(timer);
  }, [settings, showToast, t]);

  // The HUD (and anything else) persists settings through the backend, which
  // broadcasts them here. Merge the broadcast OVER our not-yet-saved local
  // edits so the two writers can't silently revert each other, and clear any
  // autosave timer that carried a stale snapshot.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<OverlaySettings>("overlay:settings", (event) => {
      if (!event.payload || !hydratedRef.current) return;
      const incoming = normalizeOverlaySettings(event.payload);
      if (lastSentRef.current !== null && lastSentRef.current === JSON.stringify(incoming)) {
        return; // our own save echoed back — nothing to rebase
      }
      setSettings((prev) => {
        const next = { ...incoming, ...pendingRef.current };
        if (prev && JSON.stringify(next) === JSON.stringify(prev)) return prev;
        return next;
      });
    })
      .then((fn) => {
        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => {
        /* no Tauri runtime */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Hotkey re-registration: a failure keeps the previous binding.
  const applyHotkey = useCallback(
    (accelerator: string) => {
      invoke<OverlaySettings>("overlay_set_hotkey", { accelerator })
        .then((next) => {
          setSettings(normalizeOverlaySettings(next));
          showToast(
            t("settings.overlay.hotkeySaved", { accelerator }),
            "success",
          );
        })
        .catch((err) =>
          showToast(
            t("settings.overlay.hotkeyFailed", {
              accelerator,
              error: String(err),
            }),
            "error",
          ),
        );
    },
    [showToast, t],
  );
  applyHotkeyRef.current = applyHotkey;

  // Capture the next key combination while recording a binding. The overlay
  // toggle goes through `overlay_set_hotkey` (which validates conflicts); the
  // capture bindings are plain settings that autosave through
  // `overlay_save_settings`.
  useEffect(() => {
    if (!recordingField) return;
    const CAPTURE_FIELDS: Record<string, keyof OverlaySettings> = {
      screenshot: "screenshotHotkey",
      video: "videoHotkey",
      replay: "replayHotkey",
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecordingField(null);
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (!accelerator) return;
      const field = recordingField;
      setRecordingField(null);
      if (field === "toggle") {
        applyHotkeyRef.current(accelerator);
      } else {
        update({ [CAPTURE_FIELDS[field]]: accelerator } as Partial<OverlaySettings>);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingField, update]);

  if (!settings) {
    return (
      <SettingsSection
        id="overlay-general"
        helpArticle="overlay"
        className="overlay-settings-section"
        icon={<OverlayIcon />}
        title={t("settings.overlay.sectionQuickStart")}
        desc={t("settings.overlay.quickStartDesc")}
      >
        <Skeleton shape="rect" height="6em" />
      </SettingsSection>
    );
  }

  const installing = installActive || Boolean(engine?.installing);
  const installPercent =
    ffmpegProgress?.phase === "download" &&
    ffmpegProgress.percent !== undefined
      ? Math.round(ffmpegProgress.percent)
      : null;
  // Capture method picked in Advanced → Video capture. Defaults to FFmpeg so
  // older persisted settings (or a backend without the field) keep working.
  const captureBackend = settings.videoCaptureBackend ?? "ffmpeg";
  // WGC is a Windows-only API; while the engine probe is still pending treat
  // the platform as unknown and keep the option selectable.
  const wgcAvailable = engine === null || engine.platform === "windows";
  // Test recording follows the selected engine: FFmpeg needs the probed
  // binary (reported separately from the selected-backend status, so switching
  // engines doesn't leave a stale "ready" state), Electron MediaRecorder is
  // built in, and WGC is Windows-only.
  const ffmpegReady = engine?.ffmpegSupported ?? Boolean(engine?.supported);
  const engineReady =
    captureBackend === "ffmpeg"
      ? ffmpegReady
      : captureBackend === "wgc"
        ? wgcAvailable
        : true;
  const captureBackendOptionClass = (id: "ffmpeg" | "electron" | "wgc") =>
    `overlay-capture-backend-option${captureBackend === id ? " active" : ""}${
      id === "wgc" && !wgcAvailable ? " is-unavailable" : ""
    }`;
  // A resumed download keeps the bytes already on disk; telling the user
  // makes an otherwise oddly fast start look intentional.
  const resumingInstall =
    ffmpegProgress?.phase === "download" &&
    (ffmpegProgress.resumedFrom ?? 0) > 0;
  const engineProgressText = resumingInstall
    ? installPercent !== null
      ? `${t("settings.overlay.engineResuming")} ${installPercent}%`
      : t("settings.overlay.engineResuming")
    : ffmpegProgress?.phase === "download"
      ? t("settings.overlay.engineDownloading", {
          percent: installPercent ?? 0,
        })
      : ffmpegProgress?.phase === "extract"
        ? t("settings.overlay.engineExtracting")
        : ffmpegProgress?.phase === "verify"
          ? t("settings.overlay.engineVerifying")
          : t("settings.overlay.engineInstalling");

  return (
    <>
      <SettingsSection
        id="overlay-general"
        helpArticle="overlay"
        className="overlay-settings-section"
        icon={<OverlayIcon />}
        title={t("settings.overlay.sectionQuickStart")}
        desc={t("settings.overlay.quickStartDesc")}
        actions={
          <span
            className={`overlay-settings-status${settings.enabled ? "" : " overlay-settings-status--off"}`}
            role="status"
          >
            {t(
              settings.enabled
                ? "settings.overlay.statusEnabled"
                : "settings.overlay.statusDisabled",
            )}
          </span>
        }
      >
        <div className="overlay-settings-quick-grid">
          <SettingsToggleCard
            id="setting-overlay-enabled"
            title={t("settings.overlay.enable")}
            desc={t("settings.overlay.enableHint")}
            checked={settings.enabled}
            onChange={(on) => update({ enabled: on })}
          />

          <div className="hw-card" id="setting-overlay-hotkey">
            <div className="hw-card-head">
              <label className="hw-card-label">
                {t("settings.overlay.hotkey")}
              </label>
              <span className="hw-card-value">{settings.hotkey}</span>
            </div>
            <p className="hw-card-help">{t("settings.overlay.hotkeyDesc")}</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                setRecordingField((f) => (f === "toggle" ? null : "toggle"))
              }
              aria-label={t("settings.overlay.aria.hotkey")}
            >
              {recordingField === "toggle"
                ? t("settings.overlay.hotkeyRecording")
                : t("settings.overlay.hotkeyRecord")}
            </Button>
          </div>

          <div className="hw-card">
            <div className="hw-card-head">
              <label className="hw-card-label">
                {t("settings.overlay.corner")}
              </label>
            </div>
            <p className="hw-card-help">{t("settings.overlay.cornerDesc")}</p>
            <OverlayFieldChips
              className="settings-segmented hw-seg hw-seg--quad"
              role="group"
              ariaLabel={t("settings.overlay.aria.corner")}
              options={CORNERS.map((corner) => ({
                id: corner.id,
                label: t(corner.labelKey),
              }))}
              value={settings.corner}
              onChange={(corner) => update({ corner })}
            />
          </div>

          {capabilities ? (
            <p
              className="hw-card-help overlay-settings-capability"
              data-testid="overlay-capability-note"
            >
              {t(capabilityNoteKey(capabilities))}
            </p>
          ) : null}
        </div>
      </SettingsSection>

      <SettingsSection
        id="overlay-appearance"
        helpArticle="overlay"
        className="overlay-settings-section"
        icon={<Sliders />}
        title={t("settings.overlay.sectionAppearance")}
        desc={t("settings.overlay.appearanceDesc")}
      >
        <div className="overlay-settings-grid">
          <OverlayFieldSlider
            className="hw-card"
            infoClassName="hw-card-head"
            labelAs="label"
            labelClassName="hw-card-label"
            valueClassName="hw-card-value"
            inputClassName="hw-range"
            ariaLabel={t("settings.overlay.aria.opacity")}
            help={
              <p className="hw-card-help">{t("settings.overlay.opacityDesc")}</p>
            }
            label={t("settings.overlay.opacity")}
            display={`${Math.round(settings.opacity * 100)}%`}
            value={settings.opacity}
            min={0.2}
            max={1}
            step={0.05}
            onChange={(opacity) =>
              update({
                opacity,
                tickerAutoDimOpacity: Math.min(
                  settings.tickerAutoDimOpacity ??
                    DEFAULT_OVERLAY_SETTINGS.tickerAutoDimOpacity ??
                    0.45,
                  opacity,
                ),
              })
            }
          />

          <div className="hw-card">
            <div className="hw-card-head">
              <label className="hw-card-label">
                {t("settings.overlay.layout")}
              </label>
            </div>
            <p className="hw-card-help">{t("settings.overlay.layoutDesc")}</p>
            <OverlayFieldChips
              className="settings-segmented hw-seg overlay-settings-layout-choices"
              chipClassName="overlay-layout-choice"
              role="group"
              ariaLabel={t("settings.overlay.aria.layout")}
              options={TICKER_LAYOUTS.map((option) => ({
                id: option.id,
                title: t(option.hintKey),
                content: (
                  <>
                    <span
                      className={`overlay-layout-preview overlay-layout-preview--${option.id}`}
                      aria-hidden="true"
                    >
                      {option.id === "strip" ? (
                        <>
                          <span />
                          <span />
                        </>
                      ) : (
                        <>
                          <span />
                          <span />
                          <span />
                        </>
                      )}
                    </span>
                    <span>{t(option.labelKey)}</span>
                  </>
                ),
              }))}
              value={normalizeTickerLayout(settings.tickerLayout)}
              onChange={(tickerLayout) => update({ tickerLayout })}
            />
          </div>

          <div className="hw-card overlay-settings-span-full">
            <div className="hw-card-head">
              <label className="hw-card-label">
                {t("settings.overlay.density")}
              </label>
            </div>
            <p className="hw-card-help">{t("settings.overlay.densityDesc")}</p>
            <OverlayFieldChips
              className="settings-segmented hw-seg"
              role="group"
              ariaLabel={t("settings.overlay.aria.density")}
              options={DENSITY_OPTIONS.map((option) => ({
                id: option.id,
                label: t(option.labelKey),
                title: t(option.hintKey),
              }))}
              value={normalizeDensity(settings.panelDensity)}
              onChange={(panelDensity) => update({ panelDensity })}
            />
          </div>

          <div className="hw-card overlay-settings-span-full">
            <div className="hw-card-head">
              <label className="hw-card-label">
                {t("settings.overlay.background")}
              </label>
            </div>
            <p className="hw-card-help">{t("settings.overlay.backgroundDesc")}</p>
            <OverlayFieldChips
              className="settings-segmented hw-seg"
              role="group"
              ariaLabel={t("settings.overlay.aria.background")}
              options={(["glass", "solid", "dim"] as const).map((mode) => ({
                id: mode,
                label: t(BG_KEYS[mode]),
              }))}
              value={settings.backgroundStyle ?? "glass"}
              onChange={(backgroundStyle) => update({ backgroundStyle })}
            />

            <div className="overlay-settings-subgrid">
              {(settings.backgroundStyle ?? "glass") === "glass" &&
                nativeBlurSupported && (
                  <OverlayFieldToggle
                    className="overlay-toggle-item"
                    label={t("overlay.settings.nativeBlur")}
                    checked={settings.nativeBlur ?? true}
                    onChange={(nativeBlur) => update({ nativeBlur })}
                  />
                )}

              {(settings.backgroundStyle ?? "glass") === "glass" &&
                !(
                  nativeBlurSupported &&
                  (settings.nativeBlur ?? true) &&
                  !settings.reduceEffects
                ) && (
                  <OverlayFieldSlider
                    infoClassName="hw-card-head"
                    labelAs="label"
                    labelClassName="hw-card-label"
                    valueClassName="hw-card-value"
                    inputClassName="hw-range"
                    ariaLabel={t("overlay.settings.bgBlur")}
                    label={t("overlay.settings.bgBlur")}
                    display={`${Math.round(settings.backgroundBlur ?? 14)}px`}
                    value={settings.backgroundBlur ?? 14}
                    min={0}
                    max={30}
                    step={1}
                    onChange={(backgroundBlur) => update({ backgroundBlur })}
                  />
                )}

              <OverlayFieldSlider
                infoClassName="hw-card-head"
                labelAs="label"
                labelClassName="hw-card-label"
                valueClassName="hw-card-value"
                inputClassName="hw-range"
                ariaLabel={t("overlay.settings.bgOpacity")}
                label={t("overlay.settings.bgOpacity")}
                display={`${Math.round((settings.backgroundOpacity ?? 0.72) * 100)}%`}
                value={settings.backgroundOpacity ?? 0.72}
                min={0.2}
                max={1}
                step={0.02}
                onChange={(backgroundOpacity) => update({ backgroundOpacity })}
              />
            </div>
          </div>

          <div className="overlay-settings-span-full">
            <SettingsToggleCard
              title={t("overlay.settings.reduceEffects")}
              desc={t("settings.overlay.reduceEffectsDesc")}
              checked={settings.reduceEffects ?? false}
              onChange={(on) => update({ reduceEffects: on })}
            />
          </div>

          <SettingsToggleCard
            title={t("overlay.settings.highContrast")}
            desc={t("settings.overlay.highContrastDesc")}
            checked={settings.highContrast ?? false}
            onChange={(on) => update({ highContrast: on })}
          />

          <OverlayFieldSlider
            className="hw-card"
            infoClassName="hw-card-head"
            labelAs="label"
            labelClassName="hw-card-label"
            valueClassName="hw-card-value"
            inputClassName="hw-range"
            help={
              <p className="hw-card-help">
                {t("settings.overlay.textScaleDesc")}
              </p>
            }
            label={t("overlay.settings.textScale")}
            display={`${Math.round((settings.textScale ?? 1) * 100)}%`}
            value={settings.textScale ?? 1}
            min={0.9}
            max={1.4}
            step={0.05}
            onChange={(textScale) => update({ textScale })}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        id="overlay-widgets"
        helpArticle="overlay"
        className="overlay-settings-section"
        icon={<OverlayIcon />}
        title={t("settings.overlay.sectionWidgets")}
        desc={t("settings.overlay.widgetsDesc")}
      >
        <div className="overlay-settings-widget-grid">
          <section
            className="hw-card overlay-settings-widget-card"
            aria-labelledby="overlay-ticker-widgets-title"
          >
            <div className="hw-pane-head">
              <h3 className="hw-pane-title" id="overlay-ticker-widgets-title">
                {t("settings.overlay.tickerWidgets")}
              </h3>
              <p className="hw-pane-desc">
                {t("settings.overlay.tickerWidgetsDesc")}
              </p>
            </div>
            <div className="hw-metric-grid">
              {TICKER_WIDGETS.map((key) => {
                const on = settings.tickerWidgets.includes(key);
                return (
                  <label
                    key={key}
                    className={"hw-metric" + (on ? " on" : "")}
                    data-on={on}
                  >
                    <span className="hw-metric-icon" aria-hidden>
                      {tickerIcon(key)}
                    </span>
                    <span className="hw-metric-label">{tickerSettingLabel(key, t)}</span>
                    <span className="hw-metric-switch">
                      <input
                        type="checkbox"
                        checked={on}
                        aria-label={tickerSettingLabel(key, t)}
                        onChange={(event) =>
                          toggleWidget("tickerWidgets", key, event.target.checked)
                        }
                      />
                      <span className="hw-metric-knob" aria-hidden="true" />
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          <section
            className="hw-card overlay-settings-widget-card"
            aria-labelledby="overlay-panel-widgets-title"
          >
            <div className="hw-pane-head">
              <h3 className="hw-pane-title" id="overlay-panel-widgets-title">
                {t("settings.overlay.panelWidgets")}
              </h3>
              <p className="hw-pane-desc">{t("settings.overlay.panelWidgetsDesc")}</p>
            </div>
            <div className="hw-metric-grid">
              {PANEL_WIDGETS.map((key) => {
                const on = settings.panelWidgets.includes(key);
                return (
                  <label
                    key={key}
                    className={"hw-metric" + (on ? " on" : "")}
                    data-on={on}
                  >
                    <span className="hw-metric-icon" aria-hidden>
                      {panelIcon(key)}
                    </span>
                    <span className="hw-metric-label">{t(PANEL_LABELS[key])}</span>
                    <span className="hw-metric-switch">
                      <input
                        type="checkbox"
                        checked={on}
                        aria-label={t(PANEL_LABELS[key])}
                        onChange={(event) =>
                          toggleWidget("panelWidgets", key, event.target.checked)
                        }
                      />
                      <span className="hw-metric-knob" aria-hidden="true" />
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        </div>
      </SettingsSection>

      <SettingsSection
        id="overlay-capture"
        helpArticle="capture"
        className="overlay-settings-section"
        icon={<Camera />}
        title={t("settings.overlay.sectionCaptureBasics")}
        desc={t("settings.overlay.captureBasicsDesc")}
      >
        <div className="overlay-settings-stack">
          <div className="overlay-settings-grid">
            <div className="hw-card" id="setting-screenshot-hotkey">
              <div className="hw-card-head">
                <label className="hw-card-label">
                  {t("settings.overlay.screenshotHotkey")}
                </label>
                <span className="hw-card-value">
                  {settings.screenshotHotkey || "—"}
                </span>
              </div>
              <p className="hw-card-help">
                {t("settings.overlay.screenshotHotkeyDesc")}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  setRecordingField((f) =>
                    f === "screenshot" ? null : "screenshot",
                  )
                }
              >
                {recordingField === "screenshot"
                  ? t("settings.overlay.hotkeyRecording")
                  : t("settings.overlay.hotkeyRecord")}
              </Button>
            </div>

            <SettingsToggleCard
              id="setting-overlay-video-enabled"
              title={t("settings.overlay.videoEnable")}
              desc={t("settings.overlay.videoEnableHint")}
              checked={settings.videoEnabled}
              onChange={(on) => update({ videoEnabled: on })}
            />
          </div>

          <div className="hw-duo">
            <div className="hw-card" id="setting-video-hotkey">
              <div className="hw-card-head">
                <label className="hw-card-label">
                  {t("settings.overlay.videoHotkey")}
                </label>
                <span className="hw-card-value">
                  {settings.videoHotkey || "—"}
                </span>
              </div>
              <p className="hw-card-help">
                {t("settings.overlay.videoHotkeyDesc")}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  setRecordingField((f) => (f === "video" ? null : "video"))
                }
              >
                {recordingField === "video"
                  ? t("settings.overlay.hotkeyRecording")
                  : t("settings.overlay.hotkeyRecord")}
              </Button>
            </div>

            <div className="hw-card">
              <div className="hw-card-head">
                <label className="hw-card-label">
                  {t("settings.overlay.replayHotkey")}
                </label>
                <span className="hw-card-value">
                  {settings.replayHotkey || "—"}
                </span>
              </div>
              <p className="hw-card-help">
                {t("settings.overlay.replayHotkeyDesc")}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  setRecordingField((f) => (f === "replay" ? null : "replay"))
                }
              >
                {recordingField === "replay"
                  ? t("settings.overlay.hotkeyRecording")
                  : t("settings.overlay.hotkeyRecord")}
              </Button>
            </div>
          </div>

          <div className="overlay-settings-grid">
            {captureBackend === "ffmpeg" ? (
              <div className="hw-card">
                <div className="hw-card-head">
                  <label className="hw-card-label">
                    {t("settings.overlay.engineTitle")}
                  </label>
                  <div className="overlay-settings-inline-actions">
                      {engine?.updateAvailable ? (
                        <span className="hw-card-value">
                          {t("settings.overlay.engineUpdateAvailable")}
                        </span>
                      ) : null}
                      {engine ? (
                        <span className="hw-card-value">
                          {engineReady
                            ? t("settings.overlay.engineReady")
                            : t("settings.overlay.engineMissing")}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <p className="hw-card-help">{t("settings.overlay.engineDesc")}</p>

                  {installing ? (
                    <p className="hw-card-help overlay-settings-progress">
                      {engineProgressText}
                    </p>
                  ) : null}

                  <div className="overlay-settings-actions">
                    {engine && engine.platform !== "windows" ? (
                      <p className="hw-card-help">
                        {t("settings.overlay.engineWindowsOnly")}
                      </p>
                    ) : (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!engine || installing || engineBusy || !engine.canInstall}
                        onClick={installEngine}
                      >
                        {installing
                          ? installPercent !== null
                            ? t("settings.overlay.engineDownloading", {
                                percent: installPercent,
                              })
                            : t("settings.overlay.engineInstalling")
                          : engine?.updateAvailable
                            ? t("settings.overlay.engineUpdate")
                            : t("settings.overlay.engineInstall")}
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={installing || engineBusy}
                      onClick={pickEngine}
                    >
                      {t("settings.overlay.enginePick")}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={installing || engineBusy}
                      onClick={recheckEngine}
                    >
                      {t("settings.overlay.engineRecheck")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="hw-card">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {captureBackend === "electron"
                        ? t("settings.overlay.electronSettingsTitle")
                        : t("settings.overlay.wgcSettingsTitle")}
                    </label>
                  </div>
                  <p className="hw-card-help">
                    {captureBackend === "electron"
                      ? t("settings.overlay.electronSettingsDesc")
                      : t("settings.overlay.wgcSettingsDesc")}
                  </p>
                </div>
              )}

              <div className="hw-card">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.testRecordingTitle")}
                    </label>
                    {testClip ? (
                      <span className="hw-card-value">
                        {formatClipDuration(testClip.durationMs)}
                      </span>
                    ) : null}
                  </div>
                  <p className="hw-card-help">
                    {t("settings.overlay.testRecordingDesc")}
                  </p>
                  <div className="overlay-settings-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      isLoading={testClipBusy}
                      disabled={!engineReady || testClipBusy}
                      onClick={recordTestClip}
                    >
                      {testClipBusy
                        ? t("settings.overlay.testRecordingBusy")
                        : t("settings.overlay.testRecordingStart")}
                    </Button>
                    {testClip ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={testClipBusy}
                        onClick={() => openTestClipFolder(testClip.filePath)}
                      >
                        {t("settings.overlay.testRecordingOpen")}
                      </Button>
                    ) : null}
                  </div>
                  {testClip ? (
                    <p
                      className="hw-card-help overlay-settings-result"
                      title={testClip.filePath}
                    >
                      {t("settings.overlay.testRecordingDone", {
                        file: testClip.fileName,
                        duration: formatClipDuration(testClip.durationMs),
                      })}
                    </p>
                  ) : null}
                </div>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="overlay-behavior"
        helpArticle="overlay"
        advanced
        className="overlay-settings-section"
        icon={<Sliders />}
        title={t("settings.overlay.sectionBehavior")}
        desc={t("settings.overlay.behaviorDesc")}
      >
        <div className="overlay-settings-grid">
          <SettingsToggleCard
            title={t("overlay.settings.clickThrough")}
            desc={t("overlay.settings.clickThroughDesc")}
            checked={settings.tickerClickThrough ?? false}
            disabled={capabilities ? !capabilities.clickThrough : false}
            onChange={(on) => update({ tickerClickThrough: on })}
          />

          <SettingsToggleCard
            title={t("settings.overlay.tickerAutoDim")}
            desc={t("settings.overlay.tickerAutoDimDesc")}
            checked={(settings.tickerAutoDimSeconds ?? 0) > 0}
            onChange={(enabled) =>
              update({ tickerAutoDimSeconds: enabled ? 5 : 0 })
            }
          />

          <OverlayFieldSlider
            className="hw-card"
            infoClassName="hw-card-head"
            labelAs="label"
            labelClassName="hw-card-label"
            valueClassName="hw-card-value"
            inputClassName="hw-range"
            ariaLabel={t("settings.overlay.tickerAutoDimOpacity")}
            help={
              <p className="hw-card-help">
                {t("settings.overlay.tickerAutoDimOpacityDesc")}
              </p>
            }
            label={t("settings.overlay.tickerAutoDimOpacity")}
            display={`${Math.round((settings.tickerAutoDimOpacity ?? 0.45) * 100)}%`}
            value={settings.tickerAutoDimOpacity ?? 0.45}
            min={0.1}
            max={Math.max(0.1, settings.opacity)}
            step={0.05}
            onChange={(tickerAutoDimOpacity) => update({ tickerAutoDimOpacity })}
          />

          <div className="hw-card overlay-settings-action-card">
            <div className="hw-card-head">
              <label className="hw-card-label">
                {t("overlay.settings.resetSize")}
              </label>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                update({
                  tickerWidth: DEFAULT_OVERLAY_SETTINGS.tickerWidth,
                  tickerHeight: DEFAULT_OVERLAY_SETTINGS.tickerHeight,
                  panelWidth: DEFAULT_OVERLAY_SETTINGS.panelWidth,
                  panelHeight: DEFAULT_OVERLAY_SETTINGS.panelHeight,
                  posX: null,
                  posY: null,
                });
                void invoke("overlay_set_corner", { corner: settings.corner });
              }}
            >
              {t("overlay.settings.resetSize")}
            </Button>
          </div>

          <SettingsToggleCard
            title={t("settings.overlay.showTemps")}
            desc={t("settings.overlay.showTempsDesc")}
            checked={settings.showTemps}
            onChange={(on) => update({ showTemps: on })}
          />

          <SettingsToggleCard
            title={t("settings.overlay.showGraphs")}
            desc={t("settings.overlay.showGraphsDesc")}
            checked={settings.showGraphs}
            onChange={(on) => update({ showGraphs: on })}
          />

          <SettingsToggleCard
            title={t("overlay.settings.detectCurrentGame")}
            desc={t("settings.overlay.detectCurrentGameDesc")}
            checked={settings.detectCurrentGame ?? true}
            onChange={(on) => update({ detectCurrentGame: on })}
          />

          <SettingsToggleCard
            title={t("overlay.settings.achievementNotifications")}
            desc={t("overlay.settings.achievementNotificationsDesc")}
            checked={settings.achievementNotifications ?? true}
            onChange={(on) => update({ achievementNotifications: on })}
          />

          <OverlayFieldSlider
            className="hw-card"
            infoClassName="hw-card-head"
            labelAs="label"
            labelClassName="hw-card-label"
            valueClassName="hw-card-value"
            inputClassName="hw-range"
            help={
              <p className="hw-card-help">
                {t("overlay.settings.achievementDurationDesc")}
              </p>
            }
            label={t("overlay.settings.achievementDuration")}
            display={`${settings.achievementToastSeconds ?? 6}s`}
            value={settings.achievementToastSeconds ?? 6}
            min={2}
            max={20}
            step={1}
            onChange={(achievementToastSeconds) =>
              update({ achievementToastSeconds })
            }
          />

          <SettingsToggleCard
            title={t("overlay.settings.achievementSound")}
            desc={t("overlay.settings.achievementSoundDesc")}
            checked={settings.achievementToastSound ?? false}
            onChange={(on) => update({ achievementToastSound: on })}
          />

          <SettingsToggleCard
            title={t("settings.overlay.lockHud")}
            desc={t("settings.overlay.lockHudDesc")}
            checked={settings.hudLocked ?? false}
            onChange={(on) => update({ hudLocked: on })}
          />

          <SettingsToggleCard
            title={t("settings.overlay.panelGuides")}
            desc={t("settings.overlay.guidesDesc")}
            checked={settings.guidesEnabled ?? true}
            onChange={(on) => update({ guidesEnabled: on })}
          />

          <OverlayFieldSlider
            className="hw-card"
            infoClassName="hw-card-head"
            labelAs="label"
            labelClassName="hw-card-label"
            valueClassName="hw-card-value"
            inputClassName="hw-range"
            help={
              <p className="hw-card-help">
                {t("settings.overlay.pollIntervalDesc")}
              </p>
            }
            label={t("settings.overlay.pollInterval")}
            display={`${settings.pollIntervalMs} ms`}
            value={settings.pollIntervalMs}
            min={250}
            max={5000}
            step={250}
            onChange={(pollIntervalMs) => update({ pollIntervalMs })}
          />

          <div className="hw-card">
            <div className="hw-card-head">
              <label className="hw-card-label">{t("settings.overlay.panelFocusOnOpen")}</label>
            </div>
            <OverlayFieldChips
              className="settings-segmented hw-seg"
              role="group"
              ariaLabel={t("settings.overlay.panelFocusOnOpen")}
              options={[
                { id: "always", label: t("settings.overlay.hotkeyGateAlways") },
                { id: "never", label: t("settings.overlay.panelFocusNever") },
              ]}
              value={settings.panelFocusMode ?? "always"}
              onChange={(panelFocusMode) => update({ panelFocusMode })}
            />
          </div>

          <div className="hw-card">
            <div className="hw-card-head">
              <label className="hw-card-label">{t("settings.overlay.toggleHotkeyGate")}</label>
            </div>
            <OverlayFieldChips
              className="settings-segmented hw-seg"
              role="group"
              ariaLabel={t("settings.overlay.toggleHotkeyGate")}
              options={[
                { id: "always", label: t("settings.overlay.hotkeyGateAlways") },
                { id: "foreground-game", label: t("settings.overlay.hotkeyGateForeground") },
              ]}
              value={settings.hotkeyGate ?? "always"}
              onChange={(hotkeyGate) => update({ hotkeyGate })}
            />
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="overlay-capture-advanced"
        helpArticle="capture"
        advanced
        className="overlay-settings-section"
        icon={<Camera />}
        title={t("settings.overlay.sectionCaptureAdvanced")}
        desc={t("settings.overlay.captureAdvancedDesc")}
      >
        <div className="overlay-settings-stack overlay-settings-stack--groups">
          <section
            className="overlay-settings-group"
            aria-labelledby="overlay-screenshot-settings-title"
          >
            <div className="hw-pane-head">
              <h3 className="hw-pane-title" id="overlay-screenshot-settings-title">
                {t("settings.overlay.screenshot")}
              </h3>
              <p className="hw-pane-desc">
                {t("settings.overlay.screenshotDesc")}
              </p>
            </div>

            <div className="overlay-settings-grid">
              <div className="hw-card">
                <div className="hw-card-head">
                  <label className="hw-card-label">
                    {t("settings.overlay.screenshotFormat")}
                  </label>
                </div>
                <p className="hw-card-help">
                  {t("settings.overlay.screenshotFormatDesc")}
                </p>
                <OverlayFieldChips
                  className="settings-segmented hw-seg"
                  role="group"
                  options={["png", "jpg"].map((fmt) => ({
                    id: fmt,
                    label: fmt.toUpperCase(),
                  }))}
                  value={settings.screenshotFormat}
                  onChange={(screenshotFormat) => update({ screenshotFormat })}
                />
              </div>

              <div className="hw-card overlay-settings-span-full">
                <div className="hw-card-head">
                  <label className="hw-card-label">
                    {t("settings.overlay.screenshotFolder")}
                  </label>
                </div>
                <p className="hw-card-help">
                  {t("settings.overlay.screenshotFolderDesc")}
                </p>
                <div className="settings-input-group">
                  <input
                    type="text"
                    className="settings-input overlay-settings-folder-input"
                    value={settings.screenshotFolder ?? ""}
                    aria-label={t("settings.overlay.screenshotFolder")}
                    placeholder={t("settings.overlay.folderPlaceholder")}
                    onChange={(event) =>
                      update({ screenshotFolder: event.target.value || null })
                    }
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    isLoading={folderPicking === "screenshotFolder"}
                    disabled={folderPicking !== null}
                    onClick={() =>
                      browseFolder(
                        "screenshotFolder",
                        settings.screenshotFolder ?? null,
                      )
                    }
                  >
                    {t("settings.overlay.browseFolder")}
                  </Button>
                </div>
              </div>

              <OverlayFieldSlider
                className="hw-card"
                infoClassName="hw-card-head"
                labelAs="label"
                labelClassName="hw-card-label"
                valueClassName="hw-card-value"
                inputClassName="hw-range"
                help={
                  <p className="hw-card-help">
                    {t("settings.overlay.screenshotDelayDesc")}
                  </p>
                }
                label={t("settings.overlay.screenshotDelay")}
                display={`${settings.screenshotDelayMs} ms`}
                value={settings.screenshotDelayMs}
                min={20}
                max={1000}
                step={20}
                onChange={(screenshotDelayMs) => update({ screenshotDelayMs })}
              />

              <SettingsToggleCard
                title={t("settings.overlay.screenshotSound")}
                desc={t("settings.overlay.screenshotSoundDesc")}
                checked={settings.screenshotSound}
                onChange={(on) => update({ screenshotSound: on })}
              />
              <SettingsToggleCard
                title={t("settings.overlay.screenshotFlash")}
                desc={t("settings.overlay.screenshotFlashDesc")}
                checked={settings.screenshotFlash}
                onChange={(on) => update({ screenshotFlash: on })}
              />
              <SettingsToggleCard
                title={t("settings.overlay.screenshotClipboard")}
                desc={t("settings.overlay.screenshotClipboardDesc")}
                checked={settings.screenshotCopyToClipboard}
                onChange={(on) => update({ screenshotCopyToClipboard: on })}
              />
              <SettingsToggleCard
                title={t("settings.overlay.screenshotIncludeOverlay")}
                desc={t("settings.overlay.screenshotIncludeOverlayDesc")}
                checked={settings.screenshotIncludeOverlay}
                onChange={(on) => update({ screenshotIncludeOverlay: on })}
              />
            </div>
          </section>

          <section
            className="overlay-settings-group"
            aria-labelledby="overlay-video-settings-title"
          >
            <div className="hw-pane-head">
              <h3 className="hw-pane-title" id="overlay-video-settings-title">
                {t("settings.overlay.video")}
              </h3>
              <p className="hw-pane-desc">{t("settings.overlay.videoDesc")}</p>
            </div>

            <div className="overlay-settings-stack">
              <div className="hw-card overlay-settings-span-full overlay-capture-backend-card">
                <div className="hw-card-head">
                  <label className="hw-card-label">
                    {t("settings.overlay.captureBackendTitle")}
                  </label>
                </div>
                <p className="hw-card-help">
                  {t("settings.overlay.captureBackendDesc")}
                </p>
                <div
                  className="overlay-capture-backend-options"
                  role="radiogroup"
                  aria-label={t("settings.overlay.captureBackendGroupLabel")}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={captureBackend === "ffmpeg"}
                    className={captureBackendOptionClass("ffmpeg")}
                    onClick={() => update({ videoCaptureBackend: "ffmpeg" })}
                  >
                    <span className="overlay-capture-backend-option-head">
                      <span
                        className="overlay-capture-backend-option-icon"
                        aria-hidden="true"
                      >
                        <Clapperboard />
                      </span>
                      <span className="overlay-capture-backend-option-title">
                        {t("settings.overlay.captureBackendFfmpeg")}
                      </span>
                    </span>
                    <span className="overlay-capture-backend-option-desc">
                      {t("settings.overlay.captureBackendFfmpegDesc")}
                    </span>
                    <span className="overlay-capture-backend-option-tradeoffs">
                      <span className="overlay-capture-backend-option-line overlay-capture-backend-option-line--pros">
                        <span className="overlay-capture-backend-option-tag">
                          {t("settings.overlay.captureBackendPros")}
                        </span>
                        {t("settings.overlay.captureBackendFfmpegPros")}
                      </span>
                      <span className="overlay-capture-backend-option-line overlay-capture-backend-option-line--cons">
                        <span className="overlay-capture-backend-option-tag">
                          {t("settings.overlay.captureBackendCons")}
                        </span>
                        {t("settings.overlay.captureBackendFfmpegCons")}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={captureBackend === "electron"}
                    className={captureBackendOptionClass("electron")}
                    onClick={() => update({ videoCaptureBackend: "electron" })}
                  >
                    <span className="overlay-capture-backend-option-head">
                      <span
                        className="overlay-capture-backend-option-icon"
                        aria-hidden="true"
                      >
                        <MonitorPlay />
                      </span>
                      <span className="overlay-capture-backend-option-title">
                        {t("settings.overlay.captureBackendElectron")}
                      </span>
                    </span>
                    <span className="overlay-capture-backend-option-desc">
                      {t("settings.overlay.captureBackendElectronDesc")}
                    </span>
                    <span className="overlay-capture-backend-option-tradeoffs">
                      <span className="overlay-capture-backend-option-line overlay-capture-backend-option-line--pros">
                        <span className="overlay-capture-backend-option-tag">
                          {t("settings.overlay.captureBackendPros")}
                        </span>
                        {t("settings.overlay.captureBackendElectronPros")}
                      </span>
                      <span className="overlay-capture-backend-option-line overlay-capture-backend-option-line--cons">
                        <span className="overlay-capture-backend-option-tag">
                          {t("settings.overlay.captureBackendCons")}
                        </span>
                        {t("settings.overlay.captureBackendElectronCons")}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={captureBackend === "wgc"}
                    disabled={!wgcAvailable}
                    aria-describedby={
                      wgcAvailable
                        ? undefined
                        : "overlay-capture-backend-wgc-unavailable"
                    }
                    className={captureBackendOptionClass("wgc")}
                    onClick={() => update({ videoCaptureBackend: "wgc" })}
                  >
                    <span className="overlay-capture-backend-option-head">
                      <span
                        className="overlay-capture-backend-option-icon"
                        aria-hidden="true"
                      >
                        <Monitor />
                      </span>
                      <span className="overlay-capture-backend-option-title">
                        {t("settings.overlay.captureBackendWgc")}
                      </span>
                      <span className="overlay-capture-backend-badge">
                        {t("settings.overlay.captureBackendWindowsOnly")}
                      </span>
                    </span>
                    <span className="overlay-capture-backend-option-desc">
                      {t("settings.overlay.captureBackendWgcDesc")}
                    </span>
                    {!wgcAvailable ? (
                      <span
                        className="overlay-capture-backend-unavailable"
                        id="overlay-capture-backend-wgc-unavailable"
                      >
                        {t("settings.overlay.captureBackendWgcUnavailable")}
                      </span>
                    ) : null}
                    <span className="overlay-capture-backend-option-tradeoffs">
                      <span className="overlay-capture-backend-option-line overlay-capture-backend-option-line--pros">
                        <span className="overlay-capture-backend-option-tag">
                          {t("settings.overlay.captureBackendPros")}
                        </span>
                        {t("settings.overlay.captureBackendWgcPros")}
                      </span>
                      <span className="overlay-capture-backend-option-line overlay-capture-backend-option-line--cons">
                        <span className="overlay-capture-backend-option-tag">
                          {t("settings.overlay.captureBackendCons")}
                        </span>
                        {t("settings.overlay.captureBackendWgcCons")}
                      </span>
                    </span>
                  </button>
                </div>
              </div>

              {captureBackend === "ffmpeg" ? (
                <div className="hw-card overlay-settings-span-full">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.engineTitle")}
                    </label>
                  </div>

                  {engine ? (
                    <div className="overlay-settings-stack overlay-settings-stack--tight">
                      <p className="hw-card-help">
                        {t("settings.overlay.engineStatus")}:{" "}
                        <strong>
                          {engineReady
                            ? t("settings.overlay.engineReady")
                            : t("settings.overlay.engineMissing")}
                        </strong>
                        {engine.source
                          ? ` · ${t(ENGINE_SOURCE_KEYS[engine.source])}`
                          : ""}
                      </p>
                      {engine.version ? (
                        <p className="hw-card-help">{engine.version}</p>
                      ) : null}
                      <p className="hw-card-help">
                        {t("settings.overlay.engineSystemAudio")}:{" "}
                        <strong>
                          {engine.systemAudio
                            ? t("settings.overlay.engineSystemAudioReady")
                            : t("settings.overlay.engineSystemAudioUnavailable")}
                        </strong>
                      </p>
                      {engine.hardwareEncoder ? (
                        <p className="hw-card-help">
                          {t("settings.overlay.engineEncoder")}:{" "}
                          <strong>{encoderLabel(engine.hardwareEncoder)}</strong>
                        </p>
                      ) : null}
                      {engine.ffmpeg ? (
                        <p
                          className="hw-card-help overlay-settings-engine-binary"
                          title={engine.ffmpeg}
                        >
                          {t("settings.overlay.engineBinary")}: {engine.ffmpeg}
                        </p>
                      ) : null}
                      {!engineReady && engine.reason ? (
                        <p className="hw-card-help">{engine.reason}</p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="overlay-settings-actions">
                    {engine?.configuredPath ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={installing || engineBusy}
                        onClick={() => setEnginePath(null)}
                      >
                        {t("settings.overlay.engineAuto")}
                      </Button>
                    ) : null}
                    <Button
                      variant="tertiary"
                      size="sm"
                      onClick={() => void openUrl("https://ffmpeg.org/")}
                    >
                      {t("settings.overlay.engineLearn")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {captureBackend === "electron" ? (
                <div className="hw-card overlay-settings-span-full">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.electronSettingsTitle")}
                    </label>
                  </div>
                  <p className="hw-card-help">
                    {t("settings.overlay.electronSettingsDesc")}
                  </p>
                </div>
              ) : null}

              {captureBackend === "wgc" ? (
                <div className="hw-card overlay-settings-span-full">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.wgcSettingsTitle")}
                    </label>
                  </div>
                  <p className="hw-card-help">
                    {t("settings.overlay.wgcSettingsDesc")}
                  </p>
                </div>
              ) : null}

              <div className="hw-card overlay-settings-span-full">
                <div className="hw-card-head">
                  <label className="hw-card-label">
                    {t("settings.overlay.engineAntiCheatTitle")}
                  </label>
                </div>
                <p className="hw-card-help">
                  {t("settings.overlay.engineAntiCheat")}
                </p>
              </div>

              <div className="overlay-settings-grid">
                {captureBackend === "ffmpeg" ? (
                  <div className="hw-card">
                    <div className="hw-card-head">
                      <label className="hw-card-label">
                        {t("settings.overlay.videoFormatTitle")}
                      </label>
                    </div>
                    <p className="hw-card-help">
                      {t("settings.overlay.videoFormatDesc")}
                    </p>
                    <OverlayFieldChips
                      className="settings-segmented hw-seg"
                      role="group"
                      ariaLabel={t("settings.overlay.videoFormatTitle")}
                      options={["mp4", "mkv", "webm"].map((fmt) => ({
                        id: fmt,
                        label: fmt.toUpperCase(),
                      }))}
                      value={settings.videoFormat}
                      onChange={(videoFormat) => update({ videoFormat })}
                    />
                  </div>
                ) : null}

                <SettingsToggleCard
                  title={t("settings.overlay.videoSoundTitle")}
                  desc={t("settings.overlay.videoSoundDesc")}
                  checked={settings.videoSound}
                  onChange={(on) => update({ videoSound: on })}
                />

                {captureBackend === "ffmpeg" ? (
                  <SettingsToggleCard
                    title={t("settings.overlay.videoHardwareTitle")}
                    desc={t("settings.overlay.videoHardwareDesc")}
                    checked={settings.videoHardwareEncoder ?? true}
                    onChange={(on) => update({ videoHardwareEncoder: on })}
                  />
                ) : null}

                <SettingsToggleCard
                  title={t("settings.overlay.videoAutoArmTitle")}
                  desc={t("settings.overlay.videoAutoArmDesc")}
                  checked={settings.videoReplayAutoArm ?? false}
                  onChange={(on) => update({ videoReplayAutoArm: on })}
                />

                <div className="hw-card">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.videoFps")}
                    </label>
                  </div>
                  <p className="hw-card-help">{t("settings.overlay.videoFpsDesc")}</p>
                  <OverlayFieldChips
                    className="settings-segmented hw-seg"
                    role="group"
                    options={[30, 60, 120].map((fps) => ({
                      id: fps,
                      label: fps,
                    }))}
                    value={settings.videoFps}
                    onChange={(videoFps) => update({ videoFps })}
                  />
                </div>

                <div className="hw-card">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.videoBitrate")}
                    </label>
                  </div>
                  <p className="hw-card-help">
                    {t("settings.overlay.videoBitrateDesc")}
                  </p>
                  <OverlayFieldChips
                    className="settings-segmented hw-seg"
                    role="group"
                    options={[
                      { kbps: 6000, label: t("settings.overlay.qualityLow") },
                      { kbps: 12000, label: t("settings.overlay.qualityMedium") },
                      { kbps: 24000, label: t("settings.overlay.qualityHigh") },
                    ].map((opt) => ({
                      id: opt.kbps,
                      label: opt.label,
                    }))}
                    value={settings.videoBitrateKbps}
                    onChange={(videoBitrateKbps) => update({ videoBitrateKbps })}
                  />
                </div>

                <div className="hw-card">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.videoScale")}
                    </label>
                    <span className="hw-card-value">
                      {Math.round(settings.videoResolutionScale * 100)}%
                    </span>
                  </div>
                  <p className="hw-card-help">{t("settings.overlay.videoScaleDesc")}</p>
                  <OverlayFieldChips
                    className="settings-segmented hw-seg"
                    role="group"
                    options={[
                      { scale: 1, label: "100%" },
                      { scale: 0.75, label: "75%" },
                      { scale: 0.5, label: "50%" },
                    ].map((opt) => ({
                      id: opt.scale,
                      label: opt.label,
                    }))}
                    value={settings.videoResolutionScale}
                    onChange={(videoResolutionScale) => update({ videoResolutionScale })}
                  />
                </div>

                <OverlayFieldSlider
                  className="hw-card"
                  infoClassName="hw-card-head"
                  labelAs="label"
                  labelClassName="hw-card-label"
                  valueClassName="hw-card-value"
                  inputClassName="hw-range"
                  help={
                    <p className="hw-card-help">
                      {t("settings.overlay.videoCountdownDesc")}
                    </p>
                  }
                  label={t("overlay.settings.videoCountdown")}
                  display={
                    settings.videoCountdownMs
                      ? `${(settings.videoCountdownMs / 1000).toFixed(1)}s`
                      : t("common.off")
                  }
                  value={settings.videoCountdownMs}
                  min={0}
                  max={10000}
                  step={500}
                  onChange={(videoCountdownMs) => update({ videoCountdownMs })}
                />

                <OverlayFieldSlider
                  className="hw-card"
                  infoClassName="hw-card-head"
                  labelAs="label"
                  labelClassName="hw-card-label"
                  valueClassName="hw-card-value"
                  inputClassName="hw-range"
                  help={
                    <p className="hw-card-help">
                      {t("settings.overlay.replaySecondsDesc")}
                    </p>
                  }
                  label={t("settings.overlay.replaySeconds")}
                  display={`${settings.replayBufferSeconds}s`}
                  value={settings.replayBufferSeconds}
                  min={15}
                  max={300}
                  step={15}
                  onChange={(replayBufferSeconds) => update({ replayBufferSeconds })}
                />

                <div className="hw-card">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.maxClip")}
                    </label>
                    <span className="hw-card-value">
                      {settings.videoMaxClipSeconds === 0
                        ? t("settings.overlay.unlimited")
                        : `${settings.videoMaxClipSeconds}s`}
                    </span>
                  </div>
                  <p className="hw-card-help">
                    {t("settings.overlay.maxClipDesc")}
                  </p>
                  <OverlayFieldChips
                    className="settings-segmented hw-seg"
                    role="group"
                    options={[0, 60, 300, 900].map((secs) => ({
                      id: secs,
                      label:
                        secs === 0
                          ? t("settings.overlay.unlimited")
                          : `${secs}s`,
                    }))}
                    value={settings.videoMaxClipSeconds}
                    onChange={(videoMaxClipSeconds) =>
                      update({ videoMaxClipSeconds })
                    }
                  />
                </div>

                <div className="hw-card overlay-settings-span-full">
                  <div className="hw-card-head">
                    <label className="hw-card-label">
                      {t("settings.overlay.videoFolder")}
                    </label>
                  </div>
                  <p className="hw-card-help">
                    {t("settings.overlay.videoFolderDesc")}
                  </p>
                  <div className="settings-input-group">
                    <input
                      type="text"
                      className="settings-input overlay-settings-folder-input"
                      value={settings.videoFolder ?? ""}
                      aria-label={t("settings.overlay.videoFolder")}
                      placeholder={t("settings.overlay.folderPlaceholder")}
                      onChange={(event) =>
                        update({ videoFolder: event.target.value || null })
                      }
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      isLoading={folderPicking === "videoFolder"}
                      disabled={folderPicking !== null}
                      onClick={() =>
                        browseFolder("videoFolder", settings.videoFolder ?? null)
                      }
                    >
                      {t("settings.overlay.browseFolder")}
                    </Button>
                  </div>
                </div>

                <SettingsToggleCard
                  title={t("settings.overlay.videoGameAudio")}
                  desc={t("settings.overlay.videoGameAudioDesc")}
                  checked={settings.videoGameAudio}
                  onChange={(on) => update({ videoGameAudio: on })}
                />
                <SettingsToggleCard
                  title={t("settings.overlay.videoMicrophone")}
                  desc={t("settings.overlay.videoMicrophoneDesc")}
                  checked={settings.videoMicrophone}
                  onChange={(on) => update({ videoMicrophone: on })}
                />

                {captureBackend === "ffmpeg" ? (
                  <div className="hw-duo overlay-settings-span-full">
                  <div className="hw-card">
                    <div className="hw-card-head">
                      <label className="hw-card-label">
                        {t("settings.overlay.audioDevice")}
                      </label>
                    </div>
                    <p className="hw-card-help">
                      {t("settings.overlay.audioDeviceDesc")}
                    </p>
                    <select
                      className="settings-input"
                      value={settings.videoAudioDevice ?? ""}
                      onChange={(event) =>
                        update({ videoAudioDevice: event.target.value || null })
                      }
                      aria-label={t("settings.overlay.audioDevice")}
                    >
                      <option value="">{t("settings.overlay.deviceDefault")}</option>
                      {audioDevices.output.map((device) => (
                        <option key={device.id} value={device.id}>
                          {device.name}
                          {device.isDefault ? " ★" : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="hw-card">
                    <div className="hw-card-head">
                      <label className="hw-card-label">
                        {t("settings.overlay.micDevice")}
                      </label>
                    </div>
                    <p className="hw-card-help">{t("settings.overlay.micDeviceDesc")}</p>
                    <select
                      className="settings-input"
                      value={settings.videoMicDevice ?? ""}
                      onChange={(event) =>
                        update({ videoMicDevice: event.target.value || null })
                      }
                      aria-label={t("settings.overlay.micDevice")}
                    >
                      <option value="">{t("settings.overlay.deviceDefault")}</option>
                      {audioDevices.input.map((device) => (
                        <option key={device.id} value={device.id}>
                          {device.name}
                          {device.isDefault ? " ★" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                ) : null}

                <SettingsToggleCard
                  title={t("settings.overlay.videoShowCursor")}
                  desc={t("settings.overlay.videoShowCursorDesc")}
                  checked={settings.videoShowCursor}
                  onChange={(on) => update({ videoShowCursor: on })}
                />
                <SettingsToggleCard
                  title={t("settings.overlay.videoHideOverlay")}
                  desc={t("settings.overlay.videoHideOverlayDesc")}
                  checked={settings.videoHideOverlay}
                  onChange={(on) => update({ videoHideOverlay: on })}
                />
              </div>
            </div>
          </section>
        </div>
      </SettingsSection>
    </>
  );
}
