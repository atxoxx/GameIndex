import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CircleDollarSign,
  Gamepad2,
  Gift,
  Globe,
  LayoutDashboard,
  MonitorPlay,
  RefreshCw,
  Tag,
  type LucideIcon,
} from "lucide-react";
import { ConfirmModal, PageHeader, SubTabs } from "../../components/ui";
import { DocsHelpButton } from "../../components/docs/DocsHelp";
import PageWidget from "../../components/PageWidget";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useViewDensity } from "../../hooks/useViewDensity";
import type { GamePassGame, Giveaway, PlaytesterGame } from "../../types/deals";
import type { DealGroup, SubTab } from "./dealsConstants";
import { useDealsPageController } from "./useDealsPageController";
import {
  allWebGamesToolbar,
  dealsToolbar,
  gamePassToolbar,
  giveawaysToolbar,
  itchToolbar,
  playtesterToolbar,
  webgamesToolbar,
} from "./dealsToolbars";
import DealsToolbar from "../../components/deals/DealsToolbar";
import OverviewTab from "../../components/deals/OverviewTab";
import DealsPanel from "../../components/deals/DealsPanel";
import GamePassPanel from "../../components/deals/GamePassPanel";
import GiveawaysPanel from "../../components/deals/GiveawaysPanel";
import PlaytesterPanel from "../../components/deals/PlaytesterPanel";
import ItchPanel from "../../components/deals/ItchPanel";
import ItchGameDetailModal from "../../components/deals/ItchGameDetailModal";
import WebGameDetailModal from "../../components/deals/WebGameDetailModal";
import WebGamesPanel from "../../components/deals/WebGamesPanel";
import WebGamesCategoryPills from "../../components/deals/WebGamesCategoryPills";
import WebGamesCreateButton from "../../components/deals/WebGamesCreateButton";
import WebGamesSourceTabs from "../../components/deals/WebGamesSourceTabs";
import WebGamesSourceHealth from "../../components/deals/WebGamesSourceHealth";
import {
  WEBGAMES_FACETS,
  WEBGAME_SHARED_GENRES,
  webGameGenreKey,
  webGameGenreLabel,
} from "./webgamesConstants";
import {
  WEB_GAME_SOURCES,
  type WebGameSource,
  type WebGameSummary,
} from "../../types/webgames";
import {
  clearWebGameSearches,
  rememberWebGamePlayed,
  rememberWebGameSearch,
  useRecentWebGameSearches,
  type WebGameSearchScope,
} from "../../utils/webGamePrefs";
import { ITCH_GENRES, type ItchGameSummary } from "../../types/itch";
import { useWishlistContext } from "../../context/WishlistContext";
import DealDetailModal, {
  type ModalDealTarget,
} from "../../components/deals/DealDetailModal";
import PlaytesterDetailModal from "../../components/deals/PlaytesterDetailModal";
import "./DealsPage.css";

/**
 * Recent-search chips for the Web games toolbar.
 *
 * Their own line so they do not push the sort/filter controls around, and they
 * only appear once the scope has remembered something. ("Search all portals"
 * lives on its own line below the toolbar, so it is visible whenever a query
 * is typed, not only when this row happens to render.)
 */
function WebGamesSearchChips({
  scope,
  onPick,
}: {
  scope: WebGameSearchScope;
  onPick: (value: string) => void;
}) {
  const { t } = useLanguage();
  const searches = useRecentWebGameSearches(scope);
  if (searches.length === 0) return null;

  return (
    <div className="webgames-searches">
      <span className="webgames-searches__label">{t("webgames.recentSearches")}</span>
      {searches.map((term) => (
        <button
          key={term}
          type="button"
          className="deals-chip"
          onClick={() => onPick(term)}
        >
          <span className="deals-chip__label">{term}</span>
        </button>
      ))}
      <button
        type="button"
        className="deals-chip deals-chip--reset"
        onClick={() => clearWebGameSearches(scope)}
      >
        {t("webgames.clearRecentSearches")}
      </button>
    </div>
  );
}

/** Stable no-op for panels when no toolbar reset is wired (keeps memo props equal). */
const NOOP_RESET = () => undefined;

/**
 * Deals page.
 *
 * Structure: header, a sticky band holding the source tabs plus the shared
 * control band, then either the Overview blocks or one source grid. All state
 * (feeds, filters, grouping, clock) lives in `useDealsPageController`; this file
 * only chooses what to show and wires the modals.
 */
export default function DealsPage() {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { density, setDensity } = useViewDensity();

  const controller = useDealsPageController();
  const {
    activeTab,
    setActiveTab,
    filters,
    setFilters,
    feeds,
    rails,
    giveawayRails,
    webSource,
    setWebSource,
  } = controller;

  const [selectedDeal, setSelectedDeal] = useState<DealGroup | null>(null);
  const [selectedGamePass, setSelectedGamePass] = useState<GamePassGame | null>(null);
  const [selectedGiveaway, setSelectedGiveaway] = useState<Giveaway | null>(null);
  const [selectedPlaytester, setSelectedPlaytester] = useState<PlaytesterGame | null>(null);
  const [selectedWebGame, setSelectedWebGame] = useState<WebGameSummary | null>(null);
  const [pendingAdultGame, setPendingAdultGame] = useState<WebGameSummary | null>(null);
  const [selectedItchGame, setSelectedItchGame] = useState<ItchGameSummary | null>(null);

  // ── Deals bulk selection (select-mode intercepts card clicks) ──────────
  const { toggle: toggleWishlist, isWishlisted } = useWishlistContext();
  const [dealSelectMode, setDealSelectMode] = useState(false);
  const [selectedDealIds, setSelectedDealIds] = useState<Set<string>>(new Set());
  const [hiddenDealIds, setHiddenDealIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("gamelib.deals.hidden_v1");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("gamelib.deals.hidden_v1", JSON.stringify(hiddenDealIds));
    } catch {
      /* ignore */
    }
  }, [hiddenDealIds]);

  const visibleDealGroups = useMemo(() => {
    if (hiddenDealIds.length === 0) return feeds.deals.items;
    const hidden = new Set(hiddenDealIds);
    return feeds.deals.items.filter((g) => !hidden.has(g.id));
  }, [feeds.deals.items, hiddenDealIds]);

  const toggleDealSelected = useCallback((id: string) => {
    setSelectedDealIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Stable inspect handler: an inline lambda here defeated DealCard's memo
  // on every DealsPage render (search keystrokes, clock ticks).
  const handleInspectDealGroup = useCallback(
    (group: DealGroup) => {
      if (dealSelectMode) toggleDealSelected(group.id);
      else setSelectedDeal(group);
    },
    [dealSelectMode, toggleDealSelected],
  );

  const bulkWishlistSelectedDeals = useCallback(() => {
    let added = 0;
    for (const group of visibleDealGroups) {
      if (!selectedDealIds.has(group.id)) continue;
      if (isWishlisted(group.slug)) continue;
      toggleWishlist({
        id: 0,
        name: group.title,
        slug: group.slug,
        summary: null,
        rating: null,
        aggregatedRating: null,
        coverUrl: group.best.thumbnail ?? null,
        logoUrl: null,
        genres: [],
        platforms: [],
        firstReleaseDate: null,
        totalRatingCount: 0,
        hypes: 0,
      });
      added += 1;
    }
    showToast(t("deals.addedToWishlistToast", { count: added, plural: added === 1 ? "" : "s" }), "success");
  }, [visibleDealGroups, selectedDealIds, isWishlisted, toggleWishlist, showToast, t]);

  const bulkHideSelectedDeals = useCallback(() => {
    setHiddenDealIds((prev) => [...new Set([...prev, ...selectedDealIds])]);
    setSelectedDealIds(new Set());
    showToast(t("deals.selectedHidden"), "info");
  }, [selectedDealIds, showToast, t]);

  // Overview search shares the Deals tab query state and filters the rails.
  const overviewQuery = filters.deals.searchQuery.trim().toLowerCase();
  const displayedRails = useMemo(() => {
    if (!overviewQuery) return rails;
    const match = (title: string) => title.toLowerCase().includes(overviewQuery);
    return {
      bestDiscounts: rails.bestDiscounts.filter((g) => match(g.title)),
      newOnGamePass: rails.newOnGamePass.filter((g) => match(g.title)),
      playtests: rails.playtests.filter((g) => match(g.title)),
      wishlistOnSale: rails.wishlistOnSale.filter((g) => match(g.title)),
    };
  }, [rails, overviewQuery]);
  const displayedGiveawayRails = useMemo(() => {
    if (!overviewQuery) return giveawayRails;
    return {
      freeNow: giveawayRails.freeNow.filter((g) => g.title.toLowerCase().includes(overviewQuery)),
      endingSoon: giveawayRails.endingSoon.filter((g) =>
        g.title.toLowerCase().includes(overviewQuery),
      ),
    };
  }, [giveawayRails, overviewQuery]);

  const activeFetchedAt =
    activeTab === "deals"
      ? feeds.deals.fetchedAt
      : activeTab === "gamepass"
        ? feeds.gamepass.fetchedAt
        : activeTab === "giveaways"
          ? feeds.giveaways.fetchedAt
          : activeTab === "playtester"
            ? feeds.playtester.fetchedAt
            : activeTab === "webgames"
              ? webSource === "itch"
                ? null
                : webSource === "all"
                  ? feeds.webAll.fetchedAt
                  : feeds.web.fetchedAt
              : feeds.deals.fetchedAt;
  const activeStale =
    activeFetchedAt != null && Date.now() - activeFetchedAt > 5 * 60_000;

  const handleOpenUrl = useCallback(
    async (url: string | null | undefined) => {
      if (!url) return;
      try {
        await invoke<void>("open_deal_url", { url });
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : t("deals.errorOpenLink"),
          "error",
        );
      }
    },
    [showToast, t],
  );

  /**
   * The single web-game play gate, used by cards and the recents rail alike:
   * 18+ games confirm first, and a game is recorded as played only after the
   * player window actually opened (no timers, no optimistic recents).
   */
  const playWebGameNow = useCallback(
    async (game: WebGameSummary) => {
      try {
        await invoke<void>("open_webgame_player", {
          source: game.source,
          gameId: game.id,
          title: game.title,
          pageUrl: game.url,
        });
        rememberWebGamePlayed(game);
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : t("webgames.playFailed"),
          "error",
        );
      }
    },
    [showToast, t],
  );

  const handlePlayWebGame = useCallback(
    (game: WebGameSummary) => {
      if ((game.minAge ?? 0) >= 18) {
        setPendingAdultGame(game);
        return;
      }
      void playWebGameNow(game);
    },
    [playWebGameNow],
  );

  const giveawayStores = useMemo(() => {
    const stores = new Set<string>();
    for (const giveaway of feeds.giveaways.data ?? []) {
      if (giveaway.storeName) stores.add(giveaway.storeName);
    }
    return [...stores].sort((a, b) => a.localeCompare(b));
  }, [feeds.giveaways.data]);

  const playtesterFacets = useMemo(() => {
    const platforms = new Set<string>();
    const genres = new Set<string>();
    const statuses = new Set<string>();
    const kinds = new Set<string>();
    for (const game of feeds.playtester.data?.games ?? []) {
      for (const platform of game.platforms) platforms.add(platform);
      for (const genre of game.genres) genres.add(genre);
      if (game.status) statuses.add(game.status);
      if (game.kind) kinds.add(game.kind);
    }
    return {
      platforms: [...platforms].sort(),
      genres: [...genres].sort(),
      statuses: [...statuses].sort(),
      kinds: [...kinds].sort(),
    };
  }, [feeds.playtester.data]);

  const toolbar = useMemo(() => {
    switch (activeTab) {
      case "deals":
        return dealsToolbar(filters.deals, setFilters.deals, t);
      case "gamepass":
        return gamePassToolbar(filters.gamepass, setFilters.gamepass, t);
      case "giveaways":
        return giveawaysToolbar(
          filters.giveaways,
          setFilters.giveaways,
          giveawayStores,
          t,
        );
      case "playtester":
        return playtesterToolbar(
          filters.playtester,
          setFilters.playtester,
          playtesterFacets,
          t,
        );
      case "webgames":
        if (webSource === "itch") {
          return itchToolbar(filters.itch, setFilters.itch, t);
        }
        if (webSource === "all") {
          return allWebGamesToolbar(filters.webAll, setFilters.webAll, t);
        }
        return webgamesToolbar(filters.web, setFilters.web, webSource, t);
      default:
        return null;
    }
  }, [
    activeTab,
    setFilters.deals,
    setFilters.gamepass,
    setFilters.giveaways,
    setFilters.playtester,
    setFilters.itch,
    filters.deals,
    filters.gamepass,
    filters.giveaways,
    filters.playtester,
    filters.itch,
    filters.web,
    filters.webAll,
    setFilters.web,
    setFilters.webAll,
    webSource,
    giveawayStores,
    playtesterFacets,
    t,
  ]);

  const activeFeed =
    activeTab === "deals"
      ? feeds.deals
      : activeTab === "gamepass"
        ? feeds.gamepass
        : activeTab === "giveaways"
          ? feeds.giveaways
          : activeTab === "playtester"
            ? feeds.playtester
            : activeTab === "webgames"
              ? webSource === "itch"
                ? feeds.itch
                : webSource === "all"
                  ? feeds.webAll
                  : feeds.web
              : null;

  const searchValue =
    activeTab === "deals"
      ? filters.deals.searchQuery
      : activeTab === "gamepass"
        ? filters.gamepass.searchQuery
        : activeTab === "giveaways"
          ? filters.giveaways.searchQuery
          : activeTab === "webgames"
            ? webSource === "itch"
              ? filters.itch.query
              : webSource === "all"
                ? filters.webAll.query
                : filters.web.query
            : filters.playtester.searchQuery;

  const setSearch = (value: string) => {
    if (activeTab === "deals") {
      setFilters.deals((prev) => ({ ...prev, searchQuery: value }));
    } else if (activeTab === "gamepass") {
      setFilters.gamepass((prev) => ({ ...prev, searchQuery: value }));
    } else if (activeTab === "giveaways") {
      setFilters.giveaways((prev) => ({ ...prev, searchQuery: value }));
    } else if (activeTab === "webgames") {
      if (webSource === "itch") setFilters.itch((prev) => ({ ...prev, query: value }));
      else if (webSource === "all") setFilters.webAll((prev) => ({ ...prev, query: value }));
      else setFilters.web((prev) => ({ ...prev, query: value }));
    } else {
      setFilters.playtester((prev) => ({ ...prev, searchQuery: value }));
    }
  };

  /** Recent-search scope: itch files under its own "itch" scope, not "all". */
  const searchScope: WebGameSearchScope = webSource === "all" ? "all" : webSource;

  const rememberCurrentSearch = useCallback(() => {
    if (activeTab !== "webgames") return;
    if (webSource === "all") {
      rememberWebGameSearch("all", searchValue);
      return;
    }
    rememberWebGameSearch(webSource, searchValue);
  }, [activeTab, webSource, searchValue]);

  const handleToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter") return;
    const target = event.target as HTMLElement | null;
    if (!target || target.tagName !== "INPUT") return;
    rememberCurrentSearch();
  };

  const handleSearchAll = () => {
    const value = searchValue.trim();
    if (!value) return;
    controller.searchAllPortals(value);
    rememberWebGameSearch("all", value);
  };

  const signInToItch = useCallback(async () => {
    try {
      await invoke("itch_start_login");
      controller.reloadSource("itch");
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : t("itch.signInFailed"),
        "error",
      );
    }
  }, [controller, showToast, t]);

  const subTabItems = useMemo(() => {
    const tabs: {
      id: SubTab;
      label: string;
      count: number | null;
      icon: LucideIcon;
    }[] = [
    {
      id: "overview",
      label: t("deals.overview"),
      count: null,
      icon: LayoutDashboard,
    },
    {
      id: "deals",
      label: t("deals.storeDeals"),
      count: feeds.deals.loading ? null : feeds.deals.total,
      icon: CircleDollarSign,
    },
    {
      id: "gamepass",
      label: t("deals.gamepassShort"),
      count: feeds.gamepass.loading ? null : feeds.gamepass.total,
      icon: Gamepad2,
    },
    {
      id: "giveaways",
      label: t("deals.freeGames"),
      count: feeds.giveaways.loading ? null : feeds.giveaways.total,
      icon: Gift,
    },
    {
      id: "playtester",
      label: t("deals.overviewPlaytests"),
      count: feeds.playtester.loading ? null : feeds.playtester.total,
      icon: MonitorPlay,
    },
    {
      id: "webgames",
      label: t("webgames.tab"),
      // Each portal reports a different total; the group has no single count.
      count: null,
      icon: Globe,
    },
    ];
    return tabs.map((tab) => ({
      id: tab.id,
      label: tab.label,
      icon: tab.icon,
      count: tab.count,
    }));
  }, [
    t,
    feeds.deals.loading,
    feeds.deals.total,
    feeds.gamepass.loading,
    feeds.gamepass.total,
    feeds.giveaways.loading,
    feeds.giveaways.total,
    feeds.playtester.loading,
    feeds.playtester.total,
  ]);

  const modalTarget = useMemo<ModalDealTarget | null>(
    () =>
      selectedDeal
        ? { type: "deal", data: selectedDeal.best, offers: selectedDeal.offers }
        : selectedGamePass
          ? { type: "gamepass", data: selectedGamePass }
          : selectedGiveaway
            ? { type: "giveaway", data: selectedGiveaway }
            : null,
    [selectedDeal, selectedGamePass, selectedGiveaway],
  );

  // Game-to-game navigation inside the detail modal follows whatever the grid
  // currently shows - the single portal's list or the merged All list. A game
  // opened from a recent chip may not be in the list, so it gets no arrows.
  const webGameList = useMemo<WebGameSummary[]>(() => {
    if (activeTab !== "webgames" || webSource === "itch") return [];
    return webSource === "all" ? feeds.webAll.items : feeds.web.items;
  }, [activeTab, webSource, feeds.webAll.items, feeds.web.items]);

  const selectedWebGameIndex = selectedWebGame
    ? webGameList.findIndex(
        (game) => game.source === selectedWebGame.source && game.id === selectedWebGame.id,
      )
    : -1;

  const webGameNavigation =
    selectedWebGame && selectedWebGameIndex >= 0
      ? {
          prev: selectedWebGameIndex > 0,
          next: selectedWebGameIndex < webGameList.length - 1,
        }
      : undefined;

  const handleNavigateWebGame = useCallback(
    (direction: -1 | 1) => {
      setSelectedWebGame((current) => {
        if (!current) return current;
        const index = webGameList.findIndex(
          (game) => game.source === current.source && game.id === current.id,
        );
        if (index < 0) return current;
        return webGameList[index + direction] ?? current;
      });
    },
    [webGameList],
  );

  // Genre pills above the grid: a single portal offers its own facet
  // categories; the merged view offers the shared genre vocabulary (each
  // slug is forwarded mapped per portal). Labels reuse the existing
  // `webgames.genre.*` keys where they exist, else the portal's own label.
  const genrePillOptions = useMemo(() => {
    const all = { value: "all", label: t("webgames.categoryAll") };
    if (webSource === "all") {
      return [
        all,
        ...WEBGAME_SHARED_GENRES.map((slug) => ({
          value: slug,
          label: webGameGenreLabel(slug, t),
        })),
      ];
    }
    if (webSource === "itch") return [all];
    return [
      all,
      ...WEBGAMES_FACETS[webSource].categories.map((category) => {
        const genreKey = webGameGenreKey(category.value, category.label);
        return {
          value: category.value,
          label: genreKey ? t(genreKey) : category.label,
        };
      }),
    ];
  }, [webSource, t]);

  const closeDealModal = () => {
    setSelectedDeal(null);
    setSelectedGamePass(null);
    setSelectedGiveaway(null);
  };

  // Memoised prop objects so the memoised OverviewTab can bail out on
  // unrelated page re-renders (they were fresh literals every render).
  const overviewTotals = useMemo(
    () => ({
      deals: feeds.deals.groups.length,
      giveaways: feeds.giveaways.total,
      gamepass: feeds.gamepass.total,
      playtests: feeds.playtester.total,
    }),
    [feeds.deals.groups.length, feeds.giveaways.total, feeds.gamepass.total, feeds.playtester.total],
  );
  const overviewLoading = useMemo(
    () => ({
      deals: feeds.deals.loading,
      giveaways: feeds.giveaways.loading,
      gamepass: feeds.gamepass.loading,
      playtester: feeds.playtester.loading,
    }),
    [feeds.deals.loading, feeds.giveaways.loading, feeds.gamepass.loading, feeds.playtester.loading],
  );
  const overviewErrors = useMemo(
    () => ({
      deals: feeds.deals.error,
      giveaways: feeds.giveaways.error,
      gamepass: feeds.gamepass.error,
      playtester: feeds.playtester.error,
    }),
    [feeds.deals.error, feeds.giveaways.error, feeds.gamepass.error, feeds.playtester.error],
  );

  const itchPillOptions = useMemo(
    () => [
      { value: "all", label: t("webgames.categoryAll") },
      ...ITCH_GENRES.map((g) => ({
        value: g.segment,
        label: g.label,
      })),
    ],
    [t],
  );

  const webGameSiblings = useMemo(
    () =>
      selectedWebGame
        ? webGameList.filter(
            (game) =>
              !(game.source === selectedWebGame.source && game.id === selectedWebGame.id) &&
              game.title.toLowerCase() === selectedWebGame.title.toLowerCase(),
          )
        : undefined,
    [selectedWebGame, webGameList],
  );

  return (
    <div className="deals-page page">
      <PageWidget page="deals" widget="dealsHeader">
        <div className="ui-item-dealsHeader">
          <PageHeader
            eyebrow={t("deals.eyebrow")}
            title={t("deals.title")}
            description={t("deals.description")}
            icon={<Tag size={20} aria-hidden="true" />}
            actions={
              <>
                <DocsHelpButton
                  articleId={activeTab === "webgames" ? "webgames" : "deals"}
                />
                <button
                  type="button"
                  className="deals-page-refresh"
                onClick={controller.reloadAll}
                aria-label={t("deals.refreshAll")}
                title={t("deals.refreshAll")}
              >
                  <RefreshCw size={15} aria-hidden="true" />
                  {t("common.refresh")}
                </button>
              </>
            }
          />
        </div>
      </PageWidget>

      <PageWidget page="deals" widget="subtabs">
        <div className="deals-sticky ui-item-subtabs">
          <SubTabs
            ariaLabel={t("deals.title")}
            value={activeTab}
            onChange={setActiveTab}
            items={subTabItems}
          />

          {activeFetchedAt != null && (
            <p className="deals-updated-indicator" role="note">
              {t("deals.updatedAt", {
                time: new Date(activeFetchedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })}
              {activeStale ? t("deals.staleSuffix") : ""}
            </p>
          )}

          {toolbar && activeFeed && (
            <div className="deals-toolbar-host" onKeyDown={handleToolbarKeyDown}>
              <DealsToolbar
                search={searchValue}
                onSearchChange={setSearch}
                searchPlaceholder={toolbar.searchPlaceholder}
                sort={toolbar.sort}
                filters={toolbar.filters}
                toggles={toolbar.toggles}
                density={density}
                onDensityChange={setDensity}
                loading={activeFeed.loading}
                onReload={() =>
                  controller.reloadSource(activeTab as Exclude<SubTab, "overview">)
                }
              />
              {activeTab === "webgames" &&
                webSource !== "all" &&
                webSource !== "itch" &&
                searchValue.trim().length > 0 && (
                  <div className="webgames-searches">
                    <button
                      type="button"
                      className="webgames-searches__all"
                      onClick={handleSearchAll}
                    >
                      {t("webgames.searchAll")}
                    </button>
                  </div>
                )}
              {activeTab === "webgames" && (
                <WebGamesSearchChips
                  scope={searchScope}
                  onPick={(term) => {
                    setSearch(term);
                    rememberWebGameSearch(searchScope, term);
                  }}
                />
              )}
            </div>
          )}
        </div>
      </PageWidget>

      <PageWidget page="deals" widget="dealsGrid">
        <div className="ui-item-dealsGrid deals-content">
          {activeTab === "overview" && (
            <>
            <div className="deals-overview-search">
              <input
                type="search"
                value={filters.deals.searchQuery}
                onChange={(e) =>
                  setFilters.deals((prev) => ({ ...prev, searchQuery: e.target.value }))
                }
                placeholder={t("deals.searchOverviewPlaceholder")}
                aria-label={t("deals.searchOverviewAria")}
              />
              {overviewQuery && (
                <span>{t("deals.matchCount", { count: displayedRails.bestDiscounts.length })}</span>
              )}
            </div>
            <OverviewTab
              rails={displayedRails}
              giveawayRails={displayedGiveawayRails}
              totals={overviewTotals}
              loading={overviewLoading}
              errors={overviewErrors}
              onReloadAll={controller.reloadAll}
              density={density}
              now={controller.now}
              onSelectTab={setActiveTab}
              onOpenUrl={handleOpenUrl}
              onInspectDeal={setSelectedDeal}
              onInspectGiveaway={setSelectedGiveaway}
              onInspectGamePass={setSelectedGamePass}
              onInspectPlaytester={setSelectedPlaytester}
            />
            </>
          )}

          {activeTab === "deals" && (
            <>
            <div className="deals-bulkbar">
              <button
                type="button"
                className={dealSelectMode ? "is-active" : ""}
                aria-pressed={dealSelectMode}
                onClick={() => {
                  setDealSelectMode((v) => !v);
                  setSelectedDealIds(new Set());
                }}
              >
                {dealSelectMode ? t("deals.exitSelectMode") : t("deals.selectMode")}
              </button>
              {dealSelectMode && (
                <>
                  <span>{t("deals.selectedHint", { count: selectedDealIds.size })}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDealIds(new Set(visibleDealGroups.map((g) => g.id)))
                    }
                  >
                    {t("deals.selectAllVisible")}
                  </button>
                  <button
                    type="button"
                    disabled={selectedDealIds.size === 0}
                    onClick={bulkWishlistSelectedDeals}
                  >
                    {t("deals.wishlistSelected")}
                  </button>
                  <button
                    type="button"
                    disabled={selectedDealIds.size === 0}
                    onClick={bulkHideSelectedDeals}
                  >
                    {t("deals.hideSelected")}
                  </button>
                </>
              )}
              {hiddenDealIds.length > 0 && (
                <button type="button" onClick={() => setHiddenDealIds([])}>
                  {t("deals.unhideAll", { count: hiddenDealIds.length })}
                </button>
              )}
            </div>
            <DealsPanel
              groups={visibleDealGroups}
              total={feeds.deals.total}
              loading={feeds.deals.loading}
              error={feeds.deals.error}
              density={density}
              onOpenUrl={handleOpenUrl}
              onInspect={handleInspectDealGroup}
              onReload={feeds.deals.reload}
              onResetFilters={toolbar?.onReset ?? NOOP_RESET}
            />
            </>
          )}

          {activeTab === "gamepass" && (
            <GamePassPanel
              games={feeds.gamepass.items}
              total={feeds.gamepass.total}
              loading={feeds.gamepass.loading}
              error={feeds.gamepass.error}
              density={density}
              onOpenUrl={handleOpenUrl}
              onInspect={setSelectedGamePass}
              onReload={feeds.gamepass.reload}
              onResetFilters={toolbar?.onReset ?? NOOP_RESET}
            />
          )}

          {activeTab === "giveaways" && (
            <GiveawaysPanel
              giveaways={feeds.giveaways.items}
              total={feeds.giveaways.total}
              loading={feeds.giveaways.loading}
              error={feeds.giveaways.error}
              density={density}
              now={controller.now}
              onOpenUrl={handleOpenUrl}
              onInspect={setSelectedGiveaway}
              onReload={feeds.giveaways.reload}
              onResetFilters={toolbar?.onReset ?? NOOP_RESET}
            />
          )}

          {activeTab === "playtester" && (
            <PlaytesterPanel
              games={feeds.playtester.items}
              total={feeds.playtester.total}
              loading={feeds.playtester.loading}
              error={feeds.playtester.error}
              density={density}
              hasMore={feeds.playtester.hasMore}
              loadingMore={feeds.playtester.loadingMore}
              onLoadMore={feeds.playtester.loadMore}
              onOpenUrl={handleOpenUrl}
              onInspect={setSelectedPlaytester}
              onReload={feeds.playtester.reload}
              onResetFilters={toolbar?.onReset ?? NOOP_RESET}
            />
          )}

          {activeTab === "webgames" && (
            <>
              <WebGamesSourceTabs value={webSource} onChange={setWebSource} />
              {webSource !== "itch" && (
                <div className="webgames-source-tools">
                  <WebGamesSourceHealth
                    onRetry={controller.reloadWebPortal}
                    onRefreshAll={controller.refreshAllWebPortals}
                    retryable={
                      webSource === "all" ? WEB_GAME_SOURCES : [webSource as WebGameSource]
                    }
                  />
                  {webSource === "spawn" && <WebGamesCreateButton source="spawn" />}
                </div>
              )}
              {webSource === "itch" ? (
                <>
                <WebGamesCategoryPills
                  options={itchPillOptions}
                  value={filters.itch.category}
                  onChange={(value) =>
                    setFilters.itch((prev) => ({ ...prev, category: value }))
                  }
                />
                <ItchPanel
                  games={feeds.itch.items}
                  total={feeds.itch.total}
                  loading={feeds.itch.loading}
                  error={feeds.itch.error}
                  density={density}
                  hasMore={feeds.itch.hasMore}
                  loadingMore={feeds.itch.loadingMore}
                  ownedOnly={filters.itch.ownedOnly}
                  authenticated={feeds.itch.authenticated}
                  onLoadMore={feeds.itch.loadMore}
                  onOpenUrl={handleOpenUrl}
                  onInspect={setSelectedItchGame}
                  onReload={feeds.itch.reload}
                  onResetFilters={toolbar?.onReset ?? NOOP_RESET}
                  onSignIn={signInToItch}
                />
                </>
              ) : (
                <>
                  <WebGamesCategoryPills
                    options={genrePillOptions}
                    value={
                      webSource === "all"
                        ? (filters.webAll.genre ?? "all")
                        : filters.web.category
                    }
                    onChange={(value) => {
                      if (webSource === "all") {
                        setFilters.webAll((prev) => ({ ...prev, genre: value }));
                      } else {
                        setFilters.web((prev) => ({ ...prev, category: value }));
                      }
                    }}
                  />
                  <WebGamesPanel
                    source={webSource}
                    games={webSource === "all" ? feeds.webAll.items : feeds.web.items}
                    total={webSource === "all" ? feeds.webAll.total : feeds.web.total}
                    loading={
                      webSource === "all" ? feeds.webAll.loading : feeds.web.loading
                    }
                    error={webSource === "all" ? feeds.webAll.error : feeds.web.error}
                    errorInfo={
                      webSource === "all" ? feeds.webAll.errorInfo : feeds.web.errorInfo
                    }
                    loadMoreError={
                      webSource === "all"
                        ? feeds.webAll.loadMoreError
                        : feeds.web.loadMoreError
                    }
                    loadMoreErrorInfo={
                      webSource === "all"
                        ? feeds.webAll.loadMoreErrorInfo
                        : feeds.web.loadMoreErrorInfo
                    }
                    stale={webSource === "all" ? feeds.webAll.stale : feeds.web.stale}
                    fetchedAt={
                      webSource === "all" ? feeds.webAll.fetchedAt : feeds.web.fetchedAt
                    }
                    density={density}
                    hasMore={
                      webSource === "all" ? feeds.webAll.hasMore : feeds.web.hasMore
                    }
                    loadingMore={
                      webSource === "all"
                        ? feeds.webAll.loadingMore
                        : feeds.web.loadingMore
                    }
                    capped={webSource === "all" ? false : feeds.web.capped}
                    topOnly={
                      webSource === "all"
                        ? false
                        : WEBGAMES_FACETS[webSource].topOnly === true
                    }
                    allView={webSource === "all"}
                    onLoadMore={
                      webSource === "all" ? feeds.webAll.loadMore : feeds.web.loadMore
                    }
                    onOpenUrl={handleOpenUrl}
                    onInspect={setSelectedWebGame}
                    onPlay={handlePlayWebGame}
                    onReload={
                      webSource === "all" ? feeds.webAll.reload : feeds.web.reload
                    }
                    onResetFilters={toolbar?.onReset ?? NOOP_RESET}
                  />
                  {webSource === "spawn" && (
                    <button
                      type="button"
                      className="webgames-spawn-attribution"
                      onClick={() => void handleOpenUrl("https://spawn.co")}
                    >
                      <Globe size={13} aria-hidden="true" />
                      {t("webgames.spawnAttribution")}
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </PageWidget>

      <DealDetailModal
        target={modalTarget}
        onClose={closeDealModal}
        onOpenUrl={handleOpenUrl}
      />

      <PlaytesterDetailModal
        game={selectedPlaytester}
        onClose={() => setSelectedPlaytester(null)}
        onOpenUrl={handleOpenUrl}
      />

      <WebGameDetailModal
        game={selectedWebGame}
        onClose={() => setSelectedWebGame(null)}
        onOpenUrl={handleOpenUrl}
        onNavigate={webGameNavigation ? handleNavigateWebGame : undefined}
        canNavigate={webGameNavigation}
        siblings={webGameSiblings}
        onSwitchGame={setSelectedWebGame}
        onTagClick={(label) => {
          setSelectedWebGame(null);
          setSearch(label);
        }}
      />

      <ItchGameDetailModal
        game={selectedItchGame}
        onClose={() => setSelectedItchGame(null)}
        onOpenUrl={handleOpenUrl}
      />

      <ConfirmModal
        open={pendingAdultGame !== null}
        title={t("webgames.adultConfirmTitle")}
        message={t("webgames.adultConfirmBody", {
          game: pendingAdultGame?.title ?? "",
        })}
        confirmLabel={t("webgames.adultConfirmAction")}
        confirmVariant="primary"
        onConfirm={() => {
          const game = pendingAdultGame;
          setPendingAdultGame(null);
          if (game) void playWebGameNow(game);
        }}
        onCancel={() => setPendingAdultGame(null)}
      />
    </div>
  );
}
