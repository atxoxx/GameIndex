import { describe, expect, it, vi } from "vitest";

import {
  COALESCE_FRAME_MS,
  createCommitCoalescer,
  type CoalescerHandle,
  type CoalescerScheduler,
} from "./coalesce";

/**
 * Deterministic scheduler: callbacks wait in `queued` until the test runs
 * `runFrame()`, and `now()` only moves when the test advances it — so the
 * leading-edge interval is exercised without real timers.
 */
function manualScheduler(options: { hidden?: boolean } = {}) {
  let time = 0;
  let nextId = 1;
  let hidden = options.hidden ?? false;
  const queued = new Map<number, () => void>();
  const cancelled: number[] = [];

  const enqueue = (kind: CoalescerHandle["kind"], callback: () => void): CoalescerHandle => {
    const handle: CoalescerHandle = { kind, id: nextId++ };
    queued.set(handle.id, callback);
    return handle;
  };

  const scheduler: CoalescerScheduler = {
    now: () => time,
    scheduleFrame: (callback) => enqueue("frame", callback),
    scheduleTimeout: (callback) => enqueue("timeout", callback),
    cancel: (handle) => {
      cancelled.push(handle.id);
      queued.delete(handle.id);
    },
    isHidden: () => hidden,
  };

  return {
    scheduler,
    cancelled,
    pendingCount: () => queued.size,
    advance(ms: number) {
      time += ms;
    },
    runFrame() {
      const callbacks = [...queued.values()];
      queued.clear();
      for (const callback of callbacks) callback();
    },
    setHidden(next: boolean) {
      hidden = next;
    },
  };
}

describe("createCommitCoalescer", () => {
  it("commits a single event immediately (leading edge)", () => {
    const harness = manualScheduler();
    const commit = vi.fn();
    const coalescer = createCommitCoalescer(commit, { scheduler: harness.scheduler });

    coalescer.push("a");

    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenLastCalledWith("a");
    expect(harness.pendingCount()).toBe(0);
  });

  it("collapses a burst inside one frame to one trailing commit with the newest value", () => {
    const harness = manualScheduler();
    const commit = vi.fn();
    const coalescer = createCommitCoalescer(commit, { scheduler: harness.scheduler });

    coalescer.push(1);
    harness.advance(1);
    coalescer.push(2);
    coalescer.push(3);
    coalescer.push(4);

    // Only the leading value has been committed so far; the rest are buffered.
    expect(commit).toHaveBeenCalledTimes(1);
    expect(harness.pendingCount()).toBe(1);
    expect(coalescer.hasPending()).toBe(true);

    harness.runFrame();
    expect(commit).toHaveBeenCalledTimes(2);
    expect(commit).toHaveBeenLastCalledWith(4);
    expect(coalescer.hasPending()).toBe(false);
  });

  it("commits at most once per frame while values keep streaming", () => {
    const harness = manualScheduler();
    const commit = vi.fn();
    const coalescer = createCommitCoalescer(commit, { scheduler: harness.scheduler });

    coalescer.push(0);
    let pushesSinceFrame = 0;
    for (let i = 1; i <= 100; i += 1) {
      // Events arrive ~1 ms apart; frames happen only every 16 ms.
      harness.advance(1);
      coalescer.push(i);
      pushesSinceFrame += 1;
      if (pushesSinceFrame === 16) {
        harness.runFrame();
        pushesSinceFrame = 0;
      }
    }
    harness.runFrame();

    // 100 pushes → a handful of commits, never one per push (which is what the
    // old direct setState did).
    expect(commit.mock.calls.length).toBeLessThanOrEqual(
      Math.ceil(100 / COALESCE_FRAME_MS) + 2,
    );
    expect(commit).toHaveBeenLastCalledWith(100);
  });

  it("holds values while hidden and applies only the newest on return", () => {
    const harness = manualScheduler({ hidden: true });
    const commit = vi.fn();
    const coalescer = createCommitCoalescer(commit, {
      scheduler: harness.scheduler,
      deferWhileHidden: true,
    });

    coalescer.push("a");
    coalescer.push("b");
    coalescer.push("c");
    harness.runFrame();

    expect(commit).not.toHaveBeenCalled();
    expect(coalescer.hasPending()).toBe(true);

    harness.setHidden(false);
    coalescer.flush();
    harness.runFrame();

    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenLastCalledWith("c");
  });

  it("drops buffered work and ignores later pushes after cancel", () => {
    const harness = manualScheduler();
    const commit = vi.fn();
    const coalescer = createCommitCoalescer(commit, { scheduler: harness.scheduler });

    coalescer.push("a");
    harness.advance(1);
    coalescer.push("b");
    expect(harness.pendingCount()).toBe(1);

    coalescer.cancel();
    expect(harness.cancelled).toHaveLength(1);
    expect(coalescer.hasPending()).toBe(false);

    coalescer.push("c");
    harness.runFrame();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenLastCalledWith("a");
  });
});
