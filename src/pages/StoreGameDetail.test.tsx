import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StoreGameDetail from "./StoreGameDetail";
import type { Game, GameMetadataResult } from "../types/game";

const {
  invokeMock,
  addStoreGameMock,
  tabMounts,
  heroRenders,
  libraryStore,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  addStoreGameMock: vi.fn(),
  tabMounts: { reviews: 0, achievements: 0, weblinks: 0, news: 0, dlc: 0, map: 0 },
  heroRenders: { count: 0 },
  libraryStore: {
    games: [] as Game[],
    listeners: new Set<() => void>(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

vi.mock("../context/GameContext", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (callback: () => void) => {
    libraryStore.listeners.add(callback);
    return () => libraryStore.listeners.delete(callback);
  };
  return {
    useGames: () => ({
      games: useSyncExternalStore(subscribe, () => libraryStore.games),
    }),
    useGameById: (id: string) =>
      useSyncExternalStore(subscribe, () => libraryStore.games.find((game) => game.id === id)),
    useLibraryTitleIndex: () => {
      const games = libraryStore.games;
      return {
        byTitle: new Map(
          games.map((game) => [game.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), game]),
        ),
        byId: new Map(games.map((game) => [game.id, game])),
      };
    },
    useGameActions: () => ({ addStoreGame: addStoreGameMock }),
  };
});

vi.mock("../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../context/WishlistContext", () => ({
  useWishlistContext: () => ({ isWishlisted: () => false, toggle: vi.fn() }),
}));
vi.mock("../context/PresenceContext", () => ({
  usePresence: () => ({ setStoreGameName: vi.fn(), setStoreGameArt: vi.fn() }),
}));
vi.mock("../context/SettingsContext", () => ({
  useSettings: () => ({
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
      achievements: true,
      weblinks: true,
      news: true,
      map: true,
    },
  }),
  useDetailTabOrder: () => [
    "overview",
    "reviews",
    "achievements",
    "weblinks",
    "news",
    "dlc",
    "map",
  ],
  useDetailTopBarLayout: () => ({ order: [], hidden: {} }),
  useWidgetVisible: () => true,
  usePageWidgetLayout: () => ({ isVisible: () => true, orderOf: () => 0 }),
  usePageWidgetOrder: () => 0,
}));
vi.mock("../hooks/useSizeUnit", () => ({
  useSizeUnit: () => ({ unit: "GB", formatBytes: (value: number) => `${value} GB` }),
}));
vi.mock("../utils/activeGameArtwork", () => ({ setActiveGameArtwork: vi.fn() }));

vi.mock("../components/game/GameTabs", () => ({
  default: ({ tabs, onChange }: {
    tabs: Array<{ id: string; label: string; badge?: React.ReactNode }>;
    onChange: (tab: string) => void;
  }) => (
    <nav>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" onClick={() => onChange(tab.id)}>
          {tab.label}
          {tab.badge}
        </button>
      ))}
    </nav>
  ),
}));
vi.mock("../components/game/GameHero", () => ({
  default: () => {
    heroRenders.count += 1;
    return <div>store hero</div>;
  },
}));
vi.mock("../components/game/GameQuickActions", () => ({ default: () => null }));
vi.mock("../components/game/GameMediaSpotlight", () => ({ default: () => null }));
vi.mock("../components/game/GameQuickStatsBar", () => ({ default: () => <div>overview quick stats</div> }));
vi.mock("../components/game/ImageLightbox", () => ({ default: () => null }));
vi.mock("../components/game/InfoKpiCard", () => ({ default: () => null }));
vi.mock("../components/game/RatingsKpiCard", () => ({ default: () => null }));
vi.mock("../components/game/SpecsCard", () => ({ default: () => null }));
vi.mock("../components/game/TimeToBeatCard", () => ({ default: () => null }));
vi.mock("../components/game/ReleasesCard", () => ({ default: () => null }));
vi.mock("../components/game/LanguagesSection", () => ({ default: () => null }));
vi.mock("../components/game/AboutSection", () => ({ default: () => null }));
vi.mock("../components/game/StorylineSection", () => ({ default: () => null }));
vi.mock("../components/game/SystemRequirementsCard", () => ({ default: () => null }));
vi.mock("../components/game/DetailSectionsHiddenNote", () => ({ default: () => null }));
vi.mock("../components/game/SteamFeaturesCard", () => ({ default: () => null }));
vi.mock("../components/game/GameDlcCard", () => ({ default: () => null }));
vi.mock("../components/GameRelationsCard", () => ({ default: () => null }));
vi.mock("../components/CrackWatchCard", () => ({ default: () => null }));
vi.mock("../components/ProtonDBCard", () => ({ default: () => null }));
vi.mock("../components/store/StoreGameLoadingSkeleton", () => ({ default: () => <div>loading</div> }));
vi.mock("../components/store/StoreActionBar", () => ({ default: () => null }));
vi.mock("../components/store/StorePurchasePanel", () => ({ default: () => null }));
vi.mock("../components/store/StoreWishlistButton", () => ({ default: () => null }));

vi.mock("../components/reviews/ReviewsTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        tabMounts.reviews += 1;
        invokeMock("reviews_request");
      }, []);
      return <div>reviews content</div>;
    },
  };
});
vi.mock("../components/AchievementsTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        tabMounts.achievements += 1;
        invokeMock("achievements_request");
      }, []);
      return <div>achievements content</div>;
    },
  };
});
vi.mock("../components/weblinks/WebLinksTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        tabMounts.weblinks += 1;
        invokeMock("weblinks_request");
      }, []);
      return <div>weblinks content</div>;
    },
  };
});
vi.mock("../components/game/GameNewsTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        tabMounts.news += 1;
        invokeMock("news_request");
      }, []);
      return <div>news content</div>;
    },
  };
});
vi.mock("../components/game/dlc/DlcTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        tabMounts.dlc += 1;
        invokeMock("dlc_request");
      }, []);
      return <div>dlc content</div>;
    },
  };
});
vi.mock("../components/game/MapTab", async () => {
  const { useEffect } = await import("react");
  return {
    default: () => {
      useEffect(() => {
        tabMounts.map += 1;
      }, []);
      return <div>map content</div>;
    },
  };
});

const storeData: GameMetadataResult = {
  title: "Elden Ring",
  description: "A dark fantasy action RPG.",
  developer: "FromSoftware",
  publisher: "Bandai Namco",
  releaseDate: "2022-02-25",
  genres: ["RPG"],
  images: { icon: null, cover: null, hero: null, banner: null, logo: null },
  sourceUrl: "https://www.igdb.com/games/elden-ring",
  sourceName: "IGDB",
  websites: ["https://store.steampowered.com/app/1245620/Elden_Ring/"],
};

function renderDetail(path = "/store/elden-ring") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/store/:gameSlug" element={<StoreGameDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function waitForOverview() {
  await screen.findByRole("button", { name: "game.tab.overview" });
}

describe("StoreGameDetail demand loading", () => {
  beforeEach(() => {
    localStorage.clear();
    libraryStore.games = [];
    libraryStore.listeners.clear();
    heroRenders.count = 0;
    Object.keys(tabMounts).forEach((key) => {
      tabMounts[key as keyof typeof tabMounts] = 0;
    });
    invokeMock.mockReset();
    addStoreGameMock.mockReset().mockResolvedValue("game-added");
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "get_store_game_detail") return storeData;
      if (command === "fetch_game_maps") return [];
      if (command === "search_game_metadata") return [{ ...storeData, title: "Wrong Match" }];
      return undefined;
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("does not request inactive tabs or repeat the authoritative metadata search", async () => {
    renderDetail();
    await waitForOverview();

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("get_store_game_detail", { slug: "elden-ring" });
    expect(tabMounts).toEqual({ reviews: 0, achievements: 0, weblinks: 0, news: 0, dlc: 0, map: 0 });

    fireEvent.click(screen.getByRole("button", { name: "game.tab.reviews" }));
    await screen.findByText("reviews content");

    expect(tabMounts.reviews).toBe(1);
    expect(tabMounts.achievements).toBe(0);
    expect(tabMounts.weblinks).toBe(0);
    expect(tabMounts.news).toBe(0);
    expect(tabMounts.dlc).toBe(0);
    expect(tabMounts.map).toBe(0);
    expect(invokeMock.mock.calls.some(([command]) => command === "search_game_metadata")).toBe(false);
  });

  it("mounts only the deep-linked tab on first render", async () => {
    renderDetail("/store/elden-ring?tab=news");
    await screen.findByText("news content");

    expect(tabMounts.news).toBe(1);
    expect(tabMounts.reviews).toBe(0);
    expect(tabMounts.achievements).toBe(0);
    expect(tabMounts.weblinks).toBe(0);
    expect(tabMounts.dlc).toBe(0);
    expect(tabMounts.map).toBe(0);
    expect(screen.queryByText("overview quick stats")).not.toBeInTheDocument();
  });

  it("keeps activated tabs alive without issuing another mount request", async () => {
    renderDetail();
    await waitForOverview();

    fireEvent.click(screen.getByRole("button", { name: "game.tab.reviews" }));
    await screen.findByText("reviews content");
    fireEvent.click(screen.getByRole("button", { name: "game.tab.overview" }));
    fireEvent.click(screen.getByRole("button", { name: "game.tab.achievements" }));
    await screen.findByText("achievements content");

    expect(tabMounts.reviews).toBe(1);
    expect(screen.getByText("reviews content").closest("[hidden]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "game.tab.reviews" }));
    expect(screen.getByText("reviews content").closest("[hidden]")).toBeNull();
    expect(tabMounts.reviews).toBe(1);
  });

  it("gates map-provider lookup on Map activation and retains the persisted badge", async () => {
    localStorage.setItem("gamelib.map_lookup_status.elden-ring", "1");
    renderDetail();
    await waitForOverview();

    expect(screen.getByTitle("map.statusFound")).toBeInTheDocument();
    expect(invokeMock.mock.calls.some(([command]) => command === "fetch_game_maps")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /game.tab.map/ }));
    await screen.findByText("map content");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("fetch_game_maps", { gameName: "Elden Ring" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "game.tab.overview" }));
    fireEvent.click(screen.getByRole("button", { name: /game.tab.map/ }));
    await waitFor(() => expect(tabMounts.map).toBe(1));
    expect(invokeMock.mock.calls.filter(([command]) => command === "fetch_game_maps")).toHaveLength(1);
  });

  it("preserves the detail error and retry path", async () => {
    invokeMock.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    renderDetail();

    expect(await screen.findByText("store.failedToLoad")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await waitForOverview();

    expect(invokeMock.mock.calls.filter(([command]) => command === "get_store_game_detail")).toHaveLength(2);
  });

  it("does not re-render the detail tree for an unrelated library record", async () => {
    const matching: Game = {
      id: "game-1",
      name: "Elden Ring",
      path: "",
      platform: "Steam",
      installed: false,
      playTime: "0h",
      addedAt: 1,
    };
    libraryStore.games = [matching];
    renderDetail();
    await waitForOverview();
    await waitFor(() => expect(heroRenders.count).toBeGreaterThan(0));
    const rendersBefore = heroRenders.count;

    act(() => {
      libraryStore.games = [
        matching,
        { ...matching, id: "game-2", name: "Unrelated Game", description: "changed" },
      ];
      libraryStore.listeners.forEach((listener) => listener());
    });

    await waitFor(() => expect(screen.getByText("store hero")).toBeInTheDocument());
    expect(heroRenders.count).toBe(rendersBefore);
  });
});
