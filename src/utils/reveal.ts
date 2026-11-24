import { deferToIdle } from "./idle";

/**
 * Non-visual boot work waits for the native splash handoff, then gets an idle
 * slice. The timeout is a hard bound: a failed/slow reveal must never strand
 * providers that still need to initialize their background state.
 */
// WindowReveal's hard fallback fires at 6s; leave time for the close request
// to settle before deferred boot work takes over. This deadline is fixed and
// independent of the caller's post-reveal idle timeout.
const REVEAL_FALLBACK_MS = 6500;
const DEFAULT_IDLE_TIMEOUT_MS = 2500;

let shellRevealed = false;
const pending = new Set<() => void>();

/** Called by WindowReveal after the splash close request has settled. */
export function markShellRevealed(): void {
  if (shellRevealed) return;
  shellRevealed = true;
  const waiting = [...pending];
  pending.clear();
  for (const schedule of waiting) schedule();
}

/**
 * Queue `task` for the first idle slice after the shell is revealed. If reveal
 * never arrives, run it at the fixed 6.5s fallback instead. `idleTimeoutMs`
 * controls only the post-reveal idle deadline. The returned callback cancels
 * work that has not started yet.
 */
export function afterShellRevealed(
  task: () => void,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
): () => void {
  const idleTimeout = Math.max(0, idleTimeoutMs);
  let cancelled = false;
  let fallbackTimer: number | null = null;
  let cancelIdle: (() => void) | null = null;

  const clearFallback = () => {
    if (fallbackTimer === null) return;
    window.clearTimeout(fallbackTimer);
    fallbackTimer = null;
  };

  const run = () => {
    if (cancelled) return;
    cancelled = true;
    pending.delete(scheduleIdle);
    clearFallback();
    cancelIdle?.();
    cancelIdle = null;
    task();
  };

  const scheduleIdle = () => {
    if (cancelled) return;
    clearFallback();
    cancelIdle = deferToIdle(run, idleTimeout);
  };

  if (shellRevealed) {
    scheduleIdle();
  } else {
    pending.add(scheduleIdle);
    fallbackTimer = window.setTimeout(run, REVEAL_FALLBACK_MS);
  }

  return () => {
    if (cancelled) return;
    cancelled = true;
    pending.delete(scheduleIdle);
    clearFallback();
    cancelIdle?.();
    cancelIdle = null;
  };
}
