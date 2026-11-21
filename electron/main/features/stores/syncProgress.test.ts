import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
}));

vi.mock("../../ipc", () => ({ emit: mocks.emit }));

import {
  SyncCancelledError,
  activeSyncJob,
  beginSyncJob,
  cancelSyncJob,
  finishSyncJob,
  isSyncJobRunning,
  reportSyncProgress,
  throwIfCancelled,
} from "./syncProgress";

const STORES = ["steam", "epic", "gog"] as const;

function resetJobs(): void {
  for (const store of STORES) {
    const job = activeSyncJob(store);
    if (job) finishSyncJob(store, job);
  }
}

beforeEach(() => {
  mocks.emit.mockReset();
  resetJobs();
});

afterEach(() => {
  resetJobs();
});

describe("sync job registry", () => {
  it("runs one job per store and rejects a second one", () => {
    const job = beginSyncJob("steam");
    expect(isSyncJobRunning("steam")).toBe(true);
    expect(activeSyncJob("steam")).toBe(job);

    expect(() => beginSyncJob("steam")).toThrow(/already running/i);
    // A different store is independent.
    expect(() => beginSyncJob("epic")).not.toThrow();
  });

  it("signals cancellation and exposes it through throwIfCancelled", () => {
    const job = beginSyncJob("epic");
    expect(job.cancelled).toBe(false);

    expect(cancelSyncJob("epic")).toBe(true);
    expect(job.cancelled).toBe(true);
    expect(() => throwIfCancelled(job)).toThrow(SyncCancelledError);

    // The error carries the store so callers can build a partial result.
    try {
      throwIfCancelled(job);
    } catch (error) {
      expect(error).toBeInstanceOf(SyncCancelledError);
      expect((error as SyncCancelledError).store).toBe("epic");
    }
  });

  it("returns false when cancelling a store with no job", () => {
    expect(cancelSyncJob("gog")).toBe(false);
    expect(isSyncJobRunning("gog")).toBe(false);
  });

  it("does not throw for an empty job reference (helper used outside a command)", () => {
    expect(() => throwIfCancelled(null)).not.toThrow();
    expect(() => throwIfCancelled(undefined)).not.toThrow();
  });

  it("finishing lets the store start a new job", () => {
    const first = beginSyncJob("gog");
    finishSyncJob("gog", first);
    expect(isSyncJobRunning("gog")).toBe(false);

    const second = beginSyncJob("gog");
    expect(second).not.toBe(first);
    expect(activeSyncJob("gog")).toBe(second);
  });

  it("a stale job cannot remove its replacement", () => {
    const first = beginSyncJob("steam");
    finishSyncJob("steam", first);
    const second = beginSyncJob("steam");

    // A duplicated/overlapping cleanup for the old job must be a no-op.
    finishSyncJob("steam", first);
    expect(activeSyncJob("steam")).toBe(second);
  });
});

describe("sync progress emission", () => {
  it("emits the exact StoreSyncProgress payload", () => {
    beginSyncJob("steam");
    reportSyncProgress("steam", "installs", 3, 10, "Portal 2");

    expect(mocks.emit).toHaveBeenCalledTimes(1);
    expect(mocks.emit).toHaveBeenCalledWith("store-sync-progress", {
      store: "steam",
      phase: "installs",
      completed: 3,
      total: 10,
      current: "Portal 2",
    });
  });

  it("omits current when no item is in flight and clamps counters", () => {
    beginSyncJob("epic");
    reportSyncProgress("epic", "library", -1, Number.NaN);

    expect(mocks.emit).toHaveBeenCalledWith("store-sync-progress", {
      store: "epic",
      phase: "library",
      completed: 0,
      total: 0,
    });
    expect("current" in mocks.emit.mock.calls[0][1]).toBe(false);
  });

  it("emits nothing without a running job", () => {
    reportSyncProgress("gog", "metadata", 1, 2, "Witcher 3");
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it("emits nothing after the job was cancelled", () => {
    beginSyncJob("gog");
    cancelSyncJob("gog");
    reportSyncProgress("gog", "metadata", 1, 2, "Witcher 3");
    expect(mocks.emit).not.toHaveBeenCalled();
  });
});
