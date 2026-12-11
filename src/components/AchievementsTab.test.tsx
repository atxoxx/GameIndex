import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AchievementsTab from "./AchievementsTab";
import type { Game } from "../types/game";

const { registerAction, registered } = vi.hoisted(() => {
  const registered: { element: HTMLElement; onActivate: () => void }[] = [];
  return {
    registered,
    registerAction: (element: HTMLElement, onActivate: () => void) => {
      registered.push({ element, onActivate });
      return () => {
        const i = registered.findIndex((e) => e.element === element);
        if (i >= 0) registered.splice(i, 1);
      };
    },
  };
});

const {
  syncGameAchievements,
  syncGogAchievements,
  syncEpicAchievements,
  getGameAchievements,
  loadGameAchievements,
  fetchManualSchema,
  linksHolder,
} = vi.hoisted(() => ({
  syncGameAchievements: vi.fn().mockResolvedValue(undefined),
  syncGogAchievements: vi.fn(),
  syncEpicAchievements: vi.fn(),
  getGameAchievements: vi.fn(),
  loadGameAchievements: vi.fn().mockResolvedValue(null),
  fetchManualSchema: vi.fn().mockResolvedValue([]),
  linksHolder: {
    links: {} as Record<
      string,
      { source: string; providerId?: string; displayName?: string }[]
    >,
  },
}));

vi.mock("../hooks/GamepadProvider", () => ({
  useGamepad: () => ({ registerAction }),
  useGamepadActions: () => ({ registerAction }),
}));

vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../context/BigScreenContext", () => ({
  useBigScreen: () => ({ isBigScreen: false }),
}));
vi.mock("../context/GameContext", () => ({
  useGameActions: () => ({ updateGame: vi.fn() }),
  // `useGameAchievementSummary` reads the library only optionally.
  useOptionalGames: () => null,
}));
vi.mock("../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock("../context/AchievementContext", () => ({
  // `useGameAchievementSummary` (used by the tab hero) reads the overview
  // surface; mock it at the pre-load shape with no cached summary.
  useAchievementOverview: () => ({
    overview: null,
    summaries: {},
    stats: null,
    monthly: [],
    recentUnlocks: [],
    rarestUnlocks: [],
    perfectGames: [],
    nearCompletion: [],
    getAchievementSummary: () => null,
    refreshOverview: vi.fn().mockResolvedValue(undefined),
  }),
  useAchievementDetails: () => ({
    getGameAchievements,
    loadGameAchievements,
    links: linksHolder.links,
  }),
  useAchievementActions: () => ({
    syncGameAchievements,
    syncLocalAchievements: vi.fn(),
    syncRetroAchievements: vi.fn(),
    syncManualAchievements: vi.fn().mockResolvedValue(undefined),
    syncGogAchievements,
    syncEpicAchievements,
    removeManualLink: vi.fn(),
    getRetroSettings: vi.fn().mockResolvedValue({ consoleMap: [] }),
    fetchManualSchema,
  }),
  useAchievementSync: () => ({ isSyncing: false }),
  useAchievements: () => ({
    getGameAchievements,
    loadGameAchievements,
    links: linksHolder.links,
    syncGameAchievements,
    syncLocalAchievements: vi.fn(),
    syncRetroAchievements: vi.fn(),
    syncManualAchievements: vi.fn().mockResolvedValue(undefined),
    syncGogAchievements,
    syncEpicAchievements,
    removeManualLink: vi.fn(),
    getRetroSettings: vi.fn().mockResolvedValue({ consoleMap: [] }),
    fetchManualSchema,
    isSyncing: false,
  }),
}));

const POPULATED = {
  achievements: [
    {
      apiName: "ACH_1",
      displayName: "First",
      description: "Do a thing",
      achieved: true,
      unlockTime: 1_700_000_000,
      percent: 50,
    },
  ],
  total: 1,
  unlocked: 1,
  source: "steam",
  lastSynced: null,
};

const MANUAL_LINK = [{ source: "manual", providerId: "620", displayName: "Portal 2" }];

const game = {
  id: "game-1",
  name: "Portal 2",
  platform: "Steam",
  path: "",
  installed: true,
  playTime: "5h",
  addedAt: 1,
  steamAppId: 620,
  romPath: "/roms/portal2.iso",
  gogGameId: "1207658930",
} as Game;

function renderTab(target: Game) {
  return render(
    <MemoryRouter>
      <AchievementsTab game={target} />
    </MemoryRouter>,
  );
}

describe("AchievementsTab controller focus", () => {
  beforeEach(() => {
    registered.length = 0;
    syncGameAchievements.mockClear();
    syncGogAchievements.mockReset();
    syncEpicAchievements.mockReset();
    linksHolder.links = {};
    getGameAchievements.mockReset();
    getGameAchievements.mockReturnValue(POPULATED);
  });

  afterEach(cleanup);

  it("syncs the current source from the hero action", async () => {
    renderTab(game);

    const refresh = screen.getByRole("button", { name: "achievements.sync" });
    act(() => refresh.click());

    await vi.waitFor(() =>
      expect(syncGameAchievements).toHaveBeenCalledWith("game-1", 620),
    );
  });

  it("registers the source switcher for controller navigation", () => {
    const { container } = renderTab(game);

    const source = container.querySelector<HTMLButtonElement>(".ach-source-picker-btn");
    expect(source).not.toBeNull();
    expect(source!.tabIndex).toBe(0);
    expect(registered.some((e) => e.element === source)).toBe(true);
  });

  it("does not offer GOG or Epic as achievement sources", () => {
    const { container } = renderTab(game);

    expect(container.querySelector('[data-source="gog"]')).toBeNull();
    expect(container.querySelector('[data-source="epic"]')).toBeNull();
    expect(screen.getByText("achievements.storeSourceUnavailable")).toBeInTheDocument();
  });

  it("shows the unsupported-source note for games with an Epic namespace", () => {
    const epicGame = {
      ...game,
      platform: "Epic",
      steamAppId: undefined,
      romPath: undefined,
      epicNamespace: "fn",
      epicCatalogItemId: "catalog-1",
    } as Game;

    const { container } = renderTab(epicGame);

    expect(container.querySelector('[data-source="epic"]')).toBeNull();
    expect(container.querySelector('[data-source="gog"]')).toBeNull();
    expect(screen.getByText("achievements.storeSourceUnavailable")).toBeInTheDocument();
    expect(syncEpicAchievements).not.toHaveBeenCalled();
  });

  it("registers the empty-state manual-link controls with their own focus instances", async () => {
    getGameAchievements.mockReturnValue(null);
    linksHolder.links = { "game-1": MANUAL_LINK };

    const { container } = renderTab(game);

    // Wait out the transient auto-load state so the manual-link empty state
    // (and its buttons) is the branch actually mounted.
    await waitFor(() => expect(screen.getByText("achievements.noData")).toBeTruthy());
    expect(container.querySelector(".ach-tab-refresh")).toBeNull();

    const editor = screen.getByRole("button", {
      name: "achievements.editManualUnlocks",
    }) as HTMLButtonElement;
    const unlink = screen.getByRole("button", {
      name: "achievements.unlink",
    }) as HTMLButtonElement;
    expect(editor.tabIndex).toBe(0);
    expect(unlink.tabIndex).toBe(0);

    const editorEntry = registered.find((e) => e.element === editor);
    const unlinkEntry = registered.find((e) => e.element === unlink);
    expect(editorEntry).toBeTruthy();
    expect(unlinkEntry).toBeTruthy();

    // Two separate `useFocusable` instances — sharing one ref would let a
    // single cleanup pair orphan one of these registrations.
    expect(editorEntry!.onActivate).not.toBe(unlinkEntry!.onActivate);
  });

  it("keeps a revealed secret across virtualized view remounts", async () => {
    const achievements = Array.from({ length: 160 }, (_, index) => ({
      apiName: `ACH_${index}`,
      displayName: `Achievement ${index}`,
      description: index === 0 ? "A hidden achievement" : `Description ${index}`,
      icon: "icon.png",
      iconGray: "icon-gray.png",
      achieved: false,
      unlockTime: 0,
      percent: 10 + index,
    }));
    getGameAchievements.mockReturnValue({
      ...POPULATED,
      achievements,
      total: achievements.length,
      unlocked: 0,
    });

    const { container } = renderTab(game);

    const firstReveal = container.querySelector<HTMLButtonElement>(
      '[data-achievement-key="ACH_0"] .achievement-card-reveal-btn',
    );
    expect(firstReveal).not.toBeNull();
    act(() => firstReveal!.click());
    expect(
      container.querySelector('[data-achievement-key="ACH_0"] .achievement-card-desc'),
    ).toHaveTextContent("A hidden achievement");

    fireEvent.click(screen.getByRole("button", { name: "achievementsPage.viewList" }));
    fireEvent.click(screen.getByRole("button", { name: "achievementsPage.viewGrid" }));

    expect(
      container.querySelector(
        '[data-achievement-key="ACH_0"] .achievement-card-reveal-btn',
      ),
    ).toBeNull();
    expect(
      container.querySelector('[data-achievement-key="ACH_0"] .achievement-card-desc'),
    ).toHaveTextContent("A hidden achievement");
  });

  it("opens the manual editor from the populated hero", async () => {
    linksHolder.links = { "game-1": MANUAL_LINK };
    getGameAchievements.mockReturnValue({
      ...POPULATED,
      source: "manual",
      lastSynced: null,
    });

    renderTab(game);

    const editor = (await screen.findByRole("button", {
      name: "achievements.editManualUnlocks",
    })) as HTMLButtonElement;
    expect(editor.tabIndex).toBe(0);

    act(() => {
      editor.click();
    });
    expect(await screen.findByText("achievements.manualEditor.title")).toBeTruthy();
  });
});
