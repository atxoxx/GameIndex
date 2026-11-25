import type { WebContents } from "electron";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  openExternal: vi.fn(),
  emit: vi.fn(),
  creatingAuthWindow: false,
  authContents: false,
  creatingResolverWindow: false,
  resolverContents: false,
}));

vi.mock("electron", () => ({
  shell: { openExternal: h.openExternal },
}));

vi.mock("./ipc", () => ({ emit: h.emit }));

vi.mock("./surfaces/authWindow", () => ({
  isAuthWindowCreationInProgress: () => h.creatingAuthWindow,
  isAuthWindowContents: () => h.authContents,
}));

vi.mock("./features/extras/resolver", () => ({
  isResolverWindowCreationInProgress: () => h.creatingResolverWindow,
  isResolverWindowContents: () => h.resolverContents,
}));

import { installRendererGuard } from "./rendererGuard";

class FakeContents extends EventEmitter {
  type = "window";
  windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null;
  getType = vi.fn(() => this.type);
  setWindowOpenHandler = vi.fn((handler) => {
    this.windowOpenHandler = handler;
  });
}

function install(): FakeContents {
  const contents = new FakeContents();
  installRendererGuard(contents as unknown as WebContents);
  return contents;
}

describe("renderer navigation guard", () => {
  const originalDevServer = process.env.ELECTRON_RENDERER_URL;

  beforeEach(() => {
    h.openExternal.mockReset();
    h.emit.mockReset();
    h.creatingAuthWindow = false;
    h.authContents = false;
    h.creatingResolverWindow = false;
    h.resolverContents = false;
    delete process.env.ELECTRON_RENDERER_URL;
  });

  afterEach(() => {
    if (originalDevServer === undefined) delete process.env.ELECTRON_RENDERER_URL;
    else process.env.ELECTRON_RENDERER_URL = originalDevServer;
  });

  it("leaves embedded WebContents free to navigate", () => {
    const contents = new FakeContents();
    contents.type = "webview";
    installRendererGuard(contents as unknown as WebContents);

    expect(contents.setWindowOpenHandler).not.toHaveBeenCalled();
  });

  it("skips the guard while a resolver window is being constructed", () => {
    h.creatingResolverWindow = true;
    const contents = install();
    const event = { preventDefault: vi.fn() };

    contents.emit("will-navigate", event, "https://example.com/Game.zip");

    expect(contents.setWindowOpenHandler).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it("skips the guard for known resolver WebContents", () => {
    h.resolverContents = true;
    const contents = install();
    const event = { preventDefault: vi.fn() };

    contents.emit("will-navigate", event, "https://example.com/download?id=1");

    expect(contents.setWindowOpenHandler).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it("keeps auth windows on their own navigation policy", () => {
    h.creatingAuthWindow = true;
    expect(install().setWindowOpenHandler).not.toHaveBeenCalled();

    h.creatingAuthWindow = false;
    h.authContents = true;
    expect(install().setWindowOpenHandler).not.toHaveBeenCalled();
  });

  it("still sends ordinary app-window links to the system browser", () => {
    const contents = install();
    const event = { preventDefault: vi.fn() };

    contents.emit("will-navigate", event, "https://example.com/Game.zip");

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(h.openExternal).toHaveBeenCalledWith("https://example.com/Game.zip");
    expect(contents.windowOpenHandler!({ url: "https://example.com/page" })).toEqual({
      action: "deny",
    });
    expect(h.openExternal).toHaveBeenCalledWith("https://example.com/page");
  });

  it("allows app, asset, and development URLs without externalizing them", () => {
    process.env.ELECTRON_RENDERER_URL = "http://localhost:5173";
    const contents = install();
    const event = { preventDefault: vi.fn() };

    contents.emit("will-navigate", event, "file:///app/index.html");
    contents.emit("will-navigate", event, "giasset://local/icon.png");
    contents.emit("will-navigate", event, "http://localhost:5173/src/main.tsx");

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it("blocks non-HTTP external navigations", () => {
    const contents = install();
    const event = { preventDefault: vi.fn() };

    contents.emit("will-navigate", event, "magnet:?xt=urn:btih:abc");

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it("reports renderer process failures", () => {
    const contents = install();

    contents.emit("render-process-gone", {}, { reason: "crashed" });

    expect(h.emit).toHaveBeenCalledWith("__gi_renderer-gone", "crashed");
  });
});
