/**
 * Frame-coalesced commit helper for high-frequency renderer sources.
 *
 * Why this exists
 * ---------------
 * Several backend event streams are "one message per item": a Steam library
 * sync reports progress per owned game, a save scan reports per file, a mod
 * scan reports per pass. Each message used to run `setState` and therefore one
 * React commit — and a context commit re-renders every consumer of that
 * context. A 500-game sync produced ~500 provider renders on the main thread
 * (plus a task-store notification each), which is exactly the "UI freezes while
 * something syncs" symptom.
 *
 * A `CommitCoalescer` keeps only the newest value and lets React see at most
 * one commit per animation frame (one per 16 ms; the leading value is applied
 * immediately so single events — or tests — still update synchronously).
 * Values pushed while the window is hidden are held (never queued: only the
 * latest survives) and applied once when the window becomes visible again, so a
 * minimized window does no render work and does not replay a backlog.
 *
 * Consumers commit whole snapshots (the backend already sends complete
 * payloads), so dropping intermediate values can never lose state — the final
 * value always wins.
 */

/** One scheduled callback, tagged so teardown cancels the right queue. */
export interface CoalescerHandle {
  kind: "frame" | "timeout";
  id: number;
}

/**
 * Injectable side effects. Tests drive a manual scheduler; production uses the
 * rAF/timer default below.
 */
export interface CoalescerScheduler {
  now(): number;
  scheduleFrame(callback: () => void): CoalescerHandle;
  scheduleTimeout(callback: () => void, ms: number): CoalescerHandle;
  cancel(handle: CoalescerHandle): void;
  isHidden(): boolean;
}

/** ~1 frame at 60 Hz; also the fallback timer interval without rAF. */
export const COALESCE_FRAME_MS = 16;
/**
 * A hidden window's rAF queue is paused by Chromium, so a frame wait would
 * defer the value indefinitely. This timer is a safety net for coalescers that
 * do not defer while hidden; browsers throttle it to ~1 Hz in the background,
 * which is fine for a trailing value.
 */
export const COALESCE_HIDDEN_MS = 250;

function defaultScheduler(): CoalescerScheduler {
  const timers = typeof window !== "undefined" ? window : undefined;
  const canFrame =
    typeof requestAnimationFrame === "function" &&
    typeof cancelAnimationFrame === "function";

  return {
    now: () => Date.now(),
    scheduleFrame(callback) {
      if (canFrame) {
        return { kind: "frame", id: requestAnimationFrame(callback) };
      }
      return {
        kind: "timeout",
        id: timers?.setTimeout(callback, COALESCE_FRAME_MS) ?? 0,
      };
    },
    scheduleTimeout(callback, ms) {
      return { kind: "timeout", id: timers?.setTimeout(callback, ms) ?? 0 };
    },
    cancel(handle) {
      if (handle.kind === "frame" && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(handle.id);
        return;
      }
      timers?.clearTimeout(handle.id);
    },
    isHidden: () => typeof document !== "undefined" && document.hidden,
  };
}

export interface CommitCoalescerOptions {
  /**
   * Minimum gap between leading commits. Defaults to one frame. A burst that
   * arrives inside the same frame is buffered and flushed at frame end.
   */
  minIntervalMs?: number;
  /**
   * Hold commits while `document.hidden` and apply the newest value once the
   * document is visible again. Use for values that only feed UI (progress
   * bars, clocks, timers) — not for state that has to be correct while
   * minimized (session bookkeeping, completion notifications).
   */
  deferWhileHidden?: boolean;
  /** Test seam; production always uses rAF + timers. */
  scheduler?: CoalescerScheduler;
}

export interface CommitCoalescer<T> {
  /** Offer the newest value. Drops older buffered values. */
  push(value: T): void;
  /** Apply a buffered value now (also used when becoming visible again). */
  flush(): void;
  /** Drop buffered work and stop listening. Further pushes are ignored. */
  cancel(): void;
  /** True while a newer value is buffered but not yet committed. */
  hasPending(): boolean;
}

/**
 * Create a coalescer around `commit`.
 *
 * `commit` must be idempotent for the same value (React's own bail-out handles
 * that for `setState`, and callers usually compare before committing too).
 */
export function createCommitCoalescer<T>(
  commit: (value: T) => void,
  options: CommitCoalescerOptions = {},
): CommitCoalescer<T> {
  const scheduler = options.scheduler ?? defaultScheduler();
  const minIntervalMs = options.minIntervalMs ?? COALESCE_FRAME_MS;
  const deferWhileHidden = options.deferWhileHidden === true;

  let pending: { value: T } | null = null;
  let scheduled: CoalescerHandle | null = null;
  let lastCommitAt = Number.NEGATIVE_INFINITY;
  let cancelled = false;

  const commitNow = (value: T): void => {
    lastCommitAt = scheduler.now();
    commit(value);
  };

  const flush = (): void => {
    scheduled = null;
    const next = pending;
    pending = null;
    if (next) commitNow(next.value);
  };

  const schedule = (): void => {
    if (scheduled) return;
    // A hidden document pauses rAF. When the caller asked us to go quiet, the
    // visibility listener below performs the single catch-up commit instead of
    // ticking invisibly.
    if (deferWhileHidden && scheduler.isHidden()) return;
    scheduled =
      !deferWhileHidden && scheduler.isHidden()
        ? scheduler.scheduleTimeout(flush, COALESCE_HIDDEN_MS)
        : scheduler.scheduleFrame(flush);
  };

  const onVisibilityChange = (): void => {
    if (cancelled || scheduler.isHidden()) return;
    // Resume with the newest value only: intermediate ticks were overwritten,
    // so there is no backlog to replay.
    flush();
  };

  if (deferWhileHidden && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  return {
    push(value) {
      if (cancelled) return;
      // A hidden window that asked to go quiet buffers without even scheduling:
      // Chromium pauses rAF there, and the visibility listener applies the
      // newest value on return, so no timer wake-up happens while minimized.
      if (deferWhileHidden && scheduler.isHidden()) {
        pending = { value };
        return;
      }
      const now = scheduler.now();
      if (!pending && !scheduled && now - lastCommitAt >= minIntervalMs) {
        // Leading edge: a single event (the common case) commits immediately,
        // keeping interactions synchronous.
        commitNow(value);
        return;
      }
      pending = { value };
      schedule();
    },
    flush() {
      if (cancelled) return;
      if (scheduled) {
        scheduler.cancel(scheduled);
        scheduled = null;
      }
      flush();
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      pending = null;
      if (scheduled) {
        scheduler.cancel(scheduled);
        scheduled = null;
      }
      if (deferWhileHidden && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    },
    hasPending() {
      return pending !== null;
    },
  };
}
