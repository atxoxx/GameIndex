import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import MainContent from "./MainContent";

function NavProbe() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate("/game/1?tab=notes&notesItem=note-1")}>
        select note
      </button>
      <button onClick={() => navigate("/game/1?tab=reviews")}>switch tab</button>
      <button onClick={() => navigate("/library")}>leave game</button>
      <button onClick={() => navigate(-1)}>back</button>
      <MainContent />
    </>
  );
}

let historyEntry = 0;
function renderProbe() {
  historyEntry += 1;
  return render(
    <MemoryRouter
      initialEntries={[
        { pathname: "/game/1", search: "?tab=notes", key: `main-content-${historyEntry}` },
      ]}
    >
      <NavProbe />
    </MemoryRouter>,
  );
}

describe("MainContent scroll reset", () => {
  let appMain: HTMLDivElement;
  let appMainScroll: Mock<(options?: ScrollToOptions | number, y?: number) => void>;
  let windowScroll: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    appMainScroll = vi.fn((options?: ScrollToOptions | number) => {
      appMain.scrollTop = typeof options === "number" ? options : (options?.top ?? 0);
    });
    appMain = document.createElement("div");
    appMain.className = "app-main";
    appMain.scrollTo = appMainScroll;
    Object.defineProperty(appMain, "clientHeight", { configurable: true, value: 500 });
    Object.defineProperty(appMain, "scrollHeight", { configurable: true, value: 2_000 });
    document.body.appendChild(appMain);
    windowScroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    appMain.remove();
    windowScroll.mockRestore();
    vi.unstubAllGlobals();
  });

  it("stays put when only an in-page query parameter changes", () => {
    renderProbe();
    appMainScroll.mockClear();
    windowScroll.mockClear();

    fireEvent.click(screen.getByText("select note"));

    expect(appMainScroll).not.toHaveBeenCalled();
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it("skips reset writes when both scroll owners are already at the top", () => {
    renderProbe();
    appMainScroll.mockClear();
    windowScroll.mockClear();

    fireEvent.click(screen.getByText("switch tab"));

    expect(appMainScroll).not.toHaveBeenCalled();
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it("returns to the top when the detail tab or route changes", () => {
    renderProbe();
    appMainScroll.mockClear();
    windowScroll.mockClear();

    appMain.scrollTop = 240;
    fireEvent.click(screen.getByText("switch tab"));

    // The reset must be instant: `.app-main` sets `scroll-behavior: smooth`
    // for in-page moves, which would animate a fly-to-top on every route change.
    expect(appMainScroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(windowScroll).not.toHaveBeenCalled();

    appMainScroll.mockClear();
    appMain.scrollTop = 120;
    fireEvent.click(screen.getByText("leave game"));

    expect(appMainScroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it("reads scroll geometry before writing a reset", () => {
    const operations: string[] = [];
    Object.defineProperty(appMain, "clientHeight", {
      configurable: true,
      get: () => {
        operations.push("read");
        return 500;
      },
    });
    Object.defineProperty(appMain, "scrollHeight", {
      configurable: true,
      get: () => {
        operations.push("read");
        return 2_000;
      },
    });
    appMainScroll.mockImplementation((options?: ScrollToOptions | number) => {
      operations.push("write");
      appMain.scrollTop = typeof options === "number" ? options : (options?.top ?? 0);
    });
    renderProbe();
    appMain.scrollTop = 720;
    fireEvent.click(screen.getByText("leave game"));
    operations.length = 0;
    appMain.scrollTop = 0;

    fireEvent.click(screen.getByText("back"));

    expect(operations[0]).toBe("read");
    expect(operations.indexOf("write")).toBeGreaterThan(operations.lastIndexOf("read"));
  });

  it("returns to the remembered offset on back navigation", () => {
    renderProbe();
    appMainScroll.mockClear();
    windowScroll.mockClear();

    // The reader scrolled the library, then opened a game.
    appMain.scrollTop = 720;
    fireEvent.click(screen.getByText("leave game"));
    expect(appMainScroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });

    // The game page starts at the top; going back restores the library row.
    appMain.scrollTop = 0;
    fireEvent.click(screen.getByText("back"));

    expect(appMain.scrollTop).toBe(720);
    expect(appMainScroll).toHaveBeenCalledWith({ top: 720, behavior: "instant" });
  });

  it("waits for content growth without repeatedly writing an unreachable offset", () => {
    let nextFrame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      nextFrame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      nextFrame = undefined;
    });
    const runNextFrame = () => {
      const callback = nextFrame;
      nextFrame = undefined;
      if (callback) act(() => callback(performance.now()));
    };
    let scrollHeight = 100;
    Object.defineProperty(appMain, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });
    renderProbe();

    appMain.scrollTop = 720;
    fireEvent.click(screen.getByText("leave game"));
    appMainScroll.mockClear();
    appMain.scrollTop = 0;
    fireEvent.click(screen.getByText("back"));

    expect(appMainScroll).not.toHaveBeenCalled();
    runNextFrame();
    expect(appMainScroll).not.toHaveBeenCalled();

    scrollHeight = 1_500;
    runNextFrame();
    expect(appMainScroll).toHaveBeenCalledOnce();
    expect(appMainScroll).toHaveBeenCalledWith({ top: 720, behavior: "instant" });
    expect(nextFrame).toBeUndefined();
  });

  it("cancels a pending restoration when the reader expresses intent", () => {
    let nextFrame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      nextFrame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      nextFrame = undefined;
    });
    Object.defineProperty(appMain, "scrollHeight", { configurable: true, value: 100 });
    renderProbe();

    appMain.scrollTop = 720;
    fireEvent.click(screen.getByText("leave game"));
    appMainScroll.mockClear();
    appMain.scrollTop = 0;
    fireEvent.click(screen.getByText("back"));
    expect(nextFrame).toBeTypeOf("function");

    fireEvent.wheel(window);

    expect(nextFrame).toBeUndefined();
    expect(appMainScroll).not.toHaveBeenCalled();
  });
});
