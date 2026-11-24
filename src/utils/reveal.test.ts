import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type IdleJob = { callback: IdleRequestCallback; timeout?: number };
type RevealModule = typeof import("./reveal");

let reveal: RevealModule;
let idleJobs: Map<number, IdleJob>;
let nextIdleId: number;

function runNextIdleJob() {
  const next = idleJobs.entries().next().value as
    | [number, IdleJob]
    | undefined;
  if (!next) throw new Error("No idle callback was scheduled");
  const [id, job] = next;
  idleJobs.delete(id);
  job.callback({ didTimeout: false, timeRemaining: () => 50 });
}

describe("afterShellRevealed", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    idleJobs = new Map();
    nextIdleId = 1;
    vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback, options?: IdleRequestOptions) => {
      const id = nextIdleId++;
      idleJobs.set(id, { callback, timeout: options?.timeout });
      return id;
    });
    vi.stubGlobal("cancelIdleCallback", (id: number) => {
      idleJobs.delete(id);
    });
    reveal = await import("./reveal");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits for reveal, then runs the task in an idle callback", () => {
    const task = vi.fn();
    reveal.afterShellRevealed(task, 500);

    expect(task).not.toHaveBeenCalled();
    expect(idleJobs.size).toBe(0);

    reveal.markShellRevealed();

    expect(task).not.toHaveBeenCalled();
    expect(idleJobs.size).toBe(1);
    expect([...idleJobs.values()][0].timeout).toBe(500);
    runNextIdleJob();
    expect(task).toHaveBeenCalledOnce();
  });

  it("schedules immediately in an idle callback when reveal already happened", () => {
    reveal.markShellRevealed();
    const task = vi.fn();

    reveal.afterShellRevealed(task);

    expect(task).not.toHaveBeenCalled();
    expect(idleJobs.size).toBe(1);
    runNextIdleJob();
    expect(task).toHaveBeenCalledOnce();
  });

  it("cancels a task before reveal", () => {
    const task = vi.fn();
    const cancel = reveal.afterShellRevealed(task, 500);

    cancel();
    reveal.markShellRevealed();
    vi.advanceTimersByTime(6500);

    expect(task).not.toHaveBeenCalled();
    expect(idleJobs.size).toBe(0);
  });

  it("cancels a task after reveal but before its idle callback", () => {
    reveal.markShellRevealed();
    const task = vi.fn();
    const cancel = reveal.afterShellRevealed(task);

    cancel();
    expect(idleJobs.size).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(task).not.toHaveBeenCalled();
  });

  it("does not let a custom idle timeout shorten the pre-reveal fallback", () => {
    const task = vi.fn();
    reveal.afterShellRevealed(task, 500);

    vi.advanceTimersByTime(6499);
    expect(task).not.toHaveBeenCalled();
    expect(idleJobs.size).toBe(0);

    reveal.markShellRevealed();
    expect([...idleJobs.values()][0].timeout).toBe(500);
    runNextIdleJob();
    expect(task).toHaveBeenCalledOnce();
  });

  it("uses a default fallback longer than WindowReveal's six-second hard fallback", () => {
    const task = vi.fn();
    reveal.afterShellRevealed(task);

    vi.advanceTimersByTime(6000);
    expect(task).not.toHaveBeenCalled();
    vi.advanceTimersByTime(499);
    expect(task).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(task).toHaveBeenCalledOnce();
  });

  it("runs a bounded fallback when reveal never happens, without duplicating later", () => {
    const task = vi.fn();
    reveal.afterShellRevealed(task, 500);

    vi.advanceTimersByTime(6499);
    expect(task).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(task).toHaveBeenCalledOnce();

    reveal.markShellRevealed();
    expect(idleJobs.size).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(task).toHaveBeenCalledOnce();
  });

  it("can cancel after the fallback has started without affecting other tasks", () => {
    const cancelled = vi.fn();
    const remaining = vi.fn();
    const cancel = reveal.afterShellRevealed(cancelled, 500);
    reveal.afterShellRevealed(remaining, 500);

    vi.advanceTimersByTime(6500);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(remaining).toHaveBeenCalledOnce();

    cancel();
    reveal.markShellRevealed();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(remaining).toHaveBeenCalledOnce();
  });
});
