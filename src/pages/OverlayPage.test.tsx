import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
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
  default: () => <div className="overlay-ticker" data-testid="overlay-ticker" />,
}));
vi.mock("../components/overlay/OverlayPanel", () => ({
  default: () => <div className="overlay-panel" data-testid="overlay-panel" />,
}));

const mockOverlay = vi.mocked(useOverlay);
const mockedInvoke = vi.mocked(invoke);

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

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("OverlayPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedInvoke.mockResolvedValue(false);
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
    expect(document.querySelector(".overlay-surface")).toBeNull();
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
    async ({ collapsed }) => {
      mockOverlay.mockReturnValue(
        overlayValue(collapsed, vi.fn(), {
          tickerAutoDimSeconds: 5,
          tickerAutoDimOpacity: 0.25,
        }),
      );
      render(<OverlayPage />);
      const overlayRoot = screen.getByTestId(
        collapsed ? "overlay-ticker" : "overlay-panel",
      );

      expect(rootOpacity()).toBe("0.900");
      await advance(5000);
      expect(rootOpacity()).toBe("0.250");

      fireEvent.pointerOver(overlayRoot);
      expect(rootOpacity()).toBe("0.900");
      await advance(10_000);
      expect(rootOpacity()).toBe("0.900");

      fireEvent.pointerOut(overlayRoot, { relatedTarget: null });
      await advance(4999);
      expect(rootOpacity()).toBe("0.900");
      await advance(1);
      expect(rootOpacity()).toBe("0.250");
    },
  );

  it("uses native window opacity when the platform supports it", async () => {
    mockedInvoke.mockResolvedValue(true);
    mockOverlay.mockReturnValue(
      overlayValue(true, vi.fn(), {
        opacity: 0.9,
        tickerAutoDimSeconds: 5,
        tickerAutoDimOpacity: 0.45,
      }),
    );
    render(<OverlayPage />);

    await advance(5000);

    expect(mockedInvoke).toHaveBeenLastCalledWith("overlay_set_opacity", {
      opacity: 0.5,
    });
    expect(rootOpacity()).toBe("0.900");
  });

  it("never hides the overlay, even with a legacy idle-hide value", async () => {
    mockOverlay.mockReturnValue(
      overlayValue(true, vi.fn(), {
        tickerAutoDimSeconds: 5,
        tickerAutoDimOpacity: 0.4,
        tickerAutoHideSeconds: 5,
      }),
    );
    render(<OverlayPage />);

    await advance(10_000);

    expect(rootOpacity()).toBe("0.400");
    expect(screen.getByTestId("overlay-ticker")).toBeInTheDocument();
    expect(mockedInvoke).not.toHaveBeenCalledWith("overlay_hide");
  });

  it("keeps normal opacity when the fade option is disabled", async () => {
    mockOverlay.mockReturnValue(
      overlayValue(true, vi.fn(), {
        tickerAutoDimSeconds: 0,
        tickerAutoDimOpacity: 0.25,
      }),
    );
    render(<OverlayPage />);

    await advance(10_000);
    expect(rootOpacity()).toBe("0.900");
  });
});
