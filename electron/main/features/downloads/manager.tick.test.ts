import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadRecord, DownloadStatus } from "./types";
import { DownloadManager } from "./manager";

const h = vi.hoisted(() => ({
  queue: [] as DownloadRecord[],
  appInstances: [] as Array<EventEmitter & { getPath: (name: string) => string }>,
  state: {
    version: 1,
    settings: {
      multiConnection: true,
      segmentCount: 8,
      installerOptIn: false,
      postActions: [],
    },
    scheduler: {
      enabled: false,
      windowEnabled: false,
      windowStart: "00:00",
      windowEnd: "06:00",
      days: [true, true, true, true, true, true, true],
      maxConcurrent: 2,
      autoStartQueued: false,
      pauseOutsideWindow: false,
      pauseOnGame: false,
      bandwidthRules: [],
    },
    seedAfterComplete: false,
    seedRatioLimit: 0,
    seedTimeLimitMinutes: 0,
    speedLimits: { downloadKbps: null, uploadKbps: null, disableUpload: false },
    transportUtp: false,
    debridProvider: "none",
    allDebridProbeIds: [],
  },
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeApp extends EventEmitter {
    getPath = () => ".";
    constructor() {
      super();
      h.appInstances.push(this);
    }
  }

  return {
    app: new FakeApp(),
    dialog: { showMessageBox: vi.fn() },
    shell: { openPath: vi.fn() },
  };
});

vi.mock("../../ipc", () => ({ emit: vi.fn(), onEvent: vi.fn(() => () => undefined) }));
vi.mock("./state", () => ({
  readState: () => h.state,
  readQueue: () => h.queue,
  readDebridKey: () => null,
  writeQueue: vi.fn(),
  writeDebridKey: vi.fn(),
  updateState: vi.fn(),
}));
vi.mock("./history", () => ({
  recordHistory: vi.fn(),
  listHistory: vi.fn(() => []),
  clearHistory: vi.fn(() => 0),
}));
vi.mock("./httpDownload", () => ({
  ensureDiskSpace: vi.fn(),
  normalizeChecksums: vi.fn(() => []),
  removeDownloadFile: vi.fn(),
  streamToFile: vi.fn(),
  verifyFileChecksum: vi.fn(),
}));
vi.mock("./debrid", () => ({ debridProvider: vi.fn(), resolveFileUrl: vi.fn() }));
vi.mock("./torrentEngine", () => ({
  TorrentEngine: class {
    setSpeedLimits = vi.fn();
    setUtpPreferred = vi.fn();
    snapshot = vi.fn(() => null);
    destroy = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    pause = vi.fn();
    isRunning = vi.fn(() => false);
  },
  TorrentEngineUnavailableError: class extends Error {},
  parseTorrentFiles: vi.fn(),
}));

function record(status: DownloadStatus, scheduledStartAt?: number): DownloadRecord {
  return {
    id: "dl-1",
    kind: "direct",
    name: "game.zip",
    sourceUri: "https://example.com/game.zip",
    savePath: ".",
    downloaded: 0,
    totalSize: 100,
    progress: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    peers: 0,
    seeds: 0,
    status,
    gameId: null,
    sourceName: "Example",
    addedAt: 1,
    files: [],
    scheduledStartAt,
  };
}

type ManagerInternals = {
  tick: () => Promise<void>;
  markDirty: () => void;
  bootstrapped: boolean;
};

function createManager(records: DownloadRecord[]): {
  manager: DownloadManager;
  tickSpy: ReturnType<typeof vi.spyOn>;
} {
  h.queue = records;
  const manager = new DownloadManager();
  const internals = manager as unknown as ManagerInternals;
  // These tests exercise cadence, not restart recovery/network workers.
  internals.bootstrapped = true;
  return { manager, tickSpy: vi.spyOn(internals, "tick") };
}

describe("download manager tick cadence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.appInstances.length = 0;
    h.queue = [];
  });

  afterEach(() => {
    for (const app of h.appInstances) app.emit("before-quit");
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("uses a 30-second tick when only terminal records remain", async () => {
    const { tickSpy } = createManager([record({ kind: "completed" })]);

    await vi.advanceTimersByTimeAsync(500);
    expect(tickSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(tickSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tickSpy).toHaveBeenCalledTimes(2);
  });

  it("keeps the normal tick for active and scheduled work", async () => {
    const active = createManager([record({ kind: "downloading" })]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(active.tickSpy).toHaveBeenCalledTimes(2);
    for (const app of h.appInstances) app.emit("before-quit");
    h.appInstances.length = 0;

    const scheduled = createManager([
      record({ kind: "queued" }, Math.floor(Date.now() / 1000) + 3_600),
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(scheduled.tickSpy).toHaveBeenCalledTimes(2);
  });

  it("does not postpone ticks under sustained progress mutations", async () => {
    const { manager, tickSpy } = createManager([record({ kind: "downloading" })]);
    const internals = manager as unknown as ManagerInternals;

    for (let elapsed = 100; elapsed <= 400; elapsed += 100) {
      await vi.advanceTimersByTimeAsync(100);
      internals.markDirty();
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(tickSpy).toHaveBeenCalledTimes(1);

    for (let elapsed = 100; elapsed <= 400; elapsed += 100) {
      await vi.advanceTimersByTimeAsync(100);
      internals.markDirty();
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(tickSpy).toHaveBeenCalledTimes(2);
  });

  it("wakes the normal cadence when an idle record gains a future schedule", async () => {
    const { manager, tickSpy } = createManager([record({ kind: "paused" })]);
    await vi.advanceTimersByTimeAsync(500);
    expect(tickSpy).toHaveBeenCalledTimes(1);

    await manager.setSchedule("dl-1", Math.floor(Date.now() / 1000) + 3_600);
    await vi.advanceTimersByTimeAsync(499);
    expect(tickSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tickSpy).toHaveBeenCalledTimes(2);
  });
});
