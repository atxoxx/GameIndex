import fs from "node:fs";
import type { EventEmitter as NodeEventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  windows: [] as unknown[],
  createTorrent: vi.fn(),
  createDirect: vi.fn(),
  emit: vi.fn(),
  tempDir: "",
  downloadsDir: "C:\\Downloads",
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeSession extends EventEmitter {
    fetch = vi.fn();
  }

  class FakeWebContents extends EventEmitter {
    session = new FakeSession();
    setUserAgent = vi.fn();
    setWindowOpenHandler = vi.fn();
    loadURL = vi.fn(async () => undefined);
  }

  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents();
    isDestroyed = vi.fn(() => false);
    focus = vi.fn();
    show = vi.fn();
    loadURL = vi.fn(async () => undefined);
    destroy = vi.fn(() => this.emit("closed"));

    constructor() {
      super();
      h.windows.push(this);
    }
  }

  return {
    app: {
      getPath: (name: string) =>
        name === "temp" ? h.tempDir : h.downloadsDir,
    },
    BrowserWindow: FakeBrowserWindow,
  };
});

vi.mock("../../ipc", () => ({
  emit: h.emit,
  setWindowLabel: vi.fn(),
}));

vi.mock("../downloads/manager", () => ({
  getDownloadManager: () => ({
    createTorrent: h.createTorrent,
    createDirect: h.createDirect,
  }),
}));

import { openDownloadResolver } from "./resolver";

type FakeWindow = NodeEventEmitter & {
  webContents: NodeEventEmitter & {
    session: NodeEventEmitter & { fetch: ReturnType<typeof vi.fn> };
    setUserAgent: ReturnType<typeof vi.fn>;
    setWindowOpenHandler: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
  };
  isDestroyed: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  show: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  destroy: () => void;
};

function latestWindow(): FakeWindow {
  return h.windows[h.windows.length - 1] as FakeWindow;
}

const torrentBytes = Buffer.from(
  "d4:infod4:name4:test12:piece lengthi1e6:pieces0:ee",
);

async function waitForCall(mock: ReturnType<typeof vi.fn>): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (mock.mock.calls.length === 0) {
    if (Date.now() >= deadline) throw new Error("resolver did not queue a download");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("download resolver handoff", () => {
  beforeEach(() => {
    h.windows.length = 0;
    h.createTorrent.mockReset().mockResolvedValue({ id: "torrent" });
    h.createDirect.mockReset().mockResolvedValue({ id: "direct" });
    h.emit.mockReset();
    h.tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-resolver-"));
  });

  afterEach(() => {
    h.windows.forEach((window) => (window as FakeWindow).destroy());
    fs.rmSync(h.tempDir, { recursive: true, force: true });
  });

  it("captures a gated .torrent through the resolver session and queues a torrent", async () => {
    await openDownloadResolver({
      url: "https://freetp.org/getfile-874",
      gameName: "Portal 2",
      gameId: "game-1",
      savePath: h.downloadsDir,
      autoExtract: true,
      sourceName: "FreeTP",
    });
    const window = latestWindow();
    const pageUrl = "https://freetp.org/po-seti/portal-2.html";
    window.webContents.emit("did-navigate", {}, pageUrl);
    window.webContents.session.fetch.mockResolvedValue(
      new Response(torrentBytes, { status: 200 }),
    );
    const preventDefault = vi.fn();
    window.webContents.session.emit(
      "will-download",
      { preventDefault },
      {
        getURL: () => "https://freetp.org/index.php?do=download&id=874&area=",
        getFilename: () => "Portal_2.torrent",
      },
    );

    await waitForCall(h.createTorrent);

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(window.webContents.session.fetch).toHaveBeenCalledWith(
      "https://freetp.org/index.php?do=download&id=874&area=",
      expect.objectContaining({ headers: { referer: pageUrl } }),
    );
    const source = h.createTorrent.mock.calls[0][0].magnetUri as string;
    expect(source).toMatch(/gameindex-resolver.*\.torrent$/);
    expect(await fs.promises.readFile(source)).toEqual(torrentBytes);
    expect(h.createTorrent).toHaveBeenCalledWith(
      expect.objectContaining({
        savePath: h.downloadsDir,
        gameId: "game-1",
        sourceName: "FreeTP",
      }),
    );
    expect(h.createDirect).not.toHaveBeenCalled();
  });

  it("keeps captured direct filenames instead of using the folder name", async () => {
    await openDownloadResolver({
      url: "https://example.com/download",
      gameName: "Game",
      gameId: null,
      savePath: h.downloadsDir,
      autoExtract: false,
      sourceName: "Source",
    });
    const window = latestWindow();
    window.webContents.emit(
      "will-navigate",
      { preventDefault: vi.fn() },
      "https://example.com/files/Game.zip",
    );

    await waitForCall(h.createDirect);

    expect(h.createDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        savePath: path.join(h.downloadsDir, "Game.zip"),
      }),
    );
    expect(h.createTorrent).not.toHaveBeenCalled();
  });

  it("queues magnets directly as torrents", async () => {
    await openDownloadResolver({
      url: "https://example.com/download",
      gameName: "Game",
      gameId: null,
      savePath: h.downloadsDir,
      autoExtract: false,
      sourceName: "Source",
    });
    const window = latestWindow();
    const magnet = "magnet:?xt=urn:btih:" + "a".repeat(40);
    window.webContents.emit("will-navigate", { preventDefault: vi.fn() }, magnet);

    await waitForCall(h.createTorrent);

    expect(h.createTorrent).toHaveBeenCalledWith(
      expect.objectContaining({ magnetUri: magnet }),
    );
    expect(h.createDirect).not.toHaveBeenCalled();
  });
});
