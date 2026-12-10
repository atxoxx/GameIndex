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
import { BrowserWindow, app, dialog, ipcMain } from "electron";
import { installAssetProtocol, registerAssetScheme } from "./assetProtocol";
import { getYouTubeEmbedOrigin, startYouTubeEmbedHost, stopYouTubeEmbedHost } from "./youtubeEmbedHost";
import { registerCommand, registerIpcHandlers } from "./ipc";
import { markQuitting } from "./quitState";
import { createSurfaces, getSurfaces } from "./surfaces";
import { shutdownTelemetry } from "./features/telemetry";
import { registerDevProbes } from "./devProbes";
import { allowMainWindowClose } from "./surfaces/mainWindow";
import { cleanChromeUserAgent } from "./surfaces/authWindow";
import { installRendererGuard } from "./rendererGuard";
import { registerCommandHandlers } from "./commands";
import { startDiscordPresence } from "./features/discord/presence";
import { startCleanupScheduler } from "./features/cleanup/scheduler";
import { warmAchievementsCache } from "./features/achievements/store";
import { warmExtrasCache } from "./features/extras/cache";
import { warmSourcesCache } from "./features/stores/sources";
import { bootstrapStorage } from "./state/db";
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
      // The packaged renderer runs from file://, where YouTube rejects embeds
      // (error 153). A loopback wrapper gives its player a real http origin;
      // register the sync reader first so an early splash preload gets null
      // instead of waiting on a channel nobody answers, then start the host
      // before the main window is created.
      ipcMain.on("gi:youtube-embed-origin", (event) => {
        event.returnValue = getYouTubeEmbedOrigin();
      });
      await startYouTubeEmbedHost();
      registerIpcHandlers();
      // Suspend/lock purge: hidden windows should not carry decoded caches
      // across a sleep.
      installSystemMemoryHooks();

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
      // Discord Rich Presence owns the IPC pipe to the desktop client; the
      // renderer only decides what to advertise. Its opt-in read goes through
      // `getAppSetting`, which on a first launch bootstraps the `kv` database
      // (legacy JSON parking + import) synchronously. Starting it before the
      // splash/window existed put that whole cost ahead of any visible paint;
      // once the shell is up the same work is hidden behind a live window.
      startDiscordPresence();
      // Regenerable cache/artwork housekeeping: a deferred boot sweep when the
      // last one is a day old, then an hourly due-check. Silent by design; the
      // Settings → Diagnostics section shows the last-run summary.
      startCleanupScheduler();
      scheduleStoragePrewarm();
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

/**
 * Pay each domain's first-open cost after the shell is already visible, one
 * step per timer tick, instead of inside whichever command touches it first.
 *
 * Boot only opens `games` + `kv` (the primed `load_games_summary`); the game
 * page then first-touches `game_notes` (immediately, on mount), `saves`,
 * `clips`, and races the boot-idle `sessions`/`achievements` loads. Every
 * first open runs open + migrate-check + the one-time legacy import
 * synchronously on the main thread, so a cold first click after a cold OS
 * boot presented as a freeze while IPC queued behind those segments. Spread
 * across ticks the same work hides behind the user's first seconds in the
 * shell; a step that still loses the race to a click is memoized by the
 * bootstrap, so the click simply joins the already-paid cost. Failures are
 * logged and never block startup — the lazy path retries on first use.
 */
function scheduleStoragePrewarm(): void {
  const steps: Array<() => void> = [
    () => bootstrapStorage("game_notes"),
    () => {
      bootstrapStorage("achievements");
      warmAchievementsCache();
    },
    () => bootstrapStorage("saves"),
    () => bootstrapStorage("clips"),
    () => bootstrapStorage("sessions"),
    () => warmExtrasCache(),
    () => {
      bootstrapStorage("sources");
      warmSourcesCache();
    },
    () => bootstrapStorage("plugins"),
    () => bootstrapStorage("shelves"),
    () => bootstrapStorage("wishlist"),
  ];
  let index = 0;
  const step = (): void => {
    const run = steps[index++];
    if (!run) return;
    try {
      run();
    } catch (error) {
      console.warn("[main] storage prewarm step failed:", error);
    }
    if (index < steps.length) {
      const timer = setTimeout(step, 350);
      timer.unref?.();
    }
  };
  const first = setTimeout(step, 1_000);
  first.unref?.();
}

// ── App lifecycle ───────────────────────────────────────────────────
app.on("before-quit", () => {
  markQuitting();
  allowMainWindowClose();
  shutdownTelemetry();
  stopYouTubeEmbedHost();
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
  installRendererGuard(contents);
});
