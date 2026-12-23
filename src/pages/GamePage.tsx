import {
  lazy,
  useCallback,
  useEffect,
  useState,
  useRef,
  useMemo,
  type ReactNode,
} from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { Link } from "react-router-dom";
import {
  useGameById,
  useGameActions,
  useGamesHydrated,
  useRunningIds,
  NO_IGDB_MATCH_SOURCE,
} from "../context/GameContext";
import { metadataUrlDisagreesWithName } from "../context/game/useEnrich";
import { useToast } from "../context/ToastContext";
import { useLanguage } from "../context/LanguageContext";
import {
  useSettings,
  useLayoutSettings,
  useDetailTabOrder,
  useDetailTopBarLayout,
  type DetailSectionKey,
} from "../context/SettingsContext";
import {
  isDetailTopBarKeyAvailable,
  type DetailTopBarKey,
} from "../context/interfaceLayout";
import { useActivitySessions } from "../context/ActivityContext";
import { EDIT_GAME_TABS, type EditGameTab } from "../components/game/editGameTabs";import PageWidget from "../components/PageWidget";
import { preloadOnce, usePrefetchOnIntent } from "../utils/preload";
import {
  preloadEditGameModal,
  preloadGameTab,
} from "../utils/preloads";
import { useSizeUnit } from "../hooks/useSizeUnit";
import { useMemoryPurge } from "../hooks/useMemoryPurge";
import { useSteamAppId } from "../hooks/useSteamAppId";
import { fetchSteamDlc } from "../components/game/useSteamDlc";
import { deferAfterDelayToIdle } from "../utils/idle";
import { type Game, gameDisplayName } from "../types/game";
import CrackWatchCard from "../components/CrackWatchCard";
import ProtonDBCard from "../components/ProtonDBCard";
import GameRelationsCard from "../components/GameRelationsCard";
import DeferredMount from "../components/game/DeferredMount";
import GameHero from "../components/game/GameHero";
import GameContextMenu from "../components/game/GameContextMenu";
import GameTabs from "../components/game/GameTabs";
import GameQuickActions from "../components/game/GameQuickActions";
import GameMediaSpotlight from "../components/game/GameMediaSpotlight";
import GameQuickStatsBar from "../components/game/GameQuickStatsBar";
import GameActivityPulseCard from "../components/game/GameActivityPulseCard";
import GameValueCard from "../components/game/GameValueCard";
import ImageLightbox from "../components/game/ImageLightbox";
import InfoKpiCard, { GameInfoEssentialsStrip } from "../components/game/InfoKpiCard";
import { useGameCompatSummary } from "../components/game/useGameCompatSummary";
import GameLaunchActions from "../components/game/GameLaunchActions";
import StoreGameLoadingSkeleton from "../components/store/StoreGameLoadingSkeleton";
import { steamCodeForUi } from "../i18n/languages";
import RatingsKpiCard from "../components/game/RatingsKpiCard";
import SpecsCard from "../components/game/SpecsCard";
import TimeToBeatCard from "../components/game/TimeToBeatCard";
import SpeedrunCard from "../components/game/speedrun/SpeedrunCard";
import ReleasesCard from "../components/game/ReleasesCard";
import LanguagesSection from "../components/game/LanguagesSection";
import AboutSection from "../components/game/AboutSection";
import StorylineSection from "../components/game/StorylineSection";
import SystemRequirementsCard from "../components/game/SystemRequirementsCard";
import DetailSectionsHiddenNote from "../components/game/DetailSectionsHiddenNote";
import SteamFeaturesCard from "../components/game/SteamFeaturesCard";
import GameSaveBackupCard from "../components/game/GameSaveBackupCard";
import GameFamilyShareBanner from "../components/game/GameFamilyShareBanner";
import DetailRail from "../components/game/DetailRail";
import { GAME_RAIL_GROUPS } from "../components/game/detailRailGroups";
import { readPersistedLookupFound } from "../components/game/mapLookupStorage";
import { GameTabSkeleton } from "../components/game/tabs";
import { useGameNotes } from "../hooks/useGameNotes";
import { useGameMaps } from "../hooks/useGameMaps";
import { useGallery } from "./community/gallery/useGallery";
import {
  hasSeenGameGallery,
  markGameGallerySeen,
} from "../components/game/gallery/gameGallerySession";
import "../styles/game-page.css";
import "../styles/game-tabs.css";

import { useAchievementOverview } from "../context/AchievementContext";
import { useSaves } from "../context/SavesContext";
import { Button, ConfirmModal } from "../components/ui";
import AsyncSurface from "../components/AsyncSurface";
import {
  IconOverview,
  IconMessageSquare,
  IconActivity,
  IconTrophy,
  IconWrench,
  IconGlobe,
  IconNewspaper,
  IconFileText,
  IconDlc,
  IconSave,
  IconMap,
  IconImage,
  IconBookOpen,
  IconChevronLeft,
  IconExternalLink,
} from "../components/game/icons";

/**
 * The eight content-heavy detail tabs are lazy chunks: opening a game should
 * not pay for the review parser, the map viewer and the achievement grid
 * before the Overview has painted.
 */
const ReviewsTab = lazy(() => import("../components/reviews/ReviewsTab"));
const AchievementsTab = lazy(() => import("../components/AchievementsTab"));
const WebLinksTab = lazy(() => import("../components/WebLinksTab"));
const GameNewsTab = lazy(() => import("../components/game/GameNewsTab"));
const MapTab = lazy(() => import("../components/game/MapTab"));
const NotesTab = lazy(() => import("../components/game/notes/NotesTab"));
const GameDlcTab = lazy(() => import("../components/game/dlc/DlcTab"));
const GameActivityTab = lazy(() =>
  import("../components/game/GameActivityTab").then((module) => ({
    default: module.GameActivityTab,
  })),
);
// Mods pulls in the whole mod workspace graph and Saves the save manager
// (together ~200 KB of route-specific CSS); neither paints on the overview.
const ModsTab = lazy(() => import("../components/mods/ModsTab"));
const SaveBackupTab = lazy(() => import("../components/game/SaveBackupTab"));
const GameGalleryTab = lazy(() =>
  import("../components/game/gallery/GameGalleryTab").then((module) => ({
    default: module.GameGalleryTab,
  })),
);
const PcgamingWikiTab = lazy(
  () => import("../components/pcgamingwiki/PcgamingWikiTab"),
);

// The per-game editor (154 KB: metadata, compatibility, artwork, launch
// rules) opens only from Edit actions, so it must not ride along with the
// detail page the user just clicked.
const EditGameModal = lazy(() =>
  import("../components/game/EditGameModal").then((m) => ({
    default: m.EditGameModal,
  })),
);

// The Wine/Proton logs viewer is Linux-only and opens only from the top-bar
// action, so it follows the editor's pattern instead of riding along with
// the detail page chunk: warmed on intent, mounted on open.
const WineLogsModal = lazy(() =>
  import("../components/game/wineLogs/WineLogsModal").then((m) => ({
    default: m.WineLogsModal,
  })),
);

function preloadWineLogsModal(): void {
  preloadOnce("wine-logs-modal", () =>
    import("../components/game/wineLogs/WineLogsModal"),
  );
}

type GamePageTab =
  | "overview"
  | "reviews"
  | "activity"
  | "notes"
  | "achievements"
  | "mods"
  | "saves"
  | "weblinks"
  | "pcgamingwiki"
  | "news"
  | "dlc"
  | "map"
  | "gallery";

const VALID_TABS = new Set<GamePageTab>([
  "overview",
  "reviews",
  "activity",
  "notes",
  "achievements",
  "mods",
  "saves",
  "weblinks",
  "pcgamingwiki",
  "news",
  "dlc",
  "map",
  "gallery",
]);

/**
 * Detail-top-bar keys that open an edit-modal section. The bar's keys are
 * namespaced (`editDetails`) while the modal's tabs are bare (`details`), so
 * this is the one place that maps the two.
 */
const EDIT_TAB_FOR_TOP_BAR: Partial<Record<DetailTopBarKey, EditGameTab>> = {
  editDetails: "details",
  editMedia: "media",
  editLaunch: "launch",
  editCompatibility: "compatibility",
};

const ignoreGalleryCount = () => {};

/** Stable empty fallback so `game.screenshots ?? EMPTY_SCREENSHOTS` keeps one identity. */
const EMPTY_SCREENSHOTS: string[] = [];

/** Sections the library overview renders, in display order (see DetailSectionsHiddenNote). */
const DETAIL_SECTION_KEYS: DetailSectionKey[] = [
  "dlc",
  "steamFeatures",
  "systemRequirements",
  "gameRelations",
  "timeToBeat",
  "speedrun",
  "protonDb",
  "releases",
  "reviews",
  "activity",
  "gallery",
  "notes",
  "achievements",
  "mods",
  "saves",
  "weblinks",
  "pcgamingwiki",
  "news",
  "map",
];

function GameNotFound() {
  const navigate = useNavigate();
  const { t } = useLanguage();
  return (
    <div className="main-empty">
      <svg
        className="main-empty-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </svg>
      <h1 className="main-empty-title">{t("game.notFoundTitle")}</h1>
      <p className="main-empty-subtitle">{t("game.notFoundSubtitle")}</p>
      <Button variant="ghost" size="sm" onClick={() => navigate("/library")}>
        {t("page.game.backToLibrary")}
      </Button>
    </div>
  );
}

/**
 * Compatibility bridge for the detail-cache loader. Phase 2 kept
 * `loadGameDetail` on the wide compatibility context because it also owns LRU
 * residency and in-flight coalescing. Isolating that one subscription here
 * lets the detail tree use only narrow game/action/activity/achievement slices.
 */
function GameDetailLoader({ gameId }: { gameId: string }) {
  const { loadGameDetail } = useGameActions();

  useEffect(() => {
    return deferAfterDelayToIdle(() => {
      void loadGameDetail(gameId);
    }, 4_000, 5_000);
  }, [gameId, loadGameDetail]);

  return null;
}

/**
 * Detail-page side cards can each start IPC/network work. Keep the hero and
 * primary facts immediate, but don't let below-the-fold cards join the cold
 * first-page render just because they are within a large preload margin.
 */
function GamePageDeferredMount({ children }: { children: ReactNode }) {
  return (
    <DeferredMount rootMargin="96px" idleTimeout={5_000}>
      {children}
    </DeferredMount>
  );
}

/**
 * Docked Play bar — appears once the hero's action cluster scrolls out of
 * view. The visibility state lives here (driven by `heroNode`) so a scroll
 * across the threshold re-renders only this bar, not the whole detail tree.
 */
function DockedPlayBar({
  game,
  heroNode,
  hidden,
  onLaunch,
  onLaunchOptions,
}: {
  game: Game;
  heroNode: HTMLDivElement | null;
  hidden: boolean;
  onLaunch: () => void;
  onLaunchOptions: () => void;
}) {
  const { t } = useLanguage();
  const [heroInView, setHeroInView] = useState(true);

  useEffect(() => {
    if (!heroNode || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setHeroInView(entry.isIntersecting),
    );
    observer.observe(heroNode);
    return () => observer.disconnect();
  }, [heroNode]);

  if (hidden || heroInView) return null;

  return (
    <div className="game-docked-bar" role="region" aria-label={gameDisplayName(game)}>
      {game.coverArtUrl && (
        <img
          className="game-docked-bar__poster"
          src={game.coverArtUrl}
          alt=""
          loading="lazy"
        />
      )}
      <div className="game-docked-bar__text">
        <span className="game-docked-bar__title" title={gameDisplayName(game)}>
          {gameDisplayName(game)}
        </span>
        <span className="game-docked-bar__status">
          {game.installed ? t("filter.installed") : t("game.notInstalled")}
        </span>
      </div>
      <GameLaunchActions game={game} onLaunch={onLaunch} onLaunchOptions={onLaunchOptions} size="sm" />
    </div>
  );
}

function GameDetail({ game, hideBackLink = false }: { game: Game; hideBackLink?: boolean }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { showToast } = useToast();
  const { t, language } = useLanguage();
  const {
    launchGame,
    enrichGameMetadata,
    fetchGameHltb,
    removeGame,
    updateGame,
    forceCloseGame,
  } = useGameActions();
  const runningIds = useRunningIds();
  const { unit: sizeUnit } = useSizeUnit();
  const { appId: heroSteamAppId } = useSteamAppId(game);
  const { isSimpleUi, showDeckVerified, showFullLinuxUi } = useSettings();
  const { detailSectionVisible } = useLayoutSettings();
  const { enabled: savesEnabled } = useSaves();
  const [mapHasResult, setMapHasResult] = useState<boolean | null>(() =>
    readPersistedLookupFound(game.id)
  );

  useEffect(() => {
    setMapHasResult(readPersistedLookupFound(game.id));
  }, [game.id]);
  const { order: topBarOrder, hidden: topBarHidden } = useDetailTopBarLayout("game");
  const { getAchievementSummary } = useAchievementOverview();
  const {
    notes: gameNotes,
    loading: notesLoading,
    error: notesError,
    reload: reloadNotes,
    createNote,
    updateNote,
    deleteNote,
  } = useGameNotes(game.id, game.notes, () =>
    updateGame(game.id, { notes: undefined }),
  );

  // Achievement total from the active source (Steam / GOG / Epic / Retro /
  // manual), falling back to the legacy Steam-synced array for games that
  // predate the multi-source cache.
  const achievementTotal =
    getAchievementSummary(game.id)?.total ?? game.steamAchievements?.length ?? null;

  // Glance-zone compatibility summary (real ProtonDB tier + anti-cheat /
  // controller signals). This is a second lightweight fetch alongside the
  // rail cards' own fetches (both commands are server-cached) so the
  // collapsed "Game" rail header and the QuickStats tile can show the
  // worst signal without opening the group.
  const compat = useGameCompatSummary(
    heroSteamAppId ?? game.steamAppId ?? null,
    showDeckVerified,
    language,
  );

  // DLC owned/total for the tab badge + QuickStats tile. Goes through
  // useSteamDlc's shared fetch (module cache + in-flight dedupe keyed by
  // appid:lang) instead of a page-local invoke, so this summary, the DLC
  // tab and any other consumer share one `steam_get_game_dlcs` request
  // per appid+lang rather than firing one each on mount.
  const [dlcSummary, setDlcSummary] = useState<{ owned: number; total: number } | null>(null);
  const dlcAppId = heroSteamAppId ?? game.steamAppId ?? null;
  useEffect(() => {
    if (!dlcAppId) {
      setDlcSummary(null);
      return;
    }
    let cancelled = false;
    fetchSteamDlc(dlcAppId, steamCodeForUi(language))
      .then((res) => {
        if (cancelled) return;
        setDlcSummary(
          res && res.totalDlcs > 0
            ? { owned: res.ownedCount, total: res.totalDlcs }
            : null,
        );
      })
      .catch(() => {
        if (!cancelled) setDlcSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [dlcAppId, language]);

  // Backup count reported by SaveBackupTab once visited (kept-mounted
  // panels make it sticky for the rest of the visit).
  const [savesCount, setSavesCount] = useState<number | null>(null);
  const handleSavesCountChange = useCallback((count: number) => {
    setSavesCount(count);
  }, []);

  // Tabs the user explicitly opened via a hidden-section deep-link notice
  // ("Open anyway") — rendered for this visit despite the layout setting.
  const [forceVisibleTabs, setForceVisibleTabs] = useState<ReadonlySet<GamePageTab>>(
    () => new Set(),
  );

  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  // Which edit-modal section to open, or null while the modal is closed.
  const [editTab, setEditTab] = useState<EditGameTab | null>(null);
  const [editFocus, setEditFocus] = useState<"purchaseCost" | "steamAppId" | null>(null);
  const editing = editTab !== null;

  // The editor is by far the heaviest dialog this page opens. Warm it only
  // on explicit intent (hover/focus on an edit action or the hero context
  // menu) - loading its chunk automatically while the game page is still
  // settling made the first open noticeably heavier.
  const editIntent = usePrefetchOnIntent(preloadEditGameModal);
  const [wineLogsOpen, setWineLogsOpen] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  // Tab synchronization with URL search query param
  const urlTab = searchParams.get("tab") as GamePageTab | null;
  const activeTab: GamePageTab = urlTab && VALID_TABS.has(urlTab) ? urlTab : "overview";

  // Game-scoped capture gallery. The controller hydrates from the shared
  // gallery cache, then refreshes detected folders in the background and
  // merges the clip registry. Its count decides whether the tab exists.
  const galleryGames = useMemo(() => [game], [game]);
  const galleryScope = useMemo(
    () => ({
      gameId: game.id,
      gameName: game.name,
      displayName: gameDisplayName(game),
      steamAppId: heroSteamAppId ?? game.steamAppId ?? null,
    }),
    [game, heroSteamAppId],
  );
  const gallery = useGallery(galleryGames, "all", ignoreGalleryCount, {
    scope: galleryScope,
    refreshCustomFolders: false,
    probeDelayMs: 2_000,
    persistDetection: false,
    autoDetect: false,
  });
  const [gallerySeen, setGallerySeen] = useState(() =>
    hasSeenGameGallery(game.id),
  );

  useEffect(() => {
    setGallerySeen(hasSeenGameGallery(game.id));
  }, [game.id]);

  useEffect(() => {
    if (gallery.totalCaptures > 0 && !gallerySeen) {
      markGameGallerySeen(game.id);
      setGallerySeen(true);
    }
  }, [game.id, gallery.totalCaptures, gallerySeen]);

  // A tab is reachable unless it's a simple-UI-only exclusion or the user
  // disabled that detail section in Settings → Appearance. Gallery and DLC
  // are ALWAYS rendered (subject only to that settings gate): their empty
  // states carry the CTAs, instead of the tabs silently not existing until
  // data arrives (captures present / Steam AppID resolved).
  const isTabVisible = useCallback(
    (tab: GamePageTab): boolean => {
      if (tab === "overview") return true;
      if (isSimpleUi && (tab === "weblinks" || tab === "news")) return false;
      if (tab === "saves") return savesEnabled && detailSectionVisible.saves;
      return detailSectionVisible[tab as DetailSectionKey];
    },
    [isSimpleUi, detailSectionVisible, savesEnabled],
  );

  const effectiveTab: GamePageTab =
    activeTab !== "overview" && !isTabVisible(activeTab) && !forceVisibleTabs.has(activeTab)
      ? "overview"
      : activeTab;
  // Deep-link / hero shortcut to a section hidden by layout settings: show
  // an inline notice (with "Open anyway") instead of silently landing on
  // Overview. Suppressed once the user opens that tab anyway.
  const requestedHiddenTab =
    activeTab !== "overview" && !isTabVisible(activeTab) && !forceVisibleTabs.has(activeTab)
      ? activeTab
      : null;

  // Keep-mounted panels (mirrors StoreGameDetail): a tab mounts the first
  // time it is activated, then stays mounted (hidden) so scroll position,
  // fetched state and inner focus survive tab switches.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<GamePageTab>>(
    () => new Set([effectiveTab]),
  );
  useEffect(() => {
    setVisitedTabs((previous) => {
      if (previous.has(effectiveTab)) return previous;
      const next = new Set(previous);
      next.add(effectiveTab);
      return next;
    });
  }, [effectiveTab]);

  // Hidden tabs keep DOM/media/state for cheap switching; once the window is
  // truly idle in the tray, drop them and remount lazily on the next tab visit.
  useMemoryPurge(() => {
    setVisitedTabs((previous) =>
      previous.size === 1 && previous.has(effectiveTab) ? previous : new Set([effectiveTab]),
    );
  });

  const panelRefs = useRef(new Map<GamePageTab, HTMLDivElement | null>());
  const previousTabRef = useRef<GamePageTab>(effectiveTab);
  useEffect(() => {
    if (previousTabRef.current === effectiveTab) return;
    // A first-visited tab's panel only mounts once the visitedTabs effect
    // above has run, so on the tab-change commit there is nothing to focus
    // yet. Leave previousTabRef untouched and retry when visitedTabs lands.
    const panel = panelRefs.current.get(effectiveTab);
    if (!panel) return;
    previousTabRef.current = effectiveTab;
    panel.focus({ preventScroll: true });
  }, [effectiveTab, visitedTabs]);

  const setPanelRef = useCallback(
    (tab: GamePageTab) => (node: HTMLDivElement | null) => {
      if (node) panelRefs.current.set(tab, node);
      else panelRefs.current.delete(tab);
    },
    [],
  );

  const renderTabPanel = useCallback(
    (tab: GamePageTab, node: ReactNode) => {
      if (!visitedTabs.has(tab)) return null;
      return (
        <div
          key={tab}
          ref={setPanelRef(tab)}
          hidden={effectiveTab !== tab}
          role="tabpanel"
          id={`game-panel-${tab}`}
          aria-labelledby={`game-tab-${tab}`}
          tabIndex={-1}
          className="game-tab-panel"
        >
          {node}
        </div>
      );
    },
    [visitedTabs, effectiveTab, setPanelRef],
  );

  // Provider catalogues are only needed once the Map tab is opened. Resolving
  // them during the Overview mount made the first game page race five
  // catalogue loads/rebuilds against its own detail, media and rail requests.
  const mapLookup = useGameMaps(game.name, { enabled: effectiveTab === "map" });
  const mapAvailable = mapHasResult ?? mapLookup.sources.length > 0;
  const mapStatusKnown = mapLookup.status !== "loading" || mapHasResult !== null;

  const handleTabChange = useCallback(
    (newTab: GamePageTab) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (newTab === "overview") next.delete("tab");
          else next.set("tab", newTab);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  // Screenshot Lightbox opener
  const handleOpenScreenshot = useCallback((_src: string, index?: number) => {
    setLightboxIndex(index ?? 0);
    setLightboxOpen(true);
  }, []);

  // Both the quick-stats tile and the value card land on the same field, so
  // "set cost" always means the same thing on this page.
  const openCostEditor = useCallback(() => {
    setEditFocus("purchaseCost");
    setEditTab("details");
  }, [setEditFocus, setEditTab]);

  // Stable editor/lightbox/modal openers: memoized cards below compare props
  // shallowly, so an inline closure per render would defeat every boundary.
  const openMediaEditor = useCallback(() => setEditTab("media"), []);
  const openLaunchEditor = useCallback(() => setEditTab("launch"), []);
  const openDetailsEditor = useCallback(() => setEditTab("details"), []);
  const openSavesTab = useCallback(() => handleTabChange("saves"), [handleTabChange]);
  const closeLightbox = useCallback(() => setLightboxOpen(false), []);
  const closeEditModal = useCallback(() => {
    setEditTab(null);
    setEditFocus(null);
  }, []);
  const openWineLogs = useCallback(() => setWineLogsOpen(true), []);
  const closeWineLogs = useCallback(() => setWineLogsOpen(false), []);
  const wineLogsIntent = usePrefetchOnIntent(preloadWineLogsModal);
  const handleOpenEditTabFromWineLogs = useCallback((tab: EditGameTab) => {
    setWineLogsOpen(false);
    setEditTab(tab);
  }, []);
  const handleRemoveRequest = useCallback(() => setShowRemoveConfirm(true), []);
  const cancelRemove = useCallback(() => setShowRemoveConfirm(false), []);
  const handleSetSteamAppId = useCallback(() => {
    setEditFocus("steamAppId");
    setEditTab("media");
  }, []);
  const handleWebsitesChange = useCallback(
    (websites: string[]) =>
      updateGame(game.id, {
        websites: websites.length > 0 ? websites : undefined,
      }),
    [updateGame, game.id],
  );
  const handleModsSized = useCallback(
    (info: { totalBytes: number; folder?: string }) =>
      updateGame(game.id, {
        modsSizeBytes: info.totalBytes > 0 ? info.totalBytes : undefined,
        modsFolder: info.folder,
        modsDetectedAt:
          info.totalBytes > 0 ? new Date().toISOString() : undefined,
      }),
    [updateGame, game.id],
  );

  // Lazy metadata auto-enrichment on mount. `metadataSource` is persisted
  // by the enrichment pipeline — set to the real source (e.g. "IGDB") after
  // a successful fetch, or to NO_IGDB_MATCH_SOURCE when nothing matched.
  // So once metadata has been fetched for this game, don't re-reach for the
  // network on every page reopen (games that legitimately lack timeToBeat /
  // collection would otherwise trigger a redundant refetch each visit). The
  // only exception is a game marked no-match whose IGDB id later became
  // known — reaching out by id can un-gate it.
  const enrichmentStartedRef = useRef(false);
  const enrichmentScheduledRef = useRef(false);
  useEffect(() => {
    if (enrichmentStartedRef.current) return;
    if (enrichmentScheduledRef.current) return;
    if (!game.name) return;
    const schedule = (task: () => void) => {
      enrichmentScheduledRef.current = true;
      return deferAfterDelayToIdle(() => {
        enrichmentScheduledRef.current = false;
        enrichmentStartedRef.current = true;
        task();
      }, 6_000, 4_000);
    };
    // Rows that still carry legacy IGDB time-to-beat data (or none at
    // all) get upgraded to HowLongToBeat stats.
    const needsHltb = !game.timeToBeat?.hltb;
    const alreadyEnriched =
      !!game.metadataSource &&
      !(game.metadataSource === NO_IGDB_MATCH_SOURCE && game.igdbId != null) &&
      // A stored IGDB URL for another game means the identity is corrupt
      // (the legacy Star Citizen -> Citizen Sleeper 2 mapping). Re-enrich so
      // the stored appid/id is validated and repaired.
      !metadataUrlDisagreesWithName(game);
    if (alreadyEnriched) {
      if (!needsHltb) return;
      const cancel = schedule(() => {
        fetchGameHltb(game.id, game.name).catch((err) =>
          console.error("HLTB refresh failed:", err)
        );
      });
      return () => {
        cancel();
        enrichmentScheduledRef.current = false;
      };
    }

    const hasDescription = !!game.description;
    const hasCollection = !!game.collection;
    const hasDeveloper = !!game.developer;
    const hasPublisher = !!game.publisher;
    const hasGenres = !!(game.genres && game.genres.length > 0);
    const hasAllRelationFields = hasCollection && hasDeveloper && hasPublisher && hasGenres;
    const missedCollectionId = !!game.collection && game.collectionId === undefined;

    if (
      !metadataUrlDisagreesWithName(game) &&
      hasDescription &&
      !needsHltb &&
      hasAllRelationFields &&
      !missedCollectionId
    ) {
      return;
    }

    const cancel = schedule(() => {
      enrichGameMetadata(game.id, game.name, game.steamAppId).catch((err) =>
        console.error("Auto-enrichment failed:", err)
      );
    });
    return () => {
      cancel();
      enrichmentScheduledRef.current = false;
    };
  }, [
    game.id,
    game.name,
    game.steamAppId,
    game.description,
    game.timeToBeat,
    game.metadataSource,
    game.metadataUrl,
    game.igdbId,
    game.collection,
    game.collectionId,
    game.developer,
    game.publisher,
    game.genres,
    enrichGameMetadata,
    fetchGameHltb,
  ]);

  const handleLaunch = useCallback(() => {
    launchGame(game);
  }, [launchGame, game]);

  const handleRefreshHltb = useCallback(
    () => fetchGameHltb(game.id, game.name),
    [fetchGameHltb, game.id, game.name],
  );

  const handleWineLogsLaunch = useCallback(() => {
    setWineLogsOpen(false);
    launchGame(game);
  }, [launchGame, game]);

  const [heroContextMenu, setHeroContextMenu] = useState<{ x: number; y: number } | null>(null);
  const handleHeroContextMenu = useCallback(
    (event: { preventDefault: () => void; clientX: number; clientY: number }) => {
      event.preventDefault();
      preloadEditGameModal();
      setHeroContextMenu({ x: event.clientX, y: event.clientY });
    },
    [],
  );

  // Hero anchor for the docked Play bar: only the node lives here, so the
  // scroll-driven visibility state inside DockedPlayBar never re-renders
  // the whole detail tree when the hero crosses the viewport edge.
  const [heroNode, setHeroNode] = useState<HTMLDivElement | null>(null);
  const heroRef = useCallback((node: HTMLDivElement | null) => {
    setHeroNode(node);
  }, []);

  // Collapsed "Game" rail-group header badges: real ProtonDB tier plus the
  // worst extra signal (broken anti-cheat outranks everything else).
  const compatBadges = useMemo(() => {
    if (!showDeckVerified) return undefined;
    const badges: ReactNode[] = [];
    if (compat.tier) {
      const tone =
        compat.tier === "borked"
          ? "danger"
          : compat.tier === "bronze"
            ? "warning"
            : compat.tier === "pending"
              ? "muted"
              : "success";
      badges.push(
        <span key="tier" className="rail-group__badge" data-tone={tone}>
          {t(`protondb.tier.${compat.tier}`)}
        </span>,
      );
    }
    if (compat.antiCheat?.state === "broken") {
      badges.push(
        <span key="anticheat" className="rail-group__badge" data-tone="danger" title={compat.antiCheat.text}>
          Anti-cheat: broken
        </span>,
      );
    } else if (compat.antiCheat?.state === "present") {
      badges.push(
        <span key="anticheat" className="rail-group__badge" data-tone="warning" title={compat.antiCheat.text}>
          Anti-cheat
        </span>,
      );
    } else if (compat.controller === "partial" && compat.tier) {
      badges.push(
        <span key="controller" className="rail-group__badge" data-tone="warning">
          Partial controller
        </span>,
      );
    }
    return badges.length > 0 ? <>{badges}</> : undefined;
  }, [compat.antiCheat, compat.controller, compat.tier, showDeckVerified, t]);

  const displayName = useMemo(() => gameDisplayName(game), [game]);

  const handleBack = useCallback(() => {
    // Entered from Library/sidebar: browser Back restores the exact
    // library scroll/filter history entry (MainContent POP restore).
    let fromLibrary = false;
    try {
      fromLibrary = sessionStorage.getItem("gamelib:return-to-library") === "library";
      if (fromLibrary) sessionStorage.removeItem("gamelib:return-to-library");
    } catch {
      fromLibrary = false;
    }
    if (fromLibrary) navigate(-1);
    else navigate("/library");
  }, [navigate]);

  const handleConfirmRemove = useCallback(() => {
    removeGame(game.id);
    showToast(t("game.removed", { name: displayName }), "info");
    navigate("/library");
  }, [removeGame, showToast, t, displayName, navigate]);

  const { getGameSessions } = useActivitySessions();
  const gameSessions = useMemo(() => getGameSessions(game.id), [getGameSessions, game.id]);
  const sessionCount = gameSessions.length;

  const gameTabOrder = useDetailTabOrder("game");

  // The facts band only appears when at least one of its three compact
  // modules has data; PageWidget wrappers alone must not leave an empty panel.
  const hasSpecs =
    (game.gameModes?.length ?? 0) > 0 ||
    (game.themes?.length ?? 0) > 0 ||
    (game.playerPerspectives?.length ?? 0) > 0;
  const hasReleases =
    detailSectionVisible.releases && (game.releases?.length ?? 0) > 0;
  const hasLanguages = (game.languageSupports?.length ?? 0) > 0;
  const hasFacts =
    !isSimpleUi && (hasSpecs || hasReleases || hasLanguages);

  // Tab definitions with icons and live counts. Shipped order: Overview,
  // then personal content (Activity → Map), external reviews/news last.
  // A persisted Layout Studio order still wins when one exists.
  const tabs = useMemo(() => {
    // Reviews count is already on the game record (no extra fetch needed).
    // Mods/News counts are not held here (their tabs fetch internally and
    // report no count), so those tabs ship without badges.
    const reviewsCount = game.igdbReviews?.length ?? null;
    const allTabs = [
      { id: "overview" as const, label: t("game.tab.overview"), icon: IconOverview },
      {
        id: "activity" as const,
        label: t("game.tab.activity"),
        icon: IconActivity,
        count: sessionCount > 0 ? sessionCount : null,
      },
      {
        id: "achievements" as const,
        label: t("game.tab.achievements"),
        icon: IconTrophy,
        count: achievementTotal,
      },
      {
        id: "notes" as const,
        label: t("notes.title"),
        icon: IconFileText,
        count: gameNotes.length > 0 ? gameNotes.length : null,
      },
      {
        id: "gallery" as const,
        label: t("game.tab.gallery"),
        icon: IconImage,
        count: gallery.totalCaptures > 0 ? gallery.totalCaptures : null,
      },
      { id: "mods" as const, label: t("game.tab.mods"), icon: IconWrench },
      {
        id: "saves" as const,
        label: t("saves.tab"),
        icon: IconSave,
        count: savesCount && savesCount > 0 ? savesCount : null,
      },
      {
        id: "dlc" as const,
        label: t("game.tab.dlc"),
        icon: IconDlc,
        badge: dlcSummary ? (
          <span className="ui-subtabs__count" title={t("dlc.owned")}>
            {dlcSummary.owned}/{dlcSummary.total}
          </span>
        ) : undefined,
      },
      {
        id: "reviews" as const,
        label: t("game.tab.reviews"),
        icon: IconMessageSquare,
        count: reviewsCount && reviewsCount > 0 ? reviewsCount : null,
      },
      { id: "news" as const, label: t("game.tab.news"), icon: IconNewspaper },
      {
        id: "weblinks" as const,
        label: t("game.tab.weblinks"),
        icon: IconGlobe,
        count: game.websites?.length ?? null,
      },
      {
        id: "pcgamingwiki" as const,
        label: t("game.tab.pcgamingwiki"),
        icon: IconBookOpen,
      },
      // A normal detail tab (hidden/reordered in the Layout Studio). When no
      // provider matches it still opens so the user can search by name.
      {
        id: "map" as const,
        label: t("game.tab.map"),
        icon: IconMap,
        badge: mapStatusKnown ? (
          <>
            <span
              className={`game-tab-status game-tab-status--${
                mapAvailable ? "found" : "missing"
              }`}
              title={mapAvailable ? t("map.statusFound") : t("map.statusMissing")}
              aria-hidden="true"
            />
            <span className="game-tab-sr-only">
              {mapAvailable ? t("map.statusFound") : t("map.statusMissing")}
            </span>
          </>
        ) : undefined,
      },
    ];
    const order = (id: GamePageTab) => {
      const idx = (gameTabOrder as readonly string[]).indexOf(id);
      return idx === -1 ? gameTabOrder.length : idx;
    };
    return allTabs
      .sort((a, b) => order(a.id) - order(b.id))
      .filter((tab) => isTabVisible(tab.id) || forceVisibleTabs.has(tab.id));
  }, [
    t,
    achievementTotal,
    game.websites,
    game.igdbReviews,
    gameNotes.length,
    isTabVisible,
    forceVisibleTabs,
    gameTabOrder,
    mapAvailable,
    mapStatusKnown,
    gallery.totalCaptures,
    sessionCount,
    savesCount,
    dlcSummary,
  ]);

  // The top bar renders straight from the persisted order/visibility. Items the
  // platform can't offer (Wine Logs / Compatibility on non-Linux hosts) are
  // skipped even when visible, matching the old hardcoded gate. Contiguous
  // edit-modal shortcuts are chunked into one `.game-edit-tab-shortcuts` group
  // so the divider between the back link and the action cluster survives.
  const renderTopBar = () => {
    const nodes: ReactNode[] = [];
    let group: ReactNode[] = [];
    let groupKey = "";
    const flushGroup = () => {
      if (group.length === 0) return;
      nodes.push(
        <div
          key={`edit-group:${groupKey}`}
          className="game-edit-tab-shortcuts"
          role="group"
          aria-label={t("library.context.editGame")}
        >
          {group}
        </div>,
      );
      group = [];
      groupKey = "";
    };

    for (const key of topBarOrder) {
      if (topBarHidden[key]) continue;
      // Shared capability gate: the Layout Studio hides the same keys via this
      // helper, so a host that cannot offer them never renders them here.
      if (!isDetailTopBarKeyAvailable(key, { showFullLinuxUi })) continue;

      if (key === "wineLogs") {
        flushGroup();
        nodes.push(
          <button
            key="wineLogs"
            type="button"
            className="game-edit-btn ui-btn ui-btn--ghost ui-btn--sm"
            {...wineLogsIntent}
            onClick={openWineLogs}
            title={t("wineLogs.tooltip") || "Wine / Proton Logs"}
          >
            <IconFileText size={14} />
            <span>{t("wineLogs.button") || "Wine Logs"}</span>
          </button>,
        );
        continue;
      }

      const editTab = EDIT_TAB_FOR_TOP_BAR[key];
      if (editTab) {
        const def = EDIT_GAME_TABS.find((entry) => entry.key === editTab);
        if (!def) continue;
        if (!groupKey) groupKey = key;
        group.push(
          <button
            key={key}
            type="button"
            className="game-edit-btn ui-btn ui-btn--ghost ui-btn--sm"
            {...editIntent}
            onClick={() => setEditTab(editTab)}
            title={t(def.labelKey)}
          >
            {def.icon}
            <span>{t(def.labelKey)}</span>
          </button>,
        );
        continue;
      }

      flushGroup();
      if (key === "back") {
        if (hideBackLink) continue;
        nodes.push(
          <button
            key="back"
            type="button"
            className="game-back-link game-top-bar__back"
            onClick={handleBack}
            aria-label={t("gamePage.returnToLibrary")}
          >
            <IconChevronLeft size={14} />
            <span>{t("page.game.returnToLibrary")}</span>
          </button>,
        );
      } else if (key === "quickActions") {
        nodes.push(
          <GameQuickActions
            key="quickActions"
            game={game}
            gameName={game.name}
            steamAppId={game.steamAppId}
            executablePath={game.path}
            onEditTab={setEditTab}
            onRemove={handleRemoveRequest}
            onOpenWineLogs={showFullLinuxUi ? openWineLogs : undefined}
          />,
        );
      }
    }

    flushGroup();
    return nodes;
  };

  return (
    <div className="game-page game-page--immersive game-page--library">
      {/* Top Bar with Return Link and Edit / Remove actions — floats over the
          hero art on the immersive page shell. */}
      <div className="game-top-bar">{renderTopBar()}</div>

      {/* Hero Banner — full-bleed art that dissolves into the page. */}
      <PageWidget page="game" widget="gameHero">
        <div className="ui-item-gameHero" ref={heroRef}>
          <GameHero
            game={game}
            steamAppId={heroSteamAppId}
            onLaunch={handleLaunch}
            onTabChange={handleTabChange}
            screenshots={game.screenshots}
            onPosterClick={openMediaEditor}
            onLaunchOptions={openLaunchEditor}
            onContextMenu={handleHeroContextMenu}
          />
        </div>
      </PageWidget>

      {/* Steam Family Sharing: which family member owns this copy */}
      <GameFamilyShareBanner game={game} />

      {/* Sticky Segmented Tabs with Sliding Indicator */}
      <PageWidget page="game" widget="gameTabs">
        <div className="ui-item-gameTabs">
          <GameTabs
            tabs={tabs}
            activeTab={effectiveTab}
            onChange={handleTabChange}
            onTabIntent={preloadGameTab}
          />
        </div>
      </PageWidget>

      {/* Tab Content Panels — kept mounted once visited (see renderTabPanel) */}
      {renderTabPanel(
        "overview",
        <>
          {requestedHiddenTab && (
            <section className="game-section game-section--notice detail-sections-note" role="status">
              <h2 className="detail-sections-note__title">
                {t("game.sectionsHidden.title")}
              </h2>
              <p className="detail-sections-note__intro">
                {t("game.sectionsHidden.body")}
              </p>
              <div className="detail-sections-note__actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setForceVisibleTabs((previous) => {
                      const next = new Set(previous);
                      next.add(requestedHiddenTab);
                      return next;
                    })
                  }
                >
                  Open anyway
                </Button>
                <Link
                  to="/settings/interface?section=interface-studio"
                  className="ui-btn ui-btn--ghost ui-btn--sm"
                >
                  <IconExternalLink size={13} />
                  <span>Open in Settings</span>
                </Link>
              </div>
            </section>
          )}
          {/* Overview Quick Stats Command Bar */}
          <PageWidget page="game" widget="gameQuickStats">
            <div className="ui-item-gameQuickStats">
              <GameQuickStatsBar
                game={game}
                steamAppId={heroSteamAppId}
                sizeUnit={sizeUnit}
                onSetCost={openCostEditor}
                protonTier={compat.tier}
              />
            </div>
          </PageWidget>

          {/* ≤1100px only (CSS): Info essentials that would otherwise sink
              below Media/Relations/SysReq in the single column. */}
          <GameInfoEssentialsStrip game={game} sizeUnit={sizeUnit} />

          {/* Overview-only note; suppressed while the deep-link notice above
              is showing so the two never stack. */}
          {!requestedHiddenTab && (
            <DetailSectionsHiddenNote sections={DETAIL_SECTION_KEYS} />
          )}

          <div className="game-content-grid game-content-grid--library">
            <div className="game-main-col">
              {/* The reading column opens on the description, then the compact
                  facts band, before the heavier media and relation modules. */}
              <PageWidget page="game" widget="gameAbout">
                <div className="ui-item-gameAbout">
                  <AboutSection game={game} />
                </div>
              </PageWidget>

              {hasFacts && (
                <div
                  className="game-facts-band"
                  role="group"
                  aria-label={t("game.detail.facts")}
                >
                  {hasSpecs && (
                    <PageWidget page="game" widget="gameSpecsCard">
                      <div className="ui-item-gameSpecsCard">
                        <SpecsCard game={game} />
                      </div>
                    </PageWidget>
                  )}
                  {hasReleases && (
                    <PageWidget page="game" widget="gameReleases">
                      <div className="ui-item-gameReleases">
                        <ReleasesCard game={game} />
                      </div>
                    </PageWidget>
                  )}
                  {hasLanguages && (
                    <PageWidget page="game" widget="gameLanguages">
                      <div className="ui-item-gameLanguages">
                        <LanguagesSection game={game} />
                      </div>
                    </PageWidget>
                  )}
                </div>
              )}

              <PageWidget page="game" widget="gameMedia">
                <div className="ui-item-gameMedia">
                  <GamePageDeferredMount>
                    <GameMediaSpotlight
                      game={game}
                      onOpenLightbox={handleOpenScreenshot}
                      steamAppId={heroSteamAppId}
                      onAddMedia={openMediaEditor}
                    />
                  </GamePageDeferredMount>
                </div>
              </PageWidget>

              <PageWidget page="game" widget="gameStoryline">
                <div className="ui-complete-only ui-item-gameStoryline">
                  <StorylineSection game={game} />
                </div>
              </PageWidget>

              {/* Franchise & Similar Games */}
              <PageWidget page="game" widget="gameRelations">
                <div className="ui-complete-only ui-item-gameRelations">
                  {detailSectionVisible.gameRelations && (
                    <GamePageDeferredMount>
                      <GameRelationsCard
                        mode="library"
                        currentGame={game}
                        currentGameId={game.id}
                        igdbId={game.igdbId ?? null}
                        similarGames={game.similarGames}
                        collectionId={game.collectionId}
                        collectionName={game.collection}
                      />
                    </GamePageDeferredMount>
                  )}
                </div>
              </PageWidget>

              {/* Hardware & System Requirements */}
              {detailSectionVisible.systemRequirements && (
                <PageWidget page="game" widget="gameSysReq">
                  <div className="ui-item-gameSysReq">
                    <GamePageDeferredMount>
                      <SystemRequirementsCard steamAppId={game.steamAppId ?? null} />
                    </GamePageDeferredMount>
                  </div>
                </PageWidget>
              )}
            </div>

            <DetailRail
              page="game"
              groups={GAME_RAIL_GROUPS}
              groupBadges={{ game: compatBadges }}
              renderWidget={(widget) => {
                switch (widget) {
                  case "gamePulse":
                    return detailSectionVisible.activity ? (
                      <GameActivityPulseCard
                        game={game}
                        onNavigateTab={handleTabChange}
                      />
                    ) : null;
                  case "gameSaveBackup":
                    return (
                      <GamePageDeferredMount>
                        <GameSaveBackupCard
                          gameId={game.id}
                          gameName={displayName}
                          onManage={openSavesTab}
                        />
                      </GamePageDeferredMount>
                    );
                  case "gameInfoKpi":
                    return (
                      <GamePageDeferredMount>
                        <InfoKpiCard
                          game={game}
                          sizeUnit={sizeUnit}
                          onEditSize={openDetailsEditor}
                        />
                      </GamePageDeferredMount>
                    );
                  case "gameValue":
                    return (
                      <GamePageDeferredMount>
                        {/* Display-only: the single "Set cost" entry point is
                            the QuickStats value tile (openCostEditor). */}
                        <GameValueCard game={game} />
                      </GamePageDeferredMount>
                    );
                  case "gameSteamFeatures":
                    return detailSectionVisible.steamFeatures ? (
                      <GamePageDeferredMount>
                        <SteamFeaturesCard
                          steamAppId={game.steamAppId ?? heroSteamAppId}
                          gameName={displayName}
                        />
                      </GamePageDeferredMount>
                    ) : null;
                  case "gameRatings":
                    return (
                      <GamePageDeferredMount>
                        <RatingsKpiCard game={game} />
                      </GamePageDeferredMount>
                    );
                  case "gameTimeToBeat":
                    return detailSectionVisible.timeToBeat ? (
                      <TimeToBeatCard
                        game={game}
                        onRefresh={handleRefreshHltb}
                      />
                    ) : null;
                  case "gameSpeedrun":
                    return detailSectionVisible.speedrun ? (
                      <DeferredMount rootMargin="200px" idleTimeout={null}>
                        <SpeedrunCard game={game} />
                      </DeferredMount>
                    ) : null;
                  case "gameProtonDb":
                    return showDeckVerified && detailSectionVisible.protonDb ? (
                      <GamePageDeferredMount>
                        <ProtonDBCard steamAppId={game.steamAppId} />
                      </GamePageDeferredMount>
                    ) : null;
                  case "gameCrackwatch":
                    return (
                      <GamePageDeferredMount>
                        <CrackWatchCard gameName={game.name} appId={game.steamAppId} />
                      </GamePageDeferredMount>
                    );
                  default:
                    return null;
                }
              }}
            />
          </div>
        </>
      )}

      {renderTabPanel(
        "reviews",
        <AsyncSurface active={effectiveTab === "reviews"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={190} />}>
          <ReviewsTab game={game} />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "activity",
        <AsyncSurface active={effectiveTab === "activity"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={220} />}>
          <GameActivityTab game={game} />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "gallery",
        <AsyncSurface active={effectiveTab === "gallery"} timeoutMs={10_000} fallback={<GameTabSkeleton count={6} height={180} />}>
          <GameGalleryTab game={game} gallery={gallery} />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "notes",
        <AsyncSurface active={effectiveTab === "notes"} timeoutMs={10_000} fallback={<GameTabSkeleton count={3} height={220} />}>
          <NotesTab
            game={game}
            notes={gameNotes}
            loading={notesLoading}
            loadError={notesError}
            onReloadNotes={reloadNotes}
            onCreate={createNote}
            onUpdate={updateNote}
            onDelete={deleteNote}
          />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "weblinks",
        <AsyncSurface active={effectiveTab === "weblinks"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={180} />}>
          <WebLinksTab
            game={game}
            visible={effectiveTab === "weblinks" && !editing && !lightboxOpen && !showRemoveConfirm && !wineLogsOpen}
            active={effectiveTab === "weblinks"}
            onWebsitesChange={handleWebsitesChange}
          />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "achievements",
        <AsyncSurface active={effectiveTab === "achievements"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={190} />}>
          <AchievementsTab game={game} />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "mods",
        <AsyncSurface active={effectiveTab === "mods"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={200} />}>
          <ModsTab
            game={game}
            onModsSized={handleModsSized}
          />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "news",
        <AsyncSurface active={effectiveTab === "news"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={190} />}>
          <GameNewsTab game={game} />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "saves",
        <AsyncSurface active={effectiveTab === "saves"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={200} />}>
          <SaveBackupTab
            gameId={game.id}
            gameName={displayName}
            onBackupsCountChange={handleSavesCountChange}
          />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "dlc",
        <AsyncSurface active={effectiveTab === "dlc"} timeoutMs={10_000} fallback={<GameTabSkeleton count={6} height={210} />}>
          <GameDlcTab
            game={game}
            storeAppId={heroSteamAppId}
            onSetSteamAppId={handleSetSteamAppId}
          />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "map",
        <AsyncSurface active={effectiveTab === "map"} timeoutMs={10_000} fallback={<GameTabSkeleton count={3} height={220} />}>
          <MapTab
            sources={mapLookup.sources}
            loading={mapLookup.status === "loading"}
            gameName={game.name}
            searchKey={game.id}
            onResultChange={setMapHasResult}
            visible={effectiveTab === "map" && !editing && !lightboxOpen && !showRemoveConfirm && !wineLogsOpen}
            active={effectiveTab === "map"}
          />
        </AsyncSurface>,
      )}

      {renderTabPanel(
        "pcgamingwiki",
        <AsyncSurface active={effectiveTab === "pcgamingwiki"} timeoutMs={10_000} fallback={<GameTabSkeleton count={4} height={190} />}>
          <PcgamingWikiTab
            steamAppId={heroSteamAppId ?? game.steamAppId ?? null}
            title={game.name}
          />
        </AsyncSurface>,
      )}

      {/* Docked Play bar — appears once the hero action cluster scrolls away */}
      <DockedPlayBar
        game={game}
        heroNode={heroNode}
        hidden={lightboxOpen || editing}
        onLaunch={handleLaunch}
        onLaunchOptions={openLaunchEditor}
      />

      {/* Edit Game Modal */}
      {editTab && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <EditGameModal
            key={editTab}
            game={game}
            initialTab={editTab}
            focusField={editFocus ?? undefined}
            onClose={closeEditModal}
          />
        </AsyncSurface>
      )}

      {/* Unified Image Lightbox */}
      <ImageLightbox
        images={game.screenshots ?? EMPTY_SCREENSHOTS}
        currentIndex={lightboxIndex}
        isOpen={lightboxOpen}
        onClose={closeLightbox}
        onSelectIndex={setLightboxIndex}
        title={displayName}
      />

      {heroContextMenu && (
        <GameContextMenu
          x={heroContextMenu.x}
          y={heroContextMenu.y}
          game={game}
          hideViewDetails
          isRunning={runningIds.includes(game.id)}
          onClose={() => setHeroContextMenu(null)}
          onLaunch={() => {
            setHeroContextMenu(null);
            launchGame(game);
          }}
          onLaunchAdmin={() => {
            setHeroContextMenu(null);
            launchGame({ ...game, runAsAdmin: true });
          }}
          onLaunchExe={(executable) => {
            setHeroContextMenu(null);
            launchGame(game, executable);
          }}
          onForceClose={() => {
            setHeroContextMenu(null);
            void forceCloseGame(game);
          }}
          onViewDetails={() => setHeroContextMenu(null)}
          onEdit={() => {
            setHeroContextMenu(null);
            setEditTab("details");
          }}
          onRemove={() => {
            setHeroContextMenu(null);
            setShowRemoveConfirm(true);
          }}
        />
      )}

      {/* Confirm Remove Modal */}
      <ConfirmModal
        open={showRemoveConfirm}
        title={t("game.removeConfirmTitle", { name: gameDisplayName(game) })}
        message={t("gamePage.removeConfirmBody")}
        confirmLabel={t("common.remove")}
        cancelLabel={t("game.keep")}
        onConfirm={handleConfirmRemove}
        onCancel={cancelRemove}
      />

      {showFullLinuxUi && wineLogsOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <WineLogsModal
            gameId={game.id}
            gameName={game.name}
            onClose={closeWineLogs}
            onOpenEditTab={handleOpenEditTabFromWineLogs}
            onLaunch={handleWineLogsLaunch}
          />
        </AsyncSurface>
      )}
    </div>
  );
}

export default function GamePage({ hideBackLink = false }: { hideBackLink?: boolean }) {
  const { gameId } = useParams<{ gameId: string }>();
  const { setSelectedGameId } = useGameActions();

  useEffect(() => {
    if (!gameId) return;
    setSelectedGameId(gameId);
    // The context uses this as "the game page currently on screen" so the
    // detail cache never evicts it. Clear it when the page closes, otherwise a
    // single stale id would stay pinned for the rest of the session.
    return () => setSelectedGameId(null);
  }, [gameId, setSelectedGameId]);

  // Narrow per-game subscription: the page (and its whole detail subtree)
  // re-renders only when THIS game's record changes, not on any unrelated
  // library mutation (watcher exit bumps `lastPlayed` on other titles,
  // enrichments update covers, etc.).
  const game = useGameById(gameId ?? "");
  const hydrated = useGamesHydrated();

  if (!game) {
    // Cold load: the library has not hydrated yet, so "no game" may just
    // mean "not loaded" — show the detail skeleton (same pattern as the
    // store page) instead of flashing GameNotFound. The not-found state
    // only renders once hydration has settled with no such game.
    if (!hydrated) {
      return <StoreGameLoadingSkeleton />;
    }
    return <GameNotFound />;
  }

  return (
    <>
      <GameDetailLoader gameId={game.id} />
      <GameDetail key={game.id} game={game} hideBackLink={hideBackLink} />
    </>
  );
}
