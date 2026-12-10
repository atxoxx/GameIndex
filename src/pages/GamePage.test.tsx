import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GamePage from "./GamePage";
import { markGameGallerySeen } from "../components/game/gallery/gameGallerySession";
import type { Game } from "../types/game";

const {
  invokeMock,
  loadGameDetailMock,
  setSelectedGameIdMock,
  updateGameMock,
  heroRenders,
  gameStore,
  galleryState,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  loadGameDetailMock: vi.fn(),
  setSelectedGameIdMock: vi.fn(),
  updateGameMock: vi.fn(),
  heroRenders: { count: 0 },
  galleryState: { totalCaptures: 0 },
  gameStore: {
    games: [] as Game[],
    listeners: new Set<() => void>(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

// The detail loader waits for an idle window; run it immediately here while
// keeping `deferToIdle` real so rail cards still wait for the viewport.
vi.mock("../utils/idle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/idle")>();
  return {
    ...actual,
    deferAfterDelayToIdle: (task: () => void) => {
      task();
      return () => {};
    },
  };
});

vi.mock("../context/GameContext", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (callback: () => void) => {
    gameStore.listeners.add(callback);
    return () => gameStore.listeners.delete(callback);
  };
  return {
    NO_IGDB_MATCH_SOURCE: "Steam (no IGDB match)",
    useGames: () => ({ loadGameDetail: loadGameDetailMock }),
    useGameById: (id: string) =>
      useSyncExternalStore(subscribe, () => gameStore.games.find((game) => game.id === id)),
    useGameActions: () => ({
      loadGameDetail: loadGameDetailMock,
      launchGame: vi.fn(),
      enrichGameMetadata: vi.fn().mockResolvedValue(undefined),
      fetchGameHltb: vi.fn().mockResolvedValue(undefined),
      removeGame: vi.fn(),
      updateGame: updateGameMock,
      setSelectedGameId: setSelectedGameIdMock,
    }),
  };
});

vi.mock("../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../context/ActivityContext", () => ({
  useActivitySessions: () => ({ getGameSessions: () => [] }),
}));
vi.mock("../context/AchievementContext", () => ({
  useAchievementOverview: () => ({ getAchievementSummary: () => null }),
}));
vi.mock("../context/SavesContext", () => ({
  useSaves: () => ({ enabled: true }),
}));
vi.mock("../context/SettingsContext", async () => {
  const { createTestSettings } = await import("../test/settingsFixture");
  return {
  useSettings: () =>
    createTestSettings({
      isSimpleUi: false,
      showDeckVerified: true,
      showFullLinuxUi: false,
    }),
  useLayoutSettings: () => ({
    detailSectionVisible: {
      dlc: true,
      steamFeatures: true,
      systemRequirements: true,
      gameRelations: true,
      timeToBeat: true,
      protonDb: true,
      releases: true,
      reviews: true,
      activity: true,
      notes: true,
      achievements: true,
      mods: true,
      saves: true,
      weblinks: true,
      news: true,
      map: true,
      gallery: true,
    },
  }),
  useDetailTabOrder: () => [
    "overview",
    "reviews",
    "activity",
    "gallery",
    "notes",
    "achievements",
    "mods",
    "saves",
    "weblinks",
    "news",
    "dlc",
    "map",
  ],
  useDetailTopBarLayout: () => ({ order: [], hidden: {} }),
  useWidgetVisible: () => true,
  usePageWidgetLayout: () => ({ isVisible: () => true, orderOf: () => 0 }),
  usePageWidgetOrder: () => 0,
  };
});
vi.mock("../hooks/useSizeUnit", () => ({
  useSizeUnit: () => ({ unit: "GB", formatBytes: (value: number) => `${value} GB` }),
}));
vi.mock("../hooks/useSteamAppId", () => ({
  useSteamAppId: () => ({ appId: 1245620 }),
}));
vi.mock("../hooks/useGameNotes", () => ({
  useGameNotes: () => ({
    notes: [],
    loading: false,
    createNote: vi.fn(),
    updateNote: vi.fn(),
    deleteNote: vi.fn(),
  }),
}));
vi.mock("../hooks/useGameMaps", () => ({
  useGameMaps: () => ({ status: "loading", sources: [] }),
}));
vi.mock("../utils/preload", () => ({
  useIdlePrefetch: vi.fn(),
  usePrefetchOnIntent: () => ({}),
}));
vi.mock("../utils/preloads", () => ({
  preloadEditGameModal: vi.fn(),
  preloadGameTab: vi.fn(),
}));
vi.mock("./community/gallery/useGallery", () => ({
  useGallery: () => ({
    totalCaptures: galleryState.totalCaptures,
    allGroups: [],
    visibleMedia: [],
    albums: [],
    favorites: new Set(),
    search: "",
    sourceFilter: null,
    favoritesOnly: false,
    mediaKind: "all",
    filtersActive: false,
    isDetecting: false,
    isScanning: false,
    setSearch: vi.fn(),
    setSourceFilter: vi.fn(),
    setFavoritesOnly: vi.fn(),
    setMediaKind: vi.fn(),
    clearFilters: vi.fn(),
    detect: vi.fn(),
    deleteMedia: vi.fn(),
    toggleFavorite: vi.fn(),
  }),
}));

vi.mock("../components/ui", () => ({
  Button: ({ children }: { children?: React.ReactNode }) => <button>{children}</button>,
  ConfirmModal: () => null,
}));
vi.mock("../components/game/GameTabs", () => ({
  default: ({ tabs }: { tabs: Array<{ id: string; label: string }> }) => (
    <nav>
      {tabs.map((tab) => (
        <span key={tab.id}>{tab.label}</span>
      ))}
    </nav>
  ),
}));
vi.mock("../components/game/GameHero", () => ({
  default: () => {
    heroRenders.count += 1;
    return <div>game hero</div>;
  },
}));
vi.mock("../components/game/GameQuickActions", () => ({ default: () => null }));
vi.mock("../components/game/GameMediaSpotlight", () => ({ default: () => null }));
vi.mock("../components/game/GameQuickStatsBar", () => ({ default: () => null }));
vi.mock("../components/game/GameActivityPulseCard", () => ({ default: () => null }));
vi.mock("../components/game/GameValueCard", () => ({ default: () => null }));
vi.mock("../components/game/ImageLightbox", () => ({ default: () => null }));
vi.mock("../components/game/InfoKpiCard", () => ({ default: () => null }));
vi.mock("../components/game/SpecsCard", () => ({ default: () => null }));
vi.mock("../components/game/TimeToBeatCard", () => ({ default: () => null }));
vi.mock("../components/game/ReleasesCard", () => ({ default: () => null }));
vi.mock("../components/game/LanguagesSection", () => ({ default: () => null }));
vi.mock("../components/game/AboutSection", () => ({ default: () => <div>about</div> }));
vi.mock("../components/game/StorylineSection", () => ({ default: () => null }));
vi.mock("../components/game/DetailSectionsHiddenNote", () => ({ default: () => null }));
vi.mock("../components/game/GameFamilyShareBanner", () => ({ default: () => null }));
vi.mock("../components/game/wineLogs/WineLogsModal", () => ({ WineLogsModal: () => null }));
vi.mock("../components/GameRelationsCard", () => ({ default: () => null }));
vi.mock("../components/game/GameSaveBackupCard", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        invokeMock("saves_list_backups");
      }, []);
      return <div>save backup</div>;
    },
  };
});
vi.mock("../components/game/GameDlcCard", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        invokeMock("steam_get_game_dlcs");
      }, []);
      return <div>dlc card</div>;
    },
  };
});
vi.mock("../components/game/SteamFeaturesCard", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        invokeMock("get_steam_page_features");
      }, []);
      return <div>steam features</div>;
    },
  };
});
vi.mock("../components/game/RatingsKpiCard", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        invokeMock("ratings_request");
      }, []);
      return <div>ratings</div>;
    },
  };
});
vi.mock("../components/game/SystemRequirementsCard", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        invokeMock("get_recommended_config");
      }, []);
      return <div>system requirements</div>;
    },
  };
});
vi.mock("../components/ProtonDBCard", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        invokeMock("fetch_protondb_status");
      }, []);
      return <div>protondb</div>;
    },
  };
});
vi.mock("../components/CrackWatchCard", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        invokeMock("fetch_crackwatch_status");
      }, []);
      return <div>crackwatch</div>;
    },
  };
});

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  private readonly targets = new Set<Element>();

  constructor(
    private readonly callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe = (target: Element) => this.targets.add(target);
  unobserve = (target: Element) => this.targets.delete(target);
  disconnect = () => this.targets.clear();
  takeRecords = vi.fn(() => []);

  intersectAll() {
    this.callback(
      [...this.targets].map((target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry),
      this as unknown as IntersectionObserver,
    );
  }
}

const selectedGame: Game = {
  id: "game-1",
  name: "Elden Ring",
  path: "",
  platform: "Steam",
  installed: false,
  playTime: "0h",
  addedAt: 1,
  steamAppId: 1245620,
  metadataSource: "IGDB",
  timeToBeat: {
    normally: 3600,
    hltb: { gameId: 1, gameName: "Elden Ring", mainStory: { average: 3600, count: 1 } },
  },
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/library/game-1"]}>
      <Routes>
        <Route path="/library/:gameId" element={<GamePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("GamePage narrow subscriptions and deferred rail", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    galleryState.totalCaptures = 0;
    gameStore.games = [selectedGame];
    gameStore.listeners.clear();
    heroRenders.count = 0;
    FakeIntersectionObserver.instances = [];
    invokeMock.mockReset().mockResolvedValue(undefined);
    loadGameDetailMock.mockReset().mockResolvedValue(selectedGame);
    setSelectedGameIdMock.mockReset();
    updateGameMock.mockReset().mockImplementation((id: string, patch: Partial<Game>) => {
      gameStore.games = gameStore.games.map((game) =>
        game.id === id ? { ...game, ...patch } : game,
      );
      gameStore.listeners.forEach((listener) => listener());
    });
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders above-the-fold content immediately and defers rail requests", async () => {
    renderPage();

    expect(screen.getByText("game hero")).toBeInTheDocument();
    expect(screen.getByText("about")).toBeInTheDocument();
    expect(loadGameDetailMock).toHaveBeenCalledWith("game-1");
    expect(setSelectedGameIdMock).toHaveBeenCalledWith("game-1");
    expect(invokeMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "game.rail.game" }));
    expect(screen.queryByText("dlc card")).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();

    act(() => FakeIntersectionObserver.instances[0].intersectAll());

    await waitFor(() => expect(screen.getByText("dlc card")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("steam features")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("system requirements")).toBeInTheDocument());
    expect(invokeMock).toHaveBeenCalledWith("steam_get_game_dlcs");
    expect(invokeMock).toHaveBeenCalledWith("get_steam_page_features");
    expect(invokeMock).toHaveBeenCalledWith("get_recommended_config");
  });

  it("shows the Gallery tab when the game has captures", async () => {
    galleryState.totalCaptures = 2;
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("game.tab.gallery")).toBeInTheDocument(),
    );
  });

  it("keeps Gallery visible after captures were seen this session", async () => {
    markGameGallerySeen("game-1");
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("game.tab.gallery")).toBeInTheDocument(),
    );
  });

  it("hides Gallery when nothing was detected or seen", async () => {
    renderPage();

    await waitFor(() => expect(screen.getByText("game hero")).toBeInTheDocument());
    expect(screen.queryByText("game.tab.gallery")).toBeNull();
  });

  it("rerenders for the selected game but not for unrelated library patches", async () => {
    renderPage();
    await waitFor(() => expect(loadGameDetailMock).toHaveBeenCalled());
    const rendersBefore = heroRenders.count;

    act(() => updateGameMock("game-2", { description: "unrelated" }));
    expect(heroRenders.count).toBe(rendersBefore);

    act(() => updateGameMock("game-1", { description: "selected change" }));
    expect(heroRenders.count).toBe(rendersBefore + 1);
  });
});
