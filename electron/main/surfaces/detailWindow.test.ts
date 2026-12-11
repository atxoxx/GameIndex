import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  window: null as unknown,
  installMemoryPurge: vi.fn(),
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeBrowserWindow extends EventEmitter {
    destroyed = false;
    // openDetailWindow registers renderer-lifecycle listeners on webContents.
    webContents = new EventEmitter();
    isDestroyed = vi.fn(() => this.destroyed);
    isMinimized = vi.fn(() => false);
    setTitle = vi.fn();
    restore = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    close = vi.fn(() => {
      this.destroyed = true;
      this.emit("closed");
    });

    constructor() {
      super();
      h.window = this;
    }
  }

  return { BrowserWindow: FakeBrowserWindow };
});

vi.mock("../ipc", () => ({ emitTo: vi.fn(), setWindowLabel: vi.fn() }));
vi.mock("../lib/memoryPurge", () => ({ installWindowMemoryPurge: h.installMemoryPurge }));
vi.mock("./events", () => ({ attachWindowEvents: vi.fn() }));
vi.mock("./renderer", () => ({
  loadRenderer: vi.fn(async () => undefined),
  preloadPath: vi.fn(() => "preload.js"),
}));

import { closeAllDetailWindows, openDetailWindow } from "./detailWindow";

describe("detail window lifecycle", () => {
  beforeEach(() => {
    h.window = null;
    h.installMemoryPurge.mockReset();
  });

  afterEach(() => {
    closeAllDetailWindows();
  });

  it("wires a soft hidden purge that preserves the shared HTTP session", () => {
    openDetailWindow("/library/game-1", "Game");

    expect(h.installMemoryPurge).toHaveBeenCalledWith(h.window, { dropHttpCache: false });
  });
});
