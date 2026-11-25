import { describe, expect, it, vi } from "vitest";

// The module under test only touches `screen.getAllDisplays()` (for monitor
// rects) and guards the native binding behind a try/catch, so a stub is enough
// to import it under jsdom on any platform.
vi.mock("electron", () => ({
  screen: { getAllDisplays: () => [] },
}));

import {
  coversMonitor,
  looksFullscreen,
  monitorRects,
  nativeStackingAvailable,
} from "./winStacking";

const MONITOR = { left: 0, top: 0, right: 1920, bottom: 1080 };

const WS_CAPTION = 0x00c00000;
const WS_EX_TOPMOST = 0x00000008;

describe("coversMonitor", () => {
  it("accepts a rect that exactly matches the monitor", () => {
    expect(coversMonitor({ ...MONITOR }, MONITOR)).toBe(true);
  });

  it("accepts an oversized rect that spills past the monitor", () => {
    expect(
      coversMonitor({ left: -20, top: -20, right: 1940, bottom: 1100 }, MONITOR),
    ).toBe(true);
  });

  it("accepts slightly-less-than-full coverage (about 92%)", () => {
    // 1920 × 1000 = 92.59% of 1920 × 1080.
    expect(coversMonitor({ left: 0, top: 0, right: 1920, bottom: 1000 }, MONITOR)).toBe(
      true,
    );
  });

  it("rejects a half-screen window", () => {
    expect(coversMonitor({ left: 0, top: 0, right: 960, bottom: 1080 }, MONITOR)).toBe(
      false,
    );
  });

  it("rejects a rect on another monitor", () => {
    expect(
      coversMonitor({ left: 2000, top: 0, right: 3920, bottom: 1080 }, MONITOR),
    ).toBe(false);
  });

  it("rejects zero-width and zero-height overlaps", () => {
    // Touching the right edge only.
    expect(coversMonitor({ left: 1920, top: 0, right: 3840, bottom: 1080 }, MONITOR)).toBe(
      false,
    );
    // Touching the bottom edge only.
    expect(coversMonitor({ left: 0, top: 1080, right: 1920, bottom: 2160 }, MONITOR)).toBe(
      false,
    );
    // Degenerate rect inside the monitor.
    expect(coversMonitor({ left: 100, top: 100, right: 100, bottom: 100 }, MONITOR)).toBe(
      false,
    );
  });

  it("rejects negative overlaps entirely outside the monitor", () => {
    expect(
      coversMonitor({ left: -1920, top: -1080, right: -1, bottom: -1 }, MONITOR),
    ).toBe(false);
    expect(
      coversMonitor({ left: 5000, top: 5000, right: 7000, bottom: 7000 }, MONITOR),
    ).toBe(false);
  });
});

describe("looksFullscreen", () => {
  it("treats a caption-less style as fullscreen", () => {
    expect(looksFullscreen(0)).toBe(true);
    expect(looksFullscreen(WS_EX_TOPMOST)).toBe(true);
    expect(looksFullscreen(0x00040000)).toBe(true); // WS_THICKFRAME only
  });

  it("rejects a window that still carries a caption", () => {
    expect(looksFullscreen(WS_CAPTION)).toBe(false);
    expect(looksFullscreen(WS_CAPTION | WS_EX_TOPMOST)).toBe(false);
    expect(looksFullscreen(0x00c40000)).toBe(false); // caption + thickframe
  });
});

describe("import safety", () => {
  it("imports without throwing and reports the native guard unavailable", () => {
    // `koffi` only ships a Windows binding. Emulate the unsupported host so the
    // fallback assertion is deterministic on every machine, including a
    // Windows dev box that happens to have the optional binary installed.
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    try {
      expect(nativeStackingAvailable()).toBe(false);
    } finally {
      if (platform) Object.defineProperty(process, "platform", platform);
    }
  });

  it("returns an empty monitor list when the display API yields nothing", () => {
    expect(monitorRects()).toEqual([]);
  });
});
