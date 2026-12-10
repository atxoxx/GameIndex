/**
 * Single shutdown coordinator (the only `before-quit` flow that waits).
 *
 * First quit attempt: `preventDefault()`, then bounded steps run
 * sequentially (each with its own timeout so one wedged subsystem cannot
 * hang exit forever), then `app.quit()` again — the re-entrancy guard lets
 * that second pass through. Every step is idempotent: the legacy
 * module-level `before-quit` handlers (sqlite close, capture stop, watcher
 * finalize, …) still fire on both passes as backstops, and `closeAllDatabases`
 * is a no-op once the coordinator has closed everything.
 *
 * Order matters: watchers/sessions/downloads/capture are drained and their
 * rows flushed BEFORE the databases are checkpointed and closed last.
 */
import { app } from "electron";
import { allowMainWindowClose } from "./surfaces/mainWindow";
import { destroyTray } from "./surfaces/tray";
import { markQuitting } from "./quitState";
import { stopRomWatcher } from "./features/emulators/watcher";
import { stopStoreWatchers } from "./features/stores/watcher";
import { stopWatcher } from "./features/launch/watcher";
import { finalizeSessionsOnQuit } from "./features/launch/sessions";
import { stopCleanupScheduler } from "./features/cleanup/scheduler";
import { stopAllOnQuit } from "./features/capture/controller";
import { peekDownloadManager } from "./features/downloads/manager";
import { shutdownTelemetry } from "./features/telemetry";
import { flushCacheSync } from "./features/metadata/cache";
import { stopYouTubeEmbedHost } from "./youtubeEmbedHost";
import { flushAllSqliteStores } from "./state/sqliteStore";
import { checkpointAllDbs, closeAllDatabases } from "./state/db";
import { recordBreadcrumb } from "./features/diagnostics/crashLog";

interface ShutdownStep {
  name: string;
  timeoutMs?: number;
  run: () => void | Promise<void>;
}

const DEFAULT_STEP_TIMEOUT_MS = 3_000;

function withTimeout(step: ShutdownStep): Promise<void> {
  const timeoutMs = step.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`shutdown step "${step.name}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([
    Promise.resolve().then(() => step.run()),
    timeout,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<void>;
}

const steps: ShutdownStep[] = [
  {
    name: "watchers",
    run: () => {
      try {
        stopStoreWatchers();
      } catch (error) {
        console.warn("[shutdown] stopStoreWatchers failed:", error);
      }
      try {
        stopRomWatcher();
      } catch (error) {
        console.warn("[shutdown] stopRomWatcher failed:", error);
      }
      try {
        stopWatcher();
      } catch (error) {
        console.warn("[shutdown] stopWatcher failed:", error);
      }
      try {
        finalizeSessionsOnQuit();
      } catch (error) {
        console.warn("[shutdown] finalizeSessionsOnQuit failed:", error);
      }
    },
  },
  {
    name: "cleanup-scheduler",
    run: () => stopCleanupScheduler(),
  },
  {
    name: "capture",
    run: () => stopAllOnQuit(),
  },
  {
    name: "downloads",
    timeoutMs: 3_000,
    run: async () => {
      const manager = peekDownloadManager();
      if (manager) await manager.shutdownForQuit();
    },
  },
  {
    name: "telemetry",
    run: () => shutdownTelemetry(),
  },
  {
    name: "metadata-cache",
    run: () => {
      try {
        flushCacheSync();
      } catch (error) {
        console.warn("[shutdown] metadata cache flush failed:", error);
      }
    },
  },
  {
    name: "youtube-host",
    run: () => stopYouTubeEmbedHost(),
  },
  {
    name: "tray",
    run: () => {
      try {
        destroyTray();
      } catch {
        /* tray may never have been created */
      }
    },
  },
  {
    name: "flush-stores",
    run: () => flushAllSqliteStores(),
  },
  {
    name: "close-databases",
    run: () => {
      checkpointAllDbs();
      closeAllDatabases();
    },
  },
];

let shutdownRunning = false;
let shutdownDone = false;
let installed = false;

async function runShutdown(): Promise<void> {
  for (const step of steps) {
    try {
      await withTimeout(step);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[shutdown] step ${step.name} failed:`, error);
      try {
        recordBreadcrumb("shutdown", `${step.name} failed: ${message}`);
      } catch {
        /* logging must not block exit */
      }
    }
  }
}

/** Whether the coordinator has finished its steps (diagnostics/tests). */
export function isShutdownComplete(): boolean {
  return shutdownDone;
}

/**
 * Install the single `before-quit` coordinator (idempotent). Replaces the
 * old ad-hoc handler in index.ts; module-level backstop handlers remain
 * registered elsewhere and are idempotent after this runs.
 */
export function installShutdownCoordinator(): void {
  if (installed) return;
  installed = true;
  app.on("before-quit", (event) => {
    if (shutdownDone) return; // second pass: let the quit proceed
    event.preventDefault();
    if (shutdownRunning) return; // a quit attempt is already draining
    shutdownRunning = true;
    markQuitting();
    try {
      allowMainWindowClose();
    } catch {
      /* main window may not exist yet */
    }
    void runShutdown()
      .catch((error) => {
        console.error("[shutdown] coordinator failed:", error);
      })
      .finally(() => {
        shutdownRunning = false;
        shutdownDone = true;
        app.quit();
      });
  });
}
