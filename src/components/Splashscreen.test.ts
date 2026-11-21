import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  STEP_INDEX,
  STEP_PCT,
  LAUNCH_STEP_KEYS,
  TIPS,
  extractVibrantFromPixels,
  sampleVibrantPalette,
} from "./Splashscreen";

describe("Splashscreen Launch Configuration", () => {
  it("maps known backend launch progress step names to step indices (happy path)", () => {
    expect(STEP_INDEX["resolvingPaths"]).toBe(0);
    expect(STEP_INDEX["preLaunchScript"]).toBe(1);
    expect(STEP_INDEX["elevating"]).toBe(2);
    expect(STEP_INDEX["startingGame"]).toBe(3);
    expect(STEP_INDEX["loadingAssets"]).toBe(4);
    expect(STEP_INDEX["companionApps"]).toBe(5);
    expect(STEP_INDEX["launching"]).toBe(6);
  });

  it("handles unknown or invalid step names safely (error path)", () => {
    expect(STEP_INDEX["nonExistentStep"]).toBeUndefined();
    expect(STEP_INDEX[""]).toBeUndefined();
  });

  it("ensures step progress percentages strictly increase monotonically", () => {
    let prevPct = 0;
    for (let step = 0; step <= 6; step++) {
      const pct = STEP_PCT[step as keyof typeof STEP_PCT];
      expect(pct).toBeGreaterThan(prevPct);
      expect(pct).toBeLessThan(100);
      prevPct = pct;
    }
  });

  it("contains all expected i18n keys for each launch step", () => {
    for (let step = 0; step <= 6; step++) {
      const key = LAUNCH_STEP_KEYS[step as keyof typeof LAUNCH_STEP_KEYS];
      expect(key).toMatch(/^splash\./);
    }
  });

  it("defines non-empty rotating loading tips", () => {
    expect(TIPS.length).toBeGreaterThanOrEqual(3);
    TIPS.forEach((tip) => {
      expect(tip).toMatch(/^splash\.tip\d+$/);
    });
  });

  it("extracts vibrant palette from colorful pixel data (happy path)", () => {
    // 16x16 grid with vivid cyan/blue pixels: rgba(0, 180, 240, 255)
    const pixels = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = 0;
      pixels[i + 1] = 180;
      pixels[i + 2] = 240;
      pixels[i + 3] = 255;
    }
    const palette = extractVibrantFromPixels(pixels);
    expect(palette).not.toBeNull();
    expect(palette?.accent).toContain("rgb(");
    expect(palette?.accent2).toContain("rgb(");
    expect(palette?.glow).toContain("rgba(");
  });

  it("returns null safely for grayscale, pure dark, or transparent pixels (error path)", () => {
    // 16x16 grid with pure black/gray: rgba(30, 30, 30, 255)
    const grayPixels = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < grayPixels.length; i += 4) {
      grayPixels[i] = 30;
      grayPixels[i + 1] = 30;
      grayPixels[i + 2] = 30;
      grayPixels[i + 3] = 255;
    }
    expect(extractVibrantFromPixels(grayPixels)).toBeNull();

    // Pure transparent pixels
    const transparentPixels = new Uint8ClampedArray(16 * 16 * 4);
    expect(extractVibrantFromPixels(transparentPixels)).toBeNull();
  });
});

/** Stub Image + canvas so a decode yields a colorful palette without a real browser. */
function installArtworkMocks() {
  const originalCreateElement = document.createElement.bind(document);
  const pixels = new Uint8ClampedArray(32 * 32 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 0;
    pixels[i + 1] = 180;
    pixels[i + 2] = 240;
    pixels[i + 3] = 255;
  }
  const fakeCtx = {
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({ data: pixels })),
  };

  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    if (tag === "canvas") {
      return { width: 0, height: 0, getContext: () => fakeCtx };
    }
    return originalCreateElement(tag);
  }) as typeof document.createElement);

  class MockImage {
    static instances = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    crossOrigin = "";
    private currentSrc = "";
    constructor() {
      MockImage.instances++;
    }
    set src(value: string) {
      this.currentSrc = value;
      // Mimic an async decode; "broken" URLs fire onerror instead.
      queueMicrotask(() => {
        if (/broken/i.test(value)) this.onerror?.();
        else this.onload?.();
      });
    }
    get src() {
      return this.currentSrc;
    }
  }
  vi.stubGlobal("Image", MockImage);

  return { get instanceCount() { return MockImage.instances; } };
}

describe("sampleVibrantPalette artwork URL cache", () => {
  let mocks: ReturnType<typeof installArtworkMocks>;

  beforeEach(() => {
    mocks = installArtworkMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("caches a successful palette by URL so repeat launches skip decode/scan", async () => {
    const url = `https://art.example/cache-hit-${Date.now()}.png`;
    const first = await sampleVibrantPalette(url);
    expect(first).not.toBeNull();
    expect(mocks.instanceCount).toBe(1);

    const second = await sampleVibrantPalette(url);
    expect(second).toEqual(first);
    // Same URL => served from cache, no second Image/decode.
    expect(mocks.instanceCount).toBe(1);
  });

  it("scans again for a different artwork URL", async () => {
    const a = `https://art.example/url-a-${Date.now()}.png`;
    const b = `https://art.example/url-b-${Date.now()}.png`;
    await sampleVibrantPalette(a);
    const countAfterA = mocks.instanceCount;
    await sampleVibrantPalette(b);
    expect(mocks.instanceCount).toBe(countAfterA + 1);
  });

  it("deduplicates concurrent callers for the same URL into one scan", async () => {
    const url = `https://art.example/concurrent-${Date.now()}.png`;
    const [p1, p2] = await Promise.all([
      sampleVibrantPalette(url),
      sampleVibrantPalette(url),
    ]);
    expect(p1).not.toBeNull();
    expect(p1).toEqual(p2);
    expect(mocks.instanceCount).toBe(1);
  });

  it("does not cache failures, so a transiently broken URL can be retried", async () => {
    const url = `https://art.example/broken-${Date.now()}.png`;
    const first = await sampleVibrantPalette(url);
    expect(first).toBeNull();
    expect(mocks.instanceCount).toBe(1);

    const second = await sampleVibrantPalette(url);
    expect(second).toBeNull();
    expect(mocks.instanceCount).toBe(2); // retried, not served from cache
  });
});
