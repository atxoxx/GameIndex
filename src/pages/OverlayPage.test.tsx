import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import OverlayPage from "./OverlayPage";
import {
  useOverlay,
  type OverlayContextValue,
  type OverlaySettings,
} from "../context/OverlayContext";
import {
  baseOverlaySettings,
  makeOverlayValue,
} from "../components/overlay/overlayTestValue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../context/OverlayContext", () => ({
  useOverlay: vi.fn(),
}));

// The switcher is under test — stub the two children so neither has to pull
// in the full provider tree.
vi.mock("../components/overlay/OverlayTicker", () => ({
  default: () => <div data-testid="overlay-ticker" />,
}));
vi.mock("../components/overlay/OverlayPanel", () => ({
  default: () => <div data-testid="overlay-panel" />,
}));

const mockOverlay = vi.mocked(useOverlay);

function overlayValue(
  collapsed: boolean,
  collapse = vi.fn(),
  settings: Partial<OverlaySettings> = {},
): OverlayContextValue {
  return makeOverlayValue({
    collapsed,
    collapse,
    settings: {
      ...baseOverlaySettings,
      tickerWidgets: ["fps", "cpu", "gpu", "session"],
      panelWidgets: [
        "session",
        "performance",
        "achievements",
        "downloads",
        "notifications",
        "notes",
      ],
      ...settings,
    },
  });
}

function rootOpacity(): string {
  return document.documentElement.style.getPropertyValue("--overlay-opacity");
}

describe("OverlayPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("renders the ticker while collapsed", () => {
    mockOverlay.mockReturnValue(overlayValue(true));
    render(<OverlayPage />);

    expect(screen.getByTestId("overlay-ticker")).toBeInTheDocument();
    expect(screen.queryByTestId("overlay-panel")).toBeNull();
  });

  it("renders the panel while expanded and collapses on Escape", () => {
    const collapse = vi.fn();
    mockOverlay.mockReturnValue(overlayValue(false, collapse));
    render(<OverlayPage />);

    expect(screen.getByTestId("overlay-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("overlay-ticker")).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(collapse).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "ticker", collapsed: true },
    { label: "panel", collapsed: false },
  ])(
    "fades the $label after five seconds and restores it while hovered",
    ({ collapsed }) => {
      mockOverlay.mockReturnValue(
        overlayValue(collapsed, vi.fn(), {
          tickerAutoDimSeconds: 5,
          tickerAutoDimOpacity: 0.25,
        }),
      );
      render(<OverlayPage />);
      const surface = screen.getByTestId("overlay-surface");

      expect(rootOpacity()).toBe("0.900");
      act(() => vi.advanceTimersByTime(5000));
      expect(rootOpacity()).toBe("0.250");

      fireEvent.pointerEnter(surface);
      expect(rootOpacity()).toBe("0.900");
      act(() => vi.advanceTimersByTime(10_000));
      expect(rootOpacity()).toBe("0.900");

      fireEvent.pointerLeave(surface);
      act(() => vi.advanceTimersByTime(4999));
      expect(rootOpacity()).toBe("0.900");
      act(() => vi.advanceTimersByTime(1));
      expect(rootOpacity()).toBe("0.250");
    },
  );

  it("keeps normal opacity when the fade option is disabled", () => {
    mockOverlay.mockReturnValue(
      overlayValue(true, vi.fn(), {
        tickerAutoDimSeconds: 0,
        tickerAutoDimOpacity: 0.25,
      }),
    );
    render(<OverlayPage />);

    act(() => vi.advanceTimersByTime(10_000));
    expect(rootOpacity()).toBe("0.900");
  });
});
