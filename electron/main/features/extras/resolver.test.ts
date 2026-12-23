import type { BrowserWindow, WebContents } from "electron";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WEBVIEW_CONSENT_SCRIPT,
  WEBVIEW_CONTENT_FILTER_SCRIPT,
} from "../../surfaces/webviewScripts";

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
  onCreate: null as null | ((window: unknown) => void),
  ownerWindow: null as unknown,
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
    isDestroyed = vi.fn(() => false);
    downloadURL = vi.fn();
    executeJavaScript = vi.fn(async () => undefined);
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
    isMinimized = vi.fn(() => false);
    restore = vi.fn();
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
      h.onCreate?.(this);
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
  confirmResolverSessionCapture,
  dismissResolverCapture,
  dismissResolverSessionCapture,
  focusResolverSession,
  getResolverState,
  isResolverWindowContents,
  isResolverWindowCreationInProgress,
  openDownloadResolver,
  registerResolverLink,
  requestResolverCapture,
  retryResolverSessionCapture,
  setResolverSavePath,
  setResolverSessionAutoExtract,
  setResolverSessionSavePath,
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
    executeJavaScript: ReturnType<typeof vi.fn>;
  };
  isDestroyed: ReturnType<typeof vi.fn>;
  isMinimized: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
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
  getCurrentBytesPerSecond() { return 0; }
  getSavePath() { return this.savePath; }
  setSavePath(value: string) { this.savePath = value; }
  pause = vi.fn();
  resume = vi.fn();
  cancel = vi.fn();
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

type FakeOwnerWindow = {
  id: number;
  isDestroyed: ReturnType<typeof vi.fn>;
  isVisible: ReturnType<typeof vi.fn>;
  isMinimized: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  show: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
};

function ownerWindow(): FakeOwnerWindow {
  return h.ownerWindow as FakeOwnerWindow;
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

async function open(
  url = "https://example.com/download",
  contentFilter?: boolean,
  overrides: { gameName?: string; gameId?: string; ownerWindow?: unknown } = {},
) {
  return openDownloadResolver({
    url,
    gameName: overrides.gameName ?? "Test Game",
    gameId: overrides.gameId ?? "game-1",
    savePath: h.downloadsDir,
    autoExtract: false,
    sourceName: "GameIndex Browser",
    contentFilter,
  }, (overrides.ownerWindow ?? h.ownerWindow) as BrowserWindow);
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
    h.onCreate = null;
    h.ownerWindow = {
      id: 1,
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
    };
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

    expect(h.fromPartition).toHaveBeenCalledWith(
      expect.stringMatching(/^persist:download-resolver-/),
      { cache: true },
    );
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

  it("runs the cosmetic ad and consent filter on every page load", async () => {
    await open();
    const contents = latestWindow().webContents;

    contents.emit("dom-ready");
    contents.emit("did-finish-load");

    const scripts = contents.executeJavaScript.mock.calls.map((call) => call[0]);
    expect(scripts.filter((script) => script === WEBVIEW_CONSENT_SCRIPT)).toHaveLength(2);
    expect(
      scripts.filter((script) => script === WEBVIEW_CONTENT_FILTER_SCRIPT),
    ).toHaveLength(2);
  });

  it("leaves the browser unfiltered when the setting is off", async () => {
    await open("https://example.com/download", false);
    const contents = latestWindow().webContents;

    contents.emit("dom-ready");
    contents.emit("did-finish-load");

    expect(contents.executeJavaScript).not.toHaveBeenCalled();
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

  it("identifies resolver WebContents before the window label is assigned", async () => {
    let creating = false;
    h.onCreate = () => {
      creating = isResolverWindowCreationInProgress();
    };

    await open();

    expect(creating).toBe(true);
    expect(
      isResolverWindowContents(latestWindow().webContents as unknown as WebContents),
    ).toBe(true);
  });

  it("keeps HTTP download navigations inside GameIndex Browser", async () => {
    await open();
    const event = { preventDefault: vi.fn() };

    latestWindow().webContents.emit(
      "will-navigate",
      event,
      "https://example.com/download?id=123",
    );

    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("allows blob and data downloads to reach native capture", async () => {
    await open();
    const event = { preventDefault: vi.fn() };

    latestWindow().webContents.emit(
      "will-navigate",
      event,
      "blob:https://example.com/6c4f1b57-7ce5-4f58-a94d-9e78bb4de33f",
    );
    latestWindow().webContents.emit(
      "will-navigate",
      event,
      "data:application/zip;base64,UEsDBAo=",
    );

    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("asks for confirmation before handing off a same-window magnet", async () => {
    const opened = await open();
    const window = latestWindow();
    const magnet = "magnet:?xt=urn:btih:" + "b".repeat(40);
    const event = { preventDefault: vi.fn() };

    window.webContents.emit("will-navigate", event, magnet);

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(h.createTorrent).not.toHaveBeenCalled();
    expect(h.emitTo).toHaveBeenCalledWith(
      h.ownerWindow,
      "resolver-capture-confirmation-requested",
      expect.objectContaining({
        sessionId: opened.sessionId,
        capture: expect.objectContaining({ kind: "magnet", state: "available" }),
      }),
    );
    const capture = getResolverState(window)!.captures[0];
    await confirmResolverSessionCapture(opened.sessionId, capture.id);
    expect(h.createTorrent).toHaveBeenCalledWith(
      expect.objectContaining({ magnetUri: magnet, listOnly: true }),
    );
  });

  it("blocks unsupported navigation schemes", async () => {
    await open();
    const event = { preventDefault: vi.fn() };

    latestWindow().webContents.emit("will-navigate", event, "file:///C:/Windows/system.ini");

    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("allows HTTP redirects but blocks redirects to unsupported schemes", async () => {
    await open();
    const httpRedirect = { url: "https://cdn.example.com/Game.zip", preventDefault: vi.fn() };
    const fileRedirect = { url: "file:///C:/Windows/system.ini", preventDefault: vi.fn() };

    latestWindow().webContents.emit("will-redirect", httpRedirect);
    expect(httpRedirect.preventDefault).not.toHaveBeenCalled();

    latestWindow().webContents.emit("will-redirect", fileRedirect);
    expect(fileRedirect.preventDefault).toHaveBeenCalledOnce();
  });

  it("loads ordinary HTTP popup targets in the existing browser window", async () => {
    await open();
    const window = latestWindow();

    expect(
      window.webContents.windowOpenHandler!({ url: "https://example.com/next-page" }),
    ).toEqual({ action: "deny" });
    expect(window.webContents.loadURL).toHaveBeenCalledWith(
      "https://example.com/next-page",
    );
  });

  it("asks for confirmation instead of loading recognized download popups", async () => {
    const opened = await open();
    const window = latestWindow();

    expect(
      window.webContents.windowOpenHandler!({ url: "https://example.com/Game.zip" }),
    ).toEqual({ action: "deny" });
    expect(window.webContents.loadURL).not.toHaveBeenCalledWith(
      "https://example.com/Game.zip",
    );
    expect(h.emitTo).toHaveBeenCalledWith(
      h.ownerWindow,
      "resolver-capture-confirmation-requested",
      expect.objectContaining({ sessionId: opened.sessionId }),
    );
  });

  it("registers extensionless download links when a filename is supplied", async () => {
    await open();

    const capture = registerResolverLink(
      latestWindow(),
      "https://example.com/download?id=123",
      "Game.zip",
    );

    expect(capture).toMatchObject({
      filename: "Game.zip",
      kind: "file",
      state: "available",
    });

    const forced = requestResolverCapture(
      latestWindow(),
      "https://example.com/get?id=456",
      "Download Game",
      true,
    );
    expect(forced).toMatchObject({ kind: "file", state: "available" });
  });

  it("pauses an unconfirmed native download and resumes it after session confirmation", async () => {
    const opened = await open();
    const window = latestWindow();
    const item = new FakeDownloadItem(
      "https://example.com/files/Game.zip",
      "Game.zip",
    );

    window.webContents.session.emit("will-download", {}, item);
    const capture = getResolverState(window)!.captures[0];
    expect(capture.state).toBe("staging");
    expect(item.pause).toHaveBeenCalledOnce();

    await confirmResolverSessionCapture(opened.sessionId, capture.id);
    expect(item.resume).toHaveBeenCalledOnce();

    fs.writeFileSync(item.savePath, "game-data");
    item.emit("done", {}, "completed");
    await waitForCall(h.importCompletedFile);
  });

  it("requests confirmation in the owning window and supports session actions", async () => {
    const opened = await open();
    const window = latestWindow();
    const capture = requestResolverCapture(
      window,
      "https://example.com/files/Game.zip",
      "Game.zip",
    )!;

    expect(ownerWindow().show).not.toHaveBeenCalled();
    expect(ownerWindow().focus).toHaveBeenCalled();
    expect(h.emitTo).toHaveBeenCalledWith(
      h.ownerWindow,
      "resolver-capture-confirmation-requested",
      expect.objectContaining({ sessionId: opened.sessionId, paused: false, started: false }),
    );

    focusResolverSession(opened.sessionId);
    expect(window.show).toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();

    dismissResolverSessionCapture(opened.sessionId, capture.id);
    expect(getResolverState(window)?.captures).toEqual([]);
  });

  it("retries a failed session capture with a fresh confirmed download", async () => {
    const opened = await open();
    const window = latestWindow();
    const item = new FakeDownloadItem(
      "https://example.com/files/Game.zip",
      "Game.zip",
    );
    window.webContents.session.emit("will-download", {}, item);
    const failed = getResolverState(window)!.captures[0];
    item.emit("done", {}, "cancelled");
    expect(getResolverState(window)?.captures[0].state).toBe("failed");

    const fresh = retryResolverSessionCapture(opened.sessionId, failed.id);
    expect(fresh).toMatchObject({ state: "staging", filename: "Game.zip" });
    expect(window.webContents.downloadURL).toHaveBeenCalledWith(
      "https://example.com/files/Game.zip",
      { headers: { Referer: "https://example.com/download" } },
    );
  });

  it("confirms a clicked multipart member through its group leader", async () => {
    const opened = await open();
    const window = latestWindow();
    registerResolverLink(window, "https://example.com/Game.part01.rar", "Game.part01.rar");
    registerResolverLink(window, "https://example.com/Game.part02.rar", "Game.part02.rar");

    const capture = requestResolverCapture(
      window,
      "https://example.com/Game.part02.rar",
      "Game.part02.rar",
    );

    expect(capture).toMatchObject({ kind: "multipart", partCount: 2 });
    expect(h.emitTo).toHaveBeenCalledWith(
      h.ownerWindow,
      "resolver-capture-confirmation-requested",
      expect.objectContaining({
        sessionId: opened.sessionId,
        capture: expect.objectContaining({ id: capture!.id, partCount: 2 }),
      }),
    );
  });

  it("stages a native download and imports it only after confirmation", async () => {
    await open();
    const window = latestWindow();
    const item = new FakeDownloadItem(
      "https://example.com/files/Game.zip",
      "Game.zip",
    );
    window.webContents.session.emit("will-download", {}, item);

    expect(item.pause).toHaveBeenCalledOnce();
    expect(h.emitTo).toHaveBeenCalledWith(
      h.ownerWindow,
      "resolver-capture-confirmation-requested",
      expect.objectContaining({ paused: true, started: true }),
    );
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
    await open("https://example.com/download?token=secret");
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
      { headers: { Referer: "https://example.com/download?token=secret" } },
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
      { headers: { Referer: "https://example.com/download" } },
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

  it("asks before turning popup magnets into torrent file-selection handoffs", async () => {
    const opened = await open();
    const window = latestWindow();
    const magnet = "magnet:?xt=urn:btih:" + "a".repeat(40);
    const result = window.webContents.windowOpenHandler!({ url: magnet });

    expect(result.action).toBe("deny");
    expect(h.createTorrent).not.toHaveBeenCalled();
    const capture = getResolverState(window)!.captures[0];
    await confirmResolverSessionCapture(opened.sessionId, capture.id);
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

  it("reuses and navigates only the matching game session", async () => {
    const first = await open();
    const firstWindow = latestWindow();

    const reused = await open("https://example.com/another-source");

    expect(reused).toMatchObject({
      sessionId: first.sessionId,
      reused: true,
      navigated: true,
    });
    expect(h.windows).toHaveLength(1);
    expect(firstWindow.webContents.loadURL).toHaveBeenCalledWith(
      "https://example.com/another-source",
    );
  });

  it("serializes concurrent opens for the same game and owner", async () => {
    const [first, second] = await Promise.all([
      open(),
      open("https://example.com/another-source"),
    ]);

    expect(second.sessionId).toBe(first.sessionId);
    expect(h.windows).toHaveLength(1);
    expect(h.fromPartition).toHaveBeenCalledTimes(1);
  });

  it("creates a separate resolver session for another game", async () => {
    const first = await open();
    const second = await open("https://example.com/download", undefined, {
      gameName: "Another Game",
      gameId: "game-2",
    });

    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.reused).not.toBe(true);
    expect(h.windows).toHaveLength(2);
    expect(h.fromPartition).toHaveBeenCalledTimes(2);
  });

  it("retries only failed multipart members and preserves imported parts", async () => {
    const opened = await open();
    const window = latestWindow();
    registerResolverLink(window, "https://example.com/Game.part01.rar", "Game.part01.rar");
    registerResolverLink(window, "https://example.com/Game.part02.rar", "Game.part02.rar");
    const group = getResolverState(window)!.captures[0];
    expect(group.kind).toBe("multipart");

    await confirmResolverSessionCapture(opened.sessionId, group.id);
    const first = new FakeDownloadItem(
      "https://example.com/Game.part01.rar",
      "Game.part01.rar",
    );
    const second = new FakeDownloadItem(
      "https://example.com/Game.part02.rar",
      "Game.part02.rar",
    );
    window.webContents.session.emit("will-download", {}, first);
    window.webContents.session.emit("will-download", {}, second);
    fs.writeFileSync(first.savePath, "first-part");
    first.emit("done", {}, "completed");
    second.emit("done", {}, "cancelled");
    await waitUntil(() => getResolverState(window)?.captures[0].state === "failed");

    expect(getResolverState(window)!.captures[0]).toMatchObject({
      kind: "multipart",
      state: "failed",
      retryable: true,
      partCount: 2,
    });
    const retried = retryResolverSessionCapture(opened.sessionId, group.id);
    expect(retried).not.toBeNull();
    expect(window.webContents.downloadURL).toHaveBeenLastCalledWith(
      "https://example.com/Game.part02.rar",
      { headers: { Referer: "https://example.com/download" } },
    );
    expect(h.importCompletedFile).toHaveBeenCalledTimes(1);
  });

  it("does not dismiss a capture while its import is in progress", async () => {
    await open();
    const window = latestWindow();
    const item = new FakeDownloadItem(
      "https://example.com/files/Game.zip",
      "Game.zip",
    );
    window.webContents.session.emit("will-download", {}, item);
    const capture = getResolverState(window)!.captures[0];
    fs.writeFileSync(item.savePath, "game-data");
    item.emit("done", {}, "completed");

    let finishImport!: (value: { id: string }) => void;
    h.importCompletedFile.mockReturnValueOnce(new Promise((resolve) => {
      finishImport = resolve;
    }));
    const importing = confirmResolverCapture(window, capture.id);
    await waitUntil(() => getResolverState(window)?.captures[0].state === "importing");
    dismissResolverCapture(window, capture.id);
    expect(getResolverState(window)!.captures).toHaveLength(1);

    finishImport({ id: "imported-file" });
    await importing;
    expect(getResolverState(window)!.captures[0].state).toBe("imported");
  });

  it("returns null when a failed capture cannot be replayed", async () => {
    const opened = await open();
    const window = latestWindow();
    const item = new FakeDownloadItem(
      "blob:https://example.com/one-time-download",
      "Game.zip",
    );
    window.webContents.session.emit("will-download", {}, item);
    const failed = getResolverState(window)!.captures[0];
    item.emit("done", {}, "cancelled");

    expect(getResolverState(window)!.captures[0].retryable).toBe(false);
    expect(retryResolverSessionCapture(opened.sessionId, failed.id)).toBeNull();
  });

  it("updates session destination and extraction options for pending captures", async () => {
    const opened = await open();
    const window = latestWindow();
    const nextFolder = path.join(h.tempRoot, "queue-destination");
    fs.mkdirSync(nextFolder);

    await setResolverSessionSavePath(opened.sessionId, nextFolder);
    setResolverSessionAutoExtract(opened.sessionId, true);

    expect(getResolverState(window)).toMatchObject({
      savePath: nextFolder,
      autoExtract: true,
    });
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

  it("removes the persistent-session listener and ignores stale sessions on reopen", async () => {
    await open();
    const first = latestWindow();
    const staleListener = browserSession().listeners("will-download")[0] as (
      event: unknown,
      item: FakeDownloadItem,
    ) => void;
    const staleItem = new FakeDownloadItem(
      "https://example.com/files/Stale.zip",
      "Stale.zip",
    );

    first.close();

    expect(browserSession().listenerCount("will-download")).toBe(0);
    staleListener({}, staleItem);
    expect(staleItem.pause).not.toHaveBeenCalled();
    expect(getResolverState(first)).toBeNull();

    await open();
    const second = latestWindow();
    expect(second).not.toBe(first);
    expect(browserSession().listenerCount("will-download")).toBe(1);

    staleListener({}, staleItem);
    expect(staleItem.pause).not.toHaveBeenCalled();

    const currentItem = new FakeDownloadItem(
      "https://example.com/files/Current.zip",
      "Current.zip",
    );
    second.webContents.session.emit("will-download", {}, currentItem);
    expect(currentItem.pause).toHaveBeenCalledOnce();
    expect(getResolverState(second)?.captures).toHaveLength(1);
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

    expect(item.cancel).toHaveBeenCalledOnce();
    await waitUntil(() => getResolverState(window) === null && !fs.existsSync(item.savePath));
    expect(fs.existsSync(item.savePath)).toBe(false);
    expect(getResolverState(window)).toBeNull();
  });
});
