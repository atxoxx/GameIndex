/**
 * Surface wiring: one place that knows which windows exist and how they are
 * opened. The command layer consumes `getSurfaces()`.
 */
import { app, nativeTheme } from "electron";
import { emit } from "../ipc";
import { markQuitting } from "../quitState";
import { getAppSetting, setAppSetting } from "../state/appSettings";
import {
  allowMainWindowClose,
  createMainWindow,
  getMainWindow,
  installMainWindowLifecycle,
  revealMainWindow,
  uninstallMainWindowLifecycle,
} from "./mainWindow";
import { createBootSplash, closeBootSplash, reportBootProgress } from "./splash";
import {
  closeLaunchSplash,
  getLaunchSplashState,
  openLaunchSplash,
  registerLaunchSplashCommands,
  retryLaunchSplash,
  showLaunchSplashWindow,
  updateLaunchSplashStatus,
} from "./launchSplash";
import { openDetailWindow } from "./detailWindow";
import {
  createOverlayWindow,
  getOverlayWindow,
  hideOverlay,
  installOverlay,
  resetOverlaySurfaces,
  showOverlay,
} from "./overlay";
import {
  destroyTray,
  installTray,
  isCloseToTrayEnabled,
  isTrayAvailable,
  setCloseToTray,
} from "./tray";
import { installEmbeddedWebviews } from "./webviews";
import type { AppSurfaces, LaunchSplashArgs } from "./types";

export type { AppSurfaces, LaunchSplashArgs } from "./types";

let surfaces: AppSurfaces | null = null;

export function getSurfaces(): AppSurfaces {
  if (!surfaces) {
    throw new Error("[surfaces] requested before createSurfaces()");
  }
  return surfaces;
}

const BOOT_SPLASH_FAILSAFE_MS = 12_000;

export async function createSurfaces(): Promise<AppSurfaces> {
  installTray();
  installEmbeddedWebviews();
  installMainWindowLifecycle();
  installOverlay();
  registerLaunchSplashCommands();

  const impl: AppSurfaces = {
    async boot() {
      const startupSplash = Boolean(getAppSetting("startup_splash"));
      if (startupSplash) {
        reportBootProgress(50);
        createBootSplash();
        // Never strand the user behind a splash that failed to load. The
        // initial-only reveal keeps a late failsafe from resurrecting a
        // window that was already shown and then minimized/hidden.
        setTimeout(() => {
          closeBootSplash();
          revealMainWindow({ initial: true });
        }, BOOT_SPLASH_FAILSAFE_MS);
      }

      const main = createMainWindow();
      reportBootProgress(60);
      if (startupSplash) {
        main.webContents.once("did-finish-load", () => reportBootProgress(78));
      }
      // (Tray Show/Hide refresh is attached inside createMainWindow so
      // recreated windows get it too — not just this first one.)

      if (!startupSplash) {
        if (main.isVisible()) {
          revealMainWindow({ initial: true });
          return;
        }
        const showInitialWindow = () => {
          if (!main.isDestroyed()) revealMainWindow({ initial: true });
        };
        main.once("ready-to-show", showInitialWindow);
        // If the page is already loaded (fast local file), ready-to-show may
        // have fired before we attached the listener.
        if (!main.webContents.isLoading()) showInitialWindow();
      }
    },

    getMainWindow,
    revealMainWindow,
    closeSplashscreen() {
      reportBootProgress(100);
      closeBootSplash();
      // Boot reveal is one-shot. A renderer reload (crash recovery, manual
      // reload, HMR) mounts WindowReveal again and calls this command; it must
      // not pop a minimized/hidden window back on screen.
      revealMainWindow({ initial: true });
    },

    openLaunchSplash: (args: LaunchSplashArgs) => openLaunchSplash(args),
    closeLaunchSplash,
    getLaunchSplashState,
    showLaunchSplashWindow,
    retryLaunchSplash,

    openDetailWindow,

    showOverlay,
    hideOverlay,
    getOverlayWindow,

    applyTheme(theme: string) {
      nativeTheme.themeSource =
        theme === "light" ? "light" : theme === "system" ? "system" : "dark";
      setAppSetting("theme", theme);
      emit("theme:changed", theme);
    },

    applyAccentColor(color: string) {
      setAppSetting("accent_color", color);
    },

    setCloseToTray,
    isTrayActive: isTrayAvailable,
    shouldKeepRunningInTray() {
      return isCloseToTrayEnabled() && isTrayAvailable();
    },

    quit() {
      markQuitting();
      allowMainWindowClose();
      destroyTray();
      app.quit();
    },
  };

  surfaces = impl;
  return impl;
}

/** Test/teardown helper. Removes the listeners createSurfaces installed. */
export function resetSurfaces(): void {
  try {
    uninstallMainWindowLifecycle();
  } catch {
    /* best effort */
  }
  try {
    resetOverlaySurfaces();
  } catch {
    /* best effort */
  }
  surfaces = null;
}

// Keep the overlay module referenced so bundlers do not drop it when only the
// command layer touches it.
export { createOverlayWindow, updateLaunchSplashStatus };
