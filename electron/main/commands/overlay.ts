/**
 * Overlay-specific commands (`overlay_*`).
 *
 * Every handler is a thin adapter over `surfaces/overlay.ts`, which owns the
 * window, its persisted settings, the global hotkeys and the live telemetry.
 * Argument names follow the renderer call sites exactly (see
 * `src/hooks/useOverlay*.ts`, `src/context/OverlayContext.tsx`,
 * `src/pages/settings/OverlayTab.tsx`).
 *
 * Deliberately absent (the generic stub rejects them with a clear message):
 *   • `overlay_detect_game` — needs the library store + process enumeration,
 *     neither of which the Electron build has yet.
 */
import { dialog } from "electron";
import { registerCommands, registerTypedCommand, type CommandHandler } from "../ipc";
import {
  readCoercedString as asString,
  readFiniteNumber as asNumber,
  requireBool,
} from "../lib/args";
import type { OverlaySettings } from "../surfaces/overlaySettings";
import {
  captureScreenshot,
  fitOverlayTicker,
  getOverlaySession,
  getOverlaySettings,
  getOverlayCapabilities,
  getOverlayCollapsed,
  hideOverlay,
  loadOverlayHistory,
  moveOverlayBy,
  nativeBlurSupported,
  openOverlaySettings,
  openScreenshotFolder,
  overlayDesktopServer,
  presentOverlay,
  recentScreenshots,
  resizeOverlayTo,
  saveOverlayBounds,
  saveOverlayHistory,
  saveOverlayProfileForCurrentGame,
  saveOverlaySettings,
  setOverlayHitShape,
  setOverlayCollapsed,
  setOverlayCorner,
  setOverlayHotkey,
  setOverlayInteractive,
  setOverlayOpacity,
  setOverlayWindowEffect,
  startOverlayLiveMetrics,
  stopOverlayLiveMetrics,
  deleteScreenshot,
} from "../surfaces/overlay";

export const overlayCommands: Record<string, CommandHandler> = {
  // ── Window lifecycle ────────────────────────────────────────────
  // `overlay_show` / `overlay_hide` are registered through the typed contract
  // in registerOverlayCommands() below.
  overlay_open_settings: () => {
    openOverlaySettings();
    return null;
  },
  overlay_set_interactive: (args) => {
    setOverlayInteractive(requireBool(args.interactive, "interactive"));
    return null;
  },
  overlay_set_opacity: (args) => setOverlayOpacity(asNumber(args.opacity)),

  // ── Presentation / geometry ─────────────────────────────────────
  overlay_set_collapsed: (args) => {
    setOverlayCollapsed(requireBool(args.collapsed, "collapsed"));
    return null;
  },
  overlay_set_corner: (args) => setOverlayCorner(asString(args.corner)),
  overlay_save_bounds: () => {
    saveOverlayBounds();
    return null;
  },
  overlay_fit_ticker: (args) => {
    fitOverlayTicker(asNumber(args.width), asNumber(args.height));
    return null;
  },
  overlay_move_by: (args) => {
    moveOverlayBy(asNumber(args.dx), asNumber(args.dy));
    return null;
  },
  overlay_resize_to: (args) => {
    resizeOverlayTo(asNumber(args.width), asNumber(args.height));
    return null;
  },
  overlay_desktop_server: () => overlayDesktopServer(),
  overlay_set_hit_shape: (args) => setOverlayHitShape(args.rects ?? null),
  overlay_save_profile_for_current_game: () => saveOverlayProfileForCurrentGame(),

  // ── Settings / hotkeys ──────────────────────────────────────────
  overlay_get_settings: () => getOverlaySettings(),
  overlay_get_state: () => ({ collapsed: getOverlayCollapsed() }),
  overlay_save_settings: (args) => {
    const settings = args.settings;
    if (!settings || typeof settings !== "object") {
      throw new Error("overlay_save_settings requires a settings payload");
    }
    saveOverlaySettings(settings as Partial<OverlaySettings>);
    return null;
  },
  overlay_set_hotkey: (args) => setOverlayHotkey(asString(args.accelerator)),
  overlay_native_blur_supported: () => nativeBlurSupported(),
  overlay_capabilities: () => getOverlayCapabilities(),
  /** Native folder picker for the screenshot/video folder settings. */
  overlay_pick_directory: async (args) => {
    const result = await dialog.showOpenDialog({
      title: asString(args.title) || "Select a folder",
      defaultPath: args.defaultPath == null ? undefined : asString(args.defaultPath),
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  },
  overlay_set_window_effect: (args) => {
    setOverlayWindowEffect(requireBool(args.enabled), args.color);
    return null;
  },

  // ── Session / telemetry ─────────────────────────────────────────
  overlay_get_session: () => getOverlaySession(),
  overlay_start_live_metrics: (args) => {
    // The renderer-passed pid/exe identity is adopted as the backend session
    // (see startOverlayLiveMetrics); gpuId/gpuName remain informational.
    startOverlayLiveMetrics({
      intervalMs: args.intervalMs as number | null | undefined,
      pid: args.pid == null ? null : asNumber(args.pid),
      exe:
        args.exe == null
          ? args.exePath == null
            ? null
            : asString(args.exePath)
          : asString(args.exe),
      exePath:
        args.exePath == null
          ? args.exe == null
            ? null
            : asString(args.exe)
          : asString(args.exePath),
      gameId: args.gameId == null ? null : asString(args.gameId),
      name:
        args.name == null
          ? args.gameName == null
            ? null
            : asString(args.gameName)
          : asString(args.name),
    });
    return null;
  },
  overlay_stop_live_metrics: () => {
    stopOverlayLiveMetrics();
    return null;
  },
  overlay_save_history: (args) => {
    saveOverlayHistory(asString(args.json));
    return null;
  },
  overlay_load_history: () => loadOverlayHistory(),

  // ── Captures ────────────────────────────────────────────────────
  overlay_capture_screenshot: (args) =>
    captureScreenshot(args.gameTitle == null ? null : asString(args.gameTitle)),
  overlay_get_recent_screenshots: (args) =>
    recentScreenshots(args.gameTitle == null ? null : asString(args.gameTitle)),
  overlay_delete_screenshot: (args) => {
    deleteScreenshot(asString(args.path));
    return null;
  },
  overlay_open_screenshot_folder: (args) =>
    openScreenshotFolder(args.fileOrDirPath == null ? null : asString(args.fileOrDirPath)),
};

/**
 * Registers the overlay handlers. Two of them use the typed contract so the
 * argument/result shape is checked from `invoke()` in the renderer all the way
 * to the main-process handler.
 */
export function registerOverlayCommands(): void {
  registerCommands(overlayCommands, { override: true });

  registerTypedCommand(
    "overlay_show",
    (args) => {
      // The renderer always passes `collapsed`; a missing flag keeps the ticker.
      // Explicit show: force semantics bypass the settings.enabled gate.
      const collapsed =
        args.collapsed === undefined ? true : requireBool(args.collapsed, "collapsed");
      presentOverlay(collapsed, { force: true });
      return null;
    },
    { override: true },
  );

  registerTypedCommand(
    "overlay_hide",
    () => {
      hideOverlay();
      return null;
    },
    { override: true },
  );
}
