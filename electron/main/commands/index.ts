/**
 * Backend command registration.
 *
 * `registerCommandHandlers` installs the real Node/TypeScript implementations,
 * then fills every name in `COMMAND_CATALOG` that is still unhandled with a
 * stub that rejects with a clear message. Stubs are registered last and never
 * override an existing handler, so a feature can be ported incrementally by
 * adding a handler here (or in a sibling module) without touching the catalog.
 */
import { app, shell } from "electron";
import {
  emitTo,
  getStubbedCommandNames as getIpcStubbedCommandNames,
  hasCommand,
  markCommandStubbed,
  registerCommands,
  registerCommand,
  setCommandsReady,
  type CommandHandler,
} from "../ipc";
import { getAllAppSettings, setAppSetting } from "../state/appSettings";
import { getSurfaces } from "../surfaces";
import { setDiscordPresenceEnabled } from "../features/discord/presence";
import { setLinuxAutostart } from "../lib/autostart";
import { requireBool } from "../lib/args";
import { COMMAND_CATALOG } from "./commandCatalog";

/** Implemented commands, grouped by concern. Extend as features are ported. */
import { settingsCommands } from "./settings";
import { libraryCommands } from "./library";
import { registerOverlayCommands } from "./overlay";
import { sessionCommands } from "./sessions";
import { registerNoteCommands } from "./notes";
import { registerShelfCommands } from "./shelves";
import { wishlistCommands } from "./wishlist";
import { registerSavesCommands } from "./saves";
import { setupCommands } from "./setup";
import { systemCommands } from "./system";
import { fileCommands } from "./files";
import { diagnosticsCommands } from "./diagnostics";
import { registerLaunchCommands } from "./launch";
import { registerStoreCommands } from "./stores";
import { registerMetadataCommands } from "./metadata";
import { registerDownloadCommands } from "./downloads";
import { registerIntegrationCommands } from "./integrations";
import { registerMo2Commands } from "./mo2";
import { registerCompatibilityCommands } from "./compatibility";
import { registerPluginCommands } from "./plugins";
import { registerAchievementCommands } from "./achievements";
import { registerFriendsCommands } from "./friends";
import { registerEmulatorCommands } from "./emulators";
import { registerSavesEngineCommands } from "./savesEngine";
import { registerBackupCommands } from "./backup";
import { registerCaptureCommands } from "./capture";
import { captureAudioCommands } from "./captureAudio";
import { captureVideoCommands } from "./captureVideo";
import { registerMediaCommands } from "./media";
import { registerExtrasCommands } from "./extras";
import { registerItchCommands } from "./itch";
import { registerWebGameCommands } from "./webgames";
import { registerPortCommands } from "./ports";
import { registerVrModCommands } from "./vrMods";
import { registerUpdaterCommands } from "./updater";
import { registerSpeedrunCommands } from "./speedrun";
import { registerPcgamingwikiCommands } from "./pcgamingwiki";
import { registerNotificationCommands } from "./notifications";

export function registerCommandHandlers(): void {
  registerCommands(settingsCommands, { override: true });
  registerCommands(libraryCommands, { override: true });
  registerCommands(sessionCommands, { override: true });
  registerNoteCommands();
  registerShelfCommands();
  registerCommands(wishlistCommands, { override: true });
  registerSavesCommands();
  registerCommands(setupCommands, { override: true });
  registerCommands(systemCommands, { override: true });
  registerCommands(fileCommands, { override: true });
  registerOverlayCommands();
  registerSurfaceCommands();
  // Feature workstreams register their own modules before the stub layer runs.
  registerLaunchCommands();
  registerStoreCommands();
  registerMetadataCommands();
  registerDownloadCommands();
  registerCommands(diagnosticsCommands, { override: true });
  registerIntegrationCommands();
  registerMo2Commands();
  registerCompatibilityCommands();
  registerPluginCommands();
  registerAchievementCommands();
  registerFriendsCommands();
  registerEmulatorCommands();
  registerSavesEngineCommands();
  registerBackupCommands();
  registerCaptureCommands();
  // Loopback system-audio chunk sink (called from the hidden capture page).
  registerCommands(captureAudioCommands, { override: true });
  // MediaRecorder video chunk sink (called from the hidden capture page).
  registerCommands(captureVideoCommands, { override: true });
  registerMediaCommands();
  registerExtrasCommands();
  registerItchCommands();
  registerWebGameCommands();
  registerPortCommands();
  registerVrModCommands();
  registerUpdaterCommands();
  registerSpeedrunCommands();
  registerPcgamingwikiCommands();
  registerNotificationCommands();
  registerStubCommands();
  // IPC was registered earlier in boot (index.ts); flip the readiness gate
  // only now that the full table + stubs exist.
  setCommandsReady(true);
}

/**
 * Registrar for the window/shell helpers, matching the `register*Commands()`
 * style used by every feature workstream (no inline `registerCommands(record)`
 * calls in the boot list).
 */
function registerSurfaceCommands(): void {
  registerCommands(surfaceCommands, { override: true });
}

/** Window/shell helpers every build needs, independent of the library store. */
const surfaceCommands: Record<string, CommandHandler> = {
  open_folder: (args) => {
    const target = String(args.path ?? args.rootPath ?? "");
    if (target) shell.showItemInFolder(target);
    return null;
  },
  open_url: async (args) => {
    // Same http(s) allowlist as `open_deal_url`: the renderer must never be
    // able to ask the shell to open a custom protocol / file: URL here.
    const url = String(args.url ?? "").trim();
    if (!url) throw new Error("[INVALID_ARG] open_url expects a non-empty `url`");
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`[INVALID_ARG] Invalid URL: ${url}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`[INVALID_ARG] Refusing to open URL with disallowed scheme: ${url}`);
    }
    await shell.openExternal(url);
    return null;
  },
  open_path: async (args) => {
    const target = String(args.path ?? "");
    if (target) {
      const error = await shell.openPath(target);
      if (error) throw new Error(error);
    }
    return null;
  },
  restore_main_window: () => {
    const win = getSurfaces().getMainWindow();
    // Launch-failure / splash cleanup must not resurrect a window the user
    // minimized or hid. Only a still-visible window may be raised.
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) {
      return null;
    }
    getSurfaces().revealMainWindow();
    return null;
  },
  /**
   * Popout → main-window hand-off for in-popout links the detail pages emit
   * (e.g. the hero's `/library?genre=…`, which the popout's MemoryRouter
   * cannot serve). Reveals the main window and routes it through
   * `app:navigate` — the bridge `AppNavigationBridge` listens for, payload a
   * plain path string (query included), same pattern the overlay's "Open full
   * settings" uses. The tray's `navigate` event is not reused: its allowlist
   * matches exact paths only and would drop the query.
   */
  popout_open_main_at: (args) => {
    const raw = String(args.path ?? "").trim();
    if (
      !raw.startsWith("/") ||
      raw.startsWith("//") ||
      raw.length > 2048 ||
      /[\s#\\\u0000-\u001f]/.test(raw)
    ) {
      throw new Error(
        `[INVALID_ARG] popout_open_main_at expects an app-relative path, got: ${raw}`,
      );
    }
    const surfaces = getSurfaces();
    surfaces.revealMainWindow();
    emitTo(surfaces.getMainWindow(), "app:navigate", raw);
    return null;
  },
  close_splashscreen: () => {
    getSurfaces().closeSplashscreen();
    return null;
  },
  open_launch_splash: (args) => {
    getSurfaces().openLaunchSplash(args);
    return null;
  },
  close_launch_splash: () => {
    getSurfaces().closeLaunchSplash();
    return null;
  },
  show_launch_splash_window: () => {
    getSurfaces().showLaunchSplashWindow();
    return null;
  },
  get_launch_splash_state: () => getSurfaces().getLaunchSplashState(),
  retry_launch_splash: () => {
    getSurfaces().retryLaunchSplash();
    return null;
  },
  open_game_detail_window: (args) => {
    getSurfaces().openDetailWindow(String(args.route ?? "/library"), args.title as string | undefined);
    return null;
  },
  get_theme: () => String(getAllAppSettings().theme ?? "dark"),
  get_accent_color: () => String(getAllAppSettings().accent_color ?? ""),
  get_adaptive_palette: () => getAllAppSettings().adaptive_palette ?? null,
  get_language: () => String(getAllAppSettings().language ?? "en"),
  set_theme: (args) => {
    const theme = args.theme;
    if (typeof theme !== "string" || !theme.trim() || theme.trim().length > 64) {
      throw new Error("set_theme expects a non-empty `theme` string (max 64 chars)");
    }
    getSurfaces().applyTheme(theme.trim());
    return null;
  },
  set_accent_color: (args) => {
    getSurfaces().applyAccentColor(String(args.accent ?? ""));
    return null;
  },
  set_adaptive_palette: (args) => {
    const palette = args.palette;
    if (!palette || typeof palette !== "object" || Array.isArray(palette)) {
      throw new Error("set_adaptive_palette expects a `palette` object");
    }
    setAppSetting("adaptive_palette", palette);
    return null;
  },
  set_language: (args) => {
    const language = args.language;
    if (typeof language !== "string" || !language.trim() || language.trim().length > 64) {
      throw new Error("set_language expects a non-empty `language` string (max 64 chars)");
    }
    setAppSetting("language", language.trim());
    return null;
  },
  set_startup_splash_enabled: (args) => {
    setAppSetting("startup_splash", requireBool(args.enabled));
    return null;
  },
  set_close_to_tray_enabled: (args) => {
    getSurfaces().setCloseToTray(requireBool(args.enabled));
    return null;
  },
  set_minimize_on_launch_enabled: (args) => {
    setAppSetting("minimize_on_launch", requireBool(args.enabled));
    return null;
  },
  set_restore_on_exit_enabled: (args) => {
    setAppSetting("restore_on_exit", requireBool(args.enabled));
    return null;
  },
  set_disable_elevation_prompts: (args) => {
    setAppSetting("disable_elevation_prompts", requireBool(args.enabled));
    return null;
  },
  set_discord_presence_enabled: (args) => {
    const enabled = requireBool(args.enabled);
    setAppSetting("discord_presence", enabled);
    setDiscordPresenceEnabled(enabled);
    return null;
  },
  set_local_achievements_enabled: (args) => {
    setAppSetting("local_achievements", requireBool(args.enabled));
    return null;
  },
  set_autostart_enabled: (args) => {
    const enabled = requireBool(args.enabled);
    setAppSetting("autostart", enabled);
    if (process.platform === "linux") {
      // Electron has no login-item API on Linux; write the freedesktop
      // autostart entry ourselves (see lib/autostart.ts).
      setLinuxAutostart(enabled);
      return null;
    }
    app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: false });
    return null;
  },
};

/**
 * Register a rejecting stub for every catalog name that no real handler took.
 * The message is what the renderer sees, so keep it actionable.
 */
/** Names answered only by the generic rejecting stub (for diagnostics/UI). */
const stubbedCommands = new Set<string>();

export function getStubbedCommandNames(): string[] {
  // The ipc-level set is the shared source (diagnostics reads it there to
  // avoid a circular commands/index ↔ diagnostics import).
  const fromIpc = getIpcStubbedCommandNames();
  return fromIpc.length > 0 ? fromIpc : [...stubbedCommands].sort();
}

function registerStubCommands(): void {
  for (const name of COMMAND_CATALOG) {
    if (hasCommand(name)) continue;
    stubbedCommands.add(name);
    markCommandStubbed(name);
    registerCommand(name, () => {
      throw new Error(
        `[gameindex] "${name}" is not implemented in the Electron build yet`,
      );
    });
  }
}
