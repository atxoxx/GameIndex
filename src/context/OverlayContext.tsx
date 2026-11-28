// OverlayContext — owns the in-game overlay's local UI state.
//
// The overlay is a dedicated transparent webview (loaded at
// `index.html?window=overlay`). This provider is the single place that
// talks to the backend overlay commands/events, so every overlay widget
// stays a pure view of context data.
//
// When the Tauri bridge is unavailable (plain `npm run dev`) the invokes
// and listeners simply reject; those failures are swallowed so the entry
// still renders against the defaults.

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
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useOverlayBounds } from "../hooks/useOverlayBounds";
import { useOverlayWindowControls } from "../hooks/useOverlayWindowControls";
import { playOneShot } from "../utils/oneShotAudio";
import {
  OVERLAY_HISTORY_LIMIT,
  pendingFlush,
  saveableSnapshot,
} from "../components/overlay/overlayHistory";

export type OverlayCorner =
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

/** Presentation presets for the reduced (collapsed) ticker HUD. */
export type OverlayTickerLayout = "strip" | "gauges";

/** Spacing preset for the expanded panel. */
export type OverlayDensity = "compact" | "comfortable";

/** Background treatment shared by the ticker and the expanded panel. */
export type OverlayBackground = "glass" | "solid" | "dim";

/** Mirrors the backend `OverlaySettings` serde shape (camelCase). */
export interface OverlaySettings {
  enabled: boolean;
  hotkey: string;
  corner: OverlayCorner;
  opacity: number;
  tickerWidgets: string[];
  panelWidgets: string[];
  /** Reduced-HUD presentation preset (see `OverlayTickerLayout`). */
  tickerLayout?: OverlayTickerLayout;
  /** Expanded-panel spacing preset (see `OverlayDensity`). */
  panelDensity?: OverlayDensity;
  /** Last panel section opened, so the next open resumes there. */
  lastPanelSection?: string;
  /** Background treatment: blurry glass, opaque solid, or dim translucent. */
  backgroundStyle?: OverlayBackground;
  /** Backdrop blur radius in px (glass only, CSS fallback). */
  backgroundBlur?: number;
  /** Background tint opacity (0.2–1). */
  backgroundOpacity?: number;
  /** Use the native OS backdrop (real behind-the-game blur) when glass. */
  nativeBlur?: boolean;
  /** Last native backdrop tint the backend applied (persisted across restarts). */
  effectColor?: number[];
  /** Drop the costly backdrop-filter and animated glows for performance. */
  reduceEffects?: boolean;
  /** Collapsed ticker ignores the mouse so clicks reach the game. */
  tickerClickThrough?: boolean;
  /** Force opaque surfaces and stronger borders for readability. */
  highContrast?: boolean;
  /** Overlay text/control scale (0.9–1.4). */
  textScale?: number;
  pollIntervalMs: number;
  /** Render CPU/GPU temperature tiles in the performance widget. */
  showTemps: boolean;
  /** Render sparkline graphs for FPS/CPU/GPU in the performance widget. */
  showGraphs: boolean;
  /** Adopt a library game running outside GameIndex as the HUD's session. */
  detectCurrentGame?: boolean;
  /** Saved window X, or null while the overlay stays corner-anchored. */
  posX?: number | null;
  /** Saved window Y, or null while the overlay stays corner-anchored. */
  posY?: number | null;
  tickerWidth: number;
  tickerHeight: number;
  panelWidth: number;
  panelHeight: number;

  // ── Screenshot capture ─────────────────────────────────────────
  /** `png` (lossless) or `jpg` (smaller). */
  screenshotFormat: string;
  /** Custom output folder, or null for `Videos\Captures\<Game>`. */
  screenshotFolder?: string | null;
  screenshotHotkey: string;
  screenshotSound: boolean;
  screenshotFlash: boolean;
  screenshotCopyToClipboard: boolean;
  /** Keep the HUD in the frame instead of hiding it first. */
  screenshotIncludeOverlay: boolean;
  screenshotDelayMs: number;

  // ── Video capture ──────────────────────────────────────────────
  videoEnabled: boolean;
  videoHotkey: string;
  replayHotkey: string;
  /** Explicit ffmpeg.exe override; null = auto-discover in the backend. */
  videoFfmpegPath?: string | null;
  /** Prefer a hardware H.264 encoder when ffmpeg offers one. */
  videoHardwareEncoder?: boolean;
  /** Arm the replay buffer automatically when a tracked game starts. */
  videoReplayAutoArm?: boolean;
  videoFps: number;
  videoBitrateKbps: number;
  videoResolutionScale: number;
  videoFormat: string;
  /** Custom output folder, or null for `Videos\Captures\<Game>`. */
  videoFolder?: string | null;
  videoGameAudio: boolean;
  videoMicrophone: boolean;
  /** Output (render) device id for game-audio loopback; null = system default. */
  videoAudioDevice?: string | null;
  videoMicDevice?: string | null;
  replayBufferSeconds: number;
  /** Hard stop for a recording in seconds; 0 = unlimited. */
  videoMaxClipSeconds: number;
  videoShowCursor: boolean;
  videoSound: boolean;
  videoCountdownMs: number;
  /** Enables the fixed 5-second idle fade when positive (legacy delays accepted). */
  tickerAutoDimSeconds?: number;
  /** Absolute opacity used by the idle fade. */
  tickerAutoDimOpacity?: number;
  /** Retired legacy idle-hide delay; always cleared during normalization. */
  tickerAutoHideSeconds?: number;
  /** Show achievement unlock banners in the HUD. */
  achievementNotifications?: boolean;
  /** How long an achievement banner stays on screen (2-20 s). */
  achievementToastSeconds?: number;
  /** Play a chime with achievement banners. */
  achievementToastSound?: boolean;
  videoHideOverlay: boolean;
  /** Session-scoped mirror of the backend flags. */
  videoRecording?: boolean;
  replayBufferActive?: boolean;
}

/** One live telemetry sample emitted on `overlay:metrics`. */
export interface OverlayMetrics {
  cpu: number;
  gpu: number;
  ram: number;
  cpuTemp: number;
  gpuTemp: number;
  fps?: number;
  /** RTSS per-frame minimum over its stat window (only while RTSS is the FPS source). */
  fpsMin?: number;
  /** RTSS per-frame maximum over its stat window. */
  fpsMax?: number;
  /** Instantaneous frame time in milliseconds (ms). Derived from FPS when absent. */
  frametime?: number;
  /** GPU dedicated memory in use / total, in megabytes. */
  vramUsedMb?: number;
  vramTotalMb?: number;
  /** Power draw in watts. */
  gpuPower?: number;
  cpuPower?: number;
  /** GPU clocks in MHz. */
  gpuCoreClock?: number;
  gpuMemClock?: number;
}

/** Current running session, mirrored from `overlay:session`. */
export interface OverlaySession {
  gameId: string;
  startedAt: number;
  /** Game process id, or 0 while the launch is still pending. */
  pid?: number;
  /** Display name for sessions with no library entry (`external:<exe>` games). */
  name?: string;
}

export interface ScreenshotCaptureInfo {
  filePath: string;
  fileName: string;
  gameTitle: string;
  timestamp: number;
  width: number;
  height: number;
}

/** A finished video clip written by the native recorder. */
export interface ClipInfo {
  filePath: string;
  fileName: string;
  gameTitle: string;
  timestamp: number;
  durationMs: number;
  width: number;
  height: number;
  /** `record` for a manual take, `replay` for a buffered dump. */
  kind: string;
}

/** Mirrors the backend `RecordingState` (camelCase). */
export interface RecordingState {
  recording: boolean;
  replayBuffering: boolean;
  startedAt?: number | null;
  durationMs: number;
  /** Non-zero while a pre-roll countdown is running before the recorder starts. */
  countdownMs?: number;
  /** Manual take is suspended; no frames are being encoded. */
  paused?: boolean;
  error?: string | null;
}

export const EMPTY_RECORDING_STATE: RecordingState = {
  recording: false,
  replayBuffering: false,
  startedAt: null,
  durationMs: 0,
  error: null,
};

/** One WASAPI endpoint for the recorder's device dropdowns. */
export interface AudioDeviceInfo {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface AudioDeviceList {
  output: AudioDeviceInfo[];
  input: AudioDeviceInfo[];
}

export const EMPTY_AUDIO_DEVICES: AudioDeviceList = { output: [], input: [] };

/** Ticker widget keys, in fixed display order. */
export const TICKER_WIDGETS = [
  "fps",
  "cpu",
  "gpu",
  "cpuTemp",
  "gpuTemp",
  "ram",
  "sparkline",
  "session",
  "mic",
  "record",
  "replay",
  "screenshot",
] as const;

/** Ticker elements enabled out of the box. */
export const DEFAULT_TICKER_WIDGETS: string[] = [...TICKER_WIDGETS];

/** Poll interval (ms) the performance deep-dive boosts the sampler to. */
export const DEEP_DIVE_INTERVAL_MS = 100;

/** Panel widget keys, in fixed display order. */
export const PANEL_WIDGETS = [
  "session",
  "performance",
  "captures",
  "recording",
  "notes",
  "timer",
  "achievements",
  "downloads",
  "notifications",
  "settings",
] as const;

/** How many live telemetry samples the sparklines retain. Re-exported from
 *  `overlayHistory.ts`, whose owner/flush rules the context consumes. */
export { OVERLAY_HISTORY_LIMIT };

/** How many recent screenshot / clip paths the HUD keeps in memory. */
export const RECENT_CAPTURE_LIMIT = 60;

/** Prepend `value` to `list` (moving it to the front when already present),
 *  capped at `limit` so a long play session can't grow the array forever. */
function prependCapped(list: string[], value: string, limit: number): string[] {
  const next = [value, ...list.filter((p) => p !== value)];
  return next.length > limit ? next.slice(0, limit) : next;
}

/**
 * The GPU selected in Settings → Hardware, read from the shared localStorage.
 * The overlay is a separate webview on the same origin, so it sees the main
 * window's selection. Passed to the live sampler so a detected game samples
 * the same adapter as an app-launched session (the backend falls back to the
 * watcher's launch GPU when this is null).
 */
function readSelectedGpu(): { id: string; name: string } | null {
  try {
    const raw = localStorage.getItem("gamelib-gpus");
    const id = localStorage.getItem("gamelib-selected-gpu");
    if (!raw || !id) return null;
    const gpus = JSON.parse(raw) as Array<{ id?: string; name?: string }>;
    const gpu = gpus.find((g) => g.id === id);
    if (!gpu?.id || !gpu.name) return null;
    return { id: gpu.id, name: gpu.name };
  } catch {
    return null;
  }
}

export const DEFAULT_OVERLAY_SETTINGS: OverlaySettings = {
  enabled: false,
  hotkey: "Shift+F1",
  corner: "bottom-right",
  opacity: 0.9,
  tickerWidgets: DEFAULT_TICKER_WIDGETS,
  panelWidgets: [
    "session",
    "performance",
    "captures",
    "recording",
    "notes",
    "timer",
    "achievements",
    "downloads",
    "notifications",
    "settings",
  ],
  tickerLayout: "strip",
  panelDensity: "comfortable",
  lastPanelSection: "session",
  backgroundStyle: "glass",
  backgroundBlur: 14,
  backgroundOpacity: 0.72,
  nativeBlur: true,
  reduceEffects: false,
  tickerClickThrough: false,
  highContrast: false,
  textScale: 1,
  pollIntervalMs: 1000,
  showTemps: true,
  showGraphs: true,
  detectCurrentGame: true,
  posX: null,
  posY: null,
  tickerWidth: 480,
  tickerHeight: 72,
  panelWidth: 480,
  panelHeight: 620,
  screenshotFormat: "png",
  screenshotFolder: null,
  screenshotHotkey: "F12",
  screenshotSound: true,
  screenshotFlash: true,
  screenshotCopyToClipboard: true,
  screenshotIncludeOverlay: false,
  screenshotDelayMs: 60,
  videoEnabled: true,
  videoHotkey: "Shift+F2",
  replayHotkey: "Shift+F3",
  videoFfmpegPath: null,
  videoHardwareEncoder: true,
  videoReplayAutoArm: false,
  videoFps: 60,
  videoBitrateKbps: 12000,
  videoResolutionScale: 1,
  videoFormat: "mp4",
  videoFolder: null,
  videoGameAudio: true,
  videoMicrophone: false,
  videoAudioDevice: null,
  videoMicDevice: null,
  replayBufferSeconds: 60,
  videoMaxClipSeconds: 0,
  videoShowCursor: false,
  videoSound: true,
  videoCountdownMs: 0,
  tickerAutoDimSeconds: 0,
  tickerAutoDimOpacity: 0.45,
  tickerAutoHideSeconds: 0,
  achievementNotifications: true,
  achievementToastSeconds: 6,
  achievementToastSound: false,
  videoHideOverlay: false,
  videoRecording: false,
  replayBufferActive: false,
};

export function normalizeOverlaySettings(
  value: Partial<OverlaySettings> | null | undefined,
): OverlaySettings {
  const merged = { ...DEFAULT_OVERLAY_SETTINGS, ...(value ?? {}) };
  const opacity = Number(merged.opacity);
  merged.opacity = Number.isFinite(opacity)
    ? Math.min(1, Math.max(0.2, opacity))
    : DEFAULT_OVERLAY_SETTINGS.opacity;
  const dimOpacity = Number(merged.tickerAutoDimOpacity);
  merged.tickerAutoDimOpacity = Number.isFinite(dimOpacity)
    ? Math.min(merged.opacity, Math.max(0.1, dimOpacity))
    : Math.min(
        merged.opacity,
        DEFAULT_OVERLAY_SETTINGS.tickerAutoDimOpacity ?? 0.45,
      );
  // Older builds stored a custom delay. Any positive value now enables the
  // fixed five-second fade requested by the simplified control.
  const legacyHide = Number(merged.tickerAutoHideSeconds) > 0;
  merged.tickerAutoDimSeconds = Number(merged.tickerAutoDimSeconds) > 0 ? 5 : 0;
  // Retire the old idle-hide behavior, preserving its intent as a fade instead
  // of removing the overlay from screen.
  if (legacyHide) merged.tickerAutoDimSeconds = 5;
  merged.tickerAutoHideSeconds = 0;
  merged.panelWidth = merged.tickerWidth;
  return merged;
}

export interface OverlayContextValue {
  /** True while the compact ticker is showing; false for the full panel. */
  collapsed: boolean;
  toggle: () => void;
  expand: () => void;
  collapse: () => void;
  corner: OverlayCorner;
  settings: OverlaySettings;
  /** Latest telemetry sample, or null before the first tick. */
  metrics: OverlayMetrics | null;
  /** Rolling window of recent telemetry samples (oldest first, capped). */
  history: OverlayMetrics[];
  /** Current session, or null when no game is running. */
  session: OverlaySession | null;
  /** True once the initial settings load has settled. */
  providerReady: boolean;
  /** True when the platform supports a native window backdrop (real blur). */
  nativeBlurSupported: boolean;
  /** Take a game screenshot via native capture into Windows Captures folder */
  captureScreenshot: (gameTitle?: string) => Promise<ScreenshotCaptureInfo | null>;
  /** Recent screenshot filepaths for this game */
  recentScreenshots: string[];
  /** Delete a captured screenshot */
  deleteScreenshot: (path: string) => Promise<boolean>;
  /** Whether a capture is currently in flight */
  isCapturing: boolean;
  /** Last successfully captured screenshot info */
  lastCapturedScreenshot: ScreenshotCaptureInfo | null;
  /** Open folder or reveal file in File Explorer */
  openScreenshotsFolder: (path?: string) => Promise<void>;
  /** Refresh recent screenshots list */
  refreshScreenshots: (gameTitle?: string) => Promise<void>;
  /** Flash effect trigger for camera snaps */
  flashScreen: boolean;
  /** Discrete update of overlay settings persisted directly to backend */
  updateSettings: (patch: Partial<OverlaySettings>) => Promise<void>;

  // ── Video capture ──────────────────────────────────────────────
  /** False on non-Windows platforms (or unsupported hardware). */
  captureSupported: boolean;
   /** Live recorder state (recording + replay buffer). */
  recordingState: RecordingState;
  /** True while the performance deep-dive drives the fine-grained sampler. */
  deepDiveActive: boolean;
  /** Switch the live sampler between the deep-dive rate and the normal rate. */
  setDeepDiveActive: (active: boolean) => void;
  isRecording: boolean;
  isReplayBuffering: boolean;
  /** Recent clips for the active game. */
  recentClips: string[];
  /** The most recently finalized clip. */
  lastClip: ClipInfo | null;
  /**
   * True while a covered-HUD warning from the native stacking guard is waiting
   * to be shown. Optional so lightweight test fixtures stay valid.
   */
  stackingWarning?: boolean;
  /** Clear the pending covered-HUD warning once the HUD has shown it. */
  consumeStackingWarning?: () => void;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<ClipInfo | null>;
  toggleRecording: () => Promise<void>;
  startReplay: () => Promise<void>;
  stopReplay: () => Promise<void>;
  /** Promote the buffered replay window to a clip. */
  saveReplay: () => Promise<ClipInfo | null>;
  refreshClips: (gameTitle?: string) => Promise<void>;
  deleteClip: (path: string) => Promise<boolean>;
  openClipsFolder: (path?: string) => Promise<void>;
  /** Available audio endpoints for the capture device dropdowns. */
  audioDevices: AudioDeviceList;
  refreshAudioDevices: () => Promise<void>;
}

const OverlayContext = createPersistentContext<OverlayContextValue | null>("__gamelib_overlay_context__", null);

function playShutterSound() {
  playOneShot((ctx, now) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(800, now);
    osc.frequency.exponentialRampToValueAtTime(150, now + 0.09);
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
    return 90;
  });
}

/** Resolve the current theme surface colour to an RGB triple for the native
 * window backdrop tint. Reads the computed value so it follows every theme. */
function resolveSurfaceRgb(): [number, number, number] {
  if (typeof document === "undefined") return [14, 16, 23];
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;opacity:0;pointer-events:none;background:var(--color-surface)";
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).backgroundColor;
  probe.remove();
  const match = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(computed);
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : [14, 16, 23];
}

/** Two-note confirmation chime when a finished clip lands on disk. */
function playClipSound() {
  playOneShot((ctx, now) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(990, now + 0.07);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);
    return 160;
  });
}

/** Short rising (start) or falling (stop) tone for the recorder. */
function playRecordTone(start: boolean) {
  playOneShot((ctx, now) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    const from = start ? 520 : 780;
    const to = start ? 780 : 520;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(to, now + 0.12);
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
    return 120;
  });
}

export function OverlayProvider({ children }: { children: ReactNode }) {
  // The ticker is the always-on minimal readout, so the overlay boots
  // collapsed and the global hotkey expands it.
  const [collapsed, setCollapsed] = useState(true);
  const [settings, setSettings] = useState<OverlaySettings>(
    DEFAULT_OVERLAY_SETTINGS,
  );
  const [metrics, setMetrics] = useState<OverlayMetrics | null>(null);
  const [history, setHistory] = useState<OverlayMetrics[]>([]);
  const [session, setSession] = useState<OverlaySession | null>(null);
  // A library game detected as running outside GameIndex (see
  // `overlay_detect_game`). Used only when the watcher has no tracked
  // session, so a game started from Steam/a desktop shortcut still lights up
  // the HUD. Never records playtime — it is a view-only session.
  const [detectedSession, setDetectedSession] = useState<OverlaySession | null>(null);
  const [providerReady, setProviderReady] = useState(false);
  const [recentScreenshots, setRecentScreenshots] = useState<string[]>([]);
  const [isCapturing, setIsCapturing] = useState(false);
  const [lastCapturedScreenshot, setLastCapturedScreenshot] =
    useState<ScreenshotCaptureInfo | null>(null);
  const [flashScreen, setFlashScreen] = useState(false);
  const [captureSupported, setCaptureSupported] = useState(false);
  const [nativeBlurSupported, setNativeBlurSupported] = useState(false);
  const [recordingState, setRecordingState] =
    useState<RecordingState>(EMPTY_RECORDING_STATE);
  const [recentClips, setRecentClips] = useState<string[]>([]);
  const [lastClip, setLastClip] = useState<ClipInfo | null>(null);
  // Covered-HUD guidance from the native stacking guard. Only the first event
  // of a game session is kept; the panel consumes it when it shows the toast.
  const [stackingWarning, setStackingWarning] = useState(false);
  const stackingWarningSeenRef = useRef(false);
  const [audioDevices, setAudioDevices] =
    useState<AudioDeviceList>(EMPTY_AUDIO_DEVICES);
  const prevRecordingRef = useRef(false);
  // Throttle clock for the persisted telemetry window (I6).
  const historySaveRef = useRef(0);
  // Samples in `history` always belong to exactly one game. `historyRef`
  // mirrors the array for effect-time reads; `historyOwnerRef` remembers
  // which gameId the window belongs to so a session switch can never relabel
  // the previous game's telemetry (see `overlayHistory.ts`).
  const historyRef = useRef<OverlayMetrics[]>([]);
  const historyOwnerRef = useRef<string | null>(null);
  historyRef.current = history;

  // Merged session the widgets read: a watcher-tracked session always wins;
  // otherwise a detected (untracked) game stands in.
  const effectiveSession = session ?? detectedSession;

  // Live mirror of the watcher-tracked session, so the detection callback can
  // bail without capturing a stale closure.
  const sessionRef = useRef<OverlaySession | null>(null);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  // Best-effort: ask the backend whether a library game is running outside
  // GameIndex, and adopt it as the view-only session. Event-driven — runs on
  // mount and on every HUD show (`overlay:toggle`), so a hidden overlay never
  // keeps sampling.
  const runDetection = useCallback(async () => {
    if (!settings.detectCurrentGame) {
      setDetectedSession(null);
      return;
    }
    if (sessionRef.current) return; // the watcher already owns a session
    try {
      const found = await invoke<{ gameId: string; name?: string; pid: number } | null>(
        "overlay_detect_game",
      );
      if (found && found.gameId) {
        setDetectedSession((prev) =>
          prev &&
          prev.gameId === found.gameId &&
          prev.pid === found.pid &&
          prev.name === found.name
            ? prev
            : { gameId: found.gameId, name: found.name, startedAt: Date.now(), pid: found.pid },
        );
        if (found.pid) {
          const gpu = readSelectedGpu();
          void invoke("overlay_start_live_metrics", {
            pid: found.pid,
            gpuId: gpu?.id ?? null,
            gpuName: gpu?.name ?? null,
          }).catch(() => {
            /* no Tauri runtime */
          });
        }
      } else {
        setDetectedSession(null);
      }
    } catch {
      /* no Tauri runtime or unsupported platform */
    }
  }, [settings.detectCurrentGame]);
  const runDetectionRef = useRef(runDetection);
  runDetectionRef.current = runDetection;

  // Persist the window position/size after the user drags or resizes it.
  useOverlayBounds();
  // Wayland: drive drag/resize through the backend (native move/resize is a
  // no-op on a layer-shell surface).
  useOverlayWindowControls();

  const toggle = useCallback(() => setCollapsed((c) => !c), []);
  const expand = useCallback(() => setCollapsed(false), []);
  const collapse = useCallback(() => setCollapsed(true), []);
  const consumeStackingWarning = useCallback(() => setStackingWarning(false), []);

  // Live mirror of the detected session for the deep-dive callback below.
  const detectedSessionRef = useRef<OverlaySession | null>(null);
  detectedSessionRef.current = detectedSession;

  // The performance deep-dive rides a finer sampler (see DEEP_DIVE_INTERVAL_MS)
  // while it is open and restores the ordinary rate when it closes. Idempotent:
  // repeated calls with the same state are no-ops, so an unconditional effect
  // (or hotkey spam) cannot thrash the sampler.
  const [deepDiveActive, setDeepDiveActiveState] = useState(false);
  const deepDiveActiveRef = useRef(false);
  const setDeepDiveActive = useCallback((active: boolean) => {
    if (deepDiveActiveRef.current === active) return;
    deepDiveActiveRef.current = active;
    setDeepDiveActiveState(active);
    const s = sessionRef.current ?? detectedSessionRef.current;
    const pid = s?.pid ?? 0;
    if (!pid) return;
    const gpu = readSelectedGpu();
    void invoke("overlay_start_live_metrics", {
      pid,
      gpuId: gpu?.id ?? null,
      gpuName: gpu?.name ?? null,
      intervalMs: active ? DEEP_DIVE_INTERVAL_MS : null,
    }).catch(() => {
      /* no Tauri runtime */
    });
  }, []);

  // Sync opacity directly into CSS variable for immediate feedback
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.style.setProperty(
        "--overlay-opacity",
        String(settings.opacity),
      );
    }
  }, [settings.opacity]);

  // Background treatment is driven by two CSS variables plus mode attributes
  // on the root, so toggling glass/blur/solid never rewrites the stylesheets.
  // On Windows the "glass" mode additionally asks DWM for a native acrylic
  // backdrop — CSS backdrop-filter can't sample the desktop behind a
  // transparent webview, so that is the only way to get a real behind-the-game
  // blur. The tint colour is read from the live theme.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const style = settings.backgroundStyle ?? "glass";
    const glass = style === "glass";
    const opacity = Math.min(1, Math.max(0, settings.backgroundOpacity ?? 0.72));
    const native =
      glass &&
      !settings.reduceEffects &&
      !settings.highContrast &&
      (settings.nativeBlur ?? true) &&
      nativeBlurSupported;

    root.dataset.overlayBg = style;
    root.dataset.overlayEffects = settings.reduceEffects ? "reduced" : "full";
    root.dataset.overlayNative = native ? "true" : "false";
    root.style.setProperty(
      "--overlay-bg-blur",
      `${Math.max(0, settings.backgroundBlur ?? 14)}px`,
    );
    root.style.setProperty("--overlay-bg-opacity", String(opacity));

    if (native) {
      const [r, g, b] = resolveSurfaceRgb();
      void invoke("overlay_set_window_effect", {
        enabled: true,
        color: [r, g, b, Math.round(opacity * 255)],
      }).catch(() => {
        /* no Tauri runtime */
      });
    } else {
      void invoke("overlay_set_window_effect", {
        enabled: false,
        color: [],
      }).catch(() => {
        /* no Tauri runtime */
      });
    }
  }, [
    settings.backgroundStyle,
    settings.backgroundBlur,
    settings.backgroundOpacity,
    settings.nativeBlur,
    settings.reduceEffects,
    settings.highContrast,
    nativeBlurSupported,
  ]);

  // Accessibility: high contrast forces opaque surfaces (a root data attribute
  // consumed by overlay.css) and text scale drives the root font size, which
  // every rem-based dimension in the HUD follows.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.dataset.overlayContrast = settings.highContrast ? "high" : "normal";
    const scale = Math.min(1.4, Math.max(0.9, settings.textScale ?? 1));
    root.style.fontSize = `${Math.round(scale * 100)}%`;
  }, [settings.highContrast, settings.textScale]);

  // Density is spacing, not type: the stylesheet reads it for gaps, padding
  // and chart heights while the text-scale control above stays independent.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.overlayDensity =
      settings.panelDensity === "compact" ? "compact" : "comfortable";
  }, [settings.panelDensity]);

  // Probe whether the platform offers a native window backdrop.
  useEffect(() => {
    let disposed = false;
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

  // Load persisted settings once; fall back to defaults when the backend is
  // unreachable (frontend-only dev, or a transient first-boot race).
  useEffect(() => {
    let disposed = false;
    invoke<OverlaySettings>("overlay_get_settings")
      .then((value) => {
        if (!disposed && value) setSettings(normalizeOverlaySettings(value));
      })
      .catch(() => {
        /* keep defaults */
      })
      .finally(() => {
        if (!disposed) setProviderReady(true);
      });
    return () => {
      disposed = true;
    };
  }, []);

  // Live mirror of `settings` so `updateSettings` can merge a patch without
  // depending on it (and without running side effects inside a state updater,
  // which React StrictMode double-invokes).
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Update settings in memory and persist
  const updateSettings = useCallback(
    async (patch: Partial<OverlaySettings>) => {
      const next = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      setSettings(next);
      void invoke("overlay_save_settings", { settings: next }).catch(() => {
        /* no-op */
      });
    },
    [],
  );

  const refreshScreenshots = useCallback(async (gameTitle?: string) => {
    try {
      const list = await invoke<string[]>("overlay_get_recent_screenshots", {
        gameTitle,
      });
      if (Array.isArray(list)) {
        setRecentScreenshots(list.slice(0, RECENT_CAPTURE_LIMIT));
      }
    } catch {
      /* no-op */
    }
  }, []);

  const openScreenshotsFolder = useCallback(async (path?: string) => {
    try {
      await invoke("overlay_open_screenshot_folder", {
        fileOrDirPath: path ?? null,
      });
    } catch {
      /* no-op */
    }
  }, []);

  const deleteScreenshot = useCallback(
    async (path: string): Promise<boolean> => {
      try {
        await invoke("overlay_delete_screenshot", { path });
        setRecentScreenshots((prev) => prev.filter((p) => p !== path));
        return true;
      } catch (err) {
        console.error("Failed to delete screenshot:", err);
        return false;
      }
    },
    [],
  );

  const captureScreenshot = useCallback(
    async (gameTitle?: string): Promise<ScreenshotCaptureInfo | null> => {
      if (isCapturing) return null;
      setIsCapturing(true);
      try {
        const result = await invoke<ScreenshotCaptureInfo>(
          "overlay_capture_screenshot",
          { gameTitle: gameTitle ?? null },
        );
        if (result) {
          if (settings.screenshotSound) playShutterSound();
          if (settings.screenshotFlash) {
            setFlashScreen(true);
            setTimeout(() => setFlashScreen(false), 260);
          }
          if (settings.screenshotCopyToClipboard) {
            navigator.clipboard?.writeText(result.filePath).catch(() => {});
          }
          setLastCapturedScreenshot(result);
          setRecentScreenshots((prev) => [
            result.filePath,
            ...prev.filter((p) => p !== result.filePath),
          ]);
          return result;
        }
        return null;
      } catch (err) {
        console.error("Screenshot capture failed:", err);
        return null;
      } finally {
        setIsCapturing(false);
      }
    },
    [
      isCapturing,
      settings.screenshotSound,
      settings.screenshotFlash,
      settings.screenshotCopyToClipboard,
    ],
  );

  const refreshClips = useCallback(async (gameTitle?: string) => {
    try {
      const list = await invoke<string[]>("capture_get_recent_clips", {
        gameTitle: gameTitle ?? null,
      });
      if (Array.isArray(list)) setRecentClips(list);
    } catch {
      /* no-op */
    }
  }, []);

  const openClipsFolder = useCallback(async (path?: string) => {
    try {
      await invoke("capture_open_clip_folder", { path: path ?? null });
    } catch {
      /* no-op */
    }
  }, []);

  const refreshAudioDevices = useCallback(async () => {
    try {
      const list = await invoke<AudioDeviceList>("capture_list_audio_devices");
      if (list) {
        setAudioDevices({
          output: list.output ?? [],
          input: list.input ?? [],
        });
      }
    } catch {
      /* no-op */
    }
  }, []);

  const deleteClip = useCallback(async (path: string): Promise<boolean> => {
    try {
      await invoke("capture_delete_clip", { path });
      setRecentClips((prev) => prev.filter((p) => p !== path));
      return true;
    } catch (err) {
      console.error("Failed to delete clip:", err);
      return false;
    }
  }, []);

  const applyRecordingState = useCallback((next: RecordingState | null) => {
    if (next) setRecordingState(next);
  }, []);

  const startRecording = useCallback(async () => {
    try {
      const next = await invoke<RecordingState>("capture_start_recording");
      applyRecordingState(next);
    } catch (err) {
      console.error("Failed to start recording:", err);
    }
  }, [applyRecordingState]);

  const stopRecording = useCallback(async (): Promise<ClipInfo | null> => {
    try {
      const clip = await invoke<ClipInfo | null>("capture_stop_recording");
      if (clip) {
        setLastClip(clip);
        void refreshClips();
      }
      applyRecordingState(EMPTY_RECORDING_STATE);
      return clip ?? null;
    } catch (err) {
      console.error("Failed to stop recording:", err);
      return null;
    }
  }, [applyRecordingState, refreshClips]);

  const toggleRecording = useCallback(async () => {
    try {
      const next = await invoke<RecordingState>("capture_toggle_recording");
      applyRecordingState(next);
    } catch (err) {
      console.error("Failed to toggle recording:", err);
    }
  }, [applyRecordingState]);

  const startReplay = useCallback(async () => {
    try {
      const next = await invoke<RecordingState>("capture_start_replay");
      applyRecordingState(next);
    } catch (err) {
      console.error("Failed to start replay buffer:", err);
    }
  }, [applyRecordingState]);

  const stopReplay = useCallback(async () => {
    try {
      const next = await invoke<RecordingState>("capture_stop_replay");
      applyRecordingState(next);
    } catch (err) {
      console.error("Failed to stop replay buffer:", err);
    }
  }, [applyRecordingState]);

  const saveReplay = useCallback(async (): Promise<ClipInfo | null> => {
    try {
      const clip = await invoke<ClipInfo | null>("capture_save_replay");
      if (clip) {
        setLastClip(clip);
        void refreshClips();
      }
      return clip ?? null;
    } catch (err) {
      console.error("Failed to save replay:", err);
      return null;
    }
  }, [refreshClips]);

  // The backend emits `overlay:session` once, when the game launches — but the
  // overlay webview usually mounts after that, so the event is already gone.
  // Fetch the live session directly on mount so the panel isn't stuck empty.
  useEffect(() => {
    let disposed = false;
    invoke<OverlaySession | null>("overlay_get_session")
      .then((value) => {
        if (disposed) return;
        if (value) setDetectedSession(null);
        setSession(value ?? null);
      })
      .catch(() => {
        /* no Tauri runtime */
      });
    return () => {
      disposed = true;
    };
  }, []);

  // Once settings have loaded, adopt an already-running library game (the
  // cold-start case: game launched, then GameIndex/overlay opened).
  useEffect(() => {
    if (!providerReady) return;
    void runDetectionRef.current();
  }, [providerReady]);

  // Turning the feature off drops any detected session immediately.
  useEffect(() => {
    if (!settings.detectCurrentGame) setDetectedSession(null);
  }, [settings.detectCurrentGame]);

  // Every game session gets one covered-HUD warning: clear the previous
  // session's pending notice so it can never pop up over the next game.
  useEffect(() => {
    stackingWarningSeenRef.current = false;
    setStackingWarning(false);
  }, [effectiveSession?.gameId]);

  // Refresh recent screenshots on session change
  useEffect(() => {
    void refreshScreenshots();
  }, [effectiveSession, refreshScreenshots]);

  // Probe capture support and seed the recorder state once.
  useEffect(() => {
    invoke<boolean>("capture_is_supported")
      .then((value) => setCaptureSupported(Boolean(value)))
      .catch(() => {
        /* no Tauri runtime */
      });
    invoke<RecordingState>("capture_get_state")
      .then((value) => {
        if (value) setRecordingState(value);
      })
      .catch(() => {
        /* no Tauri runtime */
      });
    void refreshAudioDevices();
  }, [refreshAudioDevices]);

  // Refresh the clip list whenever the active game changes.
  useEffect(() => {
    void refreshClips();
  }, [effectiveSession, refreshClips]);

  // Optional start/stop chime when a manual recording toggles.
  useEffect(() => {
    const now = recordingState.recording;
    if (now !== prevRecordingRef.current) {
      prevRecordingRef.current = now;
      if (settings.videoSound) playRecordTone(now);
    }
  }, [recordingState.recording, settings.videoSound]);

  // Screenshots are captured by the global screenshot hotkey (registered in the
  // Rust backend, so it also fires while the game is focused). The overlay must
  // not add its own hardcoded key handler: it would fire even when the user
  // rebound or disabled the shortcut, and double up with the global binding.

  // Resize the HUD window to match the presentation: the compact ticker vs the
  // expanded panel. The backend re-anchors it to the configured corner so the
  // interactive area always matches the visible content.
  const firstMountRef = useRef(true);
  useEffect(() => {
    // First mount: pull the presentation the backend holds instead of pushing
    // the boot default. The HUD reloads on crash recovery or after the idle
    // dispose, and pushing "collapsed" there raced the backend replay and
    // flipped an open panel back to the ticker.
    if (firstMountRef.current) {
      firstMountRef.current = false;
      void invoke<{ collapsed?: boolean }>("overlay_get_state")
        .then((state) => {
          if (typeof state?.collapsed === "boolean") setCollapsed(state.collapsed);
        })
        .catch(() => {
          /* no backend */
        });
      return;
    }
    void invoke("overlay_set_collapsed", { collapsed }).catch(() => {
      /* no Tauri runtime */
    });
  }, [collapsed]);

  // Backend events: hotkey show/hide, session lifecycle, live metrics, screenshots.
  useEffect(() => {
    const toggleUnlisten = listen<{ collapsed?: boolean }>(
      "overlay:toggle",
      (event) => {
        // The backend tells us which presentation the HUD was shown in.
        const next = event.payload?.collapsed;
        setCollapsed((c) => (typeof next === "boolean" ? next : !c));
        // Every show is a chance the running game wasn't tracked by the
        // watcher; re-check for one outside GameIndex.
        void runDetectionRef.current();
      },
    );
    const sessionUnlisten = listen<OverlaySession | null>(
      "overlay:session",
      (event) => {
        // A tracked session supersedes any detected one; a null (game ended)
        // drops both — detection re-adopts it if it is somehow still running.
        setDetectedSession(null);
        setSession(event.payload ?? null);
      },
    );
    const metricsUnlisten = listen<OverlayMetrics>("overlay:metrics", (event) => {
      setMetrics(event.payload);
      setHistory((prev) => {
        const next = [...prev, event.payload];
        return next.length > OVERLAY_HISTORY_LIMIT
          ? next.slice(next.length - OVERLAY_HISTORY_LIMIT)
          : next;
      });
    });
    // The main window (or the in-overlay controls) persist settings through
    // the backend, which broadcasts them here so an open HUD updates live.
    // Skip the echo when nothing actually changed, so a burst of edits (e.g.
    // dragging a slider) doesn't re-render on every round-trip.
    const settingsUnlisten = listen<OverlaySettings>(
      "overlay:settings",
      (event) => {
        if (!event.payload) return;
        setSettings((prev) => {
          const next = normalizeOverlaySettings(event.payload);
          return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
        });
      },
    );
    const screenshotUnlisten = listen<ScreenshotCaptureInfo>(
      "overlay:screenshot-captured",
      (event) => {
        if (event.payload) {
          setLastCapturedScreenshot(event.payload);
          setRecentScreenshots((prev) =>
            prependCapped(prev, event.payload.filePath, RECENT_CAPTURE_LIMIT)
          );
        }
      },
    );
    const captureStateUnlisten = listen<RecordingState>(
      "capture:state",
      (event) => {
        if (event.payload) setRecordingState(event.payload);
      },
    );
    const clipUnlisten = listen<ClipInfo>("capture:clip-saved", (event) => {
      if (event.payload?.filePath) {
        setLastClip(event.payload);
        setRecentClips((prev) =>
          prependCapped(prev, event.payload.filePath, RECENT_CAPTURE_LIMIT)
        );
        // The HUD owns the confirmation sound (the backend never plays one),
        // so it follows the same `videoSound` switch as the record tones.
        if (settingsRef.current.videoSound) playClipSound();
      }
    });
    const stackingUnlisten = listen<{ reason?: string }>(
      "overlay:stacking-warning",
      (event) => {
        // A fullscreen game window keeps covering the HUD. Surface the guidance
        // once per session; the main process de-duplicates too, this guards
        // against a duplicate event after a HUD reload.
        const reason = event.payload?.reason;
        if (reason && reason !== "occluded") return;
        if (stackingWarningSeenRef.current) return;
        stackingWarningSeenRef.current = true;
        setStackingWarning(true);
      },
    );
    return () => {
      void toggleUnlisten.then((unlisten) => unlisten());
      void sessionUnlisten.then((unlisten) => unlisten());
      void metricsUnlisten.then((unlisten) => unlisten());
      void settingsUnlisten.then((unlisten) => unlisten());
      void screenshotUnlisten.then((unlisten) => unlisten());
      void captureStateUnlisten.then((unlisten) => unlisten());
      void clipUnlisten.then((unlisten) => unlisten());
      void stackingUnlisten.then((unlisten) => unlisten());
    };
  }, []);

  // Persist the rolling telemetry window so the performance deep-dive survives
  // an overlay reopen for the same game. On a game change the window starts
  // empty and is seeded from the stored snapshot when it matches.
  //
  // Ownership First (see `overlayHistory.ts`): when the session moves to
  // another game, the samples still in memory belong to the OLD game — flush
  // them under their own id BEFORE resetting, and never let the save effect
  // relabel them under the new game. The stale closure ordering that used to
  // write game A's history under game B (and then wipe it) cannot happen.
  useEffect(() => {
    const gameId = effectiveSession?.gameId ?? null;
    const stale = pendingFlush(historyOwnerRef.current, gameId, historyRef.current);
    if (stale) {
      // Final burst for the previous game: bypass the 8 s throttle entirely,
      // so the last seconds of telemetry are not dropped at session end.
      void invoke("overlay_save_history", { json: JSON.stringify(stale) }).catch(
        () => {
          /* no Tauri runtime / command unavailable */
        },
      );
    }
    historyOwnerRef.current = gameId;
    historyRef.current = [];
    setHistory([]);
    historySaveRef.current = 0;
    let disposed = false;
    invoke<string | null>("overlay_load_history")
      .then((raw) => {
        if (disposed || !raw) return;
        try {
          const parsed = JSON.parse(raw) as {
            gameId?: string | null;
            samples?: OverlayMetrics[];
          };
          if ((parsed.gameId ?? null) !== gameId) return;
          if (Array.isArray(parsed.samples)) {
            const seeded = parsed.samples.slice(-OVERLAY_HISTORY_LIMIT);
            historyRef.current = seeded;
            setHistory(seeded);
          }
        } catch {
          /* ignore malformed snapshots */
        }
      })
      .catch(() => {
        /* no Tauri runtime / command unavailable */
      });
    return () => {
      disposed = true;
    };
  }, [effectiveSession?.gameId]);

  useEffect(() => {
    // Ownership gate first: when the samples still belong to the previous
    // game (a session switch in flight, or a window not yet reset) skip —
    // the game-change effect owns that flush. Then throttle to ~8 s so a
    // 1 Hz telemetry feed does not hammer the database.
    const gameId = effectiveSession?.gameId ?? null;
    const snapshot = saveableSnapshot(historyOwnerRef.current, gameId, historyRef.current);
    if (!snapshot) return;
    const now = Date.now();
    if (now - historySaveRef.current < 8000) return;
    historySaveRef.current = now;
    void invoke("overlay_save_history", {
      json: JSON.stringify(snapshot),
    }).catch(() => {
      /* no Tauri runtime / command unavailable */
    });
  }, [history, effectiveSession?.gameId]);

  // Flush the window when the HUD goes away for good (window close / reload):
  // without this the last < 8 s burst of samples never reaches disk.
  useEffect(() => {
    const flush = () => {
      const owner = historyOwnerRef.current;
      const samples = historyRef.current;
      if (owner === null || samples.length === 0) return;
      void invoke("overlay_save_history", {
        json: JSON.stringify({ gameId: owner, samples }),
      }).catch(() => {
        /* window is going down; nothing more to do */
      });
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  const corner = settings.corner;

  const value = useMemo<OverlayContextValue>(
    () => ({
      collapsed,
      toggle,
      expand,
      collapse,
      corner,
      settings,
      metrics,
      history,
      session: effectiveSession,
      providerReady,
      nativeBlurSupported,
      captureScreenshot,
      recentScreenshots,
      deleteScreenshot,
      isCapturing,
      lastCapturedScreenshot,
      openScreenshotsFolder,
      refreshScreenshots,
      flashScreen,
      updateSettings,
      captureSupported,
      recordingState,
      deepDiveActive,
      setDeepDiveActive,
      isRecording: recordingState.recording,
      isReplayBuffering: recordingState.replayBuffering,
      recentClips,
      lastClip,
      stackingWarning,
      consumeStackingWarning,
      startRecording,
      stopRecording,
      toggleRecording,
      startReplay,
      stopReplay,
      saveReplay,
      refreshClips,
      deleteClip,
      openClipsFolder,
      audioDevices,
      refreshAudioDevices,
    }),
    [
      collapsed,
      toggle,
      expand,
      collapse,
      corner,
      settings,
      metrics,
      history,
      effectiveSession,
      providerReady,
      nativeBlurSupported,
      captureScreenshot,
      recentScreenshots,
      deleteScreenshot,
      isCapturing,
      lastCapturedScreenshot,
      openScreenshotsFolder,
      refreshScreenshots,
      flashScreen,
      updateSettings,
      captureSupported,
      recordingState,
      deepDiveActive,
      setDeepDiveActive,
      recentClips,
      lastClip,
      stackingWarning,
      consumeStackingWarning,
      startRecording,
      stopRecording,
      toggleRecording,
      startReplay,
      stopReplay,
      saveReplay,
      refreshClips,
      deleteClip,
      openClipsFolder,
      audioDevices,
      refreshAudioDevices,
    ],
  );

  return (
    <OverlayContext.Provider value={value}>{children}</OverlayContext.Provider>
  );
}

export function useOverlay(): OverlayContextValue {
  const ctx = useContext(OverlayContext);
  if (!ctx) {
    throw new Error("useOverlay must be used within an OverlayProvider");
  }
  return ctx;
}
