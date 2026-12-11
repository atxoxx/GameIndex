import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Game } from "../../types/game";
import { useIntegrations } from "./useIntegrations";

const h = vi.hoisted(() => ({
  getGames: vi.fn(),
  removeGames: vi.fn(),
  useGames: vi.fn(),
  showToast: vi.fn(),
  translate: vi.fn((key: string) => key),
}));

vi.mock("../../context/GameContext", () => ({
  useGames: h.useGames,
  useGameActions: () => ({ getGames: h.getGames, removeGames: h.removeGames }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: h.showToast }),
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: h.translate }),
}));
vi.mock("../../sync/stores/StoreSyncContext", () => ({
  useStoreSync: () => ({
    steam: { steamAuth: { isAuthenticated: false } },
    epic: { epicAuth: { isAuthenticated: false } },
    gog: { gogAuth: { isAuthenticated: false } },
  }),
}));
vi.mock("./useHumbleIntegration", () => ({
  useHumbleIntegration: () => ({ humbleAuth: { isAuthenticated: false } }),
}));
vi.mock("./useRockstarIntegration", () => ({
  useRockstarIntegration: () => ({ rockstarClient: { clientInstalled: false } }),
}));
vi.mock("./useUplayIntegration", () => ({
  useUplayIntegration: () => ({ uplayClient: { clientInstalled: false } }),
}));
vi.mock("./useBetaIntegration", () => ({
  useBetaIntegration: () => ({ auth: { isAuthenticated: false } }),
}));

function game(id: string, platform: string): Game {
  return {
    id,
    name: id,
    path: "",
    platform,
    installed: false,
    playTime: "0h",
    addedAt: 0,
  };
}

describe("useIntegrations library snapshot", () => {
  beforeEach(() => {
    h.getGames.mockReset();
    h.removeGames.mockReset();
    h.useGames.mockReset();
    h.showToast.mockReset();
    h.translate.mockReset().mockImplementation((key: string) => key);
  });

  it("counts the latest snapshot without a wide useGames subscription", () => {
    let games = [game("one", "Steam")];
    h.getGames.mockImplementation(() => games);
    h.useGames.mockImplementation(() => {
      throw new Error("wide subscription is not needed for integration counts");
    });

    const { result } = renderHook(() => useIntegrations(false));
    expect(h.useGames).not.toHaveBeenCalled();
    expect(result.current.platformGameCount("Steam")).toBe(1);

    // GameContext replaces the games array immutably on change, and
    // platformGameCount caches against that array identity — so a new
    // snapshot arrives as a new array, not an in-place push on the old one.
    games = [...games, game("two", "Steam"), game("three", "GOG")];
    expect(result.current.platformGameCount("Steam")).toBe(2);
    expect(result.current.platformGameCount("GOG")).toBe(1);
  });

  it("preserves removal count, predicate and success feedback", () => {
    const games = [game("one", "Steam"), game("two", "Steam"), game("three", "GOG")];
    h.getGames.mockReturnValue(games);
    const { result } = renderHook(() => useIntegrations(false));

    act(() => result.current.removeIntegrationGames("Steam"));

    expect(h.removeGames).toHaveBeenCalledOnce();
    const predicate = h.removeGames.mock.calls[0][0] as (value: Game) => boolean;
    expect(predicate(games[0])).toBe(true);
    expect(predicate(games[2])).toBe(false);
    expect(h.translate).toHaveBeenCalledWith("settings.integrations.removedGames", {
      count: 2,
      platform: "Steam",
    });
    expect(h.showToast).toHaveBeenCalledWith(
      "settings.integrations.removedGames",
      "success",
    );
  });
});
