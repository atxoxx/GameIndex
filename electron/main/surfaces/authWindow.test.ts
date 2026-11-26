import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  windows: [] as Array<EventEmitter & { close: () => void; isDestroyed: () => boolean }>,
  getUrl: vi.fn(() => "https://example.com/login"),
  executeJavaScript: vi.fn(async () => ""),
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeWebContents extends EventEmitter {
    session = {
      setUserAgent: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      clearStorageData: vi.fn(async () => undefined),
      clearCache: vi.fn(async () => undefined),
      cookies: { get: vi.fn(async () => []), flushStore: vi.fn(async () => undefined) },
    };
    setUserAgent = vi.fn();
    setWindowOpenHandler = vi.fn();
    getURL = h.getUrl;
    executeJavaScript = h.executeJavaScript;
    loadURL = vi.fn(async () => undefined);
  }

  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents();
    destroyed = false;
    isDestroyed = vi.fn(() => this.destroyed);
    focus = vi.fn();
    loadURL = vi.fn(async () => undefined);
    destroy = vi.fn(() => this.close());
    close = vi.fn(() => {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("closed");
    });

    constructor() {
      super();
      h.windows.push(this);
    }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: vi.fn(() => new FakeWebContents().session) },
  };
});

vi.mock("../ipc", () => ({ setWindowLabel: vi.fn() }));
vi.mock("../lib/http", () => ({ chromeUserAgent: () => "Chrome/140.0.0.0" }));

import { openAuthWindow } from "./authWindow";

describe("auth window lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.windows.length = 0;
    h.getUrl.mockReset().mockReturnValue("https://example.com/login");
    h.executeJavaScript.mockReset().mockResolvedValue("");
  });

  afterEach(() => {
    for (const window of h.windows) window.close();
    vi.useRealTimers();
  });

  it("stops body-auth polling when the user closes the window", async () => {
    const pending = openAuthWindow({
      provider: "example",
      url: "https://example.com/login",
      title: "Sign in",
      success: {
        kind: "body",
        matches: (url) => url.hostname === "callback.example.com",
        extract: () => null,
      },
    });
    const rejected = expect(pending).rejects.toThrow("Login window closed");
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(2); // body poll + overall timeout
    h.windows[0].close();
    await rejected;

    expect(vi.getTimerCount()).toBe(0);
    h.getUrl.mockClear();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.getUrl).not.toHaveBeenCalled();
    expect(h.executeJavaScript).not.toHaveBeenCalled();
  });
});
