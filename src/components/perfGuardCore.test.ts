import { describe, expect, it } from "vitest";
import {
  CUMULATIVE_BLOCK_MS,
  isMainThreadStalled,
  LONG_TASK_WINDOW_MS,
  SINGLE_TASK_BLOCK_MS,
  totalBlockedMs,
  trimLongTasks,
} from "./perfGuardCore";

const task = (start: number, duration: number) => ({ start, duration });

describe("perfGuardCore", () => {
  it("flags a single freeze-length task", () => {
    expect(isMainThreadStalled([task(1_000, SINGLE_TASK_BLOCK_MS)], 2_000)).toBe(
      true,
    );
  });

  it("flags sustained cumulative blocking even when no task is huge", () => {
    const now = 6_000;
    const samples = [
      task(1_000, 400),
      task(2_000, 400),
      task(3_000, 400),
      task(4_000, 400),
    ];
    // 1 600 ms total > 1 500 ms threshold.
    expect(totalBlockedMs(samples, now)).toBeGreaterThanOrEqual(
      CUMULATIVE_BLOCK_MS,
    );
    expect(isMainThreadStalled(samples, now)).toBe(true);
  });

  it("ignores short tasks and stale samples outside the window", () => {
    const now = LONG_TASK_WINDOW_MS + 5_000;
    const stale = task(1_000, 700);
    const fresh = task(now - 100, 80);
    expect(isMainThreadStalled([stale, fresh], now)).toBe(false);
    expect(trimLongTasks([stale, fresh], now)).toEqual([fresh]);
  });

  it("keeps tasks that ended exactly at the window edge", () => {
    const now = 20_000;
    const edge = task(now - LONG_TASK_WINDOW_MS - 100, 100);
    expect(trimLongTasks([edge], now)).toEqual([edge]);
  });
});
