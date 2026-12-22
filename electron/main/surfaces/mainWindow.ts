/**
 * Main application window.
 *
 * Frameless (the UI draws its own title bar via `data-tauri-drag-region` and
 * relies on the native resize border of a `frame: false` window), hidden until
 * the renderer has hydrated, and close-to-tray aware.
 *
 * "Minimize on launch" is honoured where it actually applies: when a game
 * starts, not at boot (see `installMainWindowLifecycle`). A hidden/minimized
 * window is only revealed again by an explicit user action (tray click/Show),
 * never automatically by game lifecycle events or notifications.
 */
import { BrowserWindow } from "electron";
import { onEvent, setWindowLabel } from "../ipc";
import { isQuitting } from "../quitState";
import { getAppSetting } from "../state/appSettings";
import { installWindowMemoryPurge } from "../lib/memoryPurge";
import { attachWindowEvents } from "./events";
import { isTrayAvailable, refreshTrayMenu } from "./tray";
import { loadRenderer, preloadPath } from "./renderer";
import { RendererRecoveryGuard, recoveryBlocker } from "./rendererRecovery";

/** Matches the `main` window in the retired `tauri.conf.json`. */
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MIN_WIDTH = 900;
const MIN_HEIGHT = 600;

let mainWindow: BrowserWindow | null = null;
/** Set when the app is genuinely closing (tray "Quit", update relaunch). */
let forceClose = false;
/**
 * Whether this main window instance has completed its one-time boot reveal.
 * A renderer reload (crash recovery, manual reload, HMR) mounts `WindowReveal`
 * again and calls `close_splashscreen`; the boot-only path must stay a no-op
 * after the first reveal or it steals a minimized/hidden window back on screen.
 */
let initialRevealDone = false;

/** How long an unresponsive main window is given to recover on its own. */
const UNRESPONSIVE_GRACE_MS = 3_000;

/**
 * Refresh a main window whose renderer crashed or hung.
 *
 * The overlay has its own recovery (`surfaces/overlay.ts`); the main window
 * used to only log `render-process-gone`, leaving a blank frame over the
 * desktop. Recovery is deliberately narrow:
 *  - a hang is first given 3 s to answer (`responsive` cancels the reload);
 *  - a crash reloads the same entry point (`?window=` query unchanged);
 *  - never while quitting;
 *  - at most two automatic attempts per 5 minutes (`RendererRecoveryGuard`),
 *    so a renderer stuck in a crash loop cannot turn into a reload loop.
 * An active download or tracked play session does not block recovery: both
 * live in the main process and re-hydrate from the renderer on reload, while
 * the crashed/hung window is unusable until it is reloaded.
 */
function installRendererRecovery(win: BrowserWindow): void {
  const guard = new RendererRecoveryGuard();
  let hung = false;
  let shownOnce = false;
  let graceTimer: NodeJS.Timeout | null = null;

  // A hang before the first reveal belongs to the splash/first-run flow: the
  // renderer is still hydrating, the window is not on screen, and `WindowReveal`
  // has its own fallback. Reloading there would restart hydration for no gain.
  win.on("show", () => {
    shownOnce = true;
  });

  const clearGrace = (): void => {
    if (!graceTimer) return;
    clearTimeout(graceTimer);
    graceTimer = null;
  };

  const tryRecover = (reason: string, action: "reload" | "recreate"): void => {
    if (win.isDestroyed()) return;
    const blocker = recoveryBlocker({ quitting: isQuitting() });
    if (blocker) {
      console.warn(`[main] renderer recovery skipped after ${reason}: ${blocker}`);
      return;
    }
    const now = Date.now();
    if (!guard.canRecover(now)) {
      console.warn(
        `[main] renderer recovery suppressed after ${reason} (cooldown/attempt budget)`,
      );
      return;
    }
    guard.record(now);
    console.error(`[main] recovering main window renderer after ${reason}`);
    if (action === "recreate" || win.webContents.isCrashed()) {
      // A crashed renderer needs a fresh load; the entry URL is the same one
      // `createMainWindow` used, so the surface boots normally (splash-first
      // flows included).
      void loadRenderer(win).catch((error) =>
        console.error("[main] renderer reload failed:", error),
      );
      return;
    }
    win.webContents.reload();
  };

  win.webContents.on("unresponsive", () => {
    hung = true;
    console.error("[main] renderer unresponsive — waiting for it to recover");
    clearGrace();
    graceTimer = setTimeout(() => {
      graceTimer = null;
      if (hung && shownOnce) tryRecover("unresponsive", "reload");
    }, UNRESPONSIVE_GRACE_MS);
    graceTimer.unref?.();
  });

  win.webContents.on("responsive", () => {
    hung = false;
    clearGrace();
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    // "clean-exit" is an intentional teardown (window closing / app quit).
    if (details.reason === "clean-exit") return;
    hung = false;
    clearGrace();
    tryRecover(`render-process-gone (${details.reason})`, "recreate");
  });

  win.on("closed", clearGrace);
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

export function allowMainWindowClose(): void {
  forceClose = true;
}

export function createMainWindow(): BrowserWindow {
  const existing = getMainWindow();
  if (existing) return existing;

  const win = new BrowserWindow({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    show: false,
    frame: false,
    // Native window background before the first paint; CSS custom properties
    // are not available to the main process, so this mirrors theme.css.
    // eslint-disable-next-line gameindex/no-hardcoded-colors
    backgroundColor: "#0b0b0f",
    title: "GameIndex",
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webviewTag: false,
      // Hydration and the boot-progress UI must keep ticking while the window
      // is still hidden behind the splash. Once it has been shown once, the
      // throttling is re-enabled below: a tray/minimize-on-launch hidden window
      // must not keep animating and polling at full rate.
      backgroundThrottling: false,
    },
  });

  mainWindow = win;
  initialRevealDone = false;
  setWindowLabel(win, "main");
  attachWindowEvents(win);
  // Tray Show/Hide must follow EVERY main window instance (recreated after
  // a crash/close), not just the first one created at boot.
  win.on("show", refreshTrayMenu);
  win.on("hide", refreshTrayMenu);
  // A hung or crashed main renderer otherwise leaves an unresponsive window
  // with no recovery path (the overlay has its own; this is the main surface).
  installRendererRecovery(win);

  // After the first reveal Chromium may throttle a hidden (tray / gameplay)
  // window again, freezing animations and clamping timers.
  win.once("show", () => win.webContents.setBackgroundThrottling(true));

  // A tray-resident / minimize-on-launch window keeps decoded images, compiled
  // scripts and V8 heap pages resident forever. Once the window has been hidden
  // for a minute, drop the rebuildable caches (see lib/memoryPurge.ts).
  installWindowMemoryPurge(win);

  win.on("close", (event) => {
    if (forceClose || isQuitting()) return;
    if (getAppSetting("close_to_tray") && isTrayAvailable()) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  void loadRenderer(win).catch((error) =>
    console.error("[main] initial renderer load failed:", error),
  );
  return win;
}

/**
 * Show, restore and focus the main window.
 *
 * Explicit callers (tray Show, overlay "open settings", popout hand-off, app
 * activation) always reveal. The boot pipeline passes `initial: true` so a
 * late/repeated splash-close or boot-failsafe — including one re-triggered by
 * a renderer reload — cannot pop a window the user already minimized/hid.
 */
export function revealMainWindow(options: { initial?: boolean } = {}): void {
  if (options.initial && initialRevealDone) return;
  const win = createMainWindow();
  if (options.initial && initialRevealDone) return;
  initialRevealDone = true;
  if (win.isMinimized()) win.restore();
  win.show();
  // Raise attempt (winStacking's probe is HUD-topmost-specific, so the
  // generic z-order raise for a normal window is Electron's moveTop).
  try {
    win.moveTop();
  } catch {
    /* unsupported on this platform */
  }
  win.focus();
}

/** Hide the window because a game is launching (minimize-on-launch). */
export function hideMainWindowForLaunch(): void {
  const win = getMainWindow();
  if (!win || !win.isVisible()) return;
  win.hide();
}

/**
 * Game lifecycle wiring for the window: hide on launch. Game exit never reveals
 * the window automatically — only an explicit tray click / Show action may
 * bring a minimized/hidden window back.
 */
let lifecycleUnsubscribes: Array<() => void> = [];

export function installMainWindowLifecycle(): void {
  if (lifecycleUnsubscribes.length > 0) return;
  lifecycleUnsubscribes = [
    onEvent("game-started", () => {
      if (!getAppSetting("minimize_on_launch")) return;
      hideMainWindowForLaunch();
    }),
  ];
}

/** Remove the lifecycle listeners (resetSurfaces / tests). */
export function uninstallMainWindowLifecycle(): void {
  for (const unsubscribe of lifecycleUnsubscribes) {
    try {
      unsubscribe();
    } catch {
      /* already removed */
    }
  }
  lifecycleUnsubscribes = [];
}
