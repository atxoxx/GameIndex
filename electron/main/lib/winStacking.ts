/**
 * Native Windows Z-order guard for the in-game HUD.
 *
 * Electron's `setAlwaysOnTop` is a single `SetWindowPos(HWND_TOPMOST)` call.
 * Games, anti-cheat overlays and launchers re-assert their own topmost state
 * (and exclusive/fullscreen-optimised games often do it on every mode switch),
 * which silently buries the HUD until the next presentation change. This module
 * keeps a cheap heartbeat on the real Win32 state instead of trusting the
 * request:
 *
 *   • `GetWindowLongPtr(GWL_EXSTYLE)` tells us whether the HUD still carries
 *     `WS_EX_TOPMOST`; only when it does not do we call `SetWindowPos`.
 *   • A Z-order walk (top → bottom) detects a *visible* window above the HUD
 *     that covers a whole monitor — i.e. a fullscreen game or another overlay
 *     that won. Repeated wins arm a one-per-session warning so the user learns
 *     to switch the game to borderless.
 *
 * What this cannot do: draw over a *legacy exclusive* fullscreen swap chain.
 * Windows bypasses the desktop compositor there, so no window API (topmost,
 * `SetWindowBand`, DWM) can put a normal window above the game. The honest
 * answer remains borderless/windowed fullscreen; the guard makes every other
 * case reliable and detects the fights it *can* see.
 *
 * FFI lives in `koffi` (prebuilt N-API binary, Windows only). The module is
 * import-safe on every platform and simply reports "unavailable" when the
 * binding cannot load, so the HUD keeps the pure-Electron behaviour.
 */
import { screen, type BrowserWindow } from "electron";

export interface NativeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Physical-pixel monitor rectangle (DIP bounds × scaleFactor). */
export interface MonitorRect extends NativeRect {}

const HWND_TOPMOST = -1;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOACTIVATE = 0x0010;
const SWP_NOOWNERZORDER = 0x0200;
const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_EX_TOPMOST = 0x00000008;
const WS_CAPTION = 0x00c00000;
const GW_HWNDNEXT = 2;
const DWMWA_CLOAKED = 14;

/** Minimum fraction of a monitor a window must cover to count as fullscreen. */
const FULLSCREEN_COVERAGE = 0.92;
/** Poll cadence while the HUD is on screen. */
const POLL_MS = 800;
/** Occlusions inside this window count towards the warning strikes. */
const STRIKE_WINDOW_MS = 15_000;
/** How many re-raises before the user is told the game keeps winning. */
const STRIKES_FOR_WARNING = 3;

/** Does `rect` cover at least `FULLSCREEN_COVERAGE` of `monitor`? Pure. */
export function coversMonitor(rect: NativeRect, monitor: MonitorRect): boolean {
  const width = Math.min(rect.right, monitor.right) - Math.max(rect.left, monitor.left);
  const height = Math.min(rect.bottom, monitor.bottom) - Math.max(rect.top, monitor.top);
  if (width <= 0 || height <= 0) return false;
  const covered = width * height;
  const total = Math.max(1, (monitor.right - monitor.left) * (monitor.bottom - monitor.top));
  return covered / total >= FULLSCREEN_COVERAGE;
}

/**
 * Does a window style look like a fullscreen surface (no caption/frame)? Used
 * only to describe the foreground window, never to decide occlusion: a
 * borderless game still renders the HUD above it.
 */
export function looksFullscreen(style: number): boolean {
  return (style & WS_CAPTION) !== WS_CAPTION;
}

/** The physical rectangles of every display, in Electron's DIP × scale units. */
export function monitorRects(): MonitorRect[] {
  try {
    return screen.getAllDisplays().map((display) => {
      const scale = display.scaleFactor || 1;
      const left = Math.round(display.bounds.x * scale);
      const top = Math.round(display.bounds.y * scale);
      return {
        left,
        top,
        right: left + Math.round(display.size.width * scale),
        bottom: top + Math.round(display.size.height * scale),
      };
    });
  } catch {
    return [];
  }
}

interface NativeBindings {
  getForegroundWindow(): number;
  getWindowRect(hwnd: number): NativeRect | null;
  getWindowStyle(hwnd: number): number;
  getWindowExStyle?(hwnd: number): number;
  setForegroundWindow?(hwnd: number): boolean;
  setTopmost(hwnd: number): boolean;
  isTopmost(hwnd: number): boolean;
  getTopWindow(): number;
  getNextWindow(hwnd: number): number;
  isWindowVisible(hwnd: number): boolean;
  isIconic(hwnd: number): boolean;
  isCloaked(hwnd: number): boolean;
  getWindowPid(hwnd: number): number;
}

let bindings: NativeBindings | null | undefined;

function loadNative(): NativeBindings | null {
  if (bindings !== undefined) return bindings;
  bindings = null;
  if (process.platform !== "win32") return bindings;
  try {
    // `koffi` is an optional Windows-only dependency: the desktop build ships
    // its prebuilt N-API binary, and a dev checkout that skipped it still runs
    // with the plain-Electron stacking path.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require("koffi") as typeof import("koffi");
    const user32 = koffi.load("user32.dll");
    const dwmapi = koffi.load("dwmapi.dll");

    const RECT = koffi.struct("GameIndexRect", {
      left: "int32_t",
      top: "int32_t",
      right: "int32_t",
      bottom: "int32_t",
    });

    const GetForegroundWindow = user32.func("GetForegroundWindow", "intptr_t", []);
    const GetWindowRect = user32.func("GetWindowRect", "bool", [
      "intptr_t",
      koffi.out(koffi.pointer(RECT)),
    ]);
    const GetWindowLongPtrW = user32.func("GetWindowLongPtrW", "intptr_t", [
      "intptr_t",
      "int",
    ]);
    const SetWindowPos = user32.func("SetWindowPos", "bool", [
      "intptr_t",
      "intptr_t",
      "int",
      "int",
      "int",
      "int",
      "uint32_t",
    ]);
    const GetTopWindow = user32.func("GetTopWindow", "intptr_t", ["intptr_t"]);
    const SetForegroundWindow = user32.func("SetForegroundWindow", "bool", ["intptr_t"]);
    const GetWindow = user32.func("GetWindow", "intptr_t", ["intptr_t", "uint32_t"]);
    const IsWindowVisible = user32.func("IsWindowVisible", "bool", ["intptr_t"]);
    const IsIconic = user32.func("IsIconic", "bool", ["intptr_t"]);
    const GetWindowThreadProcessId = user32.func("GetWindowThreadProcessId", "uint32_t", [
      "intptr_t",
      koffi.out(koffi.pointer("uint32_t")),
    ]);
    const DwmGetWindowAttribute = dwmapi.func("DwmGetWindowAttribute", "int32_t", [
      "intptr_t",
      "uint32_t",
      koffi.out(koffi.pointer("int32_t")),
      "uint32_t",
    ]);

    const rectOf: NativeBindings["getWindowRect"] = (hwnd) => {
      if (!hwnd) return null;
      try {
        const out: NativeRect = { left: 0, top: 0, right: 0, bottom: 0 };
        if (!GetWindowRect(hwnd, out)) return null;
        return out;
      } catch {
        return null;
      }
    };

    bindings = {
      getForegroundWindow: () => toHandle(GetForegroundWindow()),
      getWindowRect: rectOf,
      // WS_CAPTION lives in GWL_STYLE; GWL_EXSTYLE is a separate read (topmost).
      getWindowStyle: (hwnd) => {
        try {
          return Number(GetWindowLongPtrW(hwnd, GWL_STYLE));
        } catch {
          return 0;
        }
      },
      getWindowExStyle: (hwnd) => {
        try {
          return Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
        } catch {
          return 0;
        }
      },
      setForegroundWindow: (hwnd) => {
        try {
          return Boolean(SetForegroundWindow(hwnd));
        } catch {
          return false;
        }
      },
      isTopmost: (hwnd) => ((Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) || 0) & WS_EX_TOPMOST) !== 0,
      setTopmost: (hwnd) => {
        try {
          return Boolean(
            SetWindowPos(
              hwnd,
              HWND_TOPMOST,
              0,
              0,
              0,
              0,
              SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            ),
          );
        } catch {
          return false;
        }
      },
      getTopWindow: () => toHandle(GetTopWindow(0)),
      getNextWindow: (hwnd) => toHandle(GetWindow(hwnd, GW_HWNDNEXT)),
      isWindowVisible: (hwnd) => {
        try {
          return Boolean(IsWindowVisible(hwnd));
        } catch {
          return false;
        }
      },
      isIconic: (hwnd) => {
        try {
          return Boolean(IsIconic(hwnd));
        } catch {
          return false;
        }
      },
      isCloaked: (hwnd) => {
        try {
          const out = [0];
          const hr = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out, 4);
          return hr === 0 && out[0] !== 0;
        } catch {
          return false;
        }
      },
      getWindowPid: (hwnd) => {
        try {
          const pid = [0];
          GetWindowThreadProcessId(hwnd, pid);
          return pid[0] || 0;
        } catch {
          return 0;
        }
      },
    };
  } catch (error) {
    console.warn("[overlay] native stacking guard unavailable:", error);
    bindings = null;
  }
  return bindings;
}

/** `intptr_t` from koffi may surface as number or bigint; normalise to number. */
function toHandle(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0) || 0;
}

/** The native window handle of a BrowserWindow (Windows, x64). */
export function nativeHandleOf(win: BrowserWindow): number {
  try {
    const buffer = win.getNativeWindowHandle();
    if (buffer.length >= 8) return Number(buffer.readBigUInt64LE(0));
    return buffer.readUInt32LE(0);
  } catch {
    return 0;
  }
}

export interface StackingProbe {
  /** A visible window above the HUD covers a whole monitor. */
  occluded: boolean;
  /** The HUD had lost `WS_EX_TOPMOST` and was raised again. */
  raised: boolean;
  /** The foreground window is fullscreen-sized with no frame. */
  foregroundFullscreen: boolean;
}

/**
 * One inspection pass. Pure Win32 reads plus at most one `SetWindowPos` when
 * the HUD lost its topmost style. Exposed for diagnostics/tests.
 */
export interface ProbeStackingOptions {
  /** HUD rect (physical px); when set, only monitors overlapping it are considered. */
  hudRect?: NativeRect | null;
  /** When true (strike backoff), detect occlusion but do not re-raise. */
  suppressRaise?: boolean;
}

function overlapsRect(a: NativeRect, b: NativeRect): boolean {
  return (
    Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
  );
}

export function probeStacking(
  hwnd: number,
  monitors: MonitorRect[],
  native: NativeBindings | null = loadNative(),
  options?: ProbeStackingOptions | NativeRect,
): StackingProbe | null {
  if (!native || !hwnd) return null;
  const opts: ProbeStackingOptions =
    options && "left" in options && "top" in options
      ? { hudRect: options as NativeRect }
      : ((options ?? {}) as ProbeStackingOptions);
  const scopedMonitors = opts.hudRect
    ? monitors.filter((monitor) => overlapsRect(monitor, opts.hudRect as NativeRect))
    : monitors;
  const effectiveMonitors = scopedMonitors.length > 0 ? scopedMonitors : monitors;
  const wasTopmost = native.isTopmost(hwnd);
  const foreground = native.getForegroundWindow();
  const foregroundRect = native.getWindowRect(foreground);
  const foregroundFullscreen = Boolean(
    foregroundRect &&
      effectiveMonitors.some((monitor) => coversMonitor(foregroundRect, monitor)) &&
      looksFullscreen(native.getWindowStyle(foreground)),
  );

  let occluded = false;
  let cursor = native.getTopWindow();
  let guard = 0;
  while (cursor && cursor !== hwnd && guard < 512) {
    guard += 1;
    if (
      native.isWindowVisible(cursor) &&
      !native.isIconic(cursor) &&
      !native.isCloaked(cursor)
    ) {
      const rect = native.getWindowRect(cursor);
      if (rect && effectiveMonitors.some((monitor) => coversMonitor(rect, monitor))) {
        occluded = true;
        break;
      }
    }
    cursor = native.getNextWindow(cursor);
  }

  let raised = false;
  if (!opts.suppressRaise && (!wasTopmost || occluded)) raised = native.setTopmost(hwnd);
  return { occluded, raised, foregroundFullscreen };
}

export interface StackingGuardHandlers {
  /**
   * Called (at most once per session by the caller) when another fullscreen
   * window keeps covering the HUD despite the re-raise attempts.
   */
  onOccludedStrikes?(strikes: number): void;
}

/**
 * Watch the HUD's Z-order while it is on screen. Returns a stop function; safe
 * to call twice. No-op (returns a no-op stop) when the native binding is
 * unavailable.
 */
export function startStackingGuard(
  win: BrowserWindow,
  handlers: StackingGuardHandlers = {},
): () => void {
  const native = loadNative();
  const hwnd = nativeHandleOf(win);
  if (!native || !hwnd) return () => {};

  let strikers: number[] = [];
  let stopped = false;
  let backedOff = false;
  let lastForegroundHwnd = 0;
  let lastHudModeKey = "";
  const hudPhysicalRect = (): NativeRect | null => {
    try {
      const bounds = win.getBounds();
      const display = screen.getDisplayMatching(bounds);
      const scale = display.scaleFactor || 1;
      return {
        left: Math.round(bounds.x * scale),
        top: Math.round(bounds.y * scale),
        right: Math.round((bounds.x + bounds.width) * scale),
        bottom: Math.round((bounds.y + bounds.height) * scale),
      };
    } catch {
      return null;
    }
  };
  const tick = (): void => {
    if (stopped || win.isDestroyed() || !win.isVisible()) return;
    // Strike backoff resets when the foreground window or the HUD mode
    // (its footprint, i.e. ticker vs panel) changes.
    let foregroundHwnd = 0;
    try {
      foregroundHwnd = native.getForegroundWindow();
    } catch {
      foregroundHwnd = 0;
    }
    let hudModeKey = "";
    try {
      const b = win.getBounds();
      hudModeKey = `${b.width}x${b.height}`;
    } catch {
      hudModeKey = "";
    }
    if (
      (lastForegroundHwnd !== 0 && foregroundHwnd !== 0 && foregroundHwnd !== lastForegroundHwnd) ||
      (lastHudModeKey !== "" && hudModeKey !== "" && hudModeKey !== lastHudModeKey)
    ) {
      strikers = [];
      backedOff = false;
    }
    if (foregroundHwnd) lastForegroundHwnd = foregroundHwnd;
    if (hudModeKey) lastHudModeKey = hudModeKey;

    const probe = probeStacking(hwnd, monitorRects(), native, {
      hudRect: hudPhysicalRect(),
      suppressRaise: backedOff,
    });
    if (!probe) return;
    if (backedOff) return;
    if (probe.occluded) {
      const now = Date.now();
      strikers = [...strikers.filter((at) => now - at < STRIKE_WINDOW_MS), now];
      if (strikers.length >= STRIKES_FOR_WARNING) {
        // After 3 strikes, stop re-asserting until fg/HUD-mode changes.
        backedOff = true;
        handlers.onOccludedStrikes?.(strikers.length);
      }
    } else if (strikers.length > 0 && Date.now() - strikers[strikers.length - 1] > STRIKE_WINDOW_MS) {
      strikers = [];
    }
  };

  // Raise immediately so the first paint is already above a fresh game window.
  try {
    native.setTopmost(hwnd);
  } catch {
    /* the interval below retries */
  }
  tick();
  const timer = setInterval(tick, POLL_MS);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** Whether the native guard can run in this build/platform. */
export function nativeStackingAvailable(): boolean {
  return loadNative() !== null;
}

export interface ForegroundWindowInfo {
  hwnd: number;
  pid: number;
  rect: NativeRect;
  /** Best-effort executable path when a source provides it; the native probe reports pid only. */
  exePath?: string;
}

/**
 * The foreground window and its owning process. Used to follow the *game's*
 * monitor instead of the cursor (a borderless game is often not under the
 * pointer), without enumerating every window.
 */
export function foregroundWindowInfo(): ForegroundWindowInfo | null {
  const native = loadNative();
  if (!native) return null;
  const hwnd = native.getForegroundWindow();
  if (!hwnd) return null;
  const pid = native.getWindowPid(hwnd);
  const rect = native.getWindowRect(hwnd);
  if (!pid || !rect) return null;
  return { hwnd, pid, rect };
}

/**
 * Best-effort native foreground restore (SetForegroundWindow) for a window
 * captured before the HUD panel took focus. Returns false on non-Windows,
 * missing bindings, or when Windows refuses (foreground-lock rules).
 */
export function restoreForegroundWindow(info: ForegroundWindowInfo | null): boolean {
  const native = loadNative();
  if (!native?.setForegroundWindow || !info?.hwnd) return false;
  try {
    return native.setForegroundWindow(info.hwnd);
  } catch {
    return false;
  }
}

/**
 * Index (into `screen.getAllDisplays()` order, which is what `monitorRects()`
 * preserves) of the monitor a rect overlaps the most. `null` when it does not
 * overlap any monitor.
 */
export function displayIndexContaining(
  rect: NativeRect,
  monitors: MonitorRect[],
): number | null {
  let best: number | null = null;
  let bestArea = 0;
  monitors.forEach((monitor, index) => {
    const width = Math.min(rect.right, monitor.right) - Math.max(rect.left, monitor.left);
    const height = Math.min(rect.bottom, monitor.bottom) - Math.max(rect.top, monitor.top);
    if (width <= 0 || height <= 0) return;
    const area = width * height;
    if (area > bestArea) {
      bestArea = area;
      best = index;
    }
  });
  return best;
}
