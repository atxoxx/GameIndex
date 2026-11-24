import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import { useLaunch } from "./useLaunch";

// Simulates a failed on-demand chunk load (offline cache, stale build, ...).
vi.mock("../../utils/mo2Storage", () => {
  throw new Error("simulated MO2 configuration chunk failure");
});

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("../SplashContext", () => ({ isSplashEnabled: () => false }));

const game = {
  id: "g2",
  name: "Oblivion",
  path: "C:\\Games\\Oblivion\\Oblivion.exe",
  platform: "local",
} as unknown as Game;

function makeOptions() {
  return {
    setGames: vi.fn(),
    runningGameIds: [] as string[],
    setRunningGameIds: vi.fn(),
    splash: {
      record: null,
      open: vi.fn(),
      close: vi.fn(),
      updateStatus: vi.fn(),
      inline: false,
    } as never,
    showToast: vi.fn(),
    t: (key: string) => key,
  };
}

describe("useLaunch MO2 lazy configuration fallback", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      switch (command) {
        case "launch_game":
        case "mo2_launch_game":
          return "started";
        default:
          return undefined;
      }
    });
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("still performs a normal launch when the configuration chunk cannot load", async () => {
    // A saved entry is what makes the launch try to load the helper chunk.
    localStorage.setItem(
      "gamelib_mo2_launch_g2",
      JSON.stringify({ enabled: false }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const options = makeOptions();
    const { result } = renderHook(() => useLaunch(options));

    await act(async () => {
      await result.current.launchGame(game);
    });

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "launch_game",
        expect.objectContaining({ gameId: "g2" }),
      ),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("MO2 launch helpers could not be loaded"),
      expect.any(Error),
    );
  });

  it("aborts an explicit MO2 launch with a clear error instead of claiming the instance is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const options = makeOptions();
    const explicitGame = {
      ...game,
      mo2LaunchEnabled: true,
    } as unknown as Game;
    const { result } = renderHook(() => useLaunch(options));

    await act(async () => {
      await result.current.launchGame(explicitGame);
    });

    expect(options.showToast).toHaveBeenCalledWith(
      "mods.mo2.configUnavailable",
      "error",
    );
    expect(options.showToast).not.toHaveBeenCalledWith(
      "mods.mo2.instanceMissing",
      "error",
    );
    expect(options.setRunningGameIds).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalledWith(
      "mo2_detect_instances",
      expect.anything(),
    );
    expect(invokeMock).not.toHaveBeenCalledWith(
      "mo2_launch_game",
      expect.anything(),
    );
    expect(invokeMock).not.toHaveBeenCalledWith(
      "launch_game",
      expect.anything(),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("MO2 launch helpers could not be loaded"),
      expect.any(Error),
    );
  });
});
