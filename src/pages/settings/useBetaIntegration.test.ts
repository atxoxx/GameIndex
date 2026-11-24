import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

import {
  BETA_INTEGRATION_AVAILABILITY,
  betaCommand,
  isBetaIntegrationAvailable,
  toLibGames,
  useBetaIntegration,
} from "./useBetaIntegration";
import type { BetaSyncedGame, BetaStoreKey } from "../../types/betaStores";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../../context/GameContext", () => ({
  useGameActions: () => ({ addGames: vi.fn(), getGame: vi.fn() }),
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;

describe("betaCommand", () => {
  it("prefixes the command with the store key", () => {
    expect(betaCommand("battlenet", "start_login")).toBe("battlenet_start_login");
    expect(betaCommand("itch", "sync_library")).toBe("itch_sync_library");
  });
});

describe("beta integration availability", () => {
  afterEach(() => {
    BETA_INTEGRATION_AVAILABILITY.ea = false;
    invokeMock.mockReset();
  });

  it("marks every stubbed store unavailable", () => {
    const keys: BetaStoreKey[] = ["battlenet", "ea", "xbox", "itch"];
    for (const key of keys) {
      expect(BETA_INTEGRATION_AVAILABILITY[key]).toBe(false);
      expect(isBetaIntegrationAvailable(key)).toBe(false);
    }
  });

  it("skips backend calls and keeps connect/sync inert for stubbed stores", async () => {
    invokeMock.mockReset();

    const { result } = renderHook(() => useBetaIntegration("ea", "EA"));
    await act(async () => {});

    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.current.auth.isAuthenticated).toBe(false);

    await act(async () => {
      await result.current.handleLogin();
      await result.current.handleSync();
    });

    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.current.isLoggingIn).toBe(false);
    expect(result.current.isSyncing).toBe(false);
    expect(result.current.syncResult).toBeNull();
  });

  it("keeps an available beta store idle until Settings marks it active", async () => {
    BETA_INTEGRATION_AVAILABILITY.ea = true;
    invokeMock.mockImplementation((command: string) =>
      Promise.resolve(command === "ea_get_settings" ? {} : false)
    );

    const { rerender } = renderHook(
      ({ active }) => useBetaIntegration("ea", "EA", active),
      { initialProps: { active: false } },
    );

    await act(async () => {});
    expect(invokeMock).not.toHaveBeenCalled();

    rerender({ active: true });
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("ea_is_authenticated")
    );
  });

  it("probes immediately by default for direct consumers", async () => {
    BETA_INTEGRATION_AVAILABILITY.ea = true;
    invokeMock.mockImplementation((command: string) =>
      Promise.resolve(command === "ea_get_settings" ? {} : false)
    );

    renderHook(() => useBetaIntegration("ea", "EA"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("ea_is_authenticated")
    );
  });
});

describe("toLibGames", () => {
  it("maps synced entries into library games", () => {
    const entries: BetaSyncedGame[] = [
      {
        id: "battlenet-wow",
        title: "World of Warcraft",
        isInstalled: false,
        installPath: "",
        playtimeMinutes: 120,
      },
    ];
    const games = toLibGames(entries, "Battle.net");
    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({
      id: "battlenet-wow",
      name: "World of Warcraft",
      platform: "Battle.net",
      installed: false,
    });
  });

  it("carries install path and installed flag through", () => {
    const games = toLibGames(
      [
        {
          id: "itch-1",
          title: "Indie Gem",
          isInstalled: true,
          installPath: "C:/games/indie",
        },
      ],
      "itch.io"
    );
    expect(games[0].path).toBe("C:/games/indie");
    expect(games[0].installed).toBe(true);
  });

  it("returns an empty list for missing entries", () => {
    expect(toLibGames(undefined, "Xbox")).toEqual([]);
  });

  it("drops entries without an id", () => {
    expect(
      toLibGames([{ id: "", title: "Broken", isInstalled: false }], "Xbox")
    ).toEqual([]);
  });
});
