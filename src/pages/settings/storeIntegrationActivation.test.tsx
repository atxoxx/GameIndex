import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  loadStatus: vi.fn(() => null),
  getGames: vi.fn(() => []),
  addGames: vi.fn(),
  patchGames: vi.fn(),
  removeGames: vi.fn(),
  enqueueEnrichBatch: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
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
  useAchievements: () => ({ syncAllAchievements: vi.fn(), syncProgress: null }),
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../sync/stores/useStoreSyncProgress", () => ({
  useStoreSyncProgress: () => null,
}));
vi.mock("../../sync/stores/syncStatus", () => ({
  loadStoreSyncStatus: h.loadStatus,
  saveStoreSyncStatus: vi.fn(),
  clearStoreSyncStatus: vi.fn(),
}));

import { useEpicIntegration } from "./useEpicIntegration";
import { useGogIntegration } from "./useGogIntegration";
import { useSteamIntegration } from "./useSteamIntegration";

const integrations = [
  { name: "Steam", hook: useSteamIntegration, command: "steam_get_session" },
  { name: "Epic", hook: useEpicIntegration, command: "epic_is_authenticated" },
  { name: "GOG", hook: useGogIntegration, command: "gog_is_authenticated" },
] as const;

describe("store integration activation", () => {
  beforeEach(() => {
    localStorage.clear();
    h.invoke.mockReset().mockImplementation((command: string) =>
      Promise.resolve(
        command === "epic_is_authenticated" || command === "gog_is_authenticated"
          ? false
          : null,
      ),
    );
    h.loadStatus.mockClear();
    h.getGames.mockReset().mockReturnValue([]);
    h.addGames.mockReset();
    h.patchGames.mockReset();
    h.removeGames.mockReset();
    h.enqueueEnrichBatch.mockReset();
  });

  it.each(integrations)(
    "$name probes immediately by default for direct Settings use",
    async ({ name, hook, command }) => {
      renderHook(() => hook());

      await waitFor(() =>
        expect(h.invoke).toHaveBeenCalledWith(command),
      );
      expect(h.loadStatus).toHaveBeenCalledOnce();
      // Steam snapshots the library on mount for its owned-not-installed
      // count; Epic/GOG must not read the library until a sync runs.
      if (name !== "Steam") {
        expect(h.getGames).not.toHaveBeenCalled();
      }
    },
  );

  it.each(integrations)(
    "$name keeps auth and status hydration inactive until requested",
    async ({ hook, command }) => {
      const { rerender } = renderHook(({ active }) => hook(active), {
        initialProps: { active: false },
      });

      expect(h.invoke).not.toHaveBeenCalled();
      expect(h.loadStatus).not.toHaveBeenCalled();

      rerender({ active: true });

      await waitFor(() =>
        expect(h.invoke).toHaveBeenCalledWith(command),
      );
      expect(h.loadStatus).toHaveBeenCalledOnce();
    },
  );
});
