import { describe, expect, it } from "vitest";
// jsdom is installed for Vitest but does not publish TypeScript declarations.
// @ts-expect-error -- the runtime API is exercised directly by this test.
import { JSDOM, VirtualConsole } from "jsdom";
import splashHtml from "../../public/splashscreen.html?raw";

type FrameCallback = (timestamp: number) => void;
type ParsedSplashWindow = Window & {
  HTMLCanvasElement: typeof HTMLCanvasElement;
  Event: typeof Event;
  __setSplashHidden: (hidden: boolean) => void;
};

function createSplash(options: { reducedMotion?: boolean } = {}) {
  const frames = new Map<number, FrameCallback>();
  const counters = {
    nextFrameId: 1,
    clears: 0,
    accentReads: 0,
    cancelledFrames: 0,
  };
  const context = {
    scale: () => {},
    clearRect: () => {
      counters.clears++;
    },
    beginPath: () => {},
    arc: () => {},
    fill: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    fillStyle: "",
    strokeStyle: "",
    shadowColor: "",
    shadowBlur: 0,
  };
  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM(splashHtml, {
    url: "http://localhost/splashscreen.html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window: ParsedSplashWindow) {
      let hidden = false;
      Object.defineProperty(window.document, "hidden", {
        configurable: true,
        get: () => hidden,
      });
      Object.defineProperty(window, "requestAnimationFrame", {
        configurable: true,
        value: (callback: FrameCallback) => {
          const id = counters.nextFrameId++;
          frames.set(id, callback);
          return id;
        },
      });
      Object.defineProperty(window, "cancelAnimationFrame", {
        configurable: true,
        value: (id: number) => {
          if (frames.delete(id)) counters.cancelledFrames++;
        },
      });
      window.matchMedia = (() => ({
        matches: options.reducedMotion === true,
        media: "",
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      })) as typeof window.matchMedia;
      Object.defineProperty(window, "devicePixelRatio", {
        configurable: true,
        value: 1,
      });
      Object.defineProperty(window.HTMLCanvasElement.prototype, "offsetWidth", {
        configurable: true,
        get: () => 520,
      });
      Object.defineProperty(window.HTMLCanvasElement.prototype, "offsetHeight", {
        configurable: true,
        get: () => 360,
      });
      window.HTMLCanvasElement.prototype.getContext = (() =>
        context) as unknown as typeof window.HTMLCanvasElement.prototype.getContext;

      const originalGetComputedStyle = window.getComputedStyle.bind(window);
      window.getComputedStyle = ((element: Element, pseudo?: string | null) => {
        if (element === window.document.documentElement) counters.accentReads++;
        return originalGetComputedStyle(element, pseudo);
      }) as typeof window.getComputedStyle;

      Object.defineProperty(window, "__setSplashHidden", {
        configurable: true,
        value: (next: boolean) => {
          hidden = next;
          window.document.dispatchEvent(new window.Event("visibilitychange"));
        },
      });
    },
  });

  function runFrame(timestamp: number) {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(timestamp);
  }

  return { dom, window: dom.window, counters, frames, runFrame };
}

describe("native splash animation cost", () => {
  it("caches accent color and refreshes it only when the theme changes", async () => {
    const splash = createSplash();
    try {
      expect(splash.counters.accentReads).toBe(1);
      for (let timestamp = 0; timestamp <= 1000; timestamp += 16.67) {
        splash.runFrame(timestamp);
      }
      expect(splash.counters.accentReads).toBe(1);

      splash.window.document.documentElement.style.setProperty("--accent", "#123456");
      await Promise.resolve();
      expect(splash.counters.accentReads).toBe(2);

      splash.runFrame(1100);
      expect(splash.counters.accentReads).toBe(2);
    } finally {
      splash.dom.window.close();
    }
  });

  it("caps canvas work at about 30 FPS", () => {
    const splash = createSplash();
    try {
      for (let timestamp = 0; timestamp <= 1000; timestamp += 16.67) {
        splash.runFrame(timestamp);
      }

      // One initial draw plus roughly one every other 60 Hz frame.
      expect(splash.counters.clears).toBeGreaterThanOrEqual(29);
      expect(splash.counters.clears).toBeLessThanOrEqual(31);
    } finally {
      splash.dom.window.close();
    }
  });

  it("cancels the loop while hidden and resumes it when visible", () => {
    const splash = createSplash();
    try {
      splash.runFrame(0);
      expect(splash.frames.size).toBe(1);
      const clearsBeforeHide = splash.counters.clears;

      (splash.window as ParsedSplashWindow).__setSplashHidden(true);

      expect(splash.frames.size).toBe(0);
      expect(splash.counters.cancelledFrames).toBeGreaterThan(0);
      splash.runFrame(16.67);
      splash.runFrame(33.34);
      expect(splash.counters.clears).toBe(clearsBeforeHide);

      (splash.window as ParsedSplashWindow).__setSplashHidden(false);
      expect(splash.frames.size).toBe(1);
      splash.runFrame(50);
      expect(splash.counters.clears).toBe(clearsBeforeHide + 1);
    } finally {
      splash.dom.window.close();
    }
  });

  it("keeps particles static under reduced motion while progress still advances", () => {
    const splash = createSplash({ reducedMotion: true });
    try {
      for (let timestamp = 0; timestamp <= 1000; timestamp += 33.34) {
        splash.runFrame(timestamp);
      }

      expect(splash.counters.clears).toBe(0);
      // The shared loop still runs so progress can advance without particles.
      expect(splash.frames.size).toBe(1);
    } finally {
      splash.dom.window.close();
    }
  });

  it("compares squared particle distances before taking a square root", () => {
    expect(splashHtml).toContain("distSq");
    expect(splashHtml).toContain("distSq < LINK_DISTANCE_SQ");
    expect(splashHtml).not.toContain("Math.sqrt(dx * dx + dy * dy)");
  });
});
