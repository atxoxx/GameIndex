/**
 * Main-process command timing diagnostics.
 *
 * Every renderer command runs on the one main-process thread, so a handler that
 * does synchronous disk or CPU work stalls IPC, window events, the tray and the
 * renderer's own awaited promises for its whole duration. This module reports
 * the ones that cross a visible threshold so a future pass can profile from
 * evidence instead of guesses.
 *
 * Reporting is deliberately quiet in a shipped build: warnings are dev-only
 * unless `GAMEINDEX_PERF=1` is set. A report never changes a command's result,
 * its rejection, or when its promise settles.
 */

/** A handler that blocks longer than this is visible as jank in the UI. */
export const SLOW_COMMAND_THRESHOLD_MS = 50;

export interface SlowCommandReport {
  cmd: string;
  ms: number;
  /** False when the handler threw or rejected. */
  ok: boolean;
}

/** Monotonic clock in milliseconds (unaffected by wall-clock adjustments). */
export function readClockMs(): number {
  const [seconds, nanoseconds] = process.hrtime();
  return seconds * 1000 + nanoseconds / 1e6;
}

export function isSlowCommand(
  ms: number,
  threshold = SLOW_COMMAND_THRESHOLD_MS,
): boolean {
  return Number.isFinite(ms) && ms >= threshold;
}

/**
 * True when slow-command warnings should be written.
 *
 * A dev build (run from source) warns by default; a packaged build stays silent
 * unless `GAMEINDEX_PERF=1` opts in, so a user's console is never spammed.
 */
export function perfDiagnosticsEnabled(
  env: NodeJS.ProcessEnv = process.env,
  isPackaged = false,
): boolean {
  if (env.GAMEINDEX_PERF === "1") return true;
  return !isPackaged;
}

/** One-line diagnostic, grep-friendly and stable for tests. */
export function formatSlowCommand(report: SlowCommandReport): string {
  const outcome = report.ok ? "" : " before failing";
  return `[perf] "${report.cmd}" took ${report.ms.toFixed(1)} ms on the main process${outcome}`;
}

// ── Recent slow-command ring (diagnostics snapshot) ──────────────────────────
// Bounded in-memory history of the last slow commands, oldest first. Recorded
// on every slow dispatch regardless of build flavour so the diagnostics
// snapshot can show them; only the log line is gated elsewhere.

export interface RecentSlowCommand extends SlowCommandReport {
  at: number;
}

const RECENT_SLOW_MAX = 25;
const recentSlowCommands: RecentSlowCommand[] = [];

/** Record one slow command in the ring (no-op below the slow threshold). */
export function recordSlowCommand(report: SlowCommandReport): void {
  if (!isSlowCommand(report.ms)) return;
  recentSlowCommands.push({ ...report, at: Date.now() });
  if (recentSlowCommands.length > RECENT_SLOW_MAX) {
    recentSlowCommands.splice(0, recentSlowCommands.length - RECENT_SLOW_MAX);
  }
}

/** Copy of the recent slow commands, oldest first. */
export function getRecentSlowCommands(): RecentSlowCommand[] {
  return [...recentSlowCommands];
}

/** Test/teardown helper. */
export function clearRecentSlowCommands(): void {
  recentSlowCommands.length = 0;
}
