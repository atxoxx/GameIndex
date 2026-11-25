import type { BrowserWindow } from "electron";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  windows: [] as unknown[],
  createTorrent: vi.fn(),
  importCompletedFile: vi.fn(),
  emit: vi.fn(),
  emitTo: vi.fn(),
  showOpenDialog: vi.fn(),
  browserSession: null as unknown,
  fromPartition: vi.fn(),
  nextLoadError: null as Error | null,
  tempRoot: "",
  downloadsDir: "",
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeWebContents extends EventEmitter {
    session = h.browserSession!;
    title = "Test page";
    loading = false;
    windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null;
    setUserAgent = vi.fn();
    setWindowOpenHandler = vi.fn((handler) => {
      this.windowOpenHandler = handler;
    });
    canGoBack = vi.fn(() => false);
    canGoForward = vi.fn(() => false);
    isLoading = vi.fn(() => this.loading);
    getTitle = vi.fn(() => this.title);
    downloadURL = vi.fn();
    loadURL = vi.fn(async (url: string) => {
      this.loading = true;
      this.emit("did-start-loading");
      this.title = url;
      this.emit("did-navigate", {}, url);
      this.loading = false;
      this.emit("did-stop-loading");
    });
  }

  class FakeBrowserWindow extends EventEmitter {
    static nextId = 1;
    id = FakeBrowserWindow.nextId++;
    webContents = new FakeWebContents();
    destroyed = false;
    isDestroyed = vi.fn(() => this.destroyed);
    focus = vi.fn();
    show = vi.fn();
    loadURL = vi.fn(async (url: string) => {
      if (h.nextLoadError) throw h.nextLoadError;
      await this.webContents.loadURL(url);
    });
    destroy = vi.fn(() => {
      this.destroyed = true;
      this.emit("closed");
    });
    close = vi.fn(() => this.destroy());

    constructor() {
      super();
      h.windows.push(this);
    }
  }

  return {
    app: {
      getPath: (name: string) =>
        name === "temp" ? h.tempRoot : h.downloadsDir,
    },
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: h.fromPartition },
    dialog: { showOpenDialog: h.showOpenDialog },
    Menu: {
      buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })),
    },
  };
});

vi.mock("../../ipc", () => ({
  emit: h.emit,
  emitTo: h.emitTo,
  setWindowLabel: vi.fn(),
}));

vi.mock("../downloads/manager", () => ({
  getDownloadManager: () => ({
    createTorrent: h.createTorrent,
    importCompletedFile: h.importCompletedFile,
  }),
}));

import {
  confirmResolverCapture,
  dismissResolverCapture,
  getResolverState,
  openDownloadResolver,
  registerResolverLink,
  setResolverSavePath,
} from "./resolver";

type FakeWindow = BrowserWindow & EventEmitter & {
  id: number;
  webContents: EventEmitter & {
    session: EventEmitter;
    title: string;
    loading: boolean;
    windowOpenHandler: ((details: { url: string }) => { action: string }) | null;
    downloadURL: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
  };
  isDestroyed: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  show: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  destroy: () => void;
  close: () => void;
};

class FakeDownloadItem extends EventEmitter {
  savePath = "";
  constructor(
    private readonly url: string,
    private readonly filename: string,
    private readonly mimeType = "application/zip",
    private totalBytes = 100,
    private receivedBytes = 0,
  ) {
    super();
  }
  getURL() { return this.url; }
  getFilename() { return this.filename; }
  getMimeType() { return this.mimeType; }
  getTotalBytes() { return this.totalBytes; }
  getReceivedBytes() { return this.receivedBytes; }
  getSavePath() { return this.savePath; }
  setSavePath(value: string) { this.savePath = value; }
  canResume() { return true; }
}

function latestWindow(): FakeWindow {
  return h.windows[h.windows.length - 1] as FakeWindow;
}

type FakeBrowserSession = EventEmitter & {
  setUserAgent: ReturnType<typeof vi.fn>;
  setPermissionRequestHandler: ReturnType<typeof vi.fn>;
  setPermissionCheckHandler: ReturnType<typeof vi.fn>;
};

function browserSession(): FakeBrowserSession {
  return h.browserSession as FakeBrowserSession;
}

async function waitForCall(mock: ReturnType<typeof vi.fn>): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (mock.mock.calls.length === 0) {
    if (Date.now() >= deadline) throw new Error("resolver did not complete the action");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("resolver state did not settle");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function open(url = "https://example.com/download") {
  return openDownloadResolver({
    url,
    gameName: "Test Game",
    gameId: "game-1",
    savePath: h.downloadsDir,
    autoExtract: false,
    sourceName: "GameIndex Browser",
  });
}

describe("GameIndex Browser capture", () => {
  beforeEach(() => {
    h.windows.length = 0;
    h.browserSession = Object.assign(new EventEmitter(), {
      setUserAgent: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
    });
    h.fromPartition.mockReset().mockReturnValue(h.browserSession);
    h.nextLoadError = null;
    h.createTorrent.mockReset().mockResolvedValue({
      id: "torrent-list",
      totalSize: 1000,
      files: [{ name: "game.bin", size: 1000 }],
    });
    h.importCompletedFile.mockReset().mockResolvedValue({ id: "imported-file" });
    h.emit.mockReset();
    h.emitTo.mockReset();
    h.showOpenDialog.mockReset();
    h.tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gi-resolver-"));
    h.downloadsDir = path.join(h.tempRoot, "downloads");
    fs.mkdirSync(h.downloadsDir);
  });

  afterEach(() => {
    h.windows.forEach((window) => (window as FakeWindow).close());
    fs.rmSync(h.tempRoot, { recursive: true, force: true });
  });

  it("uses the current Chromium user agent for Cloudflare Client Hints", async () => {
    await open();

    expect(h.fromPartition).toHaveBeenCalledWith("persist:download-resolver", {
      cache: true,
    });
    const major = (process.versions.chrome ?? "140").split(".")[0];
    expect(browserSession().setUserAgent).toHaveBeenCalledWith(
      expect.stringContaining(`Chrome/${major}.0.0.0`),
      "en-US,en",
    );
    expect(browserSession().setUserAgent.mock.calls[0][0]).not.toContain(
      "GameIndex/",
    );
  });

  it("allows only Turnstile storage permissions", async () => {
    await open();
    const requestHandler = browserSession().setPermissionRequestHandler.mock.calls[0][0];
    const checkHandler = browserSession().setPermissionCheckHandler.mock.calls[0][0];
    const callback = vi.fn();

    requestHandler(null, "storage-access", callback);
    requestHandler(null, "top-level-storage-access", callback);
    requestHandler(null, "clipboard-sanitized-write", callback);
    requestHandler(null, "camera", callback);
    expect(callback.mock.calls).toEqual([[true], [true], [true], [false]]);
    expect(checkHandler(null, "storage-access")).toBe(true);
    expect(checkHandler(null, "geolocation")).toBe(false);
  });

  it("shows the browser before beginning navigation", async () => {
    await open();
    const window = latestWindow();

    expect(window.show.mock.invocationCallOrder[0]).toBeLessThan(
      window.loadURL.mock.invocationCallOrder[0],
    );
  });

  it("keeps the browser alive when a challenge redirect aborts the initial load", async () => {
    h.nextLoadError = new Error("ERR_ABORTED (-3)");
    await open();
    await Promise.resolve();
    await Promise.resolve();

    expect(latestWindow().isDestroyed()).toBe(false);
    expect(h.emitTo).not.toHaveBeenCalledWith(
      expect.anything(),
      "resolver-error",
      expect.anything(),
    );
  });

  it("reports genuine load failures without destroying the browser", async () => {
    h.nextLoadError = new Error("ERR_NAME_NOT_RESOLVED");
    await open();
    await vi.waitFor(() =>
      expect(h.emitTo).toHaveBeenCalledWith(
        latestWindow(),
        "resolver-error",
        expect.stringContaining("ERR_NAME_NOT_RESOLVED"),
      ),
    );

    expect(latestWindow().isDestroyed()).toBe(false);
  });

  it("stages a native download and imports it only after confirmation", async () => {
    await open();
    const window = latestWindow();
    const item = new FakeDownloadItem(
      "https://example.com/files/Game.zip",
      "Game.zip",
    );
    window.webContents.session.emit("will-download", {}, item);

    expect(item.savePath).toContain(path.join("gameindex-resolver"));
    expect(getResolverState(window)?.captures[0]).toMatchObject({
      filename: "Game.zip",
      kind: "file",
      state: "staging",
    });
    expect(h.importCompletedFile).not.toHaveBeenCalled();

    fs.writeFileSync(item.savePath, "game-data");
    item.emit("done", {}, "completed");
    const completed = getResolverState(window)!.captures[0];
    expect(completed.state).toBe("completed");

    await confirmResolverCapture(window, completed.id);

    expect(h.importCompletedFile).toHaveBeenCalledWith(
      expect.objectContaining({
        captureId: completed.id,
        filename: "Game.zip",
        destinationDirectory: h.downloadsDir,
        sourceUrl: "https://example.com/files/Game.zip",
      }),
    );
    expect(getResolverState(window)?.captures[0].state).toBe("imported");
  });

  it("starts an available file only when confirmed, then auto-imports on completion", async () => {
    await open();
    const window = latestWindow();
    const capture = registerResolverLink(
      window,
      "https://example.com/files/Game.7z",
      "Game.7z",
    )!;
    expect(capture.state).toBe("available");

    await confirmResolverCapture(window, capture.id);
    expect(window.webContents.downloadURL).toHaveBeenCalledWith(
      "https://example.com/files/Game.7z",
    );

    const item = new FakeDownloadItem(
      "https://example.com/files/Game.7z",
      "Game.7z",
      "application/x-7z-compressed",
    );
    window.webContents.session.emit("will-download", {}, item);
    fs.writeFileSync(item.savePath, "archive-data");
    item.emit("done", {}, "completed");

    await waitForCall(h.importCompletedFile);
    await waitUntil(() => getResolverState(window)?.captures[0].state === "imported");
    expect(getResolverState(window)?.captures[0].state).toBe("imported");
  });

  it("downloads an available torrent URL through the browser before handing it off", async () => {
    await open();
    const window = latestWindow();
    const capture = registerResolverLink(
      window,
      "https://example.com/Game.torrent",
      "Game.torrent",
    )!;

    await confirmResolverCapture(window, capture.id);
    expect(window.webContents.downloadURL).toHaveBeenCalledWith(
      "https://example.com/Game.torrent",
    );

    const item = new FakeDownloadItem(
      "https://example.com/Game.torrent",
      "Game.torrent",
      "application/x-bittorrent",
    );
    window.webContents.session.emit("will-download", {}, item);
    fs.writeFileSync(item.savePath, "torrent-data");
    item.emit("done", {}, "completed");

    await waitForCall(h.createTorrent);
    expect(h.createTorrent).toHaveBeenCalledWith(
      expect.objectContaining({ magnetUri: item.savePath, listOnly: true }),
    );
  });

  it("turns popup magnets into torrent file-selection handoffs", async () => {
    await open();
    const window = latestWindow();
    const magnet = "magnet:?xt=urn:btih:" + "a".repeat(40);
    const result = window.webContents.windowOpenHandler!({ url: magnet });

    expect(result.action).toBe("deny");
    await waitForCall(h.createTorrent);
    expect(h.createTorrent).toHaveBeenCalledWith(
      expect.objectContaining({ magnetUri: magnet, listOnly: true }),
    );
    expect(h.emit).toHaveBeenCalledWith(
      "resolver-torrent-selection-requested",
      expect.objectContaining({
        sourceUri: magnet,
        files: [{ name: "game.bin", size: 1000 }],
      }),
    );
  });

  it("changes the session folder and dismisses captures", async () => {
    await open();
    const window = latestWindow();
    const nextFolder = path.join(h.tempRoot, "another-folder");
    fs.mkdirSync(nextFolder);

    await setResolverSavePath(window, nextFolder);
    expect(getResolverState(window)?.savePath).toBe(nextFolder);

    const capture = registerResolverLink(
      window,
      "https://example.com/files/tool.exe",
      "tool.exe",
    )!;
    dismissResolverCapture(window, capture.id);
    expect(getResolverState(window)?.captures).toEqual([]);
  });

  it("cleans staging files when the browser closes", async () => {
    await open();
    const window = latestWindow();
    const item = new FakeDownloadItem(
      "https://example.com/files/Game.zip",
      "Game.zip",
    );
    window.webContents.session.emit("will-download", {}, item);
    fs.writeFileSync(item.savePath, "partial");

    window.close();

    await waitUntil(() => getResolverState(window) === null && !fs.existsSync(item.savePath));
    expect(fs.existsSync(item.savePath)).toBe(false);
    expect(getResolverState(window)).toBeNull();
  });
});
