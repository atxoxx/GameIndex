import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const h = vi.hoisted(() => ({
  hydrated: false,
  invoke: vi.fn(),
  logBootReady: vi.fn(),
  markShellRevealed: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("../context/GameContext", () => ({
  useGamesHydrated: () => h.hydrated,
}));
vi.mock("../utils/bootPerf", () => ({ logBootReady: h.logBootReady }));
vi.mock("../utils/reveal", () => ({
  markShellRevealed: h.markShellRevealed,
}));

import WindowReveal from "./WindowReveal";

describe("WindowReveal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.hydrated = false;
    h.invoke.mockReset().mockResolvedValue(undefined);
    h.logBootReady.mockReset();
    h.markShellRevealed.mockReset();
    // Exercise the timer cap rather than jsdom's animation-frame scheduling.
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("marks the shell revealed only after close_splashscreen settles", async () => {
    const { rerender } = render(<WindowReveal />);
    expect(h.invoke).not.toHaveBeenCalled();

    act(() => {
      h.hydrated = true;
    });
    rerender(<WindowReveal />);
    await act(async () => {
      vi.advanceTimersByTime(250);
      await Promise.resolve();
    });

    expect(h.invoke).toHaveBeenCalledWith("close_splashscreen");
    expect(h.markShellRevealed).toHaveBeenCalledOnce();
    expect(h.invoke.mock.invocationCallOrder[0]).toBeLessThan(
      h.markShellRevealed.mock.invocationCallOrder[0],
    );
  });

  it("waits for a pending close request before marking revealed", async () => {
    let resolveClose!: () => void;
    h.invoke.mockReturnValue(new Promise<void>((resolve) => {
      resolveClose = resolve;
    }));
    render(<WindowReveal />);

    await act(async () => {
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
    });
    expect(h.invoke).toHaveBeenCalledOnce();
    expect(h.markShellRevealed).not.toHaveBeenCalled();

    await act(async () => {
      resolveClose();
      await Promise.resolve();
    });
    expect(h.markShellRevealed).toHaveBeenCalledOnce();
  });

  it("marks revealed after an expected browser/no-shell rejection", async () => {
    h.invoke.mockRejectedValue(new Error("outside the Electron shell"));
    render(<WindowReveal />);

    await act(async () => {
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
    });

    expect(h.markShellRevealed).toHaveBeenCalledOnce();
  });

  it("reveals through the safety fallback when hydration never settles", async () => {
    render(<WindowReveal />);

    act(() => {
      vi.advanceTimersByTime(5999);
    });
    expect(h.markShellRevealed).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(h.invoke).toHaveBeenCalledWith("close_splashscreen");
    expect(h.markShellRevealed).toHaveBeenCalledOnce();
  });

  it("never invokes the splash close or reveal mark twice", async () => {
    render(<WindowReveal />);

    await act(async () => {
      vi.advanceTimersByTime(6000);
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
    });

    expect(h.invoke).toHaveBeenCalledOnce();
    expect(h.markShellRevealed).toHaveBeenCalledOnce();
  });
});
