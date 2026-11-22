import { describe, expect, it } from "vitest";
import { createBoundedQueue, mapWithConcurrency } from "./concurrency";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onDone) => {
    resolve = onDone;
  });
  return { promise, resolve };
}

/** Let every pending microtask and the queued slot hand-off run. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("createBoundedQueue", () => {
  it("never runs more tasks than the limit", async () => {
    const queue = createBoundedQueue(2);
    const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
    let peak = 0;

    const runs = gates.map((gate) =>
      queue.run(async () => {
        peak = Math.max(peak, queue.active);
        await gate.promise;
      }),
    );

    await tick();
    expect(queue.active).toBe(2);
    expect(queue.pending).toBe(1);

    gates[0].resolve();
    await tick();
    // The freed slot is handed to the third task, so the cap holds.
    expect(queue.active).toBe(2);
    expect(queue.pending).toBe(0);

    gates[1].resolve();
    gates[2].resolve();
    await Promise.all(runs);
    expect(peak).toBe(2);
    expect(queue.active).toBe(0);
  });

  it("releases the slot when a task throws", async () => {
    const queue = createBoundedQueue(1);
    await expect(
      queue.run(() => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(queue.active).toBe(0);
    expect(await queue.run(() => 42)).toBe(42);
  });

  it("treats a non-positive limit as one (never deadlocks)", async () => {
    const queue = createBoundedQueue(0);
    const gate = deferred<void>();
    const first = queue.run(() => gate.promise);
    const second = queue.run(() => "second");
    await tick();
    expect(queue.pending).toBe(1);
    gate.resolve();
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBe("second");
  });
});

describe("mapWithConcurrency", () => {
  it("preserves input order even when later items finish first", async () => {
    const started: number[] = [];
    const result = await mapWithConcurrency([30, 5, 15], 2, async (delay, index) => {
      started.push(index);
      await new Promise((resolve) => setTimeout(resolve, delay));
      return `item-${index}`;
    });
    expect(result).toEqual(["item-0", "item-1", "item-2"]);
    // Item 2 may only start once a slot frees up.
    expect(started.slice(0, 2).sort()).toEqual([0, 1]);
  });

  it("returns an empty array without starting any task", async () => {
    await expect(mapWithConcurrency([], 4, () => 1)).resolves.toEqual([]);
  });
});
