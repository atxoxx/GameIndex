import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Profiler, useRef } from "react";
import SidebarFilterPopover from "./SidebarFilterPopover";

vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("./ui/MultiSelectDropdown", () => ({ default: () => null }));

function Harness({ onRender }: { onRender: () => void }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchorRef} data-testid="anchor">filter</button>
      <Profiler id="popover" onRender={onRender}>
        <SidebarFilterPopover
          anchorRef={anchorRef}
          status="all"
          playStatus="all"
          vrOnly={false}
          recompOnly={false}
          selectedGenres={[]}
          selectedPlatforms={[]}
          yearMin={null}
          yearMax={null}
          ratingMin={null}
          sort="alphabetical"
          availableGenres={[]}
          availablePlatforms={[]}
          totalGames={10}
          filteredCount={10}
          onStatusChange={vi.fn()}
          onPlayStatusChange={vi.fn()}
          onVrOnlyChange={vi.fn()}
          onRecompOnlyChange={vi.fn()}
          onGenresChange={vi.fn()}
          onPlatformsChange={vi.fn()}
          onYearRangeChange={vi.fn()}
          onRatingMinChange={vi.fn()}
          onSortChange={vi.fn()}
          onReset={vi.fn()}
          onClose={vi.fn()}
        />
      </Profiler>
    </>
  );
}

beforeEach(() => {
  let anchorTop = 100;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.testid === "anchor") {
      return {
        x: 40,
        y: anchorTop,
        top: anchorTop,
        right: 90,
        bottom: anchorTop + 30,
        left: 40,
        width: 50,
        height: 30,
        toJSON: () => ({}),
      };
    }
    return {
      x: 0,
      y: 0,
      top: 0,
      right: 300,
      bottom: 500,
      left: 0,
      width: 300,
      height: 500,
      toJSON: () => ({}),
    };
  });
  // The harness moves the anchor by replacing the mock's captured value.
  Object.defineProperty(window, "__setAnchorTop", {
    configurable: true,
    value: (top: number) => {
      anchorTop = top;
    },
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "__setAnchorTop");
});

describe("SidebarFilterPopover positioning", () => {
  it("coalesces native events per frame and skips equal position updates", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const onRender = vi.fn();
    render(<Harness onRender={onRender} />);
    const popover = screen.getByRole("dialog");
    act(() => frames.shift()!(0)); // initial focus frame
    expect(popover).toHaveStyle({ top: "100px", left: "94px" });
    const initialRenders = onRender.mock.calls.length;

    fireEvent.resize(window);
    fireEvent.scroll(document);
    fireEvent.resize(window);
    expect(frames).toHaveLength(1);
    act(() => frames.shift()!(0));
    expect(onRender).toHaveBeenCalledTimes(initialRenders);

    (window as unknown as { __setAnchorTop: (top: number) => void }).__setAnchorTop(140);
    fireEvent.resize(window);
    act(() => frames.shift()!(0));
    expect(popover).toHaveStyle({ top: "140px", left: "94px" });
    expect(onRender.mock.calls.length).toBeGreaterThan(initialRenders);
  });
});
