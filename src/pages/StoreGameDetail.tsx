import { lazy, useEffect, useState, useMemo, useCallback, useRef } from "react";
import { Link, useParams, useNavigate, useSearchParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { useGameById, useGameActions, useLibraryTitleIndex } from "../context/GameContext";
import { useToast } from "../context/ToastContext";
import { useLanguage } from "../context/LanguageContext";
import type { GameMetadataResult, IgdbReview, Game, StoreGameSummary } from "../types/game";
import { useWishlistContext } from "../context/WishlistContext";
import { usePresence } from "../context/PresenceContext";
import { useSettings, useLayoutSettings, useDetailTabOrder, useDetailTopBarLayout, useWidgetVisible, type DetailSectionKey } from "../context/SettingsContext";
import { isDetailTopBarKeyAvailable } from "../context/interfaceLayout";
import { useSizeUnit } from "../hooks/useSizeUnit";
import { setActiveGameArtwork } from "../utils/activeGameArtwork";
import { normalizeTitle } from "../utils/gameTitle";
import PageWidget from "../components/PageWidget";
import { Button } from "../components/ui";
import AsyncSurface from "../components/AsyncSurface";
import CrackWatchCard from "../components/CrackWatchCard";
import ProtonDBCard from "../components/ProtonDBCard";
import GameRelationsCard from "../components/GameRelationsCard";
import DeferredMount from "../components/game/DeferredMount";
import { readPersistedLookupFound } from "../components/game/mapLookupStorage";
import StoreGameLoadingSkeleton from "../components/store/StoreGameLoadingSkeleton";
import StoreActionBar from "../components/store/StoreActionBar";
import StorePurchasePanel from "../components/store/StorePurchasePanel";
import StoreWishlistButton from "../components/store/StoreWishlistButton";
import { useGameMaps } from "../hooks/useGameMaps";
import {
  IconOverview,
  IconMessageSquare,
  IconTrophy,
  IconGlobe,
  IconNewspaper,
  IconDlc,
  IconMap,
  IconExternalLink,
} from "../components/game/icons";
import GameHero from "../components/game/GameHero";
import GameTabs from "../components/game/GameTabs";
import GameQuickActions from "../components/game/GameQuickActions";
import GameMediaSpotlight from "../components/game/GameMediaSpotlight";
import GameQuickStatsBar from "../components/game/GameQuickStatsBar";
import ImageLightbox from "../components/game/ImageLightbox";
import InfoKpiCard from "../components/game/InfoKpiCard";
import RatingsKpiCard from "../components/game/RatingsKpiCard";
import SpecsCard from "../components/game/SpecsCard";
import TimeToBeatCard from "../components/game/TimeToBeatCard";
import ReleasesCard from "../components/game/ReleasesCard";
import LanguagesSection from "../components/game/LanguagesSection";
import AboutSection from "../components/game/AboutSection";
import StorylineSection from "../components/game/StorylineSection";
import SystemRequirementsCard from "../components/game/SystemRequirementsCard";
import DetailSectionsHiddenNote from "../components/game/DetailSectionsHiddenNote";
import SteamFeaturesCard from "../components/game/SteamFeaturesCard";
import GameDlcCard from "../components/game/GameDlcCard";
import DetailRail from "../components/game/DetailRail";
import { STORE_RAIL_GROUPS } from "../components/game/detailRailGroups";
import { GameTabSkeleton } from "../components/game/tabs";
import "../styles/game-page.css";
import "../styles/page-store.css";
import "../styles/game-tabs.css";

// Each heavy tab owns its CSS import. Keeping these imports dynamic prevents
// the store detail route from pulling six tab graphs into the initial chunk.
const ReviewsTab = lazy(() => import("../components/reviews/ReviewsTab"));
const AchievementsTab = lazy(() => import("../components/AchievementsTab"));
const WebLinksTab = lazy(() => import("../components/weblinks/WebLinksTab"));
const GameNewsTab = lazy(() => import("../components/game/GameNewsTab"));
const MapTab = lazy(() => import("../components/game/MapTab"));
const GameDlcTab = lazy(() => import("../components/game/dlc/DlcTab"));

/* ------------------------------------------------------------------ */
/*  Error and Not Found States                                         */
/* ------------------------------------------------------------------ */

function StoreGameError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const navigate = useNavigate();
  const { t } = useLanguage();
  return (
    <div className="main-empty">
      <svg className="main-empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="8" x2="12" y2="12" />
        <line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      <h1 className="main-empty-title">{t("store.failedToLoad")}</h1>
      <p className="main-empty-subtitle">{message}</p>
      <div className="main-empty__actions">
        <Button variant="ghost" size="sm" onClick={onRetry}>
          {t("common.retry")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => navigate("/store")}>
          {t("store.backToStore")}
        </Button>
      </div>
    </div>
  );
}

function StoreGameNotFound() {
  const navigate = useNavigate();
  const { t } = useLanguage();
  return (
    <div className="main-empty">
      <svg className="main-empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </svg>
      <h1 className="main-empty-title">{t("game.notFoundTitle")}</h1>
      <p className="main-empty-subtitle">{t("store.gameNotFoundIgdb")}</p>
      <Button variant="ghost" size="sm" onClick={() => navigate("/store")}>
        {t("store.backToStore")}
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main Store Game Detail Component                                  */
/* ------------------------------------------------------------------ */

type StoreTab = "overview" | "reviews" | "achievements" | "weblinks" | "news" | "dlc" | "map";

const VALID_STORE_TABS = new Set<StoreTab>([
  "overview",
  "reviews",
  "achievements",
  "weblinks",
  "news",
  "dlc",
  "map",
]);

export default function StoreGameDetail({ hideBackLink = false }: { hideBackLink?: boolean }) {
  const { gameSlug } = useParams<{ gameSlug: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addStoreGame } = useGameActions();
  const { byTitle: libraryGamesByTitle } = useLibraryTitleIndex();
  const { setStoreGameName, setStoreGameArt } = usePresence();
  const { isWishlisted, toggle: toggleWishlist } = useWishlistContext();
  const { showToast } = useToast();
  const { t } = useLanguage();
  const { unit: sizeUnit } = useSizeUnit();
  const { isSimpleUi, showDeckVerified, showFullLinuxUi } = useSettings();
  const { detailSectionVisible } = useLayoutSettings();
  // Top-bar order/visibility, resolved before the loading/error early returns
  // so the hook order stays stable.
  const { order: topBarOrder, hidden: topBarHidden } = useDetailTopBarLayout("store");
  // With the hero switched off in the Layout Studio there is nothing to
  // scroll past, so the docked bar has to carry the actions on its own.
  const heroVisible = useWidgetVisible("storeGame", "gameHero");

  const [data, setData] = useState<GameMetadataResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [matchedLibraryGameId, setMatchedLibraryGameId] = useState<string | null>(null);

  // The docked action bar duplicates the hero's action cluster, so it only
  // appears once that cluster has scrolled out of view.
  const [heroInView, setHeroInView] = useState(true);
  const heroObserverRef = useRef<IntersectionObserver | null>(null);
  const heroRef = useCallback((node: HTMLDivElement | null) => {
    heroObserverRef.current?.disconnect();
    heroObserverRef.current = null;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setHeroInView(entry.isIntersecting)
    );
    observer.observe(node);
    heroObserverRef.current = observer;
  }, []);

  useEffect(() => () => heroObserverRef.current?.disconnect(), []);

  const mountedRef = useRef(true);
  const enrichedSlugRef = useRef<string | null>(null);

  // Extract Steam app id from websites
  const steamAppId = useMemo(() => {
    if (!data?.websites) return undefined;
    for (const url of data.websites) {
      const match = url.match(/store\.steampowered\.com\/app\/(\d+)/i);
      if (match) return parseInt(match[1], 10);
    }
    return undefined;
  }, [data]);

  // Tab synchronization with URL query param
  const urlTab = searchParams.get("tab") as StoreTab | null;
  const activeTab: StoreTab = urlTab && VALID_STORE_TABS.has(urlTab) ? urlTab : "overview";

  // A tab is reachable unless it's a simple-UI exclusion or the user
  // disabled that detail section in Settings → Appearance.
  const isTabVisible = useCallback(
    (tab: StoreTab): boolean => {
      if (tab === "overview") return true;
      // DLC tab is ALWAYS rendered (section-gated only): DlcTab shows its
      // own empty state when no Steam app id resolves, instead of the tab
      // silently not existing — same contract as the Library page.
      if (tab === "dlc") return detailSectionVisible.dlc;
      if (isSimpleUi && (tab === "weblinks" || tab === "news")) return false;
      return detailSectionVisible[tab as DetailSectionKey];
    },
    [isSimpleUi, detailSectionVisible],
  );

  // Tabs opened via a hidden-section deep-link notice ("Open anyway").
  const [forceVisibleTabs, setForceVisibleTabs] = useState<ReadonlySet<StoreTab>>(
    () => new Set(),
  );

  const effectiveTab: StoreTab =
    activeTab !== "overview" && !isTabVisible(activeTab) && !forceVisibleTabs.has(activeTab)
      ? "overview"
      : activeTab;
  const requestedHiddenTab =
    activeTab !== "overview" && !isTabVisible(activeTab) && !forceVisibleTabs.has(activeTab)
      ? activeTab
      : null;

  const [visitedTabs, setVisitedTabs] = useState<Set<StoreTab>>(
    () => new Set([effectiveTab]),
  );
  const visitedSlugRef = useRef(gameSlug);
  useEffect(() => {
    if (visitedSlugRef.current === gameSlug) return;
    visitedSlugRef.current = gameSlug;
    setVisitedTabs(new Set([effectiveTab]));
  }, [effectiveTab, gameSlug]);
  useEffect(() => {
    setVisitedTabs((previous) => {
      if (previous.has(effectiveTab)) return previous;
      const next = new Set(previous);
      next.add(effectiveTab);
      return next;
    });
  }, [effectiveTab]);

  // Provider catalogues are expensive and only the Map tab consumes them.
  // The persisted result still paints the tab badge before activation.
  const mapLookup = useGameMaps(data?.title, { enabled: effectiveTab === "map" });
  const [mapHasResult, setMapHasResult] = useState<boolean | null>(() =>
    readPersistedLookupFound(gameSlug)
  );
  const mapAvailable = mapHasResult ?? mapLookup.sources.length > 0;
  const mapStatusKnown = mapLookup.status !== "loading" || mapHasResult !== null;

  useEffect(() => {
    setMapHasResult(readPersistedLookupFound(gameSlug));
  }, [gameSlug]);

  const handleTabChange = useCallback(
    (newTab: StoreTab) => {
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

  // Construct mock Game representation for shared components
  const mockGame = useMemo((): Game | null => {
    if (!data) return null;
    return {
      id: `store-${data.title}`,
      name: data.title,
      path: "",
      platform: data.sourceName === "Steam" ? "Steam" : "IGDB",
      installed: false,
      playTime: "0h",
      addedAt: Date.now(),

      // Images
      coverArtUrl: data.images.cover ?? undefined,
      bannerUrl: data.images.hero ?? data.images.banner ?? data.images.cover ?? undefined,
      logoUrl: data.images.logo ?? undefined,
      iconUrl: data.images.icon ?? undefined,

      // Metadata
      description: data.description ?? undefined,
      developer: data.developer ?? undefined,
      publisher: data.publisher ?? undefined,
      releaseDate: data.releaseDate ?? undefined,
      genres: data.genres.length > 0 ? data.genres : undefined,
      storyline: data.storyline ?? undefined,
      igdbRating: data.igdbRating ?? undefined,
      criticRating: data.criticRating ?? undefined,
      themes: data.themes?.length ? data.themes : undefined,
      gameModes: data.gameModes?.length ? data.gameModes : undefined,
      playerPerspectives: data.playerPerspectives?.length ? data.playerPerspectives : undefined,
      screenshots: data.screenshots?.length ? data.screenshots : undefined,
      videos: data.videos?.length ? data.videos : undefined,
      websites: data.websites?.length ? data.websites : undefined,
      timeToBeat: data.timeToBeat ?? undefined,
      similarGames: data.similarGames?.length ? data.similarGames : undefined,
      releases: data.releases?.length ? data.releases : undefined,
      igdbReviews: data.igdbReviews ?? undefined,
      alternativeNames: data.alternativeNames?.length ? data.alternativeNames : undefined,
      collection: data.collection ?? undefined,
      collectionId: data.collectionId,
      franchise: data.franchise ?? undefined,
      gameCategory: data.gameCategory ?? undefined,
      releaseStatus: data.releaseStatus ?? undefined,
      languageSupports: data.languageSupports?.length ? data.languageSupports : undefined,

      // Source
      metadataSource: data.sourceName,
      metadataUrl: data.sourceUrl,
      steamAppId,

      // Library defaults
      playStatus: "backlog",
    };
  }, [data, steamAppId]);

  // Fetch store game detail from backend
  const fetchData = useCallback(() => {
    if (!gameSlug) return;
    setLoading(true);
    setError(null);

    invoke<GameMetadataResult | null>("get_store_game_detail", { slug: gameSlug })
      .then((result) => {
        if (!mountedRef.current) return;
        if (result) setData(result);
        else setData(null);
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        setError(String(err));
      })
      .finally(() => {
        if (mountedRef.current) setLoading(false);
      });
  }, [gameSlug]);

  useEffect(() => {
    setData(null);
    setMatchedLibraryGameId(null);
    fetchData();
  }, [fetchData]);

  // Publish store game artwork for Adaptive Theme and Auto Game Accent
  useEffect(() => {
    const art =
      data?.images.cover ?? data?.images.hero ?? data?.images.banner ?? null;
    if (art) {
      setActiveGameArtwork(art);
    }
  }, [data]);

  // Publish the resolved title so Discord presence shows the real name instead
  // of the lowercased URL slug while this page is open.
  useEffect(() => {
    setStoreGameName(data?.title ?? null);
    return () => setStoreGameName(null);
  }, [data?.title, setStoreGameName]);

  // Publish the store art so Discord presence shows the cover/logo while this
  // page is open. Only public https sources are usable — Discord fetches the
  // image server-side — so `discordAsset` filters the rest downstream.
  useEffect(() => {
    setStoreGameArt(
      data?.images.cover ??
        data?.images.logo ??
        data?.images.hero ??
        data?.images.banner ??
        null,
    );
    return () => setStoreGameArt(null);
  }, [data?.images, setStoreGameArt]);

  // Enrich title via IGDB if needed
  useEffect(() => {
    if (!data || !gameSlug) return;
    if (enrichedSlugRef.current === gameSlug) return;
    const title = data.title;
    if (!title) return;
    // `get_store_game_detail` is the authoritative IGDB detail lookup. A
    // second name search only adds latency and can replace its canonical title
    // with a worse match. Keep the fallback for non-IGDB cached payloads.
    if (data.sourceName.toLowerCase() === "igdb") return;
    enrichedSlugRef.current = gameSlug;
    let cancelled = false;
    invoke<GameMetadataResult[]>("search_game_metadata", {
      gameName: title,
      skipLaunchbox: !!steamAppId,
      steamAppId,
    })
      .then((results) => {
        if (cancelled || !results || results.length === 0) return;
        const meta = results.find((r) => r.sourceName === "IGDB") ?? results[0];
        if (meta?.title && meta.title.trim()) {
          setData((prev) => (prev ? { ...prev, title: meta.title } : prev));
        }
      })
      .catch(() => {
        /* fallback to existing title */
      });
    return () => {
      cancelled = true;
    };
  }, [data, gameSlug, steamAppId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Check if game is already in library through the stable normalized-title
  // index, then subscribe to that one row for live metadata. An id returned by
  // "Add to Library" takes precedence until the next slug change.
  const indexedLibraryGameId = useMemo(
    () =>
      data?.title
        ? libraryGamesByTitle.get(normalizeTitle(data.title))?.id ?? null
        : null,
    [data?.title, libraryGamesByTitle],
  );
  const existingInLibrary = useGameById(
    matchedLibraryGameId ?? indexedLibraryGameId ?? "",
  );

  // Effective game for tabs
  const effectiveGame = useMemo(() => {
    if (!mockGame) return null;
    if (!existingInLibrary) return mockGame;
    return {
      ...existingInLibrary,
      steamAppId: existingInLibrary.steamAppId || steamAppId,
      coverArtUrl: existingInLibrary.coverArtUrl || mockGame.coverArtUrl,
      bannerUrl: existingInLibrary.bannerUrl || mockGame.bannerUrl,
    };
  }, [existingInLibrary, mockGame, steamAppId]);

  // Wishlist membership & summary
  const wishlisted = gameSlug ? isWishlisted(gameSlug) : false;
  const wishlistSummary = useMemo<StoreGameSummary | null>(() => {
    if (!data) return null;
    return {
      id: 0,
      name: data.title,
      slug: gameSlug ?? data.title,
      summary: data.description ?? null,
      rating: data.igdbRating ?? null,
      aggregatedRating: data.criticRating ?? null,
      coverUrl: data.images.cover ?? null,
      logoUrl: data.images.logo ?? null,
      genres: data.genres ?? [],
      platforms: [],
      firstReleaseDate: data.releaseDate ?? null,
      totalRatingCount: 0,
      hypes: 0,
      websites: data.websites ?? [],
    };
  }, [data, gameSlug]);

  const handleToggleWishlist = useCallback(() => {
    if (!wishlistSummary) return;
    const wasWishlisted = wishlisted;
    toggleWishlist(wishlistSummary);
    showToast(
      wasWishlisted
        ? t("store.removedFromWishlist", { name: data!.title })
        : t("store.addedToWishlist", { name: data!.title }),
      wasWishlisted ? "info" : "success"
    );
  }, [wishlistSummary, wishlisted, toggleWishlist, showToast, t, data]);

  const handleReviewsFetched = useCallback((reviews: IgdbReview[]) => {
    setData((prev) => (prev ? { ...prev, igdbReviews: reviews } : prev));
  }, []);

  const handleAddToLibrary = async () => {
    if (!data || adding) return;
    setAdding(true);
    try {
      const id = await addStoreGame(data);
      setMatchedLibraryGameId(id);
    } catch (err) {
      showToast(t("storeDetail.addFailed", { error: err }), "error");
    } finally {
      setAdding(false);
    }
  };

  const handleOpenScreenshot = useCallback((_src: string, index?: number) => {
    setLightboxIndex(index ?? 0);
    setLightboxOpen(true);
  }, []);

  const storeTabOrder = useDetailTabOrder("store");

  const tabs = useMemo(() => {
    const allTabs = [
      { id: "overview" as const, label: t("game.tab.overview"), icon: IconOverview },
      { id: "reviews" as const, label: t("game.tab.reviews"), icon: IconMessageSquare },
      { id: "achievements" as const, label: t("game.tab.achievements"), icon: IconTrophy },
      {
        id: "weblinks" as const,
        label: t("game.tab.weblinks"),
        icon: IconGlobe,
        count: data?.websites?.length ?? null,
      },
      { id: "news" as const, label: t("game.tab.news"), icon: IconNewspaper },
      { id: "dlc" as const, label: t("game.tab.dlc"), icon: IconDlc },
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
    const order = (id: StoreTab) => {
      const idx = (storeTabOrder as readonly string[]).indexOf(id);
      return idx === -1 ? storeTabOrder.length : idx;
    };
    return allTabs
      .sort((a, b) => order(a.id) - order(b.id))
      .filter((tab) => isTabVisible(tab.id) || forceVisibleTabs.has(tab.id));
  }, [t, data?.websites, isTabVisible, forceVisibleTabs, storeTabOrder, mapAvailable, mapStatusKnown]);

  if (loading) return <StoreGameLoadingSkeleton />;
  if (error) return <StoreGameError message={error} onRetry={fetchData} />;
  if (!data || !mockGame) return <StoreGameNotFound />;

  const isInLibrary = !!existingInLibrary;
  const libraryGameId = existingInLibrary?.id;
  const releaseYear = data.releaseDate ? new Date(data.releaseDate).getFullYear() : null;
  const heroPlatforms = Array.from(
    new Set((data.releases ?? []).map((release) => release.platform).filter(Boolean)),
  ).slice(0, 2);
  const heroMeta = [
    data.developer,
    data.publisher,
    data.releaseStatus,
    releaseYear,
    heroPlatforms.join(" · "),
    data.sourceName,
  ].filter((value): value is string => Boolean(value && String(value).trim()));

  return (
    <div className="game-page game-page--immersive game-page--store-detail">
      {/* Top Breadcrumb Bar — floats over the hero art, same contract as the
          Library detail page (persisted order, shared scrim ink). */}
      <div className="game-top-bar">
        {topBarOrder.map((key) => {
          if (topBarHidden[key]) return null;
          // Shared capability gate — the Layout Studio hides the same keys
          // through this helper, so the two detail pages never disagree.
          if (!isDetailTopBarKeyAvailable(key, { showFullLinuxUi })) return null;
          if (key === "back") {
            if (hideBackLink) return null;
            return (
              <button
                key="back"
                type="button"
                className="game-back-link game-top-bar__back"
                onClick={() => navigate("/store")}
                aria-label={t("store.backToStore")}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                <span>{t("nav.store")}</span>
              </button>
            );
          }
          if (key === "quickActions") {
            return (
              <GameQuickActions
                key="quickActions"
                gameName={data.title}
                steamAppId={steamAppId ?? null}
                isStoreMode={true}
              />
            );
          }
          return null;
        })}
      </div>

      {/* Cinematic Hero */}
      <PageWidget page="storeGame" widget="gameHero">
        <div className="ui-item-gameHero store-detail-hero" ref={heroRef}>
          <GameHero
            name={data.title}
            bannerUrl={data.images.hero ?? data.images.banner ?? null}
            coverUrl={data.images.cover ?? null}
            logoUrl={
              data.images.logo ||
              (steamAppId ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/logo.png` : null)
            }
            accentSrc={data.images.cover ?? data.images.hero ?? data.images.banner ?? null}
            steamAppId={steamAppId ?? null}
            igdbId={data.igdbId ?? null}
            eyebrow={t("gamePage.store")}
            tagline={data.storyline ?? undefined}
            rating={data.igdbRating || data.criticRating || null}
            genres={data.genres}
            screenshots={data.screenshots}
            onTabChange={handleTabChange}
            onOpenLightbox={handleOpenScreenshot}
            metaItems={heroMeta}
            actions={
              <>
                <StoreWishlistButton
                  gameName={data.title}
                  wishlisted={wishlisted}
                  onToggle={handleToggleWishlist}
                />
                {isInLibrary ? (
                  <button
                    type="button"
                    className="game-launch-btn"
                    onClick={() => navigate(`/library/${libraryGameId}`)}
                  >
                    <IconExternalLink size={16} />
                    {t("store.viewInLibrary")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="store-add-btn"
                    onClick={handleAddToLibrary}
                    disabled={adding}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                    {adding ? t("store.adding") : t("store.addToLibrary")}
                  </button>
                )}
              </>
            }
          />
        </div>
      </PageWidget>

      {/* Animated Sliding Tabs */}
      <PageWidget page="storeGame" widget="gameTabs">
        <div className="ui-item-gameTabs">
          <GameTabs
            tabs={tabs}
            activeTab={effectiveTab}
            onChange={handleTabChange}
          />
        </div>
      </PageWidget>

      {/* Activated panels stay mounted so scroll, focus and fetched results
          survive tab switches. Inactive panels never mount or issue requests. */}
      {visitedTabs.has("overview") && (
        <div hidden={effectiveTab !== "overview"} role="tabpanel" id="game-panel-overview" aria-labelledby="game-tab-overview">
          {/* Overview Quick Stats Command Bar */}
          <PageWidget page="storeGame" widget="gameQuickStats">
            <div className="ui-item-gameQuickStats">
              <GameQuickStatsBar
                game={mockGame}
                steamAppId={steamAppId}
                sizeUnit={sizeUnit}
                isStoreMode={true}
              />
            </div>
          </PageWidget>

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

          {!requestedHiddenTab && (
            <DetailSectionsHiddenNote
              sections={[
                "dlc",
                "steamFeatures",
                "systemRequirements",
                "gameRelations",
                "timeToBeat",
                "protonDb",
                "releases",
                "reviews",
                "achievements",
                "weblinks",
                "news",
                "map",
              ]}
            />
          )}

          <div className="game-content-grid game-content-grid--store">
            <div className="game-main-col">
              {/* The product description leads; media and requirements follow
                  as supporting sections, not as the first thing. */}
              <PageWidget page="storeGame" widget="gameAbout">
                <div className="ui-item-gameAbout">
                  <AboutSection
                    game={mockGame}
                    steamAppId={steamAppId}
                    igdbSlug={gameSlug}
                  />
                </div>
              </PageWidget>

              <PageWidget page="storeGame" widget="gameMedia">
                <div className="ui-item-gameMedia">
                  <DeferredMount>
                    <GameMediaSpotlight
                      game={mockGame}
                      onOpenLightbox={handleOpenScreenshot}
                      steamAppId={steamAppId}
                    />
                  </DeferredMount>
                </div>
              </PageWidget>

              <PageWidget page="storeGame" widget="gameStoryline">
                <div className="ui-complete-only ui-item-gameStoryline">
                  <StorylineSection game={mockGame} />
                </div>
              </PageWidget>

              <PageWidget page="storeGame" widget="gameRelations">
                <div className="ui-complete-only ui-item-gameRelations">
                  {detailSectionVisible.gameRelations && (
                    <DeferredMount>
                      <GameRelationsCard
                        mode="store"
                        currentGame={data}
                        igdbId={data.igdbId ?? null}
                        similarGames={data.similarGames}
                        collectionId={data.collectionId}
                        collectionName={data.collection}
                      />
                    </DeferredMount>
                  )}
                </div>
              </PageWidget>

              {detailSectionVisible.systemRequirements && (
                <PageWidget page="storeGame" widget="gameSysReq">
                  <div className="ui-item-gameSysReq">
                    <DeferredMount>
                      <SystemRequirementsCard steamAppId={steamAppId ?? null} />
                    </DeferredMount>
                  </div>
                </PageWidget>
              )}
            </div>

            <aside className="game-side-col game-store-side">
              <StorePurchasePanel
                title={data.title}
                steamAppId={steamAppId}
                releaseDate={data.releaseDate}
                releaseStatus={data.releaseStatus}
                isInLibrary={isInLibrary}
                libraryGameId={libraryGameId}
                wishlisted={wishlisted}
                onToggleWishlist={handleToggleWishlist}
                onAdd={handleAddToLibrary}
                adding={adding}
                onOpenLibrary={() => navigate(`/library/${libraryGameId}`)}
                coverUrl={
                  data.images.cover ?? data.images.hero ?? data.images.banner ?? null
                }
              />

              <DetailRail
                page="storeGame"
                groups={STORE_RAIL_GROUPS}
                standalone={false}
                renderWidget={(widget) => {
                  switch (widget) {
                    case "gameInfoKpi":
                      return (
                        <DeferredMount>
                          <InfoKpiCard game={mockGame} sizeUnit={sizeUnit} hideStatus />
                        </DeferredMount>
                      );
                    case "gameRatings":
                      return (
                        <DeferredMount>
                          <RatingsKpiCard game={mockGame} />
                        </DeferredMount>
                      );
                    case "gameTimeToBeat":
                      return detailSectionVisible.timeToBeat ? (
                        <TimeToBeatCard game={mockGame} />
                      ) : null;
                    case "gameDlcCard":
                      return detailSectionVisible.dlc && steamAppId ? (
                        <DeferredMount>
                          <GameDlcCard
                            game={effectiveGame}
                            storeAppId={steamAppId}
                            gameName={data.title}
                            onViewAllDlcs={() => handleTabChange("dlc")}
                          />
                        </DeferredMount>
                      ) : null;
                    case "gameSteamFeatures":
                      return detailSectionVisible.steamFeatures ? (
                        <DeferredMount>
                          <SteamFeaturesCard steamAppId={steamAppId} gameName={data.title} />
                        </DeferredMount>
                      ) : null;
                    case "gameReleases":
                      return detailSectionVisible.releases ? (
                        <ReleasesCard game={mockGame} />
                      ) : null;
                    case "gameLanguages":
                      return <LanguagesSection game={mockGame} />;
                    case "gameProtonDb":
                      return showDeckVerified && detailSectionVisible.protonDb ? (
                        <DeferredMount>
                          <ProtonDBCard steamAppId={steamAppId} />
                        </DeferredMount>
                      ) : null;
                    case "gameCrackwatch":
                      return (
                        <DeferredMount>
                          <CrackWatchCard gameName={data.title} appId={steamAppId} />
                        </DeferredMount>
                      );
                    case "gameSpecsCard":
                      return <SpecsCard game={mockGame} />;
                    default:
                      return null;
                  }
                }}
              />
            </aside>
          </div>
        </div>
      )}

      {visitedTabs.has("reviews") && (
        <div hidden={effectiveTab !== "reviews"} role="tabpanel" id="game-panel-reviews" aria-labelledby="game-tab-reviews">
          <AsyncSurface
            active={effectiveTab === "reviews"}
            timeoutMs={10_000}
            fallback={<GameTabSkeleton count={4} height={190} />}
          >
            <ReviewsTab game={mockGame} onReviewsFetched={handleReviewsFetched} />
          </AsyncSurface>
        </div>
      )}

      {visitedTabs.has("achievements") && effectiveGame && (
        <div hidden={effectiveTab !== "achievements"} role="tabpanel" id="game-panel-achievements" aria-labelledby="game-tab-achievements">
          <AsyncSurface
            active={effectiveTab === "achievements"}
            timeoutMs={10_000}
            fallback={<GameTabSkeleton count={4} height={190} />}
          >
            <AchievementsTab game={effectiveGame} />
          </AsyncSurface>
        </div>
      )}

      {visitedTabs.has("weblinks") && (
        <div hidden={effectiveTab !== "weblinks"} role="tabpanel" id="game-panel-weblinks" aria-labelledby="game-tab-weblinks">
          <AsyncSurface
            active={effectiveTab === "weblinks"}
            timeoutMs={10_000}
            fallback={<GameTabSkeleton count={4} height={180} />}
          >
            <WebLinksTab
              game={mockGame}
              visible={effectiveTab === "weblinks" && !lightboxOpen}
            />
          </AsyncSurface>
        </div>
      )}

      {visitedTabs.has("news") && (
        <div hidden={effectiveTab !== "news"} role="tabpanel" id="game-panel-news" aria-labelledby="game-tab-news">
          <AsyncSurface
            active={effectiveTab === "news"}
            timeoutMs={10_000}
            fallback={<GameTabSkeleton count={4} height={190} />}
          >
            <GameNewsTab game={mockGame} />
          </AsyncSurface>
        </div>
      )}

      {visitedTabs.has("dlc") && (
        <div hidden={effectiveTab !== "dlc"} role="tabpanel" id="game-panel-dlc" aria-labelledby="game-tab-dlc">
          <AsyncSurface
            active={effectiveTab === "dlc"}
            timeoutMs={10_000}
            fallback={<GameTabSkeleton count={6} height={210} />}
          >
            <GameDlcTab
              game={effectiveGame}
              storeAppId={steamAppId}
              gameName={data.title}
            />
          </AsyncSurface>
        </div>
      )}

      {visitedTabs.has("map") && (
        <div hidden={effectiveTab !== "map"} role="tabpanel" id="game-panel-map" aria-labelledby="game-tab-map">
          <AsyncSurface
            active={effectiveTab === "map"}
            timeoutMs={10_000}
            fallback={<GameTabSkeleton count={3} height={220} />}
          >
            <MapTab
              sources={mapLookup.sources}
              loading={mapLookup.status === "loading"}
              gameName={data.title}
              searchKey={gameSlug}
              onResultChange={setMapHasResult}
              visible={effectiveTab === "map" && !lightboxOpen}
            />
          </AsyncSurface>
        </div>
      )}

      {/* Unified Image Lightbox */}
      <ImageLightbox
        images={mockGame.screenshots || []}
        currentIndex={lightboxIndex}
        isOpen={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        onSelectIndex={setLightboxIndex}
        title={data.title}
      />

      {/* Docked actions, once the hero cluster is out of view */}
      <StoreActionBar
        visible={(!heroVisible || !heroInView) && !lightboxOpen}
        title={data.title}
        coverUrl={data.images.cover ?? data.images.hero ?? data.images.banner ?? null}
        steamAppId={steamAppId}
        isInLibrary={isInLibrary}
        libraryGameId={libraryGameId}
        wishlisted={wishlisted}
        onToggleWishlist={handleToggleWishlist}
        onAdd={handleAddToLibrary}
        adding={adding}
        onOpenLibrary={() => navigate(`/library/${libraryGameId}`)}
      />
    </div>
  );
}
