/**
 * Pure policy for the global long-task guard.
 *
 * A single 500 ms task is already a freeze the user can feel; several shorter
 * ones inside the same ~10 s window add up to the same experience. Both signal
 * a stall. Keeping the maths here (instead of inside the observer) makes the
 * thresholds unit-testable and documents exactly what "stalled" means.
 */

export interface LongTaskSample {
  /** `performance.now()` start of the task. */
  start: number;
  /** Task duration in milliseconds. */
  duration: number;
}

/** How much history the cumulative test looks at. */
export const LONG_TASK_WINDOW_MS = 10_000;
/** One task at or above this length counts as a visible freeze. */
export const SINGLE_TASK_BLOCK_MS = 500;
/** Total blocking inside the window that counts as sustained jank. */
export const CUMULATIVE_BLOCK_MS = 1_500;
/** Do not repeat the breadcrumb/hint more often than this. */
export const STALL_COOLDOWN_MS = 60_000;

/** Drop samples whose task ended before the window opened. */
export function trimLongTasks(
  samples: readonly LongTaskSample[],
  now: number,
): LongTaskSample[] {
  const cutoff = now - LONG_TASK_WINDOW_MS;
  return samples.filter((sample) => sample.start + sample.duration >= cutoff);
}

/** Total main-thread time spent in long tasks inside the window. */
export function totalBlockedMs(
  samples: readonly LongTaskSample[],
  now: number,
): number {
  return trimLongTasks(samples, now).reduce(
    (total, sample) => total + sample.duration,
    0,
  );
}

/**
 * True when the recent long-task history represents a freeze: either one
 * task of 500 ms+ or 1.5 s+ of cumulative blocking in the last 10 s.
 */
export function isMainThreadStalled(
  samples: readonly LongTaskSample[],
  now: number,
): boolean {
  const recent = trimLongTasks(samples, now);
  if (recent.some((sample) => sample.duration >= SINGLE_TASK_BLOCK_MS)) {
    return true;
  }
  return (
    recent.reduce((total, sample) => total + sample.duration, 0) >=
    CUMULATIVE_BLOCK_MS
  );
}
