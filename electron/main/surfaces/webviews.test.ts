import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  owner: null as unknown,
  commands: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  webviewOp: null as null | ((op: string, args: Record<string, unknown>) => unknown),
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeBrowserWindow extends EventEmitter {
    contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    isDestroyed = vi.fn(() => false);
    getBounds = vi.fn(() => ({ x: 0, y: 0, width: 800, height: 600 }));
  }

  class FakeWebContents extends EventEmitter {
    destroyed = false;
    isDestroyed = vi.fn(() => this.destroyed);
    setWindowOpenHandler = vi.fn();
    executeJavaScript = vi.fn(async () => undefined);
    loadURL = vi.fn(async () => undefined);
    close = vi.fn(() => {
      this.destroyed = true;
      this.emit("destroyed");
    });
    setZoomFactor = vi.fn();
    getURL = vi.fn(() => "https://example.com/");
  }

  class FakeWebContentsView {
    webContents = new FakeWebContents();
    setBackgroundColor = vi.fn();
    setBounds = vi.fn();
    setVisible = vi.fn();
    getBounds = vi.fn(() => ({ x: 0, y: 0, width: 800, height: 600 }));
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    WebContentsView: FakeWebContentsView,
    screen: { getDisplayMatching: vi.fn(() => ({ scaleFactor: 1 })) },
  };
});

vi.mock("../ipc", () => ({
  getWindowByLabel: () => h.owner,
  emit: vi.fn(),
  registerCommands: (commands: typeof h.commands) => {
    h.commands = commands;
  },
  setWebviewOpHandler: (handler: typeof h.webviewOp) => {
    h.webviewOp = handler;
  },
}));

import { installEmbeddedWebviews } from "./webviews";

describe("embedded webview lifecycle", () => {
  beforeEach(() => {
    h.owner = Object.assign(new EventEmitter(), {
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      isDestroyed: vi.fn(() => false),
      getBounds: vi.fn(() => ({ x: 0, y: 0, width: 800, height: 600 })),
    });
    installEmbeddedWebviews();
  });

  it("removes a preview's owner-close listener while preserving owner cleanup", () => {
    const owner = h.owner as EventEmitter;
    const create = (label: string) => h.commands.create_preview_webview({
      label,
      url: "https://example.com/",
      window: "main",
      contentFilter: false,
    });

    create("first");
    create("second");
    expect(owner.listenerCount("closed")).toBe(2);

    h.commands.close_preview_webview({ label: "first" });
    expect(owner.listenerCount("closed")).toBe(1);
    expect(h.webviewOp!("exists", { label: "first" })).toBe(false);
    expect(h.webviewOp!("exists", { label: "second" })).toBe(true);

    owner.emit("closed");
    expect(owner.listenerCount("closed")).toBe(0);
    expect(h.webviewOp!("exists", { label: "second" })).toBe(false);
  });

  it("closes preview renderers when the owner window is hidden or minimized", () => {
    const owner = h.owner as EventEmitter;
    const create = (label: string) => h.commands.create_preview_webview({
      label,
      url: "https://example.com/",
      window: "main",
      contentFilter: false,
    });

    create("hidden");
    expect(h.webviewOp!("exists", { label: "hidden" })).toBe(true);
    owner.emit("hide");
    expect(h.webviewOp!("exists", { label: "hidden" })).toBe(false);

    create("minimized");
    expect(h.webviewOp!("exists", { label: "minimized" })).toBe(true);
    owner.emit("minimize");
    expect(h.webviewOp!("exists", { label: "minimized" })).toBe(false);
  });
});
