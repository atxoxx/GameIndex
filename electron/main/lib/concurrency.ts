/**
 * Small bounded-concurrency helpers for expensive main-process work.
 *
 * A renderer burst (enriching 300 covers, probing every install path, scanning
 * every save root) otherwise reaches the single main thread as hundreds of
 * simultaneous promises. Even when each item awaits I/O, the synchronous parts
 * — native image decode/resize, JSON parsing, SQLite writes — interleave badly
 * and keep the thread busy. A fixed concurrency keeps the burst bounded without
 * slowing down a single-item command.
 *
 * No timers and no unhandled rejections: a task's rejection settles its own
 * promise and always releases its slot.
 */

export interface BoundedQueue {
  /** Run `task` once a slot is free. */
  run<T>(task: () => Promise<T> | T): Promise<T>;
  /** Tasks currently holding a slot. */
  readonly active: number;
  /** Tasks waiting for a slot. */
  readonly pending: number;
}

export function createBoundedQueue(limit: number): BoundedQueue {
  // A zero/NaN limit would deadlock every caller; treat it as "one at a time".
  const max = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  let active = 0;
  const waiters: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (active < max) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => waiters.push(resolve));
  };

  const release = (): void => {
    const next = waiters.shift();
    if (next) {
      // Hand the slot over directly: `active` is unchanged.
      next();
      return;
    }
    active -= 1;
  };

  return {
    get active() {
      return active;
    },
    get pending() {
      return waiters.length;
    },
    async run<T>(task: () => Promise<T> | T): Promise<T> {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

/**
 * Map with a fixed concurrency, preserving input order in the result.
 * Rejects with the first error, matching `Promise.all`.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R> | R,
): Promise<R[]> {
  if (items.length === 0) return [];
  const queue = createBoundedQueue(limit);
  return Promise.all(items.map((item, index) => queue.run(() => mapper(item, index))));
}

/** Await the next event-loop turn (macrotask, so timers and IPC can run). */
export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}
