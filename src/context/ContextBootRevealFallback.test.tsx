import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { ActivityProvider } from "./ActivityContext";
import { AchievementProvider } from "./AchievementContext";
import { SettingsProvider } from "./SettingsContext";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("./GameContext", () => ({ useGames: () => ({ games: [] }) }));
vi.mock("./ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("./LanguageContext", () => ({ useLanguage: () => ({ t: (key: string) => key }) }));

function commandCalls(command: string) {
  return invokeMock.mock.calls.filter(([name]) => name === command);
}

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case "get_sessions":
        return [{
          id: 1,
          gameId: "g1",
          gameName: "Alpha",
          startedAt: 1_700_000_000_000,
          endedAt: 1_700_000_060_000,
          elapsedSeconds: 60,
          avgFps: null,
          avgCpu: null,
          avgGpu: null,
          avgRam: null,
          metricsJson: null,
        }];
      case "detect_gpus":
        return [];
      case "get_system_ram_gb":
        return 16;
      case "get_achievement_overview":
        return {
          summaries: {},
          stats: null,
          monthly: [],
          yearly: [],
          recentUnlocks: [],
          rarestUnlocks: [],
          perfectGames: [],
          nearCompletion: [],
        };
      case "achievement_links_list":
      case "set_local_achievements_enabled":
      case "set_accent_color":
        return null;
      case "get_platform":
        return "windows";
      case "get_launcher_settings":
        return {
          closeToTrayEnabled: false,
          minimizeOnLaunchEnabled: false,
          restoreOnExitEnabled: false,
          disableElevationPrompts: false,
          startupSplashEnabled: true,
        };
      case "is_autostart_enabled":
        return false;
      default:
        return undefined;
    }
  });
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("hot-context reveal fallback", () => {
  it("runs every deferred boot IPC lane when shell reveal never arrives", async () => {
    render(
      <>
        <ActivityProvider>
          <span />
        </ActivityProvider>
        <AchievementProvider>
          <span />
        </AchievementProvider>
        <SettingsProvider>
          <span />
        </SettingsProvider>
      </>,
    );

    const deferredCommands = [
      "get_sessions",
      "detect_gpus",
      "get_system_ram_gb",
      "get_achievement_overview",
      "achievement_links_list",
      "set_local_achievements_enabled",
      "set_accent_color",
      "set_discord_presence_enabled",
    ];
    for (const command of deferredCommands) {
      expect(commandCalls(command)).toHaveLength(0);
    }

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6499);
    });
    for (const command of deferredCommands) {
      expect(commandCalls(command)).toHaveLength(0);
    }

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    for (const command of deferredCommands) {
      expect(commandCalls(command)).toHaveLength(1);
    }
  });
});
