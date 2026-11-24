import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useHumbleIntegration } from "./useHumbleIntegration";
import { useRockstarIntegration } from "./useRockstarIntegration";
import { useUplayIntegration } from "./useUplayIntegration";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  addGames: vi.fn(),
  updateGame: vi.fn(),
  getGame: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../../context/GameContext", () => ({
  useGameActions: () => ({
    addGames: h.addGames,
    updateGame: h.updateGame,
    getGame: h.getGame,
    getGames: () => [],
  }),
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

const integrations = [
  { name: "Humble", hook: useHumbleIntegration, command: "humble_is_authenticated" },
  { name: "Rockstar", hook: useRockstarIntegration, command: "rockstar_detect_client" },
  { name: "Uplay", hook: useUplayIntegration, command: "uplay_detect_client" },
] as const;

describe("local Settings integration activation", () => {
  beforeEach(() => {
    localStorage.clear();
    h.invoke.mockReset().mockImplementation((command: string) => {
      if (command.endsWith("is_authenticated")) return Promise.resolve(false);
      if (command.endsWith("detect_client")) {
        return Promise.resolve({ clientInstalled: false, clientPath: "" });
      }
      if (command === "humble_get_settings") {
        return Promise.resolve({
          connectAccount: false,
          ignoreThirdPartyStoreGames: true,
          importThirdPartyDrmFree: false,
          importGeneralLibrary: true,
          importGameExtras: false,
          importTroveGames: false,
          launchViaHumbleApp: true,
        });
      }
      if (command === "uplay_get_settings") {
        return Promise.resolve({
          importInstalledGames: true,
          importUninstalledGames: false,
        });
      }
      return Promise.resolve(null);
    });
    h.getGame.mockReset();
  });

  it.each(integrations)(
    "$name probes immediately by default for direct consumers",
    async ({ hook, command }) => {
      renderHook(() => hook());
      await waitFor(() => expect(h.invoke).toHaveBeenCalledWith(command));
    },
  );

  it.each(integrations)(
    "$name stays idle until Settings marks it active",
    async ({ hook, command }) => {
      const { rerender } = renderHook(({ active }) => hook(active), {
        initialProps: { active: false },
      });

      await act(async () => {});
      expect(h.invoke).not.toHaveBeenCalled();

      rerender({ active: true });
      await waitFor(() => expect(h.invoke).toHaveBeenCalledWith(command));
    },
  );
});
