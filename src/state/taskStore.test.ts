import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_FINISHED_TASKS,
  clearFinishedTasks,
  clearTaskHistory,
  getTasksSnapshot,
  removeTask,
  requestTaskCancel,
  resetTasksForTest,
  retryTask,
  startTask,
  useRunningTaskCount,
  useTasks,
} from "./taskStore";

const BASE_TIME = new Date("2026-02-01T09:00:00Z").getTime();

beforeEach(() => {
  resetTasksForTest();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(BASE_TIME));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("taskStore", () => {
  it("starts an indeterminate running task with trimmed text and a handle", () => {
    const handle = startTask({
      area: "  metadata ",
      title: "  Enrich library  ",
      detail: "  Steam ",
      total: -5,
    });

    const [task] = getTasksSnapshot();
    expect(task).toMatchObject({
      id: handle.id,
      area: "metadata",
      title: "Enrich library",
      detail: "Steam",
      completed: 0,
      total: 0,
      status: "running",
      cancellable: false,
      startedAt: BASE_TIME,
    });
    expect(task.finishedAt).toBeUndefined();
    expect(task.error).toBeUndefined();
  });

  it("falls back to the area when the title is blank", () => {
    startTask({ area: "import", title: "   " });
    expect(getTasksSnapshot()[0].title).toBe("import");
  });

  it("normalises progress and clamps completed to total", () => {
    const handle = startTask({ area: "import", title: "Importing", total: 10 });

    handle.update({ completed: 4 });
    expect(getTasksSnapshot()[0]).toMatchObject({ completed: 4, total: 10 });

    handle.update({ completed: 99 });
    expect(getTasksSnapshot()[0].completed).toBe(10);

    // Garbage counts are ignored rather than reaching the progress bar.
    handle.update({ completed: Number.NaN, total: Number.POSITIVE_INFINITY });
    expect(getTasksSnapshot()[0]).toMatchObject({ completed: 10, total: 10 });

    handle.update({ completed: -3 });
    expect(getTasksSnapshot()[0].completed).toBe(0);
  });

  it("updates title/detail and clears the detail when omitted", () => {
    const handle = startTask({
      area: "import",
      title: "Importing",
      detail: "Disc 1",
      total: 2,
    });

    handle.update({ title: "  Importing games  ", detail: "  Disc 2  " });
    expect(getTasksSnapshot()[0]).toMatchObject({
      title: "Importing games",
      detail: "Disc 2",
    });

    handle.update({ detail: "   " });
    expect(getTasksSnapshot()[0].detail).toBeUndefined();
  });

  it("skips the store write when a progress tick shows the same row", () => {
    const handle = startTask({ area: "store-sync", title: "Sync Steam", total: 10 });
    handle.update({ completed: 2, detail: "Portal 2" });

    // Same completed/total/detail: no new bucket and no timeline event, so the
    // store must keep its array identity (and therefore not notify the
    // activity centre / nav badge at all).
    const before = getTasksSnapshot();
    handle.update({ completed: 2, detail: "Portal 2" });
    expect(getTasksSnapshot()).toBe(before);

    // A real change still writes.
    handle.update({ completed: 3, detail: "Portal 2" });
    expect(getTasksSnapshot()).not.toBe(before);
    expect(getTasksSnapshot()[0].completed).toBe(3);
  });

  it("only the first terminal transition wins and sets finishedAt", () => {
    const handle = startTask({ area: "metadata", title: "Enrich", total: 5 });
    handle.update({ completed: 2 });

    vi.setSystemTime(new Date(BASE_TIME + 1_000));
    handle.complete("Finished");

    const completed = getTasksSnapshot()[0];
    expect(completed).toMatchObject({
      status: "done",
      completed: 5,
      detail: "Finished",
      finishedAt: BASE_TIME + 1_000,
    });

    // Late producer calls (unwinding after a cancel race) must not rewrite it.
    handle.fail("late failure");
    handle.cancel("late cancel");
    handle.complete();
    handle.update({ title: "ignored", completed: 1 });

    expect(getTasksSnapshot()[0]).toMatchObject({
      status: "done",
      title: "Enrich",
      completed: 5,
      finishedAt: BASE_TIME + 1_000,
    });
    expect(getTasksSnapshot()[0].error).toBeUndefined();
  });

  it("records a trimmed error on fail", () => {
    const handle = startTask({ area: "store-sync", title: "Sync Steam" });
    handle.fail(`  ${"x".repeat(600)}  `);

    const [task] = getTasksSnapshot();
    expect(task.status).toBe("failed");
    expect(task.error).toHaveLength(500);
    expect(task.error?.startsWith("x")).toBe(true);
    expect(task.finishedAt).toBe(BASE_TIME);
  });

  it("requestTaskCancel flips to cancelling and calls onCancel once", () => {
    const onCancel = vi.fn();
    const handle = startTask({
      area: "store-sync",
      title: "Sync Steam",
      cancellable: true,
      onCancel,
    });

    requestTaskCancel(handle.id);
    expect(getTasksSnapshot()[0].status).toBe("cancelling");
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Repeated requests while winding down are ignored.
    requestTaskCancel(handle.id);
    expect(onCancel).toHaveBeenCalledTimes(1);

    // The producer performs the actual stop once it has unwound.
    handle.cancel("Stopped early");
    expect(getTasksSnapshot()[0]).toMatchObject({
      status: "cancelled",
      detail: "Stopped early",
    });

    requestTaskCancel(handle.id);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("requestTaskCancel is a no-op for non-cancellable, unknown and finished tasks", () => {
    const onCancel = vi.fn();
    const fixed = startTask({ area: "import", title: "Import" });
    const cancellable = startTask({
      area: "import",
      title: "Import 2",
      cancellable: true,
      onCancel,
    });

    requestTaskCancel(fixed.id);
    requestTaskCancel("missing-task");
    expect(getTasksSnapshot().find((task) => task.id === fixed.id)?.status).toBe("running");
    expect(onCancel).not.toHaveBeenCalled();

    cancellable.complete();
    requestTaskCancel(cancellable.id);
    expect(getTasksSnapshot().find((task) => task.id === cancellable.id)?.status).toBe("done");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("survives a throwing onCancel without losing the row", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const handle = startTask({
      area: "store-sync",
      title: "Sync Epic",
      cancellable: true,
      onCancel: () => {
        throw new Error("bridge unavailable");
      },
    });

    expect(() => requestTaskCancel(handle.id)).not.toThrow();
    expect(getTasksSnapshot()[0].status).toBe("cancelling");
    warn.mockRestore();
  });

  it("clearFinishedTasks keeps active work", () => {
    const running = startTask({ area: "import", title: "Still running" });
    const finished = startTask({ area: "import", title: "Finished" });
    finished.complete();

    clearFinishedTasks();
    expect(getTasksSnapshot().map((task) => task.id)).toEqual([running.id]);

    // Nothing left to drop: a second call is a no-op.
    clearFinishedTasks();
    expect(getTasksSnapshot()).toHaveLength(1);
  });

  it("keeps at most MAX_FINISHED_TASKS terminal rows, newest first", () => {
    for (let index = 0; index < MAX_FINISHED_TASKS + 5; index += 1) {
      vi.setSystemTime(new Date(BASE_TIME + index * 1_000));
      const handle = startTask({ area: "metadata", title: `task ${index}` });
      handle.complete();
    }

    const finished = getTasksSnapshot();
    expect(finished).toHaveLength(MAX_FINISHED_TASKS);
    expect(finished[0].title).toBe(`task ${MAX_FINISHED_TASKS + 4}`);
    expect(finished[finished.length - 1].title).toBe("task 5");
  });

  it("pruning never drops an active task", () => {
    const active = startTask({ area: "import", title: "Long import" });
    for (let index = 0; index < MAX_FINISHED_TASKS + 3; index += 1) {
      startTask({ area: "metadata", title: `task ${index}` }).complete();
    }

    const ids = getTasksSnapshot().map((task) => task.id);
    expect(ids).toContain(active.id);
    expect(getTasksSnapshot().filter((task) => task.status === "done")).toHaveLength(
      MAX_FINISHED_TASKS,
    );
  });

  it("resetTasksForTest wipes tasks and handlers", () => {
    const onCancel = vi.fn();
    const handle = startTask({
      area: "store-sync",
      title: "Sync GOG",
      cancellable: true,
      onCancel,
    });

    resetTasksForTest();
    expect(getTasksSnapshot()).toEqual([]);
    requestTaskCancel(handle.id);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("records a bounded lifecycle timeline", () => {
    const handle = startTask({
      area: "import",
      title: "Import",
      total: 10,
      detail: "Queue",
    });

    handle.update({ completed: 1, detail: "first.rom" });
    // No change in item or bucket: the row is not worth a new timeline entry.
    handle.update({ completed: 1, detail: "first.rom" });
    handle.update({ completed: 6 });
    handle.complete("Done");

    const [task] = getTasksSnapshot();
    const kinds = (task.events ?? []).map((event) => event.kind);
    expect(kinds[0]).toBe("started");
    expect(kinds[kinds.length - 1]).toBe("completed");
    expect(kinds.filter((kind) => kind === "progress")).toHaveLength(2);
    expect(task.events?.[1]).toMatchObject({
      kind: "progress",
      detail: "first.rom",
      completed: 1,
      total: 10,
    });
  });

  it("retries a failed task only when its producer registered a handler", () => {
    const onRetry = vi.fn();
    const handle = startTask({ area: "store-sync", title: "Sync Steam", onRetry });

    // Still running: nothing to retry yet.
    expect(retryTask(handle.id)).toBe(false);
    expect(onRetry).not.toHaveBeenCalled();

    handle.fail("backend unavailable");
    expect(retryTask(handle.id)).toBe(true);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(
      (getTasksSnapshot()[0].events ?? []).some((event) => event.kind === "retry"),
    ).toBe(true);

    // A completed task has no retry left.
    const second = startTask({ area: "import", title: "Import", onRetry: vi.fn() });
    second.complete();
    expect(retryTask(second.id)).toBe(false);
  });

  it("dismisses terminal tasks and clears one row's history", () => {
    const handle = startTask({ area: "import", title: "Import" });

    // Active work stays visible; it is still cancellable.
    removeTask(handle.id);
    expect(getTasksSnapshot()).toHaveLength(1);

    handle.complete();
    clearTaskHistory(handle.id);
    expect(getTasksSnapshot()[0].events).toEqual([]);

    removeTask(handle.id);
    expect(getTasksSnapshot()).toEqual([]);
  });

  it("accepts only in-app routes as task links", () => {
    startTask({
      area: "emulators",
      title: "Scan",
      link: { to: "/emulators", label: "Open emulators" },
    });
    startTask({
      area: "emulators",
      title: "External",
      link: { to: "https://example.com", label: "Open" },
    });

    const [external, internal] = getTasksSnapshot();
    expect(external.link).toBeUndefined();
    expect(internal.link).toEqual({ to: "/emulators", label: "Open emulators" });
  });

  it("hooks expose live task lists and the running count", () => {
    const { result } = renderHook(() => ({
      tasks: useTasks(),
      count: useRunningTaskCount(),
    }));
    expect(result.current.tasks).toEqual([]);
    expect(result.current.count).toBe(0);

    let handle: ReturnType<typeof startTask> | undefined;
    act(() => {
      handle = startTask({ area: "import", title: "Import", cancellable: true });
    });
    expect(result.current.tasks).toHaveLength(1);
    expect(result.current.count).toBe(1);

    act(() => {
      if (handle) requestTaskCancel(handle.id);
    });
    // Winding down still occupies the badge until the producer finishes.
    expect(result.current.tasks[0].status).toBe("cancelling");
    expect(result.current.count).toBe(1);

    act(() => {
      handle?.cancel();
    });
    expect(result.current.tasks[0].status).toBe("cancelled");
    expect(result.current.count).toBe(0);
  });
});
