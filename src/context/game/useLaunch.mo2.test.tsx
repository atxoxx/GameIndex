import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import type { Mo2Instance } from "../../types/mo2";
import { useLaunch } from "./useLaunch";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("../SplashContext", () => ({ isSplashEnabled: () => false }));

const instance: Mo2Instance = {
  id: "mo2-1",
  name: "Skyrim MO2",
  instancePath: "C:\\MO2",
  moExePath: "C:\\MO2\\ModOrganizer.exe",
  isPortable: true,
  modsDir: "C:\\MO2\\mods",
  profilesDir: "C:\\MO2\\profiles",
  overwriteDir: "C:\\MO2\\overwrite",
  selectedProfile: "Campaign",
  profiles: ["Campaign"],
  customExecutables: [{ title: "Skyrim", path: "C:\\Games\\Skyrim\\SkyrimSE.exe" }],
  relevance: 100,
};

const game = {
  id: "g1",
  name: "Skyrim",
  path: "C:\\Games\\Skyrim\\SkyrimSE.exe",
  platform: "local",
} as unknown as Game;

function makeOptions() {
  const showToast = vi.fn();
  const splash = {
    record: null,
    open: vi.fn(),
    close: vi.fn(),
    updateStatus: vi.fn(),
    inline: false,
  };
  return {
    setGames: vi.fn(),
    runningGameIds: [] as string[],
    setRunningGameIds: vi.fn(),
    splash: splash as never,
    showToast,
    t: (key: string) => key,
  };
}

describe("useLaunch MO2 lazy configuration", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      switch (command) {
        case "mo2_detect_instances":
          return [instance];
        case "mo2_resolve_instance":
          return instance;
        case "mo2_launch_game":
        case "launch_game":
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

  it("loads the saved MO2 configuration on the first launch and launches through MO2", async () => {
    localStorage.setItem(
      "gamelib_mo2_launch_g1",
      JSON.stringify({
        enabled: true,
        instancePath: "C:\\MO2",
        profile: "Campaign",
        executable: "Skyrim",
      }),
    );

    const options = makeOptions();
    const { result } = renderHook(() => useLaunch(options));

    await act(async () => {
      await result.current.launchGame(game);
    });

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "mo2_launch_game",
        expect.objectContaining({
          gameId: "g1",
          instancePath: "C:\\MO2",
          profileName: "Campaign",
        }),
      ),
    );
    expect(invokeMock).not.toHaveBeenCalledWith(
      "launch_game",
      expect.anything(),
    );
    expect(options.showToast).toHaveBeenCalledWith(
      "gameContext.launchedMo2",
      "success",
    );
  });

  it("does not launch a second process for a double click during the lazy load", async () => {
    const options = makeOptions();
    const { result } = renderHook(() => useLaunch(options));

    await act(async () => {
      const first = result.current.launchGame(game);
      const second = result.current.launchGame(game);
      await Promise.all([first, second]);
    });

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "launch_game",
        expect.objectContaining({ gameId: "g1" }),
      ),
    );
    const launches = invokeMock.mock.calls.filter(
      ([command]) => command === "launch_game" || command === "mo2_launch_game",
    );
    expect(launches).toHaveLength(1);
  });
});
