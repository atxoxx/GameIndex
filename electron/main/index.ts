/**
 * Electron main entry.
 *
 * Boot order matters:
 *   1. asset scheme privileges (before `ready`)
 *   2. IPC router + handlers
 *   3. surfaces (tray, embedded webview controller)
 *   4. backend commands (real implementations, then stubs for the rest)
 *   5. windows (boot splash + main window)
 */
import { BrowserWindow, app, dialog, shell } from "electron";
import { installAssetProtocol, registerAssetScheme } from "./assetProtocol";
import { emit, registerCommand, registerIpcHandlers } from "./ipc";
import { markQuitting } from "./quitState";
import { createSurfaces, getSurfaces } from "./surfaces";
import { shutdownTelemetry } from "./features/telemetry";
import { registerDevProbes } from "./devProbes";
import { allowMainWindowClose } from "./surfaces/mainWindow";
import { isAuthWindowContents, isAuthWindowCreationInProgress, cleanChromeUserAgent } from "./surfaces/authWindow";
import { registerCommandHandlers } from "./commands";
import { startDiscordPresence } from "./features/discord/presence";
import { installSmokeTest } from "./smoke";
import { installMemoryFlags } from "./lib/memoryFlags";
import { installSystemMemoryHooks } from "./lib/memoryPurge";
import { flushCacheSync } from "./features/metadata/cache";

/** Must run before the app is ready. */
// Cloudflare Turnstile (GOG/itch logins) rejects Electron's default UA token
// and a hand-written Chrome UA that disagrees with the browser's Client Hints.
app.userAgentFallback = cleanChromeUserAgent();
app.commandLine.appendSwitch("disable-blink-features", "AutomationControlled");
// Process-count and heap/cache bounds (see the module header for the tradeoffs).
installMemoryFlags();
registerAssetScheme();
installSmokeTest();

app.setAppUserModelId("com.gameindex.app");
app.setName("GameIndex");

const singleInstance = app.requestSingleInstanceLock();

if (!singleInstance) {
  app.quit();
} else {
  app.on("second-instance", () => {
    try {
      getSurfaces().revealMainWindow();
    } catch {
      /* not booted yet */
    }
  });

  app
    .whenReady()
    .then(async () => {
      installAssetProtocol();
      registerIpcHandlers();
      // Suspend/lock purge: hidden windows should not carry decoded caches
      // across a sleep.
      installSystemMemoryHooks();
      // Discord Rich Presence owns the IPC pipe to the desktop client; the
      // renderer only decides what to advertise.
      startDiscordPresence();

      // Internal helper used by the preload shim in every build.
      registerCommand("__app_version", () => app.getVersion(), { override: true });
      // Debug/smoke probes live in their own gated registrar (devProbes.ts).
      registerDevProbes();

      await createSurfaces();
      registerCommandHandlers();
      // Telemetry probes (RTSS/MAHM PowerShell helpers) are started on demand:
      // by a session, the visible HUD or a diagnostics read. Warming them at
      // boot kept ~200 MB of helper processes alive for the whole idle day.
      await getSurfaces().boot();
    })
    .catch((error: unknown) => {
      console.error("[main] failed to start:", error);
      dialog.showErrorBox(
        "GameIndex failed to start",
        error instanceof Error ? (error.stack ?? error.message) : String(error),
      );
      app.quit();
    });
}

// ── App lifecycle ───────────────────────────────────────────────────
app.on("before-quit", () => {
  markQuitting();
  allowMainWindowClose();
  shutdownTelemetry();
  // Metadata writes are debounced/async; persist what is still pending so a
  // quit does not drop the last player counts or artwork lookups.
  try {
    flushCacheSync();
  } catch (error) {
    console.warn("[main] metadata cache flush failed:", error);
  }
});

app.on("window-all-closed", () => {
  if (process.platform === "darwin") return;
  let keepRunning = false;
  try {
    keepRunning = getSurfaces().shouldKeepRunningInTray();
  } catch {
    // Surfaces are not constructed yet during a very early quit: expected.
    keepRunning = false;
  }
  if (!keepRunning) app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    try {
      getSurfaces().revealMainWindow();
    } catch {
      // Expected while the app is still booting or already quitting.
    }
  }
});

// ── Renderer guard rails ────────────────────────────────────────────
// Only top-level app windows are constrained: embedded WebContentsViews must
// stay free to navigate the web (store pages, news readers, map previews).
app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() !== "window") return;
  // Login windows install their own provider-scoped navigation policy.
  if (isAuthWindowCreationInProgress() || isAuthWindowContents(contents)) return;
  // The GameIndex Browser is intentionally a free-navigation surface.
  if (
    contents
      .session
      .getPreloadScripts()
      .some((script) => script.filePath.replace(/\\/g, "/").endsWith("/preload/resolver.cjs"))
  ) {
    return;
  }

  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  contents.on("will-navigate", (event, url) => {
    const devServer = process.env.ELECTRON_RENDERER_URL;
    const allowed =
      url.startsWith("file://") ||
      url.startsWith("giasset://") ||
      (devServer ? url.startsWith(devServer) : false);
    if (allowed) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  contents.on("render-process-gone", (_e, details) => {
    console.error("[renderer] process gone:", details.reason);
    emit("__gi_renderer-gone", details.reason);
  });
});
