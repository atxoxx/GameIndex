import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ThemeProvider, useTheme, APP_FONTS, DEFAULT_APP_FONT } from "./ThemeContext";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const mockInvoke = vi.mocked(invoke);
const mockListen = vi.mocked(listen);

type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();
const ref: { current: ReturnType<typeof useTheme> | null } = { current: null };

function Probe() {
  ref.current = useTheme();
  return null;
}

describe("ThemeProvider live sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    ref.current = null;
    localStorage.clear();
    mockInvoke.mockResolvedValue(undefined as unknown as never);
    mockListen.mockImplementation(((event: string, cb: Handler) => {
      handlers.set(event, cb);
      return Promise.resolve(() => {});
    }) as typeof listen);
  });

  it("applies a theme pushed from the backend and reacts to the change", async () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      handlers.get("theme:changed")?.({ payload: "nord" });
    });

    expect(ref.current?.currentTheme).toBe("nord");
    expect(document.documentElement.getAttribute("data-theme")).toBe("nord");
    expect(localStorage.getItem("gamelib-theme")).toBe("nord");
  });

  it("ignores an unknown/invalid theme id", async () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const before = ref.current?.currentTheme;

    act(() => {
      handlers.get("theme:changed")?.({ payload: "Not A Theme!" });
    });

    expect(ref.current?.currentTheme).toBe(before);
  });

  it("exposes a unique, stable font registry", () => {
    const ids = APP_FONTS.map((font) => font.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(DEFAULT_APP_FONT);
    for (const font of APP_FONTS) {
      expect(font.id.trim()).not.toBe("");
      expect(font.nameKey).toMatch(/^settings\.font\./);
      expect(font.stack.trim()).not.toBe("");
      expect(["ui", "geometric", "gaming"]).toContain(font.category);
    }
    expect(APP_FONTS.filter((font) => font.mostPopular)).toHaveLength(1);
    expect(APP_FONTS.filter((font) => font.popular || font.mostPopular).length).toBeGreaterThan(3);
  });

  it("hydrates a bundled family id added after the original four", () => {
    localStorage.setItem("gamelib-app-font", "inter");
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    expect(ref.current?.appFont).toBe("inter");
    expect(document.documentElement.getAttribute("data-app-font")).toBe("inter");
  });

  it("applies and persists the default app font", () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    expect(ref.current?.appFont).toBe(DEFAULT_APP_FONT);
    expect(document.documentElement.getAttribute("data-app-font")).toBe(DEFAULT_APP_FONT);
  });

  it("hydrates a valid saved font and falls back for an invalid value", () => {
    localStorage.setItem("gamelib-app-font", "outfit");
    const first = render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(ref.current?.appFont).toBe("outfit");
    expect(document.documentElement.getAttribute("data-app-font")).toBe("outfit");
    first.unmount();

    localStorage.setItem("gamelib-app-font", "not-a-font");
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(ref.current?.appFont).toBe(DEFAULT_APP_FONT);
    expect(document.documentElement.getAttribute("data-app-font")).toBe(DEFAULT_APP_FONT);
  });

  it("updates the root font attribute and storage when the font changes", () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    act(() => {
      ref.current?.setAppFont("jakarta");
    });

    expect(ref.current?.appFont).toBe("jakarta");
    expect(document.documentElement.getAttribute("data-app-font")).toBe("jakarta");
    expect(localStorage.getItem("gamelib-app-font")).toBe("jakarta");
  });

  it("syncs font changes from another renderer and ignores invalid values", () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "gamelib-app-font",
        newValue: "system",
      }));
    });
    expect(ref.current?.appFont).toBe("system");
    expect(document.documentElement.getAttribute("data-app-font")).toBe("system");

    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "gamelib-app-font",
        newValue: "invalid-font",
      }));
    });
    expect(ref.current?.appFont).toBe(DEFAULT_APP_FONT);
    expect(document.documentElement.getAttribute("data-app-font")).toBe(DEFAULT_APP_FONT);
  });
});
