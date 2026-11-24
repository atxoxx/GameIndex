import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SidebarCollapseProvider } from "../../context/SidebarCollapseContext";
import { SidebarResizeHandle } from "./SidebarResizeHandle";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

function installMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
}

function renderHandle() {
  return render(
    <SidebarCollapseProvider>
      <div className="sidebar">
        <SidebarResizeHandle />
      </div>
    </SidebarCollapseProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.removeProperty("--sidebar-width");
  installMatchMedia();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    right: 280,
    bottom: 600,
    left: 0,
    width: 280,
    height: 600,
    toJSON: () => ({}),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SidebarResizeHandle", () => {
  it("coalesces drag frames, updates CSS imperatively, and persists once on release", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    renderHandle();
    const handle = screen.getByRole("separator");

    fireEvent.mouseDown(handle, { button: 0, clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 320 });
    fireEvent.mouseMove(document, { clientX: 340 });
    fireEvent.mouseMove(document, { clientX: 360 });
    expect(frames).toHaveLength(1);
    expect(localStorage.getItem("gamelib.sidebar.width:v1")).toBeNull();

    act(() => frames.shift()!(0));
    expect(document.documentElement.style.getPropertyValue("--sidebar-width")).toBe("340px");
    expect(localStorage.getItem("gamelib.sidebar.width:v1")).toBeNull();

    fireEvent.mouseUp(document, { clientX: 360 });
    expect(localStorage.getItem("gamelib.sidebar.width:v1")).toBe("340");
    expect(document.body.style.cursor).toBe("");
  });
});
