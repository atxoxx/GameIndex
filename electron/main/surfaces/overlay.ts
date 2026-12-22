/**
 * In-game overlay HUD: a transparent, always-on-top, non-activating window that
 * floats over a borderless-windowed game.
 *
 * Ported from `src-tauri/src/overlay.rs`. What lives here:
 *   • the lazy window lifecycle (built on first show, kept warm afterwards)
 *   • corner geometry + dragged-position persistence
 *   • the collapsed ticker ↔ interactive panel presentation switch
 *   • click-through / keyboard-focus behaviour per presentation
 *   • the global toggle hotkey (plus the screenshot hotkey)
 *   • settings + telemetry-history persistence
 *   • live telemetry sampling (`overlay:metrics`)
 *
 * What is NOT here (see the port notes in each command):
 *   • native acrylic/blur (`overlay_native_blur_supported` reports false —
 *     Chromium cannot apply DWM materials to a transparent window)
 *   • GPU/FPS/temperature metrics (no vendor SDKs without native code)
 *   • video capture itself (record / replay buffer live in `features/capture`)
 *   • `overlay_detect_game` (needs the library + process enumeration)
 *
 * Linux notes:
 *   • Capabilities follow Chromium's actual display backend (native Wayland
 *     vs X11/XWayland — see `linuxDisplayServer`), not just the session env:
 *     forcing `--ozone-platform=x11` on a Wayland desktop gives X11 windows
 *     that honour always-on-top/click-through/showInactive.
 *   • Native Wayland in Electron has no always-on-top (KWin script aside),
 *     no click-through and no non-activating show, and compositors ignore
 *     client-requested positions. A layer-shell surface would fix this;
 *     Electron does not expose one, so the HUD degrades instead of forcing.
 *   • Inside a gamescope compositor a plain toplevel cannot layer over a
 *     fullscreen game; the HUD never activates there and Steam's own
 *     overlay is the practical path (see `isGamescopeSession`).
 */
import { BrowserWindow, Notification, app, globalShortcut, screen } from "electron";
import os from "node:os";
import { emit, emitTo, onEvent, setWindowLabel } from "../ipc";
import {
  ensureKwinOverlayKeepAbove,
  reapplyKwinOverlayKeepAbove,
  unloadKwinOverlayKeepAbove,
} from "../lib/kwin";
import {
  displayIndexContaining,
  foregroundWindowInfo,
  monitorRects,
  nativeHandleOf,
  nativeStackingAvailable,
  restoreForegroundWindow,
  startStackingGuard,
  type ForegroundWindowInfo,
  type NativeRect,
} from "../lib/winStacking";
import { revealMainWindow } from "./mainWindow";
import { attachWindowEvents } from "./events";
import { loadRenderer, preloadPath } from "./renderer";import {
  deleteScreenshotFile,
  listRecentScreenshots,
  openCaptureLocation,
  writeCapture,
  type ScreenshotResult,
} from "./overlayCapture";
import {
  startLiveMetrics,
  stopLiveMetrics,
} from "./overlayMetrics";
import {
  DEFAULT_OVERLAY_SETTINGS,
  MAX_OVERLAY_DIM,
  MIN_PANEL_HEIGHT,
  MIN_TICKER_HEIGHT,
  MIN_TICKER_WIDTH,
  OVERLAY_MARGIN,
  isOverlayCorner,
  loadOverlayStore,
  normalizeOverlaySettings,
  persistOverlayStore,
  type OverlayCorner,
  type OverlaySettings,
  type OverlayStore,
} from "./overlaySettings";

export type { OverlayCorner, OverlaySettings };

/** True when the desktop *session* is Wayland, whatever backend Chromium picked. */
function isWaylandSession(): boolean {
  return (
    process.platform === "linux" &&
    (Boolean(process.env.WAYLAND_DISPLAY) ||
      String(process.env.XDG_SESSION_TYPE ?? "").toLowerCase() === "wayland")
  );
}

/** Chromium switch value (lowercased, "" when unset/unavailable). */
function ozoneSwitchValue(name: string): string {
  try {
    const commandLine = app.commandLine;
    if (!commandLine?.hasSwitch?.(name)) return "";
    return String(commandLine.getSwitchValue?.(name) ?? "").trim().toLowerCase();
  } catch {
    return "";
  }
}

type LinuxDisplayServer = "x11" | "wayland" | "other";

/**
 * Display server actually backing our windows. Electron ≥38 defaults to
 * native Wayland on a Wayland session (`--ozone-platform=auto`), but an
 * explicit `--ozone-platform=x11` (or the ozone-platform-hint switch / the
 * legacy ELECTRON_OZONE_PLATFORM_HINT env) puts us on XWayland — those are
 * X11 windows: EWMH always-on-top, click-through and showInactive work,
 * even though the session is Wayland. Capability reporting and the
 * show/focus choices below must follow this backend, not the session env,
 * or XWayland users get a focus-stealing `show()` and false capabilities.
 */
function linuxDisplayServer(): LinuxDisplayServer {
  if (process.platform !== "linux") return "other";
  const explicit = ozoneSwitchValue("ozone-platform");
  if (explicit === "wayland") return "wayland";
  if (explicit === "x11") return "x11";
  if (explicit && explicit !== "auto") return "other";
  const hint =
    ozoneSwitchValue("ozone-platform-hint") ||
    String(process.env.ELECTRON_OZONE_PLATFORM_HINT ?? "").trim().toLowerCase();
  if (hint === "wayland") return "wayland";
  if (hint === "x11") return "x11";
  // `auto` (the Electron ≥38 default): Wayland session → native, else X11.
  if (isWaylandSession()) return "wayland";
  return process.env.DISPLAY ? "x11" : "other";
}

/** True when Chromium is running with its native Wayland backend. */
function isNativeWaylandBackend(): boolean {
  return process.platform === "linux" && linuxDisplayServer() === "wayland";
}

/**
 * True inside a gamescope compositor (Steam Deck Gaming Mode, nested
 * gamescope). Gamescope exports GAMESCOPE_WAYLAND_DISPLAY (and XWayland
 * variants) to every child it spawns, so this only fires when our own
 * windows connect to gamescope — a game launched *through* gamescope by
 * GameIndex does not set these in GameIndex's env. There, a plain Electron
 * toplevel cannot layer over a fullscreen game and must not fight the
 * compositor for activation; Steam's overlay is the practical HUD path.
 */
function isGamescopeSession(): boolean {
  return (
    process.platform === "linux" &&
    Boolean(
      process.env.GAMESCOPE_WAYLAND_DISPLAY || process.env.GAMESCOPE_XWAYLAND_DISPLAY,
    )
  );
}

function linuxDesktop(): string {
  if (process.platform !== "linux") return "none";
  const desktop = (
    process.env.XDG_CURRENT_DESKTOP ??
    process.env.XDG_SESSION_DESKTOP ??
    ""
  ).toLowerCase();
  if (desktop.includes("kde")) return "kde";
  if (desktop.includes("gnome")) return "gnome";
  if (desktop.includes("sway") || desktop.includes("wlroots")) return "wlroots";
  if (desktop.includes("hyprland")) return "hyprland";
  return "unknown";
}

/** Display-server / stacking strategy the overlay can actually use. */
export interface OverlayCapabilities {
  platform: "windows" | "linux" | "macos" | "other";
  /** `wayland` and `x11` only meaningful on Linux. */
  displayServer: "windows" | "x11" | "wayland" | "other";
  desktop: string;
  /**
   * How the HUD is kept above the game:
   *   native      - the OS/window manager honours Electron's always-on-top
   *   compositor  - a desktop-specific integration applies it (KWin script)
   *   limited     - the compositor does not expose it; the HUD can still be
   *                 opened, but games may cover it
   */
  alwaysOnTop: "native" | "compositor" | "limited";
  /** Whether mouse input can be passed through the collapsed ticker. */
  clickThrough: boolean;
  /** Whether the expanded panel can take keyboard focus for its inputs. */
  panelFocus: boolean;
  /**
   * Windows only: the native Z-order guard (`lib/winStacking.ts`) re-asserts
   * `WS_EX_TOPMOST` when a game steals it and reports fullscreen fights.
   * `false` elsewhere (KWin/X11/macOS keep their own strategy) or when the
   * optional FFI binding did not load.
   */
  stackingGuard: boolean;
  /**
   * Whether a recording can keep the HUD on screen while excluding it from the
   * captured frames (Windows 10 2004+ `SetWindowDisplayAffinity` via
   * `setContentProtection`). `false` means the HUD must hide to stay out of a
   * clip.
   */
  captureExclusion: boolean;
}

/** What this session can promise - surfaced in Settings so limitations are honest. */
export function getOverlayCapabilities(): OverlayCapabilities {
  const platform =
    process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : process.platform === "darwin"
          ? "macos"
          : "other";
  const displayServer =
    platform === "windows"
      ? "windows"
      : platform === "linux"
        ? linuxDisplayServer()
        : "other";
  const gamescope = isGamescopeSession();
  const desktop = gamescope ? "gamescope" : linuxDesktop();
  const alwaysOnTop =
    gamescope
      ? "limited"
      : platform === "windows" || displayServer === "x11"
        ? "native"
        : displayServer === "wayland" && desktop === "kde"
          ? "compositor"
          : platform === "macos"
            ? "native"
            : "limited";
  return {
    platform,
    displayServer,
    desktop,
    alwaysOnTop,
    // Electron implements setIgnoreMouseEvents on Windows, macOS and X11
    // (incl. XWayland); the native Wayland backend has no equivalent.
    clickThrough: displayServer !== "wayland" && !gamescope,
    // setFocusable is a no-op on Linux, so the panel relies on the window
    // manager granting keyboard focus when it is shown interactively.
    panelFocus:
      !gamescope && (platform !== "linux" || displayServer === "x11"),
    stackingGuard: platform === "windows" && nativeStackingAvailable(),
    captureExclusion: overlayCaptureProtectionSupported(),
  };
}

/**
 * Windows build number, e.g. 26200 on Windows 11. `os.release()` returns
 * `10.0.<build>` on both Windows 10 and 11.
 */
function windowsBuildNumber(): number {
  const match = /\d+\.\d+\.(\d+)/.exec(os.release());
  return match ? Number(match[1]) : 0;
}

/**
 * `WDA_EXCLUDEFROMCAPTURE` (Windows 10 2004 / build 19041) is what makes it
 * possible to keep the HUD on screen while every capture API — GDI BitBlt,
 * DXGI duplication, WGC — leaves it out. Older builds only have WDA_MONITOR,
 * which would render the HUD black in captures, so the HUD hides instead.
 */
export function overlayCaptureProtectionSupported(): boolean {
  if (process.platform === "win32") return windowsBuildNumber() >= 19_041;
  // macOS shares windows through NSWindowSharingNone, but video capture is not
  // implemented there anyway; screenshots already hide the HUD.
  return false;
}

/**
 * Keep the HUD out of screen captures while it stays visible. Called by the
 * capture controller around a take / an armed replay buffer.
 */
export function setOverlayCaptureProtection(enabled: boolean): void {
  const win = getOverlayWindow();
  if (!win || win.isDestroyed()) return;
  if (!overlayCaptureProtectionSupported()) return;
  try {
    win.setContentProtection(enabled);
  } catch (error) {
    console.warn("[overlay] setContentProtection failed:", error);
  }
}

/** Events (kept as consts so the renderer contract has one source of truth). */
export const EVENT_METRICS = "overlay:metrics";
export const EVENT_TOGGLE = "overlay:toggle";
export const EVENT_SESSION = "overlay:session";
export const EVENT_CLOSED = "overlay:closed";
export const EVENT_SETTINGS = "overlay:settings";
export const EVENT_HOTKEY_ERROR = "overlay:hotkey-error";
export const EVENT_SCREENSHOT = "overlay:screenshot-captured";
/** Another window keeps covering the HUD despite the native re-raise guard. */
export const EVENT_STACKING_WARNING = "overlay:stacking-warning";

/** Session descriptor pushed to the overlay as `overlay:session`. */
export interface OverlaySession {
  gameId: string;
  startedAt: number;
  /** Process id of the game, or `0` while the launch is still pending. */
  pid?: number;
  /** Detected executable, used to match the RTSS FPS entry. */
  exePath?: string;
  /** Display name, when the launch event carried one. */
  name?: string;
  /** True between game-session-lost and game-session-restored (grace period). */
  lost?: boolean;
}

let overlayWindow: BrowserWindow | null = null;
/** Frees the whole HUD renderer when the window has stayed hidden for a while. */
let disposeTimer: NodeJS.Timeout | null = null;
const OVERLAY_DISPOSE_AFTER_MS = 10 * 60_000;
let store: OverlayStore | null = null;
let collapsed = true;
let session: OverlaySession | null = null;
/**
 * Whether the collapsed ticker still resizes itself to its content. A manual
 * resize turns it off so the user's size sticks; a settings change turns it
 * back on (the widget set is what the auto-fit follows).
 */
let tickerAutoFit = true;
let followTimer: NodeJS.Timeout | null = null;
let followGeneration = 0;
let installed = false;
/** Suppresses geometry re-application while the user is dragging the HUD. */
let overlayUserDragging = false;
/** Fallback timer that persists a drag if Electron never emits `moved`. */
let overlayMovePersistTimer: NodeJS.Timeout | null = null;
/** Serializes screenshot captures so two hotkey presses can't interleave. */
let screenshotInFlight = false;
/** Native Z-order watchdog while the HUD is on screen (Windows). */
let stopStackingGuard: (() => void) | null = null;
/** One covered-HUD warning per game session; spam would train users to ignore it. */
let stackingWarningShown = false;
/** Last window rect seen for the running game, used to follow its monitor. */
let sessionRect: NativeRect | null = null;
let sessionRectAt = 0;
/** Foreground window captured before the panel stole focus, restored on collapse/hide. */
let lastForeground: ForegroundWindowInfo | null = null;
/** One-time gamescope notice (see `isGamescopeSession`). */
let gamescopeNoticeShown = false;

function startStackingWatch(win: BrowserWindow): void {
  if (stopStackingGuard) return;
  stopStackingGuard = startStackingGuard(win, {
    onOccludedStrikes: () => {
      if (stackingWarningShown) return;
      stackingWarningShown = true;
      console.warn("[overlay] another fullscreen window keeps covering the HUD");
      emit(EVENT_STACKING_WARNING, { reason: "occluded" });
      // The HUD itself is what is covered, so the warning has to come from the
      // OS surface to be visible at all.
      try {
        if (Notification.isSupported()) {
          new Notification({
            title: "GameIndex overlay is covered",
            body: "This game keeps a fullscreen window above the HUD. Switch the game to borderless / windowed fullscreen to see the overlay.",
            silent: true,
          }).show();
        }
      } catch (error) {
        console.warn("[overlay] could not show the stacking warning:", error);
      }
    },
  });
}

function stopStackingWatch(): void {
  stopStackingGuard?.();
  stopStackingGuard = null;
}

// ── Foreground focus capture/restore ────────────────────────────────
function captureForegroundFocus(win?: BrowserWindow | null): void {
  try {
    const info = foregroundWindowInfo();
    if (!info) return;
    const target = win ?? getOverlayWindow();
    if (target && typeof nativeHandleOf === "function" && nativeHandleOf(target) === info.hwnd) {
      return;
    }
    lastForeground = info;
  } catch (error) {
    console.warn("[overlay] could not capture foreground window:", error);
  }
}

function restoreCapturedForeground(): void {
  const captured = lastForeground;
  lastForeground = null;
  if (!captured) return;
  try {
    if (typeof restoreForegroundWindow === "function" && restoreForegroundWindow(captured)) {
      return;
    }
    console.info(
      `[overlay] foreground restore unavailable for pid ${captured.pid} (native focus refused or unsupported)`,
    );
  } catch (error) {
    console.warn("[overlay] foreground restore failed:", error);
  }
}

/** Focus the expanded panel, capturing the current foreground window first. */
function focusOverlayPanel(win: BrowserWindow): void {
  const settings = getOverlaySettings();
  if (settings.panelFocusMode === "never") return;
  // Gamescope: activating a second toplevel fights the fullscreen game for
  // focus (or vanishes behind it). Never activate there — a user click in a
  // nested/windowed gamescope can still grant focus by compositor rules.
  if (isGamescopeSession()) return;
  captureForegroundFocus(win);
  try {
    win.focus();
  } catch {
    /* some compositors refuse focus for non-activating windows */
  }
}

function hideOverlayWindow(win: BrowserWindow): void {
  restoreCapturedForeground();
  win.hide();
}

/** Display fingerprint for the display the window currently sits on. */
function displayFingerprintForWindow(
  win: BrowserWindow,
): OverlaySettings["posDisplayFingerprint"] {
  try {
    const display = screen.getDisplayMatching(win.getBounds());
    return {
      id: display.id,
      scaleFactor: display.scaleFactor || 1,
      workArea: {
        x: display.workArea.x,
        y: display.workArea.y,
        width: display.workArea.width,
        height: display.workArea.height,
      },
    };
  } catch {
    return null;
  }
}

// ── Settings store ──────────────────────────────────────────────────
function getStore(): OverlayStore {
  if (!store) store = loadOverlayStore();
  return store;
}

function persist(): void {
  if (store) persistOverlayStore(store);
}

function getGlobalSettings(): OverlaySettings {
  return getStore().settings;
}

function profileFor(gameId: string | null | undefined): Partial<OverlaySettings> | undefined {
  if (!gameId) return undefined;
  return getStore().profiles?.[gameId];
}

/**
 * Effective settings: the global settings with the active session's per-game
 * profile (when one exists) merged over them. With no profile this returns
 * the persisted global object itself, so existing mutation paths keep working.
 */
export function getOverlaySettings(): OverlaySettings {
  const global = getGlobalSettings();
  const profile = profileFor(session?.gameId);
  if (!profile || Object.keys(profile).length === 0) return global;
  return normalizeOverlaySettings({ ...global, ...profile });
}

/** Object that position/size mutations should write to (profile when active, else global). */
function mutableSettings(): OverlaySettings {
  const profile = profileFor(session?.gameId);
  return profile ? (profile as OverlaySettings) : getGlobalSettings();
}

/** Snapshot the current global settings as the profile for the active session game. */
export function saveOverlayProfileForCurrentGame(): boolean {
  const gameId = session?.gameId;
  if (!gameId) return false;
  const target = getStore();
  target.profiles = target.profiles ?? {};
  const snapshot: Record<string, unknown> = { ...getGlobalSettings() };
  delete snapshot.profiles;
  target.profiles[gameId] = snapshot as Partial<OverlaySettings>;
  persist();
  emit(EVENT_SETTINGS, getOverlaySettings());
  const win = getOverlayWindow();
  if (win) {
    const effective = getOverlaySettings();
    applyGeometry(win, effective, collapsed);
    applyInteraction(win, effective, collapsed);
  }
  return true;
}

/**
 * Current presentation (ticker vs panel). The renderer pulls this after a
 * mount instead of pushing its boot default: a reload while the panel was open
 * used to race the replay and flip the HUD back to the ticker.
 */
export function getOverlayCollapsed(): boolean {
  return collapsed;
}

export function getOverlaySession(): OverlaySession | null {
  return session;
}

/** Persist a settings change and broadcast the effective settings to every window. */
function commitSettings(next: OverlaySettings): void {
  const target = getStore();
  target.settings = next;
  persist();
  emit(EVENT_SETTINGS, getOverlaySettings());
}

// ── Geometry ────────────────────────────────────────────────────────
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function minOverlaySize(isCollapsed: boolean): [number, number] {
  // Width is shared so expanding never jumps sideways to a different footprint.
  return [MIN_TICKER_WIDTH, isCollapsed ? MIN_TICKER_HEIGHT : MIN_PANEL_HEIGHT];
}

/** Window footprint for the ticker vs the expanded panel, clamped. */
function overlaySize(settings: OverlaySettings, isCollapsed: boolean): [number, number] {
  const [minW, minH] = minOverlaySize(isCollapsed);
  const width = settings.tickerWidth;
  const height = isCollapsed ? settings.tickerHeight : settings.panelHeight;
  return [
    clamp(Number(width) || minW, minW, MAX_OVERLAY_DIM),
    clamp(Number(height) || minH, minH, MAX_OVERLAY_DIM),
  ];
}

/**
 * The monitor the HUD targets. There is no portable "monitor of the game
 * window" API, so this prefers the running game's window when it is (or was
 * recently) in the foreground, then the cursor, then the primary display.
 */
function targetWorkArea(): Rect {
  try {
    const display =
      getSessionDisplay() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = display.workArea;
    return { x: area.x, y: area.y, width: area.width, height: area.height };
  } catch {
    return { x: 0, y: 0, width: 1920, height: 1080 };
  }
}

/**
 * Monitor of the running game, resolved from its own window rect (not the
 * cursor). The native helper only reports the *foreground* window, so the last
 * match is cached: alt-tabbing to a launcher must not teleport the HUD back to
 * the cursor's screen for a couple of minutes.
 */
export function getSessionDisplay(): Electron.Display | null {
  const pid = session?.pid ?? 0;
  if (!pid) {
    sessionRect = null;
    return null;
  }
  const foreground = foregroundWindowInfo();
  if (foreground && foreground.pid === pid) {
    sessionRect = foreground.rect;
    sessionRectAt = Date.now();
  }
  if (!sessionRect || Date.now() - sessionRectAt > 120_000) return null;
  const index = displayIndexContaining(sessionRect, monitorRects());
  if (index == null) return null;
  try {
    return screen.getAllDisplays()[index] ?? null;
  } catch {
    return null;
  }
}

/**
 * Work area of the display nearest `point`, falling back to the cursor's
 * display. Used for the saved HUD position: the overlay must be clamped onto
 * the monitor it was placed on, never onto whichever monitor the cursor
 * happens to hover (that pinned the window to the wrong monitor's edge).
 */
function workAreaForPoint(point: { x: number; y: number } | null): Rect {
  try {
    const probe = point ?? screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(probe).workArea;
    return { x: area.x, y: area.y, width: area.width, height: area.height };
  } catch {
    return { x: 0, y: 0, width: 1920, height: 1080 };
  }
}

/** Work area of the display the window itself sits on. */
function workAreaForWindow(win: BrowserWindow): Rect | null {
  try {
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    return { x: area.x, y: area.y, width: area.width, height: area.height };
  } catch {
    return null;
  }
}

/** Pure corner math, matching the Rust `corner_rect`. */
export function cornerRect(
  corner: OverlayCorner,
  workArea: Rect,
  size: [number, number],
  margin: number,
): { x: number; y: number } {
  const [width, height] = size;
  let x: number;
  let y: number;
  switch (corner) {
    case "top-left":
      x = workArea.x + margin;
      y = workArea.y + margin;
      break;
    case "top-right":
      x = workArea.x + workArea.width - width - margin;
      y = workArea.y + margin;
      break;
    case "bottom-left":
      x = workArea.x + margin;
      y = workArea.y + workArea.height - height - margin;
      break;
    default:
      x = workArea.x + workArea.width - width - margin;
      y = workArea.y + workArea.height - height - margin;
      break;
  }
  // Never place the window outside the work area's top-left, even when the
  // overlay is larger than the monitor (tiny/rotated displays).
  return { x: Math.max(x, workArea.x), y: Math.max(y, workArea.y) };
}

/**
 * Pinned position wins; otherwise keep the current top-left, falling back to
 * the configured corner only when the window is being created (or the user
 * explicitly asks to re-anchor via `overlay_set_corner`).
 */
function resolvePosition(
  settings: OverlaySettings,
  size: [number, number],
  current?: { x: number; y: number } | null,
): { x: number; y: number } {
  const saved =
    typeof settings.posX === "number" && typeof settings.posY === "number"
      ? { x: settings.posX, y: settings.posY }
      : null;
  if (saved) {
    const fingerprint = settings.posDisplayFingerprint;
    if (fingerprint) {
      try {
        // Keep the pinned coordinates verbatim while the display it was placed
        // on still exists. Fullscreen toggles, resolution/DPI changes and work
        // area shifts must never drag a manually placed HUD around; only a
        // removed monitor re-clamps it onto a surviving display below.
        const stillPresent = screen
          .getAllDisplays()
          .some((display) => String(display.id) === String(fingerprint.id));
        if (stillPresent) {
          // The live top-left is authoritative when the window already exists:
          // a native drag may not have reached persistence yet, and the window
          // must never jump back to the previous saved spot mid-gesture.
          const target = current ?? saved;
          return { x: Math.round(target.x), y: Math.round(target.y) };
        }
      } catch {
        /* fall through to the off-screen clamp */
      }
    }
    const workArea = workAreaForPoint(saved);
    return {
      x: Math.round(
        clamp(saved.x, workArea.x, Math.max(workArea.x, workArea.x + workArea.width - size[0])),
      ),
      y: Math.round(
        clamp(saved.y, workArea.y, Math.max(workArea.y, workArea.y + workArea.height - size[1])),
      ),
    };
  }
  if (current) {
    return { x: Math.round(current.x), y: Math.round(current.y) };
  }
  const point = cornerRect(settings.corner, workAreaForPoint(null), size, OVERLAY_MARGIN);
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

// Native Wayland compositors ignore client-requested toplevel positions
// (there is no layer-shell in Electron), so corner anchoring / setBounds
// moves only reliably take effect on X11/XWayland; sizes are honoured.
function applyGeometry(
  win: BrowserWindow,
  settings: OverlaySettings,
  isCollapsed: boolean,
  options?: { reanchor?: boolean },
): void {
  if (win.isDestroyed()) return;
  // Do not fight the user's native window drag with a content-fit resize.
  // Once the drag ends the persisted bounds are re-applied (see finalizeMove).
  if (overlayUserDragging) return;
  // Both presentations share the ticker's minimum width; only their minimum
  // heights differ. Without this the frameless window had no minimum on Windows.
  const [minWidth, minHeight] = minOverlaySize(isCollapsed);
  try {
    win.setMinimumSize(minWidth, minHeight);
  } catch {
    /* unsupported */
  }
  const size = overlaySize(settings, isCollapsed);
  const current = win.getBounds();
  const { x, y } = resolvePosition(
    settings,
    size,
    options?.reanchor ? null : { x: current.x, y: current.y },
  );
  // Skip the no-op round-trip so repeated geometry passes don't churn the window.
  if (
    Math.abs(current.x - x) <= 2 &&
    Math.abs(current.y - y) <= 2 &&
    Math.abs(current.width - size[0]) <= 2 &&
    Math.abs(current.height - size[1]) <= 2
  ) {
    return;
  }
  win.setBounds({
    x,
    y,
    width: Math.round(size[0]),
    height: Math.round(size[1]),
  });
}

/** Whether the window should pass mouse input through to the game behind it. */
function shouldIgnoreCursor(settings: OverlaySettings, isCollapsed: boolean): boolean {
  return isCollapsed && Boolean(settings.tickerClickThrough);
}

/**
 * Click-through + keyboard focus for a presentation. The collapsed ticker is
 * non-activating so it never steals foreground from the game (many borderless
 * games minimise when that happens); the expanded panel needs the keyboard for
 * its notes/hotkey inputs, so it becomes focusable.
 */
function applyInteraction(
  win: BrowserWindow,
  settings: OverlaySettings,
  isCollapsed: boolean,
): void {
  if (win.isDestroyed()) return;
  // Native Wayland (Electron 38): unimplemented no-op, and capabilities
  // already report clickThrough=false there. X11/XWayland honours it, but
  // Linux ignores `forward`, so a click-through ticker receives no hover.
  try {
    win.setIgnoreMouseEvents(shouldIgnoreCursor(settings, isCollapsed), { forward: true });
  } catch (error) {
    console.warn("[overlay] setIgnoreMouseEvents failed:", error);
  }
  // setFocusable is Windows/macOS only; on Linux it is not implemented.
  if (process.platform !== "linux") {
    try {
      win.setFocusable(!isCollapsed);
    } catch (error) {
      console.warn("[overlay] setFocusable failed:", error);
    }
  }
}

// ── Window lifecycle ────────────────────────────────────────────────
function armOverlayDispose(win: BrowserWindow): void {
  if (disposeTimer) clearTimeout(disposeTimer);
  disposeTimer = setTimeout(() => {
    disposeTimer = null;
    if (win.isDestroyed() || win.isVisible()) return;
    // A running game session keeps the HUD warm: destroying it mid-game
    // would turn the next hotkey press into a cold boot and the recreated
    // HUD would have lost the session replay. The idle-desktop dispose
    // (no session) is unaffected and still frees the renderer.
    if (session) return;
    win.destroy();
  }, OVERLAY_DISPOSE_AFTER_MS);
  disposeTimer.unref?.();
}

export function getOverlayWindow(): BrowserWindow | null {
  return overlayWindow && !overlayWindow.isDestroyed() ? overlayWindow : null;
}

export function createOverlayWindow(): BrowserWindow {
  const existing = getOverlayWindow();
  if (existing) return existing;

  const settings = getOverlaySettings();
  const size = overlaySize(settings, collapsed);
  const position = resolvePosition(settings, size);

  const win = new BrowserWindow({
    x: position.x,
    y: position.y,
    width: Math.round(size[0]),
    height: Math.round(size[1]),
    transparent: true,
    frame: false,
    resizable: true,
    show: false,
    alwaysOnTop: true,
    // Electron honours skipTaskbar only on darwin/win32; on Linux it is
    // ignored (the KWin keep-above script sets it on KDE Wayland instead),
    // so an X11 taskbar/pager entry cannot be suppressed through Electron.
    skipTaskbar: true,
    hasShadow: false,
    // Windows/macOS can flip focusability per presentation. Linux has no
    // runtime setFocusable, so the window is created focusable there and the
    // collapsed ticker relies on showInactive() not to steal the game —
    // unavailable on the native Wayland backend, where show() may still be
    // activated by the compositor (no layer-shell in Electron to prevent it).
    focusable: process.platform === "linux",
    backgroundColor: "#00000000",
    title: "GameIndex Overlay",
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // A hidden/throttled HUD would freeze its ticker while the game runs.
      backgroundThrottling: false,
    },
  });

  // Re-assert the transparent native surface after creation; some Windows
  // configurations otherwise keep the system-drawn window background opaque.
  try {
    win.setBackgroundColor("#00000000");
  } catch {
    /* unsupported */
  }
  overlayWindow = win;
  setWindowLabel(win, "overlay");
  attachWindowEvents(win);
  // The HUD must render at full rate while on screen, but a hidden HUD (game
  // exited, hotkey-hidden) has no reason to keep its animations and timers
  // running at full speed. After ten hidden minutes the renderer is destroyed
  // outright; the next present recreates it, so a long desktop day does not
  // pay for a HUD that only appears during games.
  win.on("show", () => {
    if (disposeTimer) {
      clearTimeout(disposeTimer);
      disposeTimer = null;
    }
    win.webContents.setBackgroundThrottling(false);
    startStackingWatch(win);
  });
  win.on("hide", () => {
    win.webContents.setBackgroundThrottling(true);
    stopStackingWatch();
    armOverlayDispose(win);
  });
  // The "screen-saver" level is Windows/macOS only; on Linux the flag alone
  // applies on X11 and is a no-op on native Wayland (KWin script aside).
  win.setAlwaysOnTop(true, "screen-saver");
  if (process.platform === "win32") {
    // Never let the HUD become an ordinary app window: no taskbar entry, no
    // Alt-Tab card, and never a fullscreen window that the OS manages.
    try {
      win.setSkipTaskbar(true);
    } catch {
      /* unsupported */
    }
    try {
      win.setFullScreenable(false);
    } catch {
      /* unsupported */
    }
  }
  if (process.platform === "darwin") {
    // A full-screen game on macOS lives in its own Space; the auxiliary window
    // behavior (set below) plus this keeps the HUD out of Mission Control
    // without ever becoming a fullscreen window itself.
    try {
      win.setFullScreenable(false);
    } catch {
      /* unsupported */
    }
    try {
      win.setHiddenInMissionControl(true);
    } catch {
      /* unsupported */
    }
  }
  // X11: sticky/all-workspaces hint. Native Wayland: no-op in Electron
  // (no workspace protocol); harmless either way.
  if (process.platform !== "win32") {
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      /* unsupported on this platform */
    }
  }
  applyInteraction(win, settings, collapsed);

  // Push the current state on every successful load. This also covers a
  // renderer crash/reload, where the React tree starts from defaults.
  win.webContents.on("did-finish-load", () => {
    const target = getOverlayWindow();
    if (!target) return;
    emitTo(target, EVENT_SETTINGS, getOverlaySettings());
    emitTo(target, EVENT_SESSION, session);
    emitTo(target, EVENT_TOGGLE, { collapsed });
    target.setAlwaysOnTop(true, "screen-saver");
    // A crash-recovery reload needs its sampler again: the previous sampler
    // died with the renderer, and without this a visible HUD sits on "—"
    // until the next presentation change.
    if (session) spawnLiveMetrics(getOverlaySettings());
  });

  // Recover from a renderer crash or a hung HUD instead of leaving an empty
  // transparent rectangle on top of the game. Throttled so a genuinely
  // broken renderer cannot reload in a loop.
  let lastRecovery = 0;
  const recover = (reason: string) => {
    const target = getOverlayWindow();
    if (!target || target.isDestroyed()) return;
    const now = Date.now();
    if (now - lastRecovery < 10_000) return;
    lastRecovery = now;
    console.error(`[overlay] recovering renderer after ${reason}`);
    void loadRenderer(target, { window: "overlay" }).catch((error) =>
      console.error("[overlay] renderer reload failed:", error),
    );
  };
  win.webContents.on("render-process-gone", (_event, details) =>
    recover(`render-process-gone (${details.reason})`),
  );
  win.webContents.on("unresponsive", () => recover("unresponsive"));

  // `alwaysOnTop` is a request, not a guarantee: games that enter fullscreen
  // sometimes re-assert their own Z order, and a KWin restart drops its rule.
  win.on("show", () => {
    if (win.isDestroyed()) return;
    win.setAlwaysOnTop(true, "screen-saver");
    void reapplyKwinOverlayKeepAbove();
  });

  // Native window drag (Windows/macOS app-region drag). `will-move` is only
  // emitted for user-driven moves, so programmatic `setBounds` calls never set
  // the drag guard. Persist immediately once the gesture ends so content-fit
  // resizes, presentation switches or a hide/show cannot snap the HUD back to
  // its old spot or corner before the renderer's debounced save arrives.
  const finalizeUserMove = () => {
    if (overlayMovePersistTimer) {
      clearTimeout(overlayMovePersistTimer);
      overlayMovePersistTimer = null;
    }
    if (!overlayUserDragging) return;
    overlayUserDragging = false;
    saveOverlayBounds();
    applyGeometry(win, getOverlaySettings(), collapsed);
  };
  win.on("will-move", () => {
    overlayUserDragging = true;
    if (overlayMovePersistTimer) {
      clearTimeout(overlayMovePersistTimer);
      overlayMovePersistTimer = null;
    }
  });
  win.on("moved", () => {
    if (!overlayUserDragging) return;
    finalizeUserMove();
  });
  win.on("move", () => {
    if (!overlayUserDragging) return;
    if (overlayMovePersistTimer) clearTimeout(overlayMovePersistTimer);
    overlayMovePersistTimer = setTimeout(() => {
      overlayMovePersistTimer = null;
      if (overlayUserDragging) finalizeUserMove();
    }, 800);
    overlayMovePersistTimer.unref?.();
  });

  win.on("closed", () => {
    overlayWindow = null;
    stopStackingWatch();
    if (disposeTimer) {
      clearTimeout(disposeTimer);
      disposeTimer = null;
    }
    if (overlayMovePersistTimer) {
      clearTimeout(overlayMovePersistTimer);
      overlayMovePersistTimer = null;
    }
    overlayUserDragging = false;
    stopFollow();
    stopLiveMetrics();
    // The session belongs to the game, not to this window: the 10-minute
    // dispose may have closed it while the game is still running, and wiping
    // the session here made the recreated HUD believe no game was tracked
    // until the next lifecycle event. `setSession(null)` on real game exit is
    // the only place that clears it.
    emit(EVENT_CLOSED, null);
  });

  void loadRenderer(win, { window: "overlay" }).catch((error) =>
    console.error("[overlay] initial renderer load failed:", error),
  );
  return win;
}

interface PresentOverlayOptions {
  /** Explicit show (the `overlay_show` command) bypasses the enabled gate. */
  force?: boolean;
}

/** Build (if needed), position and show the overlay in one presentation. */
export function presentOverlay(isCollapsed: boolean, options?: PresentOverlayOptions): void {
  const settings = getOverlaySettings();
  if (!settings.enabled && !options?.force) return;
  if (isGamescopeSession() && !gamescopeNoticeShown) {
    gamescopeNoticeShown = true;
    console.info(
      "[overlay] gamescope session: HUD will not activate and always-on-top is limited; use Steam's overlay over a fullscreen gamescope game",
    );
  }
  collapsed = isCollapsed;
  const win = createOverlayWindow();

  if (win.isMinimized()) win.restore();
  // Re-assert topmost on every show: some games reset the Z order when they
  // enter fullscreen, which would otherwise bury the HUD.
  win.setAlwaysOnTop(true, "screen-saver");
  applyGeometry(win, settings, isCollapsed);
  // Deliberately no focus(): yanking focus from a running game can drop its
  // input. The HUD is always-on-top; clicking the ticker expands it.
  // `showInactive` is unsupported on the native Wayland backend and can
  // leave the window hidden, so use a plain show there. This follows the
  // *backend*, not the session: on XWayland (forced x11) showInactive is
  // what keeps the collapsed ticker from activating over the game.
  if (isNativeWaylandBackend()) win.show();
  else win.showInactive();
  // Some compositors ignore `showInactive`; fall back to a plain show so an
  // enabled overlay is never silently left hidden.
  if (!win.isVisible()) win.show();
  win.setAlwaysOnTop(true, "screen-saver");
  applyInteraction(win, settings, isCollapsed);

  // The panel is the interactive surface: give it keyboard focus so notes,
  // settings and hotkey fields work immediately (unless panelFocusMode is
  // "never"). The collapsed ticker never takes focus (showInactive +
  // non-focusable on Windows/macOS). The prior foreground window is captured
  // first so collapse/hide can hand focus back to the game.
  if (!isCollapsed) {
    focusOverlayPanel(win);
  }

  // Replay the current session so a freshly built overlay renders without
  // waiting for the next lifecycle event, and tell the renderer which
  // presentation to draw (it boots on the ticker otherwise).
  emitTo(win, EVENT_SESSION, session);
  emitTo(win, EVENT_TOGGLE, { collapsed: isCollapsed });

  void reapplyKwinOverlayKeepAbove();
  spawnLiveMetrics(settings);
  startFollow();
}

/**
 * Re-apply the full presentation after a transient hide (screenshot, capture
 * exclusion): interaction mode, topmost, panel focus when the panel was open,
 * the stacking guard, the monitor-follow tick, and live metrics.
 */
export function restoreOverlayPresentation(options?: {
  panelWasOpen?: boolean;
  wasVisible?: boolean;
}): void {
  if (options?.wasVisible === false) return;
  const win = getOverlayWindow();
  if (!win || win.isDestroyed()) return;
  const settings = getOverlaySettings();
  win.setAlwaysOnTop(true, "screen-saver");
  applyInteraction(win, settings, collapsed);
  if (!win.isVisible()) {
    if (isNativeWaylandBackend()) win.show();
    else win.showInactive();
    if (!win.isVisible()) win.show();
    win.setAlwaysOnTop(true, "screen-saver");
  }
  const panelWasOpen = options?.panelWasOpen ?? !collapsed;
  if (panelWasOpen) focusOverlayPanel(win);
  startStackingWatch(win);
  void reapplyKwinOverlayKeepAbove();
  if (session) spawnLiveMetrics(settings);
  startFollow();
}

/** Show the HUD in the ticker presentation (surface-level entry point). */
export function showOverlay(): void {
  presentOverlay(true);
}

/** Hide the HUD without destroying it; the next show is then instant. */
export function hideOverlay(): void {
  const win = getOverlayWindow();
  if (win) hideOverlayWindow(win);
  stopLiveMetrics();
  stopFollow();
}

/** Hotkey behaviour: hidden → ticker → panel → hidden. */
export function toggleOverlayFromHotkey(): void {
  if (!getOverlaySettings().enabled) return;
  const win = getOverlayWindow();
  const visible = win?.isVisible() ?? false;
  if (!visible) {
    presentOverlay(true);
    return;
  }
  if (collapsed) {
    presentOverlay(false);
    return;
  }
  if (win) hideOverlayWindow(win);
  stopLiveMetrics();
  stopFollow();
}

/** Switch presentation, resizing/repositioning to match the visible content. */
export function setOverlayCollapsed(isCollapsed: boolean): void {
  collapsed = isCollapsed;
  const win = getOverlayWindow();
  if (!win) return;
  const settings = getOverlaySettings();
  applyGeometry(win, settings, isCollapsed);
  applyInteraction(win, settings, isCollapsed);
  win.setAlwaysOnTop(true, "screen-saver");
  if (!isCollapsed && !win.isDestroyed()) {
    focusOverlayPanel(win);
  } else if (!win.isDestroyed()) {
    try {
      win.blur();
    } catch {
      /* no-op on unsupported platforms */
    }
    restoreCapturedForeground();
  }
}

/**
 * Native whole-window alpha for the idle fade. Windows/macOS support this;
 * on Linux `setOpacity` is a no-op in the bundled Electron 38
 * (@platform win32,darwin), so return false and let the renderer's CSS
 * `--overlay-opacity` fallback engage instead.
 */
export function setOverlayOpacity(opacity: number): boolean {
  const win = getOverlayWindow();
  if (!win || process.platform === "linux") return false;
  try {
    win.setOpacity(clamp(Number(opacity) || 0, 0, 1));
    return true;
  } catch {
    return false;
  }
}

/**
 * Apply a window-relative hit shape (DIP rects) so only the supplied regions
 * receive mouse input. Null/empty clears the shape. Returns success.
 */
export function setOverlayHitShape(rects: unknown): boolean {
  const win = getOverlayWindow();
  if (!win || win.isDestroyed() || typeof win.setShape !== "function") return false;
  const clearShape = (): boolean => {
    try {
      (win.setShape as (value: unknown) => void)(null);
      return true;
    } catch {
      try {
        win.setShape([]);
        return true;
      } catch {
        return false;
      }
    }
  };
  if (rects == null) return clearShape();
  if (!Array.isArray(rects)) return false;
  if (rects.length === 0) return clearShape();
  const valid: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (const entry of rects) {
    if (valid.length >= 64) break;
    if (!entry || typeof entry !== "object") continue;
    const r = entry as Record<string, unknown>;
    const x = Number(r.x);
    const y = Number(r.y);
    const width = Number(r.width);
    const height = Number(r.height);
    if (![x, y, width, height].every(Number.isFinite)) continue;
    if (width <= 0 || height <= 0) continue;
    valid.push({ x, y, width, height });
  }
  if (valid.length === 0) return clearShape();
  try {
    win.setShape(valid);
    return true;
  } catch (error) {
    console.warn("[overlay] setShape failed:", error);
    return false;
  }
}

/** Jump from the HUD to the full overlay settings page. */
export function openOverlaySettings(): void {
  hideOverlay();
  revealMainWindow();
  emit("app:navigate", "/settings/overlay");
}

// ── Topmost guard (formerly monitor follow) ─────────────────────────
/**
 * Periodically re-assert always-on-top while the HUD is visible. Position is
 * deliberately never touched here: the HUD stays pinned wherever it was placed
 * (only a removed monitor re-clamps it in `resolvePosition`).
 */
function startFollow(): void {
  stopFollow();
  followGeneration += 1;
  const generation = followGeneration;
  followTimer = setInterval(() => {
    const win = getOverlayWindow();
    if (!win || !win.isVisible() || generation !== followGeneration) {
      stopFollow();
      return;
    }
    // Keep the HUD above fullscreen games that may have re-claimed topmost.
    win.setAlwaysOnTop(true, "screen-saver");
  }, 5000);
  followTimer.unref?.();
}

function stopFollow(): void {
  if (followTimer) {
    clearInterval(followTimer);
    followTimer = null;
  }
  followGeneration += 1;
}

// ── Live metrics ────────────────────────────────────────────────────
/**
 * Start telemetry while the HUD is on screen (there is nothing to render
 * otherwise). The Electron sampler reads whole-machine CPU/RAM (see
 * `overlayMetrics.ts`), so no process id or GPU selection is involved.
 */
export function startOverlayLiveMetrics(options: {
  intervalMs?: number | null;
  pid?: number | null;
  exe?: string | null;
  exePath?: string | null;
  gameId?: string | null;
  name?: string | null;
  gameName?: string | null;
} = {}): void {
  // Honor a renderer-passed identity (detection/deep-dive): adopt it through
  // the same setSession() path a watcher launch uses, so sampling, monitor
  // follow, screenshot folder, and recording title all follow the game.
  const passedPid =
    typeof options.pid === "number" && Number.isFinite(options.pid) && options.pid > 0
      ? Math.round(options.pid)
      : 0;
  const passedExe = String(options.exePath ?? options.exe ?? "").trim() || undefined;
  const passedGameId = String(options.gameId ?? "").trim() || undefined;
  const passedName = String(options.name ?? options.gameName ?? "").trim() || undefined;
  if (passedPid || passedExe || passedGameId) {
    if (!session) {
      const gameId =
        passedGameId ??
        (passedPid ? `detected:${passedPid}` : `detected:${passedExe ?? "game"}`);
      setSession({
        gameId,
        pid: passedPid,
        exePath: passedExe,
        name: passedName,
        startedAt: Date.now(),
      });
    } else if (
      (passedPid && passedPid !== session.pid) ||
      (passedExe && passedExe !== session.exePath) ||
      (passedName && !session.name)
    ) {
      const synthetic = session.gameId.startsWith("detected:");
      setSession({
        ...session,
        gameId: synthetic && passedPid ? `detected:${passedPid}` : session.gameId,
        pid: passedPid || session.pid || 0,
        exePath: passedExe ?? session.exePath,
        name: passedName ?? session.name,
        lost: false,
      });
    }
  }
  const win = getOverlayWindow();
  if (!win || !win.isVisible()) return;
  const settings = getOverlaySettings();
  const interval =
    typeof options.intervalMs === "number" && Number.isFinite(options.intervalMs)
      ? options.intervalMs
      : settings.pollIntervalMs;
  startLiveMetrics(
    interval,
    (sample) => {
      const target = getOverlayWindow();
      if (!target) return;
      emitTo(target, EVENT_METRICS, sample);
    },
    { exePath: session?.exePath ?? null, pid: session?.pid ?? null, gameId: session?.gameId ?? null },
  );
}

function spawnLiveMetrics(settings: OverlaySettings): void {
  startOverlayLiveMetrics({ intervalMs: settings.pollIntervalMs });
}

// ── Bounds / drag / resize ──────────────────────────────────────────
/**
 * Persist the window's current position + footprint for the active
 * presentation. Called (debounced) by the renderer after a drag or resize.
 */
export function saveOverlayBounds(): void {
  const win = getOverlayWindow();
  if (!win || win.isDestroyed() || overlayUserDragging) return;
  const settings = getOverlaySettings();
  const bounds = win.getBounds();
  const target = mutableSettings();

  // Pin the exact top-left the window is at right now. Resizes, drags and
  // presentation switches all preserve this top-left, so persisting it on
  // every geometry change keeps the HUD from snapping back to a corner later.
  const x = Math.round(bounds.x);
  const y = Math.round(bounds.y);
  settings.posX = x;
  settings.posY = y;
  target.posX = x;
  target.posY = y;
  const fingerprint = displayFingerprintForWindow(win);
  settings.posDisplayFingerprint = fingerprint;
  target.posDisplayFingerprint = fingerprint;

  // A resize in either presentation changes the one shared width. Keeping the
  // legacy panelWidth mirror in sync also prevents an older saved value from
  // leaking back in after a downgrade or partial restore.
  settings.tickerWidth = clamp(bounds.width, MIN_TICKER_WIDTH, MAX_OVERLAY_DIM);
  settings.panelWidth = settings.tickerWidth;
  target.tickerWidth = settings.tickerWidth;
  target.panelWidth = settings.tickerWidth;
  if (collapsed) {
    settings.tickerHeight = clamp(bounds.height, MIN_TICKER_HEIGHT, MAX_OVERLAY_DIM);
    target.tickerHeight = settings.tickerHeight;
  } else {
    settings.panelHeight = clamp(bounds.height, MIN_PANEL_HEIGHT, MAX_OVERLAY_DIM);
    target.panelHeight = settings.panelHeight;
  }
  persist();
}

/**
 * Resize the ticker to fit its measured content. Ignores sub-3 px churn so the
 * renderer's ResizeObserver can't ping-pong with mixed-DPI layout passes.
 */
export function fitOverlayTicker(width: number, height: number): void {
  if (!collapsed || !tickerAutoFit) return;
  const settings = getOverlaySettings();
  const nextWidth = clamp(Number(width) || MIN_TICKER_WIDTH, MIN_TICKER_WIDTH, MAX_OVERLAY_DIM);
  const nextHeight = clamp(Number(height) || MIN_TICKER_HEIGHT, MIN_TICKER_HEIGHT, MAX_OVERLAY_DIM);
  if (
    Math.abs(settings.tickerWidth - nextWidth) < 3 &&
    Math.abs(settings.tickerHeight - nextHeight) < 3
  ) {
    return;
  }
  settings.tickerWidth = nextWidth;
  settings.panelWidth = nextWidth;
  settings.tickerHeight = nextHeight;
  const target = mutableSettings();
  target.tickerWidth = nextWidth;
  target.panelWidth = nextWidth;
  target.tickerHeight = nextHeight;
  persist();
  const win = getOverlayWindow();
  if (win) applyGeometry(win, settings, true);
}

/**
 * Move the HUD by a physical-pixel delta (the renderer's pointer drag path,
 * used on Wayland where the native move gesture is unavailable). The first
 * move seeds an explicit position from the current corner.
 */
export function moveOverlayBy(dx: number, dy: number): void {
  const win = getOverlayWindow();
  if (!win) return;
  const settings = getOverlaySettings();
  const size = overlaySize(settings, collapsed);
  // Drag math is relative to the display the HUD is on; clamping into the
  // cursor's work area could teleport the window across monitors mid-drag.
  const workArea = workAreaForWindow(win) ?? targetWorkArea();

  // The renderer sends physical pixels (pointer deltas × devicePixelRatio);
  // BrowserWindow geometry is DIP.
  let scale = 1;
  try {
    scale = screen.getDisplayMatching(win.getBounds()).scaleFactor || 1;
  } catch {
    scale = 1;
  }
  const deltaX = Number(dx) / scale;
  const deltaY = Number(dy) / scale;
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;

  // Pointer-drag deltas are applied to the live window position (not the
  // corner anchor), so a HUD pinned by a prior content resize cannot jump.
  const live = win.getBounds();
  const nextX = clamp(
    live.x + deltaX,
    workArea.x,
    Math.max(workArea.x, workArea.x + workArea.width - size[0]),
  );
  const nextY = clamp(
    live.y + deltaY,
    workArea.y,
    Math.max(workArea.y, workArea.y + workArea.height - size[1]),
  );

  settings.posX = Math.round(nextX);
  settings.posY = Math.round(nextY);
  const target = mutableSettings();
  target.posX = settings.posX;
  target.posY = settings.posY;
  applyGeometry(win, settings, collapsed, { reanchor: true });
  const fingerprint = displayFingerprintForWindow(win);
  settings.posDisplayFingerprint = fingerprint;
  target.posDisplayFingerprint = fingerprint;
  persist();
}

/** Resize the HUD to `width` × `height` logical pixels (drag handles). */
export function resizeOverlayTo(width: number, height: number): void {
  const settings = getOverlaySettings();
  const [minW, minH] = minOverlaySize(collapsed);
  const nextWidth = clamp(Number(width) || minW, minW, MAX_OVERLAY_DIM);
  const nextHeight = clamp(Number(height) || minH, minH, MAX_OVERLAY_DIM);

  settings.tickerWidth = nextWidth;
  settings.panelWidth = nextWidth;
  // The user sized the shared width directly; stop content auto-fit from
  // snapping it back until the widget set changes again.
  tickerAutoFit = false;
  if (collapsed) {
    settings.tickerHeight = nextHeight;
  } else {
    settings.panelHeight = nextHeight;
  }
  const target = mutableSettings();
  target.tickerWidth = nextWidth;
  target.panelWidth = nextWidth;
  if (collapsed) target.tickerHeight = nextHeight;
  else target.panelHeight = nextHeight;
  persist();
  const win = getOverlayWindow();
  if (win) applyGeometry(win, settings, collapsed);
}

/** Reposition to a new corner and persist the choice. */
export function setOverlayCorner(corner: string): OverlaySettings {
  if (!isOverlayCorner(corner)) {
    throw new Error(`invalid overlay corner: ${corner}`);
  }
  const settings = getOverlaySettings();
  settings.corner = corner;
  // Re-anchor to the corner: drop any dragged position.
  settings.posX = null;
  settings.posY = null;
  settings.posDisplayFingerprint = null;
  const target = mutableSettings();
  target.corner = corner;
  target.posX = null;
  target.posY = null;
  target.posDisplayFingerprint = null;
  persist();
  emit(EVENT_SETTINGS, getOverlaySettings());
  const win = getOverlayWindow();
  if (win) applyGeometry(win, settings, collapsed, { reanchor: true });
  if (win && win.isVisible()) startFollow();
  return getOverlaySettings();
}

// ── Settings / hotkeys ──────────────────────────────────────────────
type BindingKind = "toggle" | "screenshot" | "record" | "replay";

interface RegisteredBinding {
  /** Accelerator as stored in settings (Tauri spelling). */
  raw: string;
  /** Accelerator actually handed to `globalShortcut`. */
  electron: string;
}

const bindings: Record<BindingKind, RegisteredBinding | null> = {
  toggle: null,
  screenshot: null,
  record: null,
  replay: null,
};

function acceleratorKey(accelerator: string): string {
  return normalizeAccelerator(String(accelerator ?? "").trim()).toLowerCase();
}

function findDuplicateBinding(
  settings: OverlaySettings,
): { kind: BindingKind; accelerator: string; conflictsWith: BindingKind } | null {
  const entries: Array<[BindingKind, string]> = [
    ["toggle", settings.hotkey],
    ["screenshot", settings.screenshotHotkey],
  ];
  if (settings.videoEnabled !== false) {
    entries.push(["record", settings.videoHotkey], ["replay", settings.replayHotkey]);
  }
  const seen = new Map<string, BindingKind>();
  for (const [kind, accelerator] of entries) {
    const trimmed = String(accelerator ?? "").trim();
    if (!trimmed) continue;
    const key = acceleratorKey(trimmed);
    const other = seen.get(key);
    if (other) return { kind, accelerator: trimmed, conflictsWith: other };
    seen.set(key, kind);
  }
  return null;
}

/**
 * "foreground-game" gate: a tracked/detected session must exist and its
 * window must be foreground (pid, or exe when known). When the foreground
 * window cannot be resolved, dispatch is allowed only while the HUD itself
 * is visible (unknown → allow-if-visible, never block blindly).
 */
function hotkeyGateAllows(): boolean {
  const settings = getOverlaySettings();
  if (settings.hotkeyGate !== "foreground-game") return true;
  // Linux has no foreground-window probe (lib/winStacking is win32-only), so
  // `foregroundWindowInfo()` is always null and the visible-only fallback
  // below could never open the HUD from hidden. Allow dispatch instead.
  if (process.platform === "linux") return true;
  const win = getOverlayWindow();
  const overlayVisible = win?.isVisible() ?? false;
  if (!session) return overlayVisible;
  let foreground: ForegroundWindowInfo | null = null;
  try {
    foreground = foregroundWindowInfo();
  } catch {
    foreground = null;
  }
  if (!foreground) return overlayVisible;
  if (session.pid && foreground.pid === session.pid) return true;
  const fgExe = (foreground as { exePath?: string }).exePath;
  if (fgExe && session.exePath) {
    const base = (p: string) => p.split(/[\\/]/).pop()?.toLowerCase() ?? "";
    if (base(fgExe) && base(fgExe) === base(session.exePath)) return true;
  }
  if (!session.pid && !fgExe) return overlayVisible;
  return false;
}

function dispatchBinding(kind: BindingKind): void {
  const settings = getOverlaySettings();
  // Every dispatch is gated on the master switch: a stale binding must never
  // act on a HUD the user turned off.
  if (!settings.enabled) return;
  if (!hotkeyGateAllows()) return;
  if (kind === "toggle") {
    toggleOverlayFromHotkey();
    return;
  }
  if (kind === "screenshot") {
    // captureScreenshot emits the overlay:screenshot-captured {error} event
    // (and a hidden-HUD notification) before rethrowing, so this catch only
    // logs — the renderer toast comes from that event, not console-only.
    void captureScreenshot(null).catch((error: unknown) => {
      console.error("[overlay] screenshot hotkey failed:", error);
    });
    return;
  }
  if (settings.videoEnabled === false) return;
  // Dynamic import: the capture controller imports this module for the HUD
  // window/session state, so a static import would close a cycle.
  void (async () => {
    const controller = await import("../features/capture/controller");
    if (kind === "record") {
      await controller.toggleRecording();
      return;
    }
    // Replay: save the window when the buffer is armed, otherwise arm it. One
    // binding covers "I want that last play" without a second dead-end state.
    // A running take wins: the replay hotkey must never silently end it.
    const state = await controller.getCaptureState();
    if (state.recording) return;
    if (state.replayBuffering) await controller.saveReplay();
    else await controller.startReplay();
  })().catch((error: unknown) => {
    emitHotkeyError(
      kind,
      kind === "record" ? settings.videoHotkey : settings.replayHotkey,
      error,
    );
  });
}

/**
 * Map Tauri accelerator spellings onto Electron's.
 *
 * The renderer records accelerators from `KeyboardEvent.key` (`ArrowUp`,
 * `Escape`, …) because that is what the Tauri global-shortcut plugin parsed.
 * Electron's parser wants `Up` / `Down` / `Left` / `Right`.
 */
function normalizeAccelerator(accelerator: string): string {
  const aliases: Record<string, string> = {
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    CmdOrCtrl: "CommandOrControl",
    Cmd: "Command",
    Option: "Alt",
    OS: "Super",
  };
  return accelerator
    .split("+")
    .map((part) => aliases[part] ?? part)
    .join("+");
}

/**
 * Register `accelerator` for `kind`, replacing any previous binding. An empty
 * accelerator unbinds; an invalid/conflicting one keeps the previous binding
 * registered and throws a readable error.
 */
function registerBinding(kind: BindingKind, accelerator: string): void {
  const previous = bindings[kind];
  const trimmed = String(accelerator ?? "").trim();

  if (!trimmed) {
    if (previous) {
      try {
        globalShortcut.unregister(previous.electron);
      } catch {
        /* already gone */
      }
    }
    bindings[kind] = null;
    return;
  }

  if (previous?.raw === trimmed) return;

  const electronAccelerator = normalizeAccelerator(trimmed);
  // Duplicate across kinds: never bind the same accelerator twice.
  for (const kindKey of Object.keys(bindings) as BindingKind[]) {
    if (kindKey === kind) continue;
    const other = bindings[kindKey];
    if (other && other.electron.toLowerCase() === electronAccelerator.toLowerCase()) {
      throw new Error(
        `accelerator '${trimmed}' is already bound to ${kindKey}`,
      );
    }
  }
  let registered = false;
  try {
    registered = globalShortcut.register(electronAccelerator, () => dispatchBinding(kind));
  } catch (error) {
    throw new Error(
      `failed to register '${trimmed}': ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!registered) {
    // The previous binding is still in place: we never unregistered it.
    throw new Error(`failed to register '${trimmed}': accelerator is unavailable`);
  }

  if (previous) {
    try {
      globalShortcut.unregister(previous.electron);
    } catch {
      /* already gone */
    }
  }
  bindings[kind] = { raw: trimmed, electron: electronAccelerator };
}

function unregisterAllBindings(): void {
  for (const kind of ["toggle", "screenshot", "record", "replay"] as BindingKind[]) {
    const binding = bindings[kind];
    if (binding) {
      try {
        globalShortcut.unregister(binding.electron);
      } catch {
        /* already gone */
      }
      bindings[kind] = null;
    }
  }
}

function emitHotkeyError(binding: BindingKind, accelerator: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[overlay] ${binding} hotkey registration failed: ${message}`);
  // Non-fatal, but the settings UI should know the binding was rejected
  // (conflict / invalid accelerator) so it can warn the user.
  emit(EVENT_HOTKEY_ERROR, { binding, accelerator, error: message });
}

/**
 * (Re)apply the stored hotkeys. The toggle binding is authoritative: when the
 * overlay is disabled every binding is dropped so a stray Shift+F1 can never
 * pop a HUD the user turned off.
 */
function applyHotkeys(
  settings: OverlaySettings,
  options?: { throwOnToggleError?: boolean },
): void {
  if (!settings.enabled) {
    unregisterAllBindings();
    return;
  }
  // Every binding is attempted independently: a toggle failure must not skip
  // the remaining bindings, and each failure is collected/reported.
  const errors: unknown[] = [];
  let toggleError: unknown = null;
  try {
    registerBinding("toggle", settings.hotkey);
  } catch (error) {
    toggleError = error;
    errors.push(error);
    emitHotkeyError("toggle", settings.hotkey, error);
  }
  // Screenshot and video capture are best-effort; a conflict is reported,
  // never fatal (the overlay itself must stay usable).
  try {
    registerBinding("screenshot", settings.screenshotHotkey);
  } catch (error) {
    errors.push(error);
    emitHotkeyError("screenshot", settings.screenshotHotkey, error);
  }
  if (settings.videoEnabled === false) {
    try {
      registerBinding("record", "");
      registerBinding("replay", "");
    } catch (error) {
      errors.push(error);
    }
    if (options?.throwOnToggleError && toggleError) throw toggleError;
    return;
  }
  try {
    registerBinding("record", settings.videoHotkey);
  } catch (error) {
    errors.push(error);
    emitHotkeyError("record", settings.videoHotkey, error);
  }
  try {
    registerBinding("replay", settings.replayHotkey);
  } catch (error) {
    errors.push(error);
    emitHotkeyError("replay", settings.replayHotkey, error);
  }
  if (options?.throwOnToggleError && toggleError) throw toggleError;
}

/** Persist a full settings payload and apply the parts the backend owns. */
export function saveOverlaySettings(raw: Partial<OverlaySettings>): void {
  if (raw && typeof raw === "object" && raw.corner != null && !isOverlayCorner(raw.corner)) {
    throw new Error(`invalid overlay corner: ${String(raw.corner)}`);
  }
  const settings = normalizeOverlaySettings(raw);
  // Duplicate accelerator across kinds: reject with an error event and do
  // not persist (or rebind anything).
  if (settings.enabled) {
    const duplicate = findDuplicateBinding(settings);
    if (duplicate) {
      const error = new Error(
        `accelerator '${duplicate.accelerator}' is already bound to ${duplicate.conflictsWith}`,
      );
      emitHotkeyError(duplicate.kind, duplicate.accelerator, error);
      throw error;
    }
  }
  // Apply the hotkeys first: an invalid/conflicting accelerator must reject the
  // save instead of persisting a binding that never took effect. Remaining
  // bindings are still applied (applyHotkeys collects errors) before throwing.
  applyHotkeys(settings, { throwOnToggleError: true });
  // A settings change alters the ticker's widget set, so let the content
  // auto-fit take over again even if the user had resized manually.
  tickerAutoFit = true;
  commitSettings(settings);

  const win = getOverlayWindow();
  if (win) {
    const effective = getOverlaySettings();
    applyGeometry(win, effective, collapsed);
    applyInteraction(win, effective, collapsed);
    if (session && win.isVisible()) spawnLiveMetrics(effective);
  }
}

const HOTKEY_SETTING_FIELDS = ["hotkey", "screenshotHotkey", "videoHotkey", "replayHotkey"] as const;

/**
 * Persist a single settings patch and broadcast the effective settings. A
 * patch carrying any hotkey field routes through the full apply path (the
 * same duplicate/registration checks as a dedicated rebind/save).
 */
export function updateOverlaySettings(patch: Partial<OverlaySettings>): OverlaySettings {
  const hasHotkeyField = HOTKEY_SETTING_FIELDS.some(
    (field) =>
      Object.prototype.hasOwnProperty.call(patch, field) &&
      (patch as Record<string, unknown>)[field] !== undefined,
  );
  if (hasHotkeyField) {
    const merged = normalizeOverlaySettings({ ...getGlobalSettings(), ...patch });
    saveOverlaySettings(merged);
    return getOverlaySettings();
  }
  const next = normalizeOverlaySettings({ ...getGlobalSettings(), ...patch });
  commitSettings(next);
  const effective = getOverlaySettings();
  const win = getOverlayWindow();
  if (win) {
    applyGeometry(win, effective, collapsed);
    applyInteraction(win, effective, collapsed);
  }
  return effective;
}

/**
 * Re-register the global toggle hotkey and return the updated settings. On an
 * invalid accelerator the error is thrown and the previous binding is kept.
 */
export function setOverlayHotkey(accelerator: string): OverlaySettings {
  const settings = getGlobalSettings();
  const trimmed = String(accelerator ?? "").trim();
  if (trimmed && settings.enabled) {
    const key = acceleratorKey(trimmed);
    const others: Array<[BindingKind, string]> = [
      ["screenshot", settings.screenshotHotkey],
      ["record", settings.videoHotkey],
      ["replay", settings.replayHotkey],
    ];
    for (const [kind, other] of others) {
      if (other && acceleratorKey(other) === key) {
        const error = new Error(`accelerator '${trimmed}' is already bound to ${kind}`);
        emitHotkeyError("toggle", trimmed, error);
        throw error;
      }
    }
  }
  // While the overlay is disabled the accelerator is recorded but NOT bound.
  if (settings.enabled) registerBinding("toggle", trimmed);
  settings.hotkey = trimmed;
  persist();
  emit(EVENT_SETTINGS, getOverlaySettings());
  return getOverlaySettings();
}

/**
 * Whether the platform supports a native window backdrop (real
 * behind-the-window blur).
 *
 * Always `false` here: Chromium cannot apply DWM acrylic/mica to a transparent
 * window (the two are mutually exclusive), and the HUD must be transparent for
 * its rounded card. The renderer therefore uses its CSS glass fallback. The
 * `overlay_set_window_effect` command still records the preference so the
 * contract stays intact.
 */
export function nativeBlurSupported(): boolean {
  return false;
}

/**
 * Persist the native-backdrop preference + tint.
 *
 * `overlay_native_blur_supported()` reports false on every platform here, so
 * the renderer only ever calls this with `enabled: false`. The stored
 * `nativeBlur` preference is left untouched in that case rather than being
 * flattened by the platform's limitation; `effectColor` is cleared so a stale
 * tint can't be replayed.
 */
export function setOverlayWindowEffect(enabled: boolean, color: unknown): void {
  const settings = getGlobalSettings();
  const channels = Array.isArray(color) ? color.map(Number) : [];
  const valid = enabled && channels.length === 4 && channels.every((v) => Number.isFinite(v));
  if (enabled) settings.nativeBlur = valid;
  settings.effectColor = valid ? channels : null;
  persist();
}

/**
 * Backend token so the renderer can pick its drag/resize strategy: CSS
 * app-region drag works on the X11 backend (incl. XWayland), while native
 * Wayland needs the renderer's pointer-driven move/resize commands.
 */
export function overlayDesktopServer(): string {
  if (process.platform !== "linux") return "other";
  return linuxDisplayServer();
}

// ── Telemetry history ───────────────────────────────────────────────
/** Persist the frontend-owned telemetry history blob. */
export function saveOverlayHistory(json: string): void {
  getStore().history = String(json ?? "");
  persist();
}

export function loadOverlayHistory(): string | null {
  return getStore().history;
}

// ── Screenshots ─────────────────────────────────────────────────────
function currentGameTitle(explicit?: string | null): string {
  const given = explicit?.trim();
  if (given) return given;
  return session?.name?.trim() || "GameIndex";
}

/**
 * Grab the current game frame into the Captures folder.
 *
 * The HUD hides first (unless the user asked to include it) and is restored
 * afterwards only when it was visible before — a capture taken while the ticker
 * was auto-hidden must leave it hidden.
 *
 * Serialized: two overlapping captures (a rapid F12 double-press) would
 * otherwise interleave their hide/show cycles.
 */
/**
 * OS notification when the HUD is currently hidden, so a hotkey capture taken
 * with the HUD closed still confirms success/failure.
 */
function notifyScreenshotHidden(title: string, body: string): void {
  try {
    const win = getOverlayWindow();
    if (win?.isVisible()) return;
    if (!Notification.isSupported()) return;
    new Notification({ title, body, silent: true }).show();
  } catch (error) {
    console.warn("[overlay] could not show the screenshot notification:", error);
  }
}

function screenshotErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function captureScreenshot(
  gameTitle?: string | null,
): Promise<ScreenshotResult> {
  if (screenshotInFlight) {
    const error = new Error("another screen capture is already in progress");
    // Failure shape on the existing screenshot channel: {error} with no filePath.
    emit(EVENT_SCREENSHOT, { error: error.message });
    notifyScreenshotHidden("Screenshot failed", error.message);
    throw error;
  }
  screenshotInFlight = true;
  try {
    const result = await runScreenshot(gameTitle);
    notifyScreenshotHidden("Screenshot saved", result.fileName);
    return result;
  } catch (error) {
    const message = screenshotErrorMessage(error);
    emit(EVENT_SCREENSHOT, { error: message });
    notifyScreenshotHidden("Screenshot failed", message);
    throw error;
  } finally {
    screenshotInFlight = false;
  }
}

async function runScreenshot(gameTitle?: string | null): Promise<ScreenshotResult> {
  const settings = getOverlaySettings();
  const title = currentGameTitle(gameTitle);
  const win = getOverlayWindow();
  const wasVisible = win?.isVisible() ?? false;
  const panelWasOpen = !collapsed;
  const hideOverlay = !settings.screenshotIncludeOverlay;

  if (hideOverlay && wasVisible && win) {
    win.hide();
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(20, Number(settings.screenshotDelayMs) || 60)),
    );
  }

  try {
    // Same display selection as recording: session -> overlay window -> cursor.
    let overlayBounds: { x: number; y: number; width: number; height: number } | null = null;
    try {
      if (win && !win.isDestroyed()) overlayBounds = win.getBounds();
    } catch {
      overlayBounds = null;
    }
    const result = await writeCapture(settings, title, {
      sessionDisplay: getSessionDisplay(),
      overlayBounds,
    });
    emit(EVENT_SCREENSHOT, result);
    return result;
  } finally {
    if (hideOverlay && wasVisible) {
      restoreOverlayPresentation({ panelWasOpen, wasVisible: true });
    }
  }
}

export function recentScreenshots(gameTitle?: string | null): Promise<string[]> {
  return listRecentScreenshots(getOverlaySettings(), currentGameTitle(gameTitle));
}

export function deleteScreenshot(filePath: string): void {
  deleteScreenshotFile(filePath);
}

/** Reveal a capture (or the captures folder) in the OS file manager. */
export function openScreenshotFolder(fileOrDirPath?: string | null): Promise<void> {
  return openCaptureLocation(getOverlaySettings(), fileOrDirPath);
}

// ── Session lifecycle ───────────────────────────────────────────────
function setSession(next: OverlaySession | null): void {
  const previous = session;
  session = next;
  if (previous?.gameId !== next?.gameId || previous?.pid !== next?.pid) {
    // A new game gets its own chance at the covered-HUD warning and monitor.
    stackingWarningShown = false;
    sessionRect = null;
    sessionRectAt = 0;
    // A new game invalidates the previous session's telemetry ticks.
    if (next) spawnLiveMetrics(getOverlaySettings());
    else stopLiveMetrics();
  }
  emitTo(getOverlayWindow(), EVENT_SESSION, session);
}

function onGameStarted(payload: unknown): void {
  if (!payload || typeof payload !== "object") return;
  const value = payload as Record<string, unknown>;
  const gameId = typeof value.gameId === "string" ? value.gameId : "";
  if (!gameId) return;
  setSession({
    gameId,
    name: typeof value.gameName === "string" ? value.gameName : undefined,
    pid: typeof value.pid === "number" ? value.pid : 0,
    exePath:
      typeof value.detectedExe === "string" && value.detectedExe
        ? value.detectedExe
        : typeof value.exePath === "string" && value.exePath
          ? value.exePath
          : undefined,
    // A launcher hand-off re-emits game-started for the same game: keep the
    // original start anchor instead of resetting the session clock.
    startedAt: session?.gameId === gameId ? session.startedAt : Date.now(),
    lost: false,
  });
}

function onGameSessionLost(payload: unknown): void {
  if (!payload || typeof payload !== "object" || !session) return;
  const value = payload as Record<string, unknown>;
  const gameId = typeof value.gameId === "string" ? value.gameId : "";
  if (gameId && gameId !== session.gameId) return;
  setSession({ ...session, lost: true });
}

function onGameSessionRestored(payload: unknown): void {
  if (!payload || typeof payload !== "object" || !session) return;
  const value = payload as Record<string, unknown>;
  const gameId = typeof value.gameId === "string" ? value.gameId : "";
  if (gameId && gameId !== session.gameId) return;
  const pid = typeof value.pid === "number" && value.pid > 0 ? value.pid : session.pid;
  const exePath =
    (typeof value.detectedExe === "string" && value.detectedExe) ||
    (typeof value.exePath === "string" && value.exePath) ||
    session.exePath;
  setSession({ ...session, pid, exePath, lost: false });
}

function onGameExited(payload: unknown): void {
  const value =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const exitedGameId = typeof value.gameId === "string" ? value.gameId : "";
  const remainingName =
    typeof value.remainingGameName === "string" ? value.remainingGameName : "";
  const remainingGameId =
    typeof value.remainingGameId === "string" ? value.remainingGameId : "";
  const remainingPid = typeof value.remainingPid === "number" ? value.remainingPid : 0;
  const remainingExe =
    (typeof value.remainingExe === "string" && value.remainingExe) ||
    (typeof value.remainingDetectedExe === "string" && value.remainingDetectedExe) ||
    undefined;
  const hasRemaining = Boolean(remainingName || remainingGameId);
  // Another game exited while we track a different one: keep our session.
  if (exitedGameId && session && exitedGameId !== session.gameId && !hasRemaining) {
    return;
  }
  if (hasRemaining) {
    // Another session is still running: switch identity to it when the
    // payload carries it; otherwise clear pid/exe rather than keep stale.
    if (remainingGameId) {
      setSession({
        gameId: remainingGameId,
        name: remainingName || session?.name,
        pid: remainingPid || 0,
        exePath: remainingExe,
        startedAt: session?.startedAt ?? Date.now(),
        lost: false,
      });
    } else if (session) {
      setSession({
        ...session,
        name: remainingName,
        pid: 0,
        exePath: undefined,
        lost: false,
      });
    }
    return;
  }
  setSession(null);
  // A recording/replay buffer makes no sense once the game is gone; telemetry
  // and the HUD go with it. The window stays warm so the next launch is cheap.
  stopLiveMetrics();
  stopFollow();
  const win = getOverlayWindow();
  if (win) {
    if (win.isVisible()) hideOverlayWindow(win);
    else {
      // Hiding during a session schedules disposal, but the active-session
      // guard lets that timer expire without destroying the HUD. If the HUD was
      // already hidden on exit, no new hide event will arrive, so start the idle
      // countdown explicitly.
      armOverlayDispose(win);
    }
  }
}

// ── Installation ────────────────────────────────────────────────────
/**
 * Load persisted state, apply the stored hotkeys and subscribe to the game
 * lifecycle. Called once from `createSurfaces()`.
 */
// ── Display changes ─────────────────────────────────────────────────
let displayWatchersInstalled = false;
let displayWatcherTimer: NodeJS.Timeout | null = null;
let displayScheduleHandler: (() => void) | null = null;
/** Unsubscribes for the onEvent subscriptions made by installOverlay(). */
let overlayEventUnsubscribes: Array<() => void> = [];

/**
 * Re-apply the HUD geometry when monitors are added/removed or their
 * resolution/DPI changes. The clamp inside `resolvePosition` keeps a position
 * that belonged to a disconnected monitor on the nearest surviving display, so
 * the overlay can never be stranded off-screen — but the persisted coordinates
 * are left untouched: entering/exiting exclusive fullscreen fires
 * `display-metrics-changed`, and rewriting the saved position there used to
 * permanently drag the HUD whenever a game toggled fullscreen.
 */
function installDisplayWatchers(): void {
  if (displayWatchersInstalled) return;
  displayWatchersInstalled = true;

  const schedule = () => {
    if (displayWatcherTimer) return;
    displayWatcherTimer = setTimeout(() => {
      displayWatcherTimer = null;
      const win = getOverlayWindow();
      if (!win) return;
      const settings = getOverlaySettings();
      applyGeometry(win, settings, collapsed);
      win.setAlwaysOnTop(true, "screen-saver");
    }, 250);
    displayWatcherTimer.unref?.();
  };

  displayScheduleHandler = schedule;
  screen.on("display-added", schedule);
  screen.on("display-removed", schedule);
  screen.on("display-metrics-changed", schedule);
}

/** Remove the display listeners + pending debounce (reset/teardown). */
function uninstallDisplayWatchers(): void {
  if (displayWatcherTimer) {
    clearTimeout(displayWatcherTimer);
    displayWatcherTimer = null;
  }
  if (displayScheduleHandler) {
    screen.off("display-added", displayScheduleHandler);
    screen.off("display-removed", displayScheduleHandler);
    screen.off("display-metrics-changed", displayScheduleHandler);
    displayScheduleHandler = null;
  }
  displayWatchersInstalled = false;
}

export function installOverlay(): void {
  if (installed) return;
  installed = true;

  void ensureKwinOverlayKeepAbove();
  installDisplayWatchers();

  const settings = getOverlaySettings();
  try {
    applyHotkeys(settings);
  } catch (error) {
    emitHotkeyError("toggle", settings.hotkey, error);
  }

  overlayEventUnsubscribes.push(onEvent("game-started", (payload) => {
    onGameStarted(payload);
    // The global hotkey alone is not a reliable trigger (Wayland portal gaps,
    // compositor grabs, users who never learned the binding). When the overlay
    // is enabled, show the ticker with the game.
    const settings = getOverlaySettings();
    if (!settings.enabled) return;
    const win = getOverlayWindow();
    if (!win?.isVisible()) presentOverlay(true);
    // Optional auto-arm: keep a rolling replay buffer ready for every game.
    if (settings.videoEnabled !== false && settings.videoReplayAutoArm) {
      void import("../features/capture/controller")
        .then((controller) => controller.startReplay({ autoArmed: true }))
        .catch((error) => console.warn("[overlay] could not auto-arm the replay buffer:", error));
    }
  }));
  overlayEventUnsubscribes.push(onEvent("game-session-lost", onGameSessionLost));
  overlayEventUnsubscribes.push(onEvent("game-session-restored", onGameSessionRestored));
  overlayEventUnsubscribes.push(
    onEvent("game-exited", (payload) => {
      onGameExited(payload);
      // A take must not outlive the game (and an armed buffer has nothing left
      // to buffer). This finalizes a recording instead of dropping it.
      void import("../features/capture/controller")
        .then((controller) => controller.stopForSessionEnd())
        .catch((error) => console.warn("[overlay] could not stop capture on game exit:", error));
    }),
  );

  // Never leave an OS-wide hotkey behind after the app exits.
  app.once("will-quit", () => {
    unregisterAllBindings();
    stopLiveMetrics();
    stopFollow();
    void unloadKwinOverlayKeepAbove?.();
  });
}

/** Test/teardown helper. */
export function resetOverlaySurfaces(): void {
  for (const unsubscribe of overlayEventUnsubscribes) {
    try {
      unsubscribe();
    } catch {
      /* already removed */
    }
  }
  overlayEventUnsubscribes = [];
  uninstallDisplayWatchers();
  unregisterAllBindings();
  stopLiveMetrics();
  stopFollow();
  stopStackingWatch();
  if (overlayMovePersistTimer) {
    clearTimeout(overlayMovePersistTimer);
    overlayMovePersistTimer = null;
  }
  overlayUserDragging = false;
  lastForeground = null;
  gamescopeNoticeShown = false;
  void unloadKwinOverlayKeepAbove?.();
  const win = getOverlayWindow();
  if (win) win.destroy();
  overlayWindow = null;
  store = null;
  session = null;
  collapsed = true;
  tickerAutoFit = true;
  installed = false;
}

export { DEFAULT_OVERLAY_SETTINGS };
