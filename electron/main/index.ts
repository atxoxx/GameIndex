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
import { BrowserWindow, app, crashReporter, dialog, ipcMain } from "electron";
import { installAssetProtocol, registerAssetScheme } from "./assetProtocol";
import { getYouTubeEmbedOrigin, startYouTubeEmbedHost } from "./youtubeEmbedHost";
import { registerCommand, registerIpcHandlers } from "./ipc";
import { createSurfaces, getSurfaces } from "./surfaces";
import { reportBootProgress } from "./surfaces/splash";
import { registerDevProbes } from "./devProbes";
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
import { installShutdownCoordinator } from "./shutdown";
import {
  crashDir,
  installConsoleCapture,
  installProcessCrashHandlers,
  recordBreadcrumb,
  recordCrash,
} from "./features/diagnostics/crashLog";

/** Must run before the app is ready. */
// Cloudflare Turnstile (GOG/itch logins) rejects Electron's default UA token
// and a hand-written Chrome UA that disagrees with the browser's Client Hints.
app.userAgentFallback = cleanChromeUserAgent();
app.commandLine.appendSwitch("disable-blink-features", "AutomationControlled");
// Process-count and heap/cache bounds (see the module header for the tradeoffs).
installMemoryFlags();
registerAssetScheme();
installSmokeTest();
// Crash visibility: tee console into the rotating log file and log (never
// exit on) unhandled rejections / uncaught exceptions, redacted.
installConsoleCapture();
installProcessCrashHandlers();
try {
  crashReporter.start({ uploadToServer: false, compress: false });
} catch (error) {
  console.warn("[main] crashReporter could not start:", error);
}

app.setAppUserModelId("com.gameindex.app");
app.setName("GameIndex");

const singleInstance = app.requestSingleInstanceLock();

/** Boot completion + a second-instance reveal requested before surfaces existed. */
let bootCompleted = false;
let pendingReveal = false;
let bootWatchdogTimer: NodeJS.Timeout | null = null;
let bootWatchdogFired = false;
const BOOT_WATCHDOG_MS = 20_000;

if (!singleInstance) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!bootCompleted) {
      // Surfaces do not exist yet: remember the reveal and consume it once
      // boot completes (see the end of the whenReady flow below).
      pendingReveal = true;
      return;
    }
    try {
      getSurfaces().revealMainWindow();
    } catch {
      pendingReveal = true;
    }
  });

  app
    .whenReady()
    .then(async () => {
      // Boot watchdog: if the surfaces never appear, tell the user where the
      // diagnostics live instead of leaving a silent hung process.
      bootWatchdogTimer = setTimeout(() => {
        if (bootCompleted || bootWatchdogFired) return;
        bootWatchdogFired = true;
        recordBreadcrumb("boot", "boot watchdog fired: surfaces not created within 20s");
        try {
          dialog.showErrorBox(
            "GameIndex is taking too long to start",
            `GameIndex has not finished starting after ${Math.round(BOOT_WATCHDOG_MS / 1000)} seconds.\n\nDiagnostics are saved at:\n${crashDir()}\n\nYou can safely close GameIndex and restart it.`,
          );
        } catch {
          /* dialog unavailable this early */
        }
      }, BOOT_WATCHDOG_MS);
      bootWatchdogTimer.unref?.();
      reportBootProgress(5);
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
      reportBootProgress(20);
      // Suspend/lock purge: hidden windows should not carry decoded caches
      // across a sleep.
      installSystemMemoryHooks();

      // Internal helper used by the preload shim in every build.
      registerCommand("__app_version", () => app.getVersion(), { override: true });
      // Renderer boot milestones (WindowReveal reports hydration at 90%).
      registerCommand("__boot_progress", (args) => {
        reportBootProgress(Number(args.pct));
        return null;
      });
      // Debug/smoke probes live in their own gated registrar (devProbes.ts).
      registerDevProbes();

      await createSurfaces();
      reportBootProgress(30);
      registerCommandHandlers();
      reportBootProgress(45);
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
      bootCompleted = true;
      if (bootWatchdogTimer) {
        clearTimeout(bootWatchdogTimer);
        bootWatchdogTimer = null;
      }
      if (pendingReveal) {
        pendingReveal = false;
        try {
          getSurfaces().revealMainWindow();
        } catch (revealError) {
          console.warn("[main] pending second-instance reveal failed:", revealError);
        }
      }
    })
    .catch((error: unknown) => {
      if (bootWatchdogTimer) {
        clearTimeout(bootWatchdogTimer);
        bootWatchdogTimer = null;
      }
      console.error("[main] failed to start:", error);
      const detail =
        error instanceof Error ? error.message : String(error);
      const firstLine = detail.split(/\r?\n/)[0]?.slice(0, 300) ?? "unknown error";
      try {
        recordCrash({
          kind: "boot-failure",
          message: detail,
          stack: error instanceof Error ? (error.stack ?? null) : null,
        });
      } catch {
        /* the dialog below still carries the essentials */
      }
      dialog.showErrorBox(
        "GameIndex failed to start",
        `GameIndex could not start.\n${firstLine}\n\nSend the diagnostics log (${crashDir()}) with your bug report — the full error was saved there.`,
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
// Single shutdown coordinator (shutdown.ts): first quit is intercepted,
// bounded steps drain watchers/downloads/capture/stores, databases close
// last, then the quit is re-issued. Module-level backstop handlers elsewhere
// stay registered and are idempotent after the coordinator has run.
installShutdownCoordinator();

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
