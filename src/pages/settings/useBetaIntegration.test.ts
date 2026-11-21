import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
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
  useGames: () => ({ games: [], addGames: vi.fn() }),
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
