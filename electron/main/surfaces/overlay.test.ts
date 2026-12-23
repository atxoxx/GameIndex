import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  events: new Map<string, (payload: unknown) => void>(),
  window: null as unknown,
  destroy: vi.fn(),
  settings: {
    enabled: false,
    corner: "bottom-right",
    posX: null,
    posY: null,
    tickerWidth: 420,
    tickerHeight: 80,
    panelWidth: 800,
    panelHeight: 600,
    tickerClickThrough: false,
    videoEnabled: false,
    videoReplayAutoArm: false,
  },
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeBrowserWindow extends EventEmitter {
    visible = false;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      setBackgroundThrottling: vi.fn(),
    });
    isDestroyed = vi.fn(() => this.destroyed);
    isVisible = vi.fn(() => this.visible);
    isMinimized = vi.fn(() => false);
    restore = vi.fn();
    focus = vi.fn();
    setAlwaysOnTop = vi.fn();
    setSkipTaskbar = vi.fn();
    setFullScreenable = vi.fn();
    setHiddenInMissionControl = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setIgnoreMouseEvents = vi.fn();
    setFocusable = vi.fn();
    setMinimumSize = vi.fn();
    getBounds = vi.fn(() => ({ x: 0, y: 0, width: 420, height: 80 }));
    setBounds = vi.fn();
    show = vi.fn(() => {
      this.visible = true;
      this.emit("show");
    });
    showInactive = vi.fn(() => this.show());
    hide = vi.fn(() => {
      if (!this.visible) return;
      this.visible = false;
      this.emit("hide");
    });
    destroy = vi.fn(() => {
      if (this.destroyed) return;
      this.destroyed = true;
      this.visible = false;
      h.destroy();
      this.emit("closed");
    });

    constructor() {
      super();
      h.window = this;
    }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    Notification: class {},
    app: { once: vi.fn() },
    globalShortcut: { register: vi.fn(), unregister: vi.fn() },
    screen: Object.assign(new EventEmitter(), {
      getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
      getDisplayNearestPoint: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })),
      getDisplayMatching: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })),
      getAllDisplays: vi.fn(() => []),
    }),
  };
});

vi.mock("../ipc", () => ({
  emit: vi.fn(),
  emitTo: vi.fn(),
  getWindowLabel: vi.fn(() => "overlay"),
  onEvent: (event: string, listener: (payload: unknown) => void) => {
    h.events.set(event, listener);
    return () => h.events.delete(event);
  },
  setWindowLabel: vi.fn(),
}));
vi.mock("../lib/kwin", () => ({
  ensureKwinOverlayKeepAbove: vi.fn(async () => undefined),
  reapplyKwinOverlayKeepAbove: vi.fn(async () => undefined),
  unloadKwinOverlayKeepAbove: vi.fn(async () => undefined),
}));
vi.mock("../lib/winStacking", () => ({
  displayIndexContaining: vi.fn(() => null),
  foregroundWindowInfo: vi.fn(() => null),
  monitorRects: vi.fn(() => []),
  nativeStackingAvailable: vi.fn(() => false),
  startStackingGuard: vi.fn(() => vi.fn()),
}));
vi.mock("./mainWindow", () => ({ revealMainWindow: vi.fn() }));
vi.mock("./events", () => ({ attachWindowEvents: vi.fn() }));
vi.mock("./renderer", () => ({
  loadRenderer: vi.fn(async () => undefined),
  preloadPath: vi.fn(() => "preload.js"),
}));
vi.mock("./overlayCapture", () => ({
  deleteScreenshotFile: vi.fn(),
  listRecentScreenshots: vi.fn(async () => []),
  openCaptureLocation: vi.fn(async () => ""),
  writeCapture: vi.fn(),
}));
vi.mock("./overlayMetrics", () => ({
  startLiveMetrics: vi.fn(),
  stopLiveMetrics: vi.fn(),
}));
vi.mock("./overlaySettings", () => ({
  DEFAULT_OVERLAY_SETTINGS: h.settings,
  MAX_OVERLAY_DIM: 4000,
  MIN_PANEL_HEIGHT: 300,
  MIN_TICKER_HEIGHT: 60,
  MIN_TICKER_WIDTH: 200,
  OVERLAY_MARGIN: 12,
  isOverlayCorner: () => true,
  loadOverlayStore: () => ({ settings: h.settings, history: null }),
  normalizeOverlaySettings: (value: unknown) => value,
  persistOverlayStore: vi.fn(),
}));
vi.mock("../features/capture/controller", () => ({
  stopForSessionEnd: vi.fn(async () => undefined),
}));

import {
  createOverlayWindow,
  fitOverlayTicker,
  getOverlaySession,
  hideOverlay,
  installOverlay,
  presentOverlay,
  resizeOverlayTo,
  resetOverlaySurfaces,
  setOverlayCollapsed,
} from "./overlay";

describe("overlay disposal lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.events.clear();
    h.window = null;
    h.destroy.mockReset();
    Object.assign(h.settings, {
      posX: null,
      posY: null,
      tickerWidth: 420,
      tickerHeight: 80,
      panelWidth: 800,
      panelHeight: 600,
    });
  });

  afterEach(() => {
    resetOverlaySurfaces();
    h.events.clear();
    vi.useRealTimers();
  });

  it("disposes a hidden HUD during a game session and keeps the session state", async () => {
    installOverlay();
    createOverlayWindow();
    presentOverlay(true, { force: true });
    hideOverlay();
    h.events.get("game-started")!({ gameId: "game-1", pid: 123 });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.destroy).toHaveBeenCalledOnce();
    // The recreated ticker still needs the active session descriptor.
    expect(getOverlaySession()?.gameId).toBe("game-1");

    h.events.get("game-exited")!({});
    expect(getOverlaySession()).toBeNull();
  });

  it("re-arms disposal after exit when the HUD was already hidden", async () => {
    installOverlay();
    createOverlayWindow();
    hideOverlay();
    h.events.get("game-started")!({ gameId: "game-1", pid: 123 });
    h.events.get("game-exited")!({});

    await vi.advanceTimersByTimeAsync(29_000);
    expect(h.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.destroy).toHaveBeenCalledOnce();
  });

  it("uses the compact ticker width for the expanded panel", () => {
    installOverlay();
    const win = createOverlayWindow();

    // presentOverlay is gated on settings.enabled (false in this fixture);
    // the explicit-show force option is how a caller presents anyway.
    presentOverlay(false, { force: true });

    expect(win.setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 420, height: 600 }),
    );
    expect(win.setMinimumSize).toHaveBeenLastCalledWith(200, 300);
  });

  it("keeps the persisted panel width in sync with ticker auto-fit", () => {
    installOverlay();
    createOverlayWindow();

    fitOverlayTicker(500, 90);

    expect(h.settings.tickerWidth).toBe(500);
    expect(h.settings.panelWidth).toBe(500);
  });

  it("shares a manually resized expanded width with the compact ticker", () => {
    installOverlay();
    createOverlayWindow();
    setOverlayCollapsed(false);

    resizeOverlayTo(510, 650);

    expect(h.settings.tickerWidth).toBe(510);
    expect(h.settings.panelWidth).toBe(510);
    expect(h.settings.panelHeight).toBe(650);
  });
});
