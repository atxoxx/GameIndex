import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  AchievementProvider,
  useAchievementOverview,
  useAchievementSync,
  useAchievements,
} from "./AchievementContext";
import type { AchievementOverview, BatchSyncResult, Game, GameAchievementData } from "../types/game";

const { invokeMock, revealTasks, afterShellRevealedMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  revealTasks: [] as Array<() => void>,
  afterShellRevealedMock: vi.fn((task: () => void) => {
    revealTasks.push(task);
    return () => {
      const index = revealTasks.indexOf(task);
      if (index >= 0) revealTasks.splice(index, 1);
    };
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("./GameContext", () => ({ useGames: () => ({ games: [] }) }));
vi.mock("./ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("./LanguageContext", () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
vi.mock("../utils/reveal", () => ({ afterShellRevealed: afterShellRevealedMock }));

const overviewFixture: AchievementOverview = {
  summaries: {},
  stats: {
    total: 0,
    unlocked: 0,
    overallPct: 0,
    perfectGames: 0,
    gamesWithData: 0,
    avgCompletion: 0,
    gamerscoreEarned: 0,
    gamerscoreTotal: 0,
    bySource: { steam: 0, retro: 0, manual: 0, gog: 0, epic: 0 },
    rarityTotal: { common: 0, uncommon: 0, rare: 0, ultra_rare: 0 },
    rarityUnlocked: { common: 0, uncommon: 0, rare: 0, ultra_rare: 0 },
  },
  monthly: [],
  yearly: [],
  recentUnlocks: [],
  rarestUnlocks: [],
  perfectGames: [],
  nearCompletion: [],
};

function makeGame(id: string, steamAppId: number, platform = "Steam"): Game {
  return {
    id,
    name: `Game ${id}`,
    path: `C:/games/${id}.exe`,
    platform,
    installed: true,
    playTime: "0h",
    addedAt: 1,
    steamAppId,
  };
}

function makeAchievementData(steamAppId: number): GameAchievementData {
  return {
    steamAppId,
    achievements: [],
    total: 0,
    unlocked: 0,
    locked: 0,
  };
}

const achievementsRef: { current: ReturnType<typeof useAchievements> | null } = { current: null };
const overviewRef: { current: ReturnType<typeof useAchievementOverview> | null } = { current: null };
const syncRef: { current: ReturnType<typeof useAchievementSync> | null } = { current: null };

function Probe() {
  achievementsRef.current = useAchievements();
  overviewRef.current = useAchievementOverview();
  syncRef.current = useAchievementSync();
  return null;
}

function renderAchievements() {
  return render(
    <AchievementProvider>
      <Probe />
    </AchievementProvider>,
  );
}

function commandCalls(command: string) {
  return invokeMock.mock.calls.filter(([name]) => name === command);
}

beforeEach(() => {
  localStorage.clear();
  revealTasks.length = 0;
  afterShellRevealedMock.mockClear();
  invokeMock.mockReset();
  achievementsRef.current = null;
  overviewRef.current = null;
  syncRef.current = null;
  invokeMock.mockImplementation(async (command: string, args?: { steamAppId?: number; entries?: unknown[] }) => {
    switch (command) {
      case "steam_get_session":
        return { steamId: "76561198000000001", apiKey: "test-key" };
      case "fetch_achievements":
        return makeAchievementData(args?.steamAppId ?? 0);
      case "get_achievement_overview":
        return overviewFixture;
      case "achievement_links_list":
        return {};
      case "save_achievement":
        return null;
      case "save_achievements_batch":
        return args?.entries?.length ?? 0;
      default:
        return null;
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AchievementContext boot hydration", () => {
  it("waits for shell reveal before loading the overview", async () => {
    renderAchievements();

    expect(afterShellRevealedMock).toHaveBeenCalledWith(expect.any(Function), 2500);
    expect(commandCalls("get_achievement_overview")).toHaveLength(0);

    await act(async () => {
      for (const task of revealTasks.splice(0)) task();
      await Promise.resolve();
    });

    expect(commandCalls("get_achievement_overview")).toHaveLength(1);
    expect(overviewRef.current?.overview).toBe(overviewFixture);
  });

  it("holds achievement links and watcher boot IPC behind shell reveal", async () => {
    renderAchievements();

    expect(commandCalls("achievement_links_list")).toHaveLength(0);
    expect(commandCalls("set_local_achievements_enabled")).toHaveLength(0);

    await act(async () => {
      for (const task of revealTasks.splice(0)) task();
      await Promise.resolve();
    });

    expect(commandCalls("achievement_links_list")).toHaveLength(1);
    expect(commandCalls("set_local_achievements_enabled")).toEqual([
      ["set_local_achievements_enabled", { enabled: true }],
    ]);
  });

  it("keeps user-triggered achievement setting writes immediate", () => {
    renderAchievements();

    act(() => {
      achievementsRef.current!.updateSettings({ localAchievementsEnabled: false });
    });

    expect(commandCalls("set_local_achievements_enabled")).toEqual([
      ["set_local_achievements_enabled", { enabled: false }],
    ]);
  });

  it("keeps the overview surface stable when only achievement settings change", () => {
    renderAchievements();
    const overviewSurface = overviewRef.current;

    act(() => {
      achievementsRef.current!.updateSettings({ notifyOnUnlock: false });
    });

    expect(overviewRef.current).toBe(overviewSurface);
    expect(syncRef.current?.settings.notifyOnUnlock).toBe(false);
  });
});

describe("AchievementContext persistence", () => {
  it("keeps single-game syncs on save_achievement", async () => {
    renderAchievements();

    await act(async () => {
      await achievementsRef.current!.syncGameAchievements("g1", 101);
    });

    expect(commandCalls("save_achievement")).toHaveLength(1);
    expect(commandCalls("save_achievements_batch")).toHaveLength(0);
    expect(commandCalls("save_achievement")[0][1]).toEqual({
      gameId: "g1",
      data: expect.any(String),
    });
  });

  it("commits whole-library Steam syncs in bounded atomic batches", async () => {
    vi.useFakeTimers();
    invokeMock.mockImplementation(async (command: string, args?: { steamAppId?: number; entries?: unknown[] }) => {
      if (command === "steam_get_session") {
        return { steamId: "76561198000000001", apiKey: "test-key" };
      }
      if (command === "fetch_achievements") {
        if (args?.steamAppId === 5) throw new Error("temporary Steam failure");
        return makeAchievementData(args?.steamAppId ?? 0);
      }
      if (command === "save_achievements_batch") return args?.entries?.length ?? 0;
      if (command === "get_achievement_overview") return overviewFixture;
      if (command === "achievement_links_list") return {};
      return null;
    });
    renderAchievements();

    const games = Array.from({ length: 21 }, (_, index) => makeGame(`g${index + 1}`, index + 1));
    games.push(makeGame("local", 99, "Local"), makeGame("no-app", 0));

    let syncPromise: Promise<number> | undefined;
    act(() => {
      syncPromise = achievementsRef.current!.syncAllAchievements(games);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 300);
    });
    let count = 0;
    await act(async () => {
      count = (await syncPromise!) ?? 0;
    });

    const batches = commandCalls("save_achievements_batch");
    expect(batches.map(([, args]) => (args as { entries: unknown[] }).entries.length)).toEqual([9, 10, 1]);
    const entries = batches.flatMap(([, args]) => (args as { entries: Array<{ gameId: string; data: string }> }).entries);
    expect(entries.map(({ gameId }) => gameId)).toEqual(
      games.slice(0, 21).filter((game) => game.steamAppId !== 5).map((game) => game.id),
    );
    for (const { gameId, data } of entries) {
      const payload = JSON.parse(data) as GameAchievementData;
      expect(payload.steamAppId).toBe(Number(gameId.slice(1)));
      expect(payload.lastSynced).toEqual(expect.any(Number));
    }
    expect(commandCalls("save_achievement")).toHaveLength(0);
    expect(commandCalls("get_achievement_overview")).toHaveLength(3);
    expect(count).toBe(20);
    expect(syncRef.current?.isSyncing).toBe(false);
    expect(syncRef.current?.syncProgress).toBeNull();
  });

  it.each(["gog", "epic"] as const)("writes all successful %s results in one batch", async (source) => {
    const command = source === "gog" ? "gog_fetch_achievements" : "epic_fetch_achievements";
    const results: BatchSyncResult[] = [
      { gameId: "g1", data: makeAchievementData(101) },
      { gameId: "g2", error: "not installed" },
      { gameId: "g3", data: makeAchievementData(303) },
    ];
    invokeMock.mockImplementation(async (name: string, args?: { entries?: unknown[] }) => {
      if (name === command) return results;
      if (name === "save_achievements_batch") return args?.entries?.length ?? 0;
      if (name === "get_achievement_overview") return overviewFixture;
      return null;
    });
    renderAchievements();

    let returned: BatchSyncResult[] = [];
    await act(async () => {
      returned = source === "gog"
        ? await achievementsRef.current!.syncGogAchievements([{ gameId: "g1" }, { gameId: "g2" }, { gameId: "g3" }])
        : await achievementsRef.current!.syncEpicAchievements([{ gameId: "g1" }, { gameId: "g2" }, { gameId: "g3" }]);
    });

    expect(returned).toBe(results);
    const batches = commandCalls("save_achievements_batch");
    expect(batches).toHaveLength(1);
    const entries = (batches[0][1] as { entries: Array<{ gameId: string; data: string }> }).entries;
    expect(entries.map(({ gameId }) => gameId)).toEqual(["g1", "g3"]);
    expect(commandCalls("save_achievement")).toHaveLength(0);
    expect(commandCalls("get_achievement_overview")).toHaveLength(1);
  });
});
