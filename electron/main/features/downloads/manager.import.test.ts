import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadRecord } from "./types";
import {
  DownloadManager,
  type ImportCompletedFileOptions,
} from "./manager";

const h = vi.hoisted(() => ({
  tempDir: "",
  stagingDir: "",
  destinationDir: "",
  appInstances: [] as Array<{ emit: (event: string) => boolean }>,
  emit: vi.fn(),
  onEvent: vi.fn(() => () => undefined),
  writeQueue: vi.fn(),
  recordHistory: vi.fn(),
  ensureDiskSpace: vi.fn(),
  streamToFile: vi.fn(),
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
      autoStartQueued: true,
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
    constructor() {
      super();
      h.appInstances.push(this);
    }

    getPath(name: string): string {
      if (name === "temp") return h.tempDir;
      return path.join(h.tempDir, "userData");
    }
  }

  return {
    app: new FakeApp(),
    BrowserWindow: class {},
    dialog: { showMessageBox: vi.fn() },
    shell: { openPath: vi.fn(async () => "") },
  };
});

vi.mock("../../ipc", () => ({
  emit: h.emit,
  onEvent: h.onEvent,
}));

vi.mock("./state", () => ({
  readState: () => h.state,
  readQueue: () => [],
  readDebridKey: () => null,
  writeQueue: h.writeQueue,
  writeDebridKey: vi.fn(),
  updateState: vi.fn(),
}));

vi.mock("./history", () => ({
  recordHistory: h.recordHistory,
  listHistory: vi.fn(() => []),
  clearHistory: vi.fn(() => 0),
}));

vi.mock("./httpDownload", () => ({
  ensureDiskSpace: h.ensureDiskSpace,
  normalizeChecksums: vi.fn(() => []),
  removeDownloadFile: vi.fn(),
  streamToFile: h.streamToFile,
  verifyFileChecksum: vi.fn(async () => null),
}));

vi.mock("./debrid", () => ({
  debridProvider: vi.fn(),
  resolveFileUrl: vi.fn(),
}));

vi.mock("./torrentEngine", () => ({
  TorrentEngine: class {
    setSpeedLimits = vi.fn();
    setUtpPreferred = vi.fn();
    snapshot = vi.fn(() => null);
    destroy = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    isRunning = vi.fn(() => false);
  },
  TorrentEngineUnavailableError: class extends Error {},
  parseTorrentFiles: vi.fn(),
}));

let manager: DownloadManager;

function makeOptions(
  overrides: Partial<ImportCompletedFileOptions> = {},
): ImportCompletedFileOptions {
  return {
    captureId: "capture-1",
    tempPath: path.join(h.stagingDir, "session-1", "game.zip"),
    filename: "game.zip",
    destinationDirectory: h.destinationDir,
    sourceUrl: "https://example.com/files/game.zip",
    gameId: "game-1",
    gamePoster: "poster.jpg",
    sourceName: "Example",
    autoExtract: true,
    referer: "https://example.com/downloads",
    ...overrides,
  };
}

async function stageFile(
  relativePath: string,
  contents: string | Buffer,
): Promise<string> {
  const target = path.join(h.stagingDir, relativePath);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, contents);
  return target;
}

function emittedRecords(): DownloadRecord[] {
  return h.emit.mock.calls
    .filter(([event]) => event === "download-progress")
    .flatMap(([, payload]) =>
      (Array.isArray(payload) ? payload : []) as DownloadRecord[],
    );
}

beforeEach(async () => {
  // `os.tmpdir()` can be the 8.3 short name on Windows runners while the
  // manager resolves the long form (it uses `fs.promises.realpath`). Canonicalise
  // with the same call so expectations and code see one shape.
  h.tempDir = await fs.promises.realpath(
    fs.mkdtempSync(path.join(os.tmpdir(), "gi-manager-import-")),
  );
  h.stagingDir = path.join(h.tempDir, "gameindex-resolver");
  h.destinationDir = path.join(h.tempDir, "downloads");
  fs.mkdirSync(h.stagingDir, { recursive: true });
  fs.mkdirSync(h.destinationDir, { recursive: true });

  h.emit.mockReset();
  h.writeQueue.mockReset();
  h.recordHistory.mockReset();
  h.ensureDiskSpace.mockReset().mockResolvedValue(undefined);
  h.streamToFile.mockReset();
  manager = new DownloadManager();
});

afterEach(() => {
  for (const app of h.appInstances) app.emit("before-quit");
  vi.restoreAllMocks();
  fs.rmSync(h.tempDir, { recursive: true, force: true });
});

describe("DownloadManager.importCompletedFile", () => {
  it("rejects temp paths outside the resolver staging directory", async () => {
    const siblingDirectory = path.join(h.tempDir, "gameindex-resolver-other");
    await fs.promises.mkdir(siblingDirectory);
    const outsideFile = path.join(h.tempDir, "outside.zip");
    const siblingFile = path.join(siblingDirectory, "outside.zip");
    await fs.promises.writeFile(outsideFile, "outside");
    await fs.promises.writeFile(siblingFile, "sibling");

    const rejectedPaths = [
      outsideFile,
      siblingFile,
      path.join(h.stagingDir, "..", "outside.zip"),
      h.stagingDir,
    ];
    for (const [index, tempPath] of rejectedPaths.entries()) {
      await expect(
        manager.importCompletedFile(
          makeOptions({ captureId: `rejected-${index}`, tempPath }),
        ),
      ).rejects.toThrow(/staging directory/i);
    }

    expect(manager.list()).toEqual([]);
    expect(fs.readdirSync(h.destinationDir)).toEqual([]);
  });

  it("rejects a staging symlink whose real target is outside the allowed directory", async () => {
    const outsideDirectory = path.join(h.tempDir, "outside-stage");
    await fs.promises.mkdir(outsideDirectory);
    const outsideFile = path.join(outsideDirectory, "outside.zip");
    await fs.promises.writeFile(outsideFile, "outside");
    const stagingLink = path.join(h.stagingDir, "escape");
    fs.symlinkSync(outsideDirectory, stagingLink, "junction");

    await expect(
      manager.importCompletedFile(
        makeOptions({
          captureId: "symlink-escape",
          tempPath: path.join(stagingLink, "outside.zip"),
        }),
      ),
    ).rejects.toThrow(/staging directory/i);

    expect(await fs.promises.readFile(outsideFile, "utf8")).toBe("outside");
    expect(manager.list()).toEqual([]);
    expect(fs.readdirSync(h.destinationDir)).toEqual([]);
  });

  it("sanitizes the filename and creates a completed direct record with metadata", async () => {
    const contents = Buffer.from("a completed browser download");
    const tempPath = await stageFile("session-1/source.bin", contents);

    const record = await manager.importCompletedFile(
      makeOptions({
        tempPath,
        filename: "../../Portal: 2.zip",
      }),
    );

    expect(record).toMatchObject({
      id: "capture-1",
      kind: "direct",
      name: "Portal_ 2.zip",
      sourceUri: "https://example.com/files/game.zip",
      downloaded: contents.length,
      totalSize: contents.length,
      progress: 1,
      downloadSpeed: 0,
      uploadSpeed: 0,
      status: { kind: "completed" },
      gameId: "game-1",
      gamePoster: "poster.jpg",
      sourceName: "Example",
      autoExtract: true,
      extracted: false,
      referer: "https://example.com/downloads",
      completedAt: expect.any(Number),
      files: [
        {
          name: "Portal_ 2.zip",
          size: contents.length,
          downloaded: contents.length,
          progress: 1,
          selected: true,
        },
      ],
    });
    expect(path.dirname(record.savePath)).toBe(h.destinationDir);
    expect(path.basename(record.savePath)).toBe("Portal_ 2.zip");
    expect(await fs.promises.readFile(record.savePath)).toEqual(contents);
    expect(fs.existsSync(tempPath)).toBe(false);
    expect(manager.record(record.id)).toBe(record);
    expect(h.recordHistory).toHaveBeenCalledWith(
      expect.objectContaining({ id: record.id, status: { kind: "completed" } }),
    );
    expect(h.writeQueue).toHaveBeenCalled();

    const rows = emittedRecords().filter((row) => row.id === record.id);
    expect(rows.some((row) => row.status.kind === "downloading")).toBe(true);
    expect(rows[rows.length - 1]?.status).toEqual({ kind: "completed" });
  });

  it("moves into a collision-safe name without overwriting existing files", async () => {
    await fs.promises.writeFile(path.join(h.destinationDir, "game.zip"), "old");
    await fs.promises.writeFile(path.join(h.destinationDir, "game.zip_2"), "older");
    const tempPath = await stageFile("session-1/game.zip", "new");
    const rename = vi.spyOn(fs.promises, "rename");

    const record = await manager.importCompletedFile(makeOptions({ tempPath }));

    expect(path.basename(record.savePath)).toBe("game.zip_3");
    expect(rename).toHaveBeenCalledWith(tempPath, record.savePath);
    expect(await fs.promises.readFile(record.savePath, "utf8")).toBe("new");
    expect(await fs.promises.readFile(path.join(h.destinationDir, "game.zip"), "utf8")).toBe("old");
    expect(await fs.promises.readFile(path.join(h.destinationDir, "game.zip_2"), "utf8")).toBe("older");
    expect(fs.existsSync(tempPath)).toBe(false);
    expect(h.ensureDiskSpace).not.toHaveBeenCalled();
  });

  it("stream-copies with progress when a cross-volume move fails", async () => {
    const contents = Buffer.alloc(256 * 1024, 7);
    const tempPath = await stageFile("session-1/large.bin", contents);
    const rename = vi
      .spyOn(fs.promises, "rename")
      .mockRejectedValueOnce(Object.assign(new Error("cross-device link"), { code: "EXDEV" }));
    const writeStream = vi.spyOn(fs, "createWriteStream");

    const record = await manager.importCompletedFile(
      makeOptions({
        tempPath,
        filename: "large.bin",
        captureId: "copy-capture",
      }),
    );

    expect(rename).toHaveBeenCalledWith(tempPath, record.savePath);
    expect(writeStream).toHaveBeenCalledWith(record.savePath, { flags: "w" });
    expect(h.ensureDiskSpace).toHaveBeenCalledWith(h.destinationDir, contents.length);
    expect(await fs.promises.readFile(record.savePath)).toEqual(contents);
    expect(fs.existsSync(tempPath)).toBe(false);
    expect(record.status).toEqual({ kind: "completed" });
    expect(record.downloaded).toBe(contents.length);
    expect(
      emittedRecords().some(
        (row) =>
          row.id === record.id &&
          row.status.kind === "downloading" &&
          row.downloaded === contents.length &&
          row.progress === 1,
      ),
    ).toBe(true);
  });

  it("keeps the staging file and removes the partial destination when copy cannot start", async () => {
    const contents = Buffer.from("keep me");
    const tempPath = await stageFile("session-1/keep.zip", contents);
    vi.spyOn(fs.promises, "rename").mockRejectedValueOnce(
      Object.assign(new Error("cross-device link"), { code: "EXDEV" }),
    );
    h.ensureDiskSpace.mockRejectedValueOnce(new Error("disk full"));

    await expect(
      manager.importCompletedFile(
        makeOptions({ tempPath, captureId: "failed-copy" }),
      ),
    ).rejects.toThrow("disk full");

    expect(await fs.promises.readFile(tempPath)).toEqual(contents);
    expect(fs.readdirSync(h.destinationDir)).toEqual([]);
    expect(manager.list()).toEqual([]);
    const progressEvents = h.emit.mock.calls.filter(
      ([event]) => event === "download-progress",
    );
    const finalPayload = progressEvents[progressEvents.length - 1]?.[1];
    expect(finalPayload).toEqual([]);
  });
});
