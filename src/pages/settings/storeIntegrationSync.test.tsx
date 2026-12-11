import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Game } from "../../types/game";
import type { SteamSession } from "../../types/steam";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  getGames: vi.fn(),
  addGames: vi.fn(),
  patchGames: vi.fn(),
  removeGames: vi.fn(),
  enqueueEnrichBatch: vi.fn(),
  syncAllAchievements: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: h.showToast }),
}));
vi.mock("../../context/GameContext", () => ({
  useGameActions: () => ({
    getGames: h.getGames,
    addGames: h.addGames,
    patchGames: h.patchGames,
    removeGames: h.removeGames,
    enqueueEnrichBatch: h.enqueueEnrichBatch,
  }),
}));
vi.mock("../../context/AchievementContext", () => ({
  useAchievements: () => ({
    syncAllAchievements: h.syncAllAchievements,
    syncProgress: null,
  }),
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../sync/stores/useStoreSyncProgress", () => ({
  useStoreSyncProgress: () => null,
}));
vi.mock("../../sync/stores/syncStatus", () => ({
  loadStoreSyncStatus: () => null,
  saveStoreSyncStatus: vi.fn(),
  clearStoreSyncStatus: vi.fn(),
}));

import { useEpicIntegration } from "./useEpicIntegration";
import { useGogIntegration } from "./useGogIntegration";
import { useSteamIntegration } from "./useSteamIntegration";

const steamSession: SteamSession = {
  steamId: "76561198000000000",
  apiKey: "key",
};

function game(id: string, name: string, extra: Partial<Game> = {}): Game {
  return {
    id,
    name,
    path: "",
    platform: "Local",
    installed: false,
    playTime: "0h",
    addedAt: 0,
    genres: ["Action"],
    ...extra,
  };
}

function steamEntry(appid: number, name: string, extra = {}) {
  return { appid, name, playtimeForever: 0, ...extra };
}

describe("store integration library actions", () => {
  beforeEach(() => {
    localStorage.clear();
    h.invoke.mockReset().mockImplementation((command: string) =>
      Promise.resolve(
        command === "epic_is_authenticated" || command === "gog_is_authenticated"
          ? false
          : null,
      ),
    );
    h.getGames.mockReset().mockReturnValue([]);
    h.addGames.mockReset();
    h.patchGames.mockReset();
    h.removeGames.mockReset();
    h.enqueueEnrichBatch.mockReset();
    h.syncAllAchievements.mockReset().mockResolvedValue(0);
    h.showToast.mockReset();
  });

  afterEach(() => cleanup());

  it("reads Steam's library snapshot only when syncing and uses the latest rows", async () => {
    const alpha = game("steam-7", "Alpha", {
      platform: "Steam",
      steamAppId: 7,
    });
    h.invoke.mockImplementation((command: string) => {
      if (command === "steam_sync_games") {
        return Promise.resolve({
          success: true,
          gamesSynced: 1,
          playtimeUpdated: 0,
          achievementsSynced: 0,
          syncedGames: [steamEntry(7, "Alpha")],
          installedAppids: [7],
        });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useSteamIntegration());
    // Mount now snapshots the library for the owned-not-installed count;
    // the sync itself must still read the LATEST rows (below).

    h.getGames.mockReturnValue([alpha]);
    await act(async () => {
      await result.current.handleSyncNow(steamSession, { silent: true });
    });

    expect(h.getGames.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.patchGames).toHaveBeenCalledOnce();
    expect(h.patchGames).toHaveBeenCalledWith([
      {
        id: "steam-7",
        patch: {
          installed: true,
          storeLinks: [
            expect.objectContaining({
              store: "steam",
              storeId: "7",
              playtimeMinutes: 0,
              lastSeenAt: expect.any(Number),
            }),
          ],
        },
      },
    ]);
  });

  it("preserves Steam achievement sync with the action-time library plus new games", async () => {
    const existing = game("steam-7", "Existing", {
      platform: "Steam",
      steamAppId: 7,
      installed: true,
    });
    h.getGames.mockReturnValue([existing]);
    h.invoke.mockImplementation((command: string) => {
      if (command === "steam_sync_games") {
        return Promise.resolve({
          success: true,
          gamesSynced: 2,
          playtimeUpdated: 0,
          achievementsSynced: 0,
          syncedGames: [steamEntry(8, "New")],
          installedAppids: [7, 8],
        });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useSteamIntegration());
    act(() => {
      result.current.setSteamSettings((current) => ({
        ...current,
        syncAchievements: true,
      }));
    });
    await act(async () => {
      await result.current.handleSyncNow(steamSession, { silent: true });
    });

    expect(h.syncAllAchievements).toHaveBeenCalledOnce();
    const achievementGames = h.syncAllAchievements.mock.calls[0][0] as Game[];
    expect(achievementGames.map((candidate) => candidate.id)).toEqual([
      "steam-7",
      "steam-8",
    ]);
    expect(h.addGames).toHaveBeenCalledOnce();
  });

  it("batches Steam patches and removes only genuinely uninstalled entries", async () => {
    const library = [
      game("steam-10", "Ten", { platform: "Steam", steamAppId: 10, installed: true, path: "old.exe" }),
      game("steam-20", "Twenty", { platform: "Steam", steamAppId: 20, installed: true, playTime: "0h" }),
      game("steam-30", "Thirty", { platform: "Steam", steamAppId: 30, installed: true }),
      game("steam-40", "Forty", { platform: "Steam", steamAppId: 40, installed: true }),
    ];
    h.getGames.mockReturnValue(library);
    h.invoke.mockImplementation((command: string) => {
      if (command === "steam_sync_games") {
        return Promise.resolve({
          success: true,
          gamesSynced: 4,
          playtimeUpdated: 1,
          achievementsSynced: 0,
          syncedGames: [
            steamEntry(10, "Ten", { exePath: "new.exe" }),
            steamEntry(20, "Twenty", { playtimeForever: 120 }),
            steamEntry(30, "Thirty"),
            steamEntry(40, "Forty"),
          ],
          installedAppids: [10, 20],
          manifestAppids: [30],
        });
      }
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useSteamIntegration());
    await act(async () => {
      await result.current.handleSyncNow(steamSession, { silent: true });
    });

    expect(h.patchGames).toHaveBeenCalledOnce();
    expect(h.patchGames.mock.calls[0][0].map((patch: { id: string }) => patch.id)).toEqual([
      "steam-10",
      "steam-20",
      "steam-30",
    ]);
    expect(h.removeGames).toHaveBeenCalledOnce();
    const predicate = h.removeGames.mock.calls[0][0] as (candidate: Game) => boolean;
    expect(library.filter(predicate).map((candidate) => candidate.id)).toEqual([
      "steam-40",
    ]);
  });

  it("batches Epic patches and preserves complete-library removal guards", async () => {
    const library = [
      game("epic-a", "Alpha", { platform: "Epic", epicNamespace: "ns", epicCatalogItemId: "a", path: "old" }),
      game("epic-b", "Beta", { platform: "Epic", epicNamespace: "ns", epicCatalogItemId: "b", installed: true }),
      game("epic-old", "Old", { platform: "Epic", epicNamespace: "ns", epicCatalogItemId: "old", installed: true }),
    ];
    h.getGames.mockReturnValue(library);
    h.invoke.mockImplementation((command: string) => {
      if (command === "epic_sync_library") {
        return Promise.resolve({
          success: true,
          gamesImported: 2,
          gamesSkipped: 0,
          errors: [],
          lastSync: 100,
          libraryComplete: true,
          syncedGames: [
            { id: "a", title: "Alpha", namespace: "ns", catalogItemId: "a", isInstalled: true, installPath: "new" },
            { id: "b", title: "Beta", namespace: "ns", catalogItemId: "b", isInstalled: true, playtimeMinutes: 60 },
          ],
        });
      }
      return Promise.resolve(false);
    });

    const { result } = renderHook(() => useEpicIntegration());
    await act(async () => {
      await result.current.handleEpicSync({ silent: true });
    });

    expect(h.patchGames).toHaveBeenCalledOnce();
    expect(h.patchGames.mock.calls[0][0].map((patch: { id: string }) => patch.id)).toEqual([
      "epic-a",
      "epic-b",
    ]);
    // First complete-sync miss only snapshots the row (tombstone grace):
    // removal happens on the second consecutive complete miss.
    expect(h.removeGames).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.handleEpicSync({ silent: true });
    });
    expect(h.removeGames).toHaveBeenCalledOnce();
    const predicate = h.removeGames.mock.calls[0][0] as (candidate: Game) => boolean;
    expect(library.filter(predicate).map((candidate) => candidate.id)).toEqual([
      "epic-old",
    ]);
  });

  it("batches GOG patches and preserves complete-library removal guards", async () => {
    const library = [
      game("gog-a", "Alpha", { platform: "GOG", gogGameId: "a", path: "old" }),
      game("gog-b", "Beta", { platform: "GOG", gogGameId: "b", installed: true }),
      game("gog-old", "Old", { platform: "GOG", gogGameId: "old", installed: true }),
    ];
    h.getGames.mockReturnValue(library);
    h.invoke.mockImplementation((command: string) => {
      if (command === "gog_sync_library") {
        return Promise.resolve({
          success: true,
          gamesImported: 2,
          gamesSkipped: 0,
          errors: [],
          lastSync: 100,
          libraryComplete: true,
          syncedGames: [
            { id: "a", title: "Alpha", gogGameId: "a", isInstalled: true, installPath: "new" },
            { id: "b", title: "Beta", gogGameId: "b", isInstalled: true, playtimeMinutes: 60 },
          ],
        });
      }
      return Promise.resolve(false);
    });

    const { result } = renderHook(() => useGogIntegration());
    await act(async () => {
      await result.current.handleGogSync({ silent: true });
    });

    expect(h.patchGames).toHaveBeenCalledOnce();
    expect(h.patchGames.mock.calls[0][0].map((patch: { id: string }) => patch.id)).toEqual([
      "gog-a",
      "gog-b",
    ]);
    // First complete-sync miss only snapshots the row (tombstone grace):
    // removal happens on the second consecutive complete miss.
    expect(h.removeGames).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.handleGogSync({ silent: true });
    });
    expect(h.removeGames).toHaveBeenCalledOnce();
    const predicate = h.removeGames.mock.calls[0][0] as (candidate: Game) => boolean;
    expect(library.filter(predicate).map((candidate) => candidate.id)).toEqual([
      "gog-old",
    ]);
  });
});
