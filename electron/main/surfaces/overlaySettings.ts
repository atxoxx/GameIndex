/**
 * Persisted in-game overlay configuration.
 *
 * The shape mirrors the Rust `OverlaySettings` serde contract exactly
 * (camelCase on the wire), because the React overlay (`OverlayContext`) treats
 * `overlay_get_settings` / `overlay_save_settings` payloads as that type. Every
 * field is optional at the wire level: unknown keys are ignored and missing
 * ones fall back to the defaults below, so older/partial payloads still load.
 *
 * Storage lives in `kv.db` (`documents` row `overlay`). The retired Tauri build
 * used two `kv_store` rows; this port keeps settings and the opaque history blob
 * in one SQLite document so they update atomically. A legacy `overlay.json` is
 * imported once on first read and then renamed to `*.migrated`.
 */
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { readDocumentJson } from "../state/db/documents";
import { createSqliteStore } from "../state/sqliteStore";

export type OverlayCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

/** Gameplay capture backend selected in Settings. */
export type VideoCaptureBackend = "ffmpeg" | "electron" | "wgc";

export interface OverlaySettings {
  enabled: boolean;
  hotkey: string;
  corner: OverlayCorner;
  opacity: number;
  tickerWidgets: string[];
  panelWidgets: string[];
  tickerLayout: string;
  panelDensity: string;
  lastPanelSection: string;
  backgroundStyle: string;
  backgroundBlur: number;
  backgroundOpacity: number;
  reduceEffects: boolean;
  highContrast: boolean;
  textScale: number;
  tickerClickThrough: boolean;
  /** Whether expanding the panel calls `focus()` on the HUD window ("never" keeps the game foreground). */
  panelFocusMode: "always" | "never";
  /** Gate hotkey dispatch: "always" (legacy) or only while the tracked game is foreground. */
  hotkeyGate: "always" | "foreground-game";
  /** Display the saved posX/posY were placed on, used to re-clamp after monitor changes. */
  posDisplayFingerprint: {
    id: number | string;
    scaleFactor: number;
    workArea: { x: number; y: number; width: number; height: number };
  } | null;
  /** Enables the fixed 5-second idle fade when positive (legacy delays accepted). */
  tickerAutoDimSeconds: number;
  /** Absolute opacity used by the idle fade. */
  tickerAutoDimOpacity: number;
  /** Retired: legacy payloads may carry it, but it is always cleared. */
  tickerAutoHideSeconds: number;
  /** In-HUD achievement unlock banners. */
  achievementNotifications: boolean;
  /** How long an achievement banner stays up (seconds). */
  achievementToastSeconds: number;
  /** Play the achievement chime. */
  achievementToastSound: boolean;
  pollIntervalMs: number;
  showTemps: boolean;
  detectCurrentGame: boolean;
  showGraphs: boolean;
  posX: number | null;
  posY: number | null;
  tickerWidth: number;
  tickerHeight: number;
  /** Mirrors tickerWidth; retained for persisted-settings compatibility. */
  panelWidth: number;
  panelHeight: number;

  screenshotFormat: string;
  screenshotFolder: string | null;
  screenshotHotkey: string;
  screenshotSound: boolean;
  screenshotFlash: boolean;
  screenshotCopyToClipboard: boolean;
  screenshotIncludeOverlay: boolean;
  screenshotDelayMs: number;

  videoEnabled: boolean;
  videoHotkey: string;
  replayHotkey: string;
  /** Chosen gameplay capture backend. */
  videoCaptureBackend: VideoCaptureBackend;
  /** Explicit ffmpeg.exe override picked in Settings (null = auto-discover). */
  videoFfmpegPath: string | null;
  /** Prefer a hardware H.264 encoder (NVENC/AMF/QSV) when ffmpeg offers one. */
  videoHardwareEncoder: boolean;
  /** Arm the replay buffer automatically when a tracked game starts. */
  videoReplayAutoArm: boolean;
  videoFps: number;
  videoBitrateKbps: number;
  videoResolutionScale: number;
  videoFormat: string;
  videoFolder: string | null;
  videoGameAudio: boolean;
  videoMicrophone: boolean;
  videoAudioDevice: string | null;
  videoMicDevice: string | null;
  replayBufferSeconds: number;
  videoMaxClipSeconds: number;
  videoShowCursor: boolean;
  videoSound: boolean;
  videoCountdownMs: number;
  videoHideOverlay: boolean;
  videoRecording: boolean;
  replayBufferActive: boolean;

  nativeBlur: boolean;
  effectColor: number[] | null;

  [key: string]: unknown;
}

/** Default window footprints in DIP, matching the Rust constants. */
export const DEFAULT_TICKER_WIDTH = 480;
export const DEFAULT_TICKER_HEIGHT = 72;
export const DEFAULT_PANEL_WIDTH = DEFAULT_TICKER_WIDTH;
export const DEFAULT_PANEL_HEIGHT = 620;
/** Clamps so a bad persisted size can't produce an unusable window. */
export const MIN_TICKER_WIDTH = 180;
export const MIN_TICKER_HEIGHT = 44;
export const MIN_PANEL_HEIGHT = 400;
export const MAX_OVERLAY_DIM = 4000;
/** Gap between the overlay edge and the monitor work-area edge. */
export const OVERLAY_MARGIN = 16;

export const DEFAULT_OVERLAY_SETTINGS: OverlaySettings = {
  enabled: false,
  hotkey: "Shift+F1",
  corner: "bottom-right",
  opacity: 0.9,
  tickerWidgets: [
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
  ],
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
  reduceEffects: false,
  highContrast: false,
  textScale: 1,
  tickerClickThrough: false,
  panelFocusMode: "always",
  hotkeyGate: "always",
  posDisplayFingerprint: null,
  tickerAutoDimSeconds: 0,
  tickerAutoDimOpacity: 0.45,
  tickerAutoHideSeconds: 0,
  achievementNotifications: true,
  achievementToastSeconds: 6,
  achievementToastSound: false,
  pollIntervalMs: 1000,
  showTemps: true,
  detectCurrentGame: true,
  showGraphs: true,
  posX: null,
  posY: null,
  tickerWidth: DEFAULT_TICKER_WIDTH,
  tickerHeight: DEFAULT_TICKER_HEIGHT,
  panelWidth: DEFAULT_PANEL_WIDTH,
  panelHeight: DEFAULT_PANEL_HEIGHT,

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
  videoCaptureBackend: "ffmpeg",
  videoFfmpegPath: null,
  videoHardwareEncoder: true,
  videoReplayAutoArm: false,
  videoFps: 60,
  videoBitrateKbps: 12_000,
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
  // Keep the HUD visible by default: on Windows 10 2004+ it is excluded from
  // the capture with WDA_EXCLUDEFROMCAPTURE, so a hidden HUD is no longer the
  // only way to keep it out of the footage.
  videoHideOverlay: false,
  videoRecording: false,
  replayBufferActive: false,

  nativeBlur: true,
  effectColor: null,
};

export interface OverlayStore {
  settings: OverlaySettings;
  /** Opaque frontend-owned telemetry history blob. */
  history: string | null;
  /** Per-game partial overrides merged over `settings` for that session's gameId. */
  profiles?: Record<string, Partial<OverlaySettings>>;
}

const STORE_FILE = "overlay.json";

function legacyPath(): string {
  return path.join(app.getPath("userData"), STORE_FILE);
}

const store = createSqliteStore<OverlayStore>({
  domain: "kv",
  document: "overlay",
  fileName: STORE_FILE,
  createDefault: () => ({
    settings: { ...DEFAULT_OVERLAY_SETTINGS },
    history: null,
    profiles: {},
  }),
});

let migrationChecked = false;

/** Import the retired JSON document once, then park it. */
function ensureLegacyImported(): void {
  if (migrationChecked) return;
  migrationChecked = true;
  try {
    if (readDocumentJson("kv", "overlay") !== null) return;
    const legacy = legacyPath();
    if (!fs.existsSync(legacy)) return;
    const parsed = JSON.parse(fs.readFileSync(legacy, "utf8")) as Partial<OverlayStore>;
    store.write({
      settings: normalizeOverlaySettings(parsed.settings),
      history: typeof parsed.history === "string" ? parsed.history : null,
      profiles: normalizeOverlayProfiles(parsed.profiles),
    });
    fs.renameSync(legacy, `${legacy}.migrated`);
  } catch (error) {
    console.error("[overlay] legacy settings import failed:", error);
  }
}

export function isOverlayCorner(value: unknown): value is OverlayCorner {
  return (
    value === "top-left" ||
    value === "top-right" ||
    value === "bottom-left" ||
    value === "bottom-right"
  );
}

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  round = false,
): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return round ? Math.round(clamped) : clamped;
}

function trimmedStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function trimmedStringOrDefault(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

/** Validate the optional per-game profiles map from a persisted document. */
export function normalizeOverlayProfiles(
  value: unknown,
): Record<string, Partial<OverlaySettings>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, Partial<OverlaySettings>> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!key || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const profile = { ...(entry as Partial<OverlaySettings>) };
    delete (profile as Record<string, unknown>).profiles;
    out[key] = profile;
  }
  return out;
}

function normalizeFingerprint(value: unknown): OverlaySettings["posDisplayFingerprint"] {
  if (!value || typeof value !== "object") return null;
  const fp = value as Record<string, unknown>;
  const area = fp.workArea as Record<string, unknown> | undefined;
  const id = fp.id;
  if ((typeof id !== "number" && typeof id !== "string") || !area || typeof area !== "object") {
    return null;
  }
  const nums = [fp.scaleFactor, area.x, area.y, area.width, area.height].map(Number);
  if (!nums.every(Number.isFinite)) return null;
  return {
    id,
    scaleFactor: nums[0],
    workArea: { x: nums[1], y: nums[2], width: nums[3], height: nums[4] },
  };
}

/** Fill a partial payload with defaults and drop unknown/invalid scalars. */
export function normalizeOverlaySettings(
  value: Partial<OverlaySettings> | null | undefined,
): OverlaySettings {
  const merged = { ...DEFAULT_OVERLAY_SETTINGS, ...(value ?? {}) };
  // Profiles live on the store document, never inside a settings payload.
  delete (merged as Record<string, unknown>).profiles;
  const opacity = Number(merged.opacity);
  merged.opacity = Number.isFinite(opacity)
    ? Math.min(1, Math.max(0.2, opacity))
    : DEFAULT_OVERLAY_SETTINGS.opacity;
  const dimOpacity = Number(merged.tickerAutoDimOpacity);
  merged.tickerAutoDimOpacity = Number.isFinite(dimOpacity)
    ? Math.min(merged.opacity, Math.max(0.1, dimOpacity))
    : Math.min(merged.opacity, DEFAULT_OVERLAY_SETTINGS.tickerAutoDimOpacity);
  // Legacy positive delays enable the simplified fixed five-second fade.
  const legacyHide = Number(merged.tickerAutoHideSeconds) > 0;
  merged.tickerAutoDimSeconds = Number(merged.tickerAutoDimSeconds) > 0 ? 5 : 0;
  // The old idle-hide control is retired. Preserve its intent as a fade, never
  // as a window hide.
  if (legacyHide) merged.tickerAutoDimSeconds = 5;
  merged.tickerAutoHideSeconds = 0;
  merged.panelWidth = merged.tickerWidth;
  if (!isOverlayCorner(merged.corner)) merged.corner = DEFAULT_OVERLAY_SETTINGS.corner;
  merged.posX =
    typeof merged.posX === "number" && Number.isFinite(merged.posX) ? merged.posX : null;
  merged.posY =
    typeof merged.posY === "number" && Number.isFinite(merged.posY) ? merged.posY : null;
  merged.posDisplayFingerprint = normalizeFingerprint(merged.posDisplayFingerprint);
  merged.panelFocusMode = merged.panelFocusMode === "never" ? "never" : "always";
  merged.hotkeyGate = merged.hotkeyGate === "foreground-game" ? "foreground-game" : "always";
  merged.videoCaptureBackend =
    merged.videoCaptureBackend === "ffmpeg" ||
    merged.videoCaptureBackend === "electron" ||
    merged.videoCaptureBackend === "wgc"
      ? merged.videoCaptureBackend
      : DEFAULT_OVERLAY_SETTINGS.videoCaptureBackend;
  merged.videoFfmpegPath = trimmedStringOrNull(merged.videoFfmpegPath);
  merged.videoHardwareEncoder = merged.videoHardwareEncoder !== false;
  merged.videoReplayAutoArm = merged.videoReplayAutoArm === true;
  merged.tickerWidgets = Array.isArray(merged.tickerWidgets)
    ? merged.tickerWidgets.map(String)
    : [...DEFAULT_OVERLAY_SETTINGS.tickerWidgets];
  merged.panelWidgets = Array.isArray(merged.panelWidgets)
    ? merged.panelWidgets.map(String)
    : [...DEFAULT_OVERLAY_SETTINGS.panelWidgets];
  merged.achievementNotifications = merged.achievementNotifications !== false;
  merged.achievementToastSound = merged.achievementToastSound === true;
  merged.achievementToastSeconds = clampNumber(
    merged.achievementToastSeconds,
    DEFAULT_OVERLAY_SETTINGS.achievementToastSeconds,
    2,
    20,
    true,
  );
  // Numeric clamps: a corrupt/partial payload must never produce a sampler,
  // recorder, or window the backend cannot honour.
  merged.pollIntervalMs = clampNumber(merged.pollIntervalMs, DEFAULT_OVERLAY_SETTINGS.pollIntervalMs, 250, 5000, true);
  merged.screenshotDelayMs = clampNumber(merged.screenshotDelayMs, DEFAULT_OVERLAY_SETTINGS.screenshotDelayMs, 0, 5000, true);
  merged.videoFps = clampNumber(merged.videoFps, DEFAULT_OVERLAY_SETTINGS.videoFps, 1, 240, true);
  if (merged.videoFps < 1) merged.videoFps = DEFAULT_OVERLAY_SETTINGS.videoFps;
  merged.videoBitrateKbps = clampNumber(merged.videoBitrateKbps, DEFAULT_OVERLAY_SETTINGS.videoBitrateKbps, 1000, 100000, true);
  merged.replayBufferSeconds = clampNumber(merged.replayBufferSeconds, DEFAULT_OVERLAY_SETTINGS.replayBufferSeconds, 5, 600, true);
  merged.videoMaxClipSeconds = clampNumber(merged.videoMaxClipSeconds, DEFAULT_OVERLAY_SETTINGS.videoMaxClipSeconds, 0, 86400, true);
  merged.videoCountdownMs = clampNumber(merged.videoCountdownMs, DEFAULT_OVERLAY_SETTINGS.videoCountdownMs, 0, 10000, true);
  merged.videoResolutionScale = clampNumber(merged.videoResolutionScale, DEFAULT_OVERLAY_SETTINGS.videoResolutionScale, 0.25, 1);
  merged.backgroundBlur = clampNumber(merged.backgroundBlur, DEFAULT_OVERLAY_SETTINGS.backgroundBlur, 0, 100);
  merged.backgroundOpacity = clampNumber(merged.backgroundOpacity, DEFAULT_OVERLAY_SETTINGS.backgroundOpacity, 0, 1);
  merged.textScale = clampNumber(merged.textScale, DEFAULT_OVERLAY_SETTINGS.textScale, 0.9, 1.4);
  merged.tickerWidth = clampNumber(merged.tickerWidth, DEFAULT_OVERLAY_SETTINGS.tickerWidth, MIN_TICKER_WIDTH, MAX_OVERLAY_DIM, true);
  merged.panelWidth = merged.tickerWidth;
  merged.tickerHeight = clampNumber(merged.tickerHeight, DEFAULT_OVERLAY_SETTINGS.tickerHeight, MIN_TICKER_HEIGHT, MAX_OVERLAY_DIM, true);
  merged.panelHeight = clampNumber(merged.panelHeight, DEFAULT_OVERLAY_SETTINGS.panelHeight, MIN_PANEL_HEIGHT, MAX_OVERLAY_DIM, true);
  merged.tickerAutoDimSeconds = clampNumber(merged.tickerAutoDimSeconds, 0, 0, 5, true);
  // String fields: folders/devices are trimmed strings or null.
  merged.screenshotFolder = trimmedStringOrNull(merged.screenshotFolder);
  merged.videoFolder = trimmedStringOrNull(merged.videoFolder);
  merged.videoAudioDevice = trimmedStringOrNull(merged.videoAudioDevice);
  merged.videoMicDevice = trimmedStringOrNull(merged.videoMicDevice);
  merged.screenshotFormat = trimmedStringOrDefault(
    merged.screenshotFormat,
    DEFAULT_OVERLAY_SETTINGS.screenshotFormat,
  );
  merged.videoFormat = trimmedStringOrDefault(merged.videoFormat, DEFAULT_OVERLAY_SETTINGS.videoFormat);
  // Hotkey fields may legitimately be "" (unbound): only non-strings fall back.
  merged.hotkey = typeof merged.hotkey === "string" ? merged.hotkey.trim() : DEFAULT_OVERLAY_SETTINGS.hotkey;
  merged.screenshotHotkey =
    typeof merged.screenshotHotkey === "string"
      ? merged.screenshotHotkey.trim()
      : DEFAULT_OVERLAY_SETTINGS.screenshotHotkey;
  merged.videoHotkey =
    typeof merged.videoHotkey === "string" ? merged.videoHotkey.trim() : DEFAULT_OVERLAY_SETTINGS.videoHotkey;
  merged.replayHotkey =
    typeof merged.replayHotkey === "string" ? merged.replayHotkey.trim() : DEFAULT_OVERLAY_SETTINGS.replayHotkey;
  merged.tickerLayout = trimmedStringOrDefault(merged.tickerLayout, DEFAULT_OVERLAY_SETTINGS.tickerLayout);
  merged.panelDensity = trimmedStringOrDefault(merged.panelDensity, DEFAULT_OVERLAY_SETTINGS.panelDensity);
  merged.lastPanelSection = trimmedStringOrDefault(
    merged.lastPanelSection,
    DEFAULT_OVERLAY_SETTINGS.lastPanelSection,
  );
  merged.backgroundStyle = trimmedStringOrDefault(
    merged.backgroundStyle,
    DEFAULT_OVERLAY_SETTINGS.backgroundStyle,
  );
  return merged;
}

/** Read the persisted store, falling back cleanly on absence/corruption. */
export function loadOverlayStore(): OverlayStore {
  ensureLegacyImported();
  try {
    const parsed = store.read();
    const settings = normalizeOverlaySettings(parsed.settings);
    // Session-scoped flags must never survive a restart: the recorder is not
    // running, so a persisted `true` would leave the settings mirror lying.
    settings.videoRecording = false;
    settings.replayBufferActive = false;
    return {
      settings,
      history: typeof parsed.history === "string" ? parsed.history : null,
      profiles: normalizeOverlayProfiles(parsed.profiles),
    };
  } catch {
    return { settings: { ...DEFAULT_OVERLAY_SETTINGS }, history: null, profiles: {} };
  }
}

/** Persist the store. SQLite writes are synchronous and durable. */
export function persistOverlayStore(next: OverlayStore): void {
  ensureLegacyImported();
  try {
    store.write(next);
  } catch (error) {
    console.error("[overlay] failed to persist settings:", error);
  }
}
