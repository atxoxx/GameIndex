import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  __resetAnimatedGridArtForTests,
  useAnimatedGridArt,
} from "./useAnimatedGridArt";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

describe("useAnimatedGridArt", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    __resetAnimatedGridArtForTests();
  });

  afterEach(cleanup);

  it("requests the animated grid only once the card is hovered, then caches it", async () => {
    invokeMock.mockResolvedValue("https://cdn.example/animated.webp");

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useAnimatedGridArt(620, "Portal 2", enabled),
      { initialProps: { enabled: false } },
    );

    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.current).toBeNull();

    rerender({ enabled: true });
    await waitFor(() =>
      expect(result.current).toBe("https://cdn.example/animated.webp"),
    );
    expect(invokeMock).toHaveBeenCalledWith("sgdb_get_animated_grid", {
      steamAppId: 620,
      gameName: "Portal 2",
    });

    // Leaving and re-entering the card reuses the session cache.
    rerender({ enabled: false });
    rerender({ enabled: true });
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the game name when there is no Steam app id", async () => {
    invokeMock.mockResolvedValue(null);

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useAnimatedGridArt(null, "Some Epic Game", enabled),
      { initialProps: { enabled: false } },
    );

    rerender({ enabled: true });
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("sgdb_get_animated_grid", {
        steamAppId: null,
        gameName: "Some Epic Game",
      }),
    );
    expect(result.current).toBeNull();
  });

  it("does not hammer the provider after a failed lookup", async () => {
    invokeMock.mockRejectedValue(new Error("offline"));

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useAnimatedGridArt(730, "Counter-Strike 2", enabled),
      { initialProps: { enabled: true } },
    );
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));

    rerender({ enabled: false });
    rerender({ enabled: true });
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
