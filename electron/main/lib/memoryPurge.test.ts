import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  windows: [] as unknown[],
  emitTo: vi.fn(),
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeWebContentsView {
    webContents = {
      isDestroyed: () => false,
      executeJavaScript: vi.fn(async () => undefined),
    };
  }

  return {
    BrowserWindow: class {
      static getAllWindows = () => h.windows;
    },
    WebContentsView: FakeWebContentsView,
    powerMonitor: new EventEmitter(),
  };
});

vi.mock("../ipc", () => ({ emitTo: h.emitTo }));

import { installWindowMemoryPurge, purgeWindow } from "./memoryPurge";

interface FakeSession {
  clearCache: ReturnType<typeof vi.fn>;
  closeAllConnections: ReturnType<typeof vi.fn>;
}

type FakeWindow = EventEmitter & {
  webContents: {
    session: FakeSession;
    isDestroyed: ReturnType<typeof vi.fn>;
    executeJavaScript: ReturnType<typeof vi.fn>;
  };
  contentView: { children: unknown[] };
  isDestroyed: ReturnType<typeof vi.fn>;
  isVisible: ReturnType<typeof vi.fn>;
};

function makeSession(): FakeSession {
  return {
    clearCache: vi.fn(async () => undefined),
    closeAllConnections: vi.fn(async () => undefined),
  };
}

function makeWindow(session = makeSession(), visible = false): FakeWindow {
  return Object.assign(new EventEmitter(), {
    webContents: {
      session,
      isDestroyed: vi.fn(() => false),
      executeJavaScript: vi.fn(async () => undefined),
    },
    contentView: { children: [] },
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
  });
}

describe("window memory purge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.windows.length = 0;
    h.emitTo.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("soft-purges Blink/V8 without dropping the HTTP session", async () => {
    const win = makeWindow();
    h.windows.push(win);

    await purgeWindow(win as never, { dropHttpCache: false });

    expect(h.emitTo).toHaveBeenCalledWith(win, "gi:purge-memory");
    expect(win.webContents.executeJavaScript).toHaveBeenCalledOnce();
    expect(win.webContents.session.clearCache).not.toHaveBeenCalled();
    expect(win.webContents.session.closeAllConnections).not.toHaveBeenCalled();
  });

  it("skips a full HTTP purge while a visible window shares the session", async () => {
    const session = makeSession();
    const win = makeWindow(session);
    const visibleSibling = makeWindow(session, true);
    const hiddenSibling = makeWindow(session, false);
    const visibleOtherSession = makeWindow(makeSession(), true);
    h.windows.push(win, visibleSibling, hiddenSibling, visibleOtherSession);

    await purgeWindow(win as never, { dropHttpCache: true });

    expect(h.emitTo).toHaveBeenCalledWith(win, "gi:purge-memory");
    expect(session.clearCache).not.toHaveBeenCalled();
    expect(session.closeAllConnections).not.toHaveBeenCalled();

    visibleSibling.isVisible.mockReturnValue(false);
    await purgeWindow(win as never, { dropHttpCache: true });

    expect(session.clearCache).toHaveBeenCalledOnce();
    expect(session.closeAllConnections).toHaveBeenCalledOnce();
  });

  it("can install a delayed soft purge for a hidden detail window", async () => {
    const win = makeWindow();
    h.windows.push(win);
    installWindowMemoryPurge(win as never, { dropHttpCache: false });

    win.emit("hide");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(h.emitTo).toHaveBeenCalledWith(win, "gi:purge-memory");
    expect(win.webContents.executeJavaScript).toHaveBeenCalledOnce();
    expect(win.webContents.session.clearCache).not.toHaveBeenCalled();
    expect(win.webContents.session.closeAllConnections).not.toHaveBeenCalled();
  });
});
