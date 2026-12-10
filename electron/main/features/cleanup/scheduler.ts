/**
 * Automatic housekeeping timer.
 *
 * One sweep shortly after boot (when the last run is at least a day old), then
 * an hourly due-check so a long-running window still sweeps roughly once per
 * day. Timers are unref'd: they must never keep the process alive.
 */
import { autoCleanupCategories, runCleanup } from "./index";
import { readCleanupSettings } from "./settings";

const BOOT_DELAY_MS = 20_000;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const MIN_RUN_SPACING_MS = 24 * 60 * 60 * 1000;

let started = false;
let running = false;
let bootTimer: NodeJS.Timeout | null = null;
let intervalTimer: NodeJS.Timeout | null = null;

export function cleanupDue(now: number, lastRunAt: number | undefined): boolean {
  return !lastRunAt || now - lastRunAt >= MIN_RUN_SPACING_MS;
}

async function runIfDue(): Promise<void> {
  if (running) return;
  const settings = readCleanupSettings();
  if (!settings.auto) return;
  if (!cleanupDue(Date.now(), settings.lastRun?.at)) return;

  running = true;
  try {
    const result = await runCleanup(autoCleanupCategories(), "auto");
    if (result.totalBytes > 0 || result.errors.length > 0) {
      console.info(
        `[cleanup] automatic sweep freed ${result.totalBytes} bytes across ${result.totalCount} files/rows` +
          (result.errors.length > 0 ? ` (${result.errors.length} category errors)` : ""),
      );
    }
  } catch (error) {
    console.warn("[cleanup] automatic sweep failed:", error);
  } finally {
    running = false;
  }
}

/** Start the boot + daily housekeeping timer (idempotent). */
export function startCleanupScheduler(): void {
  if (started) return;
  started = true;
  try {
    bootTimer = setTimeout(() => {
      void runIfDue();
    }, BOOT_DELAY_MS);
    (bootTimer as unknown as { unref?: () => void }).unref?.();

    intervalTimer = setInterval(() => {
      void runIfDue();
    }, CHECK_INTERVAL_MS);
    (intervalTimer as unknown as { unref?: () => void }).unref?.();
  } catch (error) {
    console.warn("[cleanup] could not start the housekeeping timer:", error);
  }
}

/** Stop the housekeeping timers (shutdown coordinator). Idempotent. */
export function stopCleanupScheduler(): void {
  if (bootTimer) {
    clearTimeout(bootTimer);
    bootTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
  started = false;
}
