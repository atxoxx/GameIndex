import { useEffect, useRef, useState, useCallback, useMemo, useContext, type CSSProperties, type MutableRefObject, type ReactElement } from "react";
import {
  CalendarCheck,
  Flame,
  Rocket,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import type { AboutBundle, GameMetadataResult, StoreGameSummary } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";
import { useAnimatedMediaEnabled } from "../../context/SettingsContext";
import { steamCodeForUi } from "../../i18n/languages";
import { WishlistContext } from "../../context/WishlistContext";
import { useProgressiveImage } from "../../hooks/useProgressiveImages";
import { useDeferredVisibleInterval } from "../useDeferredVisibleInterval";
import {
  useSteamGridArt,
  usePrefetchImage,
} from "../../context/SteamGridDbContext";
import { resolveSteamAppId } from "../../hooks/useGameCardArt";
import { formatDate, formatNumber } from "../../utils/localeFormat";
import { useStoreCardHover, isStoreScrolling } from "./storeCardHover";
import { fetchHotSpotlightGames } from "./storeSpotlight";
import { Button } from "../ui/Button";
import { SubTabs } from "../ui/SubTabs";

type HeroCategory = "hot" | "weekly" | "trending" | "coming_soon";

export interface StoreHeroControls {
  prev: () => void;
  next: () => void;
}

interface StoreFeaturedHeroProps {
  /** Navigate to a game's detail page. */
  onPickGame: (game: StoreGameSummary) => void;
  /** Publishes the active slide so the collapsed banner can mirror it. */
  onActiveGameChange?: (game: StoreGameSummary | null, total: number) => void;
  /** Imperative prev/next so the banner can keep cycling slides. */
  controlsRef?: MutableRefObject<StoreHeroControls | null>;
}

const TABS: {
  id: HeroCategory;
  labelKey: string;
  icon: LucideIcon;
}[] = [
  { id: "hot", labelKey: "store.featured.hot", icon: Flame },
  { id: "weekly", labelKey: "store.featured.weekly", icon: CalendarCheck },
  { id: "trending", labelKey: "store.featured.trending", icon: TrendingUp },
  { id: "coming_soon", labelKey: "store.featured.comingSoon", icon: Rocket },
];

const HERO_LIMIT = 15;
const SLIDE_DURATION_MS = 8000;

function renderPlatformIcon(platform: string): ReactElement | null {
  const p = platform.toLowerCase();
  if (p.includes("pc") || p.includes("windows")) {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13" aria-hidden="true">
        <path d="M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801" />
      </svg>
    );
  }
  if (p.includes("playstation") || p.includes("ps5") || p.includes("ps4")) {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13" aria-hidden="true">
        <path d="M8.9 14.5c.3.5.7.9 1.1 1.2.4.3.9.5 1.4.5.6 0 1.1-.2 1.6-.6.5-.4.8-.9.9-1.5.1-.6 0-1.2-.3-1.7l-4.7-7.9h2.9l3.3 5.7c.3.5.4 1 .4 1.5 0 .5-.2 1-.5 1.4-.3.4-.7.7-1.2.8-.5.1-1 .1-1.5-.1-.5-.2-.9-.5-1.2-.9l-2.2-3.8v5.3zm-5.7 3.9c-1.3-.4-2.2-1.3-2.7-2.7-.5-1.4-.3-2.9.5-4.3l7.9-13.4h2.9L3.9 11.4c-.6 1-.7 2.1-.4 3.1.4 1 1 1.7 2 2 .9.3 1.9.2 2.8-.3.9-.5 1.5-1.2 1.9-2.2l1.4 2.4c-.6 1.4-1.5 2.4-2.8 3.1-1.3.7-2.8.8-4.3.4z" />
      </svg>
    );
  }
  if (p.includes("xbox")) {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13" aria-hidden="true">
        <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm-2.07 4.19c1.076.62 1.838 1.503 2.07 2.65.232-1.147.994-2.03 2.07-2.65 1.577.818 2.87 2.062 3.708 3.593-.654.516-1.547.88-2.63 1.055-.494.08-1.026.124-1.58.132-.38-.005-.756-.03-1.127-.076-.14-.017-.28-.038-.418-.063-1.083-.175-1.976-.54-2.63-1.055.838-1.53 2.13-2.775 3.707-3.593zM4.19 12c0-1.89.65-3.633 1.74-5.018.57.733 1.488 1.34 2.66 1.737-.587 1.507-.94 3.228-1.01 5.064-.99-.54-1.85-1.36-2.49-2.383-.58.188-.9.37-.9.6z" />
      </svg>
    );
  }
  if (p.includes("switch") || p.includes("nintendo")) {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13" aria-hidden="true">
        <path d="M7.74 0C3.47 0 0 3.47 0 7.74v8.52C0 20.53 3.47 24 7.74 24h1.72V0H7.74zm-2.1 9.4c1.16 0 2.1.94 2.1 2.1 0 1.16-.94 2.1-2.1 2.1-1.16 0-2.1-.94-2.1-2.1 0-1.16.94-2.1 2.1-2.1zM16.26 0h-1.72v24h1.72c4.27 0 7.74-3.47 7.74-7.74V7.74C24 3.47 20.53 0 16.26 0zm2.1 13.6c-1.16 0-2.1-.94-2.1-2.1 0-1.16.94-2.1 2.1-2.1 1.16 0 2.1.94 2.1 2.1 0 1.16-.94 2.1-2.1 2.1z" />
      </svg>
    );
  }
  return null;
}

export default function StoreFeaturedHero({
  onPickGame,
  onActiveGameChange,
  controlsRef,
}: StoreFeaturedHeroProps) {
  const { t, language } = useLanguage();
  const wishlistCtx = useContext(WishlistContext);
  const pauseMotion = useStoreCardHover();
  const [tab, setTab] = useState<HeroCategory>("hot");
  const [games, setGames] = useState<StoreGameSummary[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [isPaused, setIsPaused] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [metadata, setMetadata] = useState<GameMetadataResult | null>(null);
  const [aboutBundle, setAboutBundle] = useState<AboutBundle | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  // Natural ratio of the poster artwork, keyed by src so the frame is only
  // matched to the artwork that actually loaded.
  const [posterRatio, setPosterRatio] = useState<{
    src: string;
    ratio: number;
  } | null>(null);

  const cacheRef = useRef<Partial<Record<HeroCategory, StoreGameSummary[]>>>({});
  const reqRef = useRef(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isInView, setIsInView] = useState(true);
  const [videoInView, setVideoInView] = useState(true);
  const [manualVideoPaused, setManualVideoPaused] = useState(false);

  const reduceMotion = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    []
  );
  const animatedMediaEnabled = useAnimatedMediaEnabled();
  const videoMotionDisabled = reduceMotion || !animatedMediaEnabled;

  // Fetch games for the current category tab
  useEffect(() => {
    const cached = cacheRef.current[tab];
    if (cached && cached.length > 0) {
      setGames(cached);
      setCurrentIndex(0);
      setLoading(false);
      return;
    }

    const currentReq = ++reqRef.current;
    let cancelled = false;
    setLoading(true);

    const loadCategoryGames = async () => {
      try {
        let results: StoreGameSummary[] = [];

        try {
          results =
            tab === "hot"
              ? await fetchHotSpotlightGames(HERO_LIMIT)
              : await invoke<StoreGameSummary[]>("fetch_spotlight_games", {
                  category: tab,
                  limit: HERO_LIMIT,
                });
        } catch (fetchErr) {
          console.warn("fetch_spotlight_games failed, attempting fallback:", fetchErr);
        }

        // Graceful fallback if category returned empty list
        if (!results || results.length === 0) {
          const fallbackCat =
            tab === "weekly"
              ? "top"
              : tab === "hot"
              ? "popular"
              : tab === "coming_soon"
              ? "coming_soon"
              : "trending";
          results = await invoke<StoreGameSummary[]>("fetch_store_games", {
            category: fallbackCat,
            offset: 0,
            limit: HERO_LIMIT,
          });
        }

        if (!results || results.length === 0) {
          results = await invoke<StoreGameSummary[]>("fetch_store_games", {
            category: "all",
            offset: 0,
            limit: HERO_LIMIT,
          });
        }

        if (!cancelled && currentReq === reqRef.current) {
          cacheRef.current[tab] = results;
          setGames(results || []);
          setCurrentIndex(0);
          setLoading(false);
        }
      } catch (err) {
        console.error("Failed to load featured games for tab:", tab, err);
        try {
          const fallback = await invoke<StoreGameSummary[]>("fetch_store_games", {
            category: "all",
            offset: 0,
            limit: HERO_LIMIT,
          });
          if (!cancelled && currentReq === reqRef.current) {
            cacheRef.current[tab] = fallback;
            setGames(fallback || []);
            setCurrentIndex(0);
            setLoading(false);
            return;
          }
        } catch {
          // Both failed
        }
        if (!cancelled && currentReq === reqRef.current) {
          setLoading(false);
        }
      }
    };

    loadCategoryGames();
    return () => {
      cancelled = true;
      reqRef.current += 1;
    };
  }, [tab]);

  const handleNext = useCallback(() => {
    if (games.length === 0) return;
    setCurrentIndex((prev) => (prev + 1) % games.length);
  }, [games.length]);

  const handlePrev = useCallback(() => {
    if (games.length === 0) return;
    setCurrentIndex((prev) => (prev - 1 + games.length) % games.length);
  }, [games.length]);

  // Observe hero visibility to pause video and auto-advance when scrolled out of view or tab hidden
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        const visible = entry.isIntersecting && entry.intersectionRatio > 0.05;
        setIsInView(visible);
        // Stop decoding the trailer once the hero is mostly behind us; a
        // video running underneath the catalogue makes wheel scrolling stutter.
        setVideoInView(visible && entry.intersectionRatio > 0.5);
      },
      { threshold: [0, 0.05, 0.2, 0.5] }
    );

    observer.observe(el);

    const handleVisibility = () => {
      const shouldPause =
        document.hidden ||
        document.documentElement.classList.contains("animations-paused");
      if (shouldPause) {
        setIsInView(false);
        setVideoInView(false);
      } else {
        const rect = el.getBoundingClientRect();
        const inViewport = rect.top < window.innerHeight && rect.bottom > 0;
        setIsInView(inViewport);
        setVideoInView(inViewport);
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // Autoplay carousel timer — pause when hovered, user-paused, scrolled out of
  // view, or the document is hidden. The deferring variant keeps the old
  // behaviour of waiting a full slide before the first advance (the eager
  // tick in `useVisibleInterval` would skip slide 0 on mount).
  useDeferredVisibleInterval(
    handleNext,
    SLIDE_DURATION_MS,
    !isPaused && isInView && games.length > 1,
  );



  const activeGame = games[currentIndex];

  // Mirror the active slide into the page so the collapsed banner can show
  // the same game (and cycle it without remounting the hero).
  useEffect(() => {
    onActiveGameChange?.(activeGame ?? null, games.length);
  }, [activeGame, games.length, onActiveGameChange]);

  useEffect(() => {
    if (!controlsRef) return;
    controlsRef.current = { prev: handlePrev, next: handleNext };
    return () => {
      controlsRef.current = null;
    };
  }, [controlsRef, handlePrev, handleNext]);

  // Reset per-game states when activeGame changes and fetch details & about bundle
  useEffect(() => {
    setLogoFailed(false);
    setVideoFailed(false);
    setMetadata(null);
    setAboutBundle(null);

    if (!activeGame) return;

    let isMounted = true;
    invoke<GameMetadataResult | null>("get_store_game_detail", { slug: activeGame.slug })
      .then((res) => {
        if (isMounted && res) {
          setMetadata(res);
        }
      })
      .catch(() => {
        // Degrade gracefully
      });

    const steamId = resolveSteamAppId(activeGame);
    invoke<AboutBundle>("get_about_bundle", {
      steamAppId: steamId ?? undefined,
      gameName: activeGame.name,
    })
      .then((bundle) => {
        if (isMounted && bundle) {
          setAboutBundle(bundle);
        }
      })
      .catch(() => {
        // Degrade gracefully
      });

    return () => {
      isMounted = false;
    };
  }, [activeGame?.id, activeGame?.slug, activeGame?.name]);

  // Extract Steam App ID from game or websites if present
  const steamAppId = useMemo(() => {
    if (!activeGame) return null;
    const resolved = resolveSteamAppId(activeGame);
    if (resolved != null) return String(resolved);
    const websites = activeGame.websites ?? metadata?.websites ?? [];
    for (const url of websites) {
      const match = url.match(/store\.steampowered\.com\/app\/(\d+)/i);
      if (match) return match[1];
    }
    return null;
  }, [activeGame, metadata]);

  // Determine clear logo candidate
  const clearLogoSrc = useMemo(() => {
    if (!activeGame) return null;
    if (activeGame.logoUrl) return activeGame.logoUrl;
    if (metadata?.images?.logo) return metadata.images.logo;
    if (steamAppId) {
      return `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/logo.png`;
    }
    return null;
  }, [activeGame, metadata, steamAppId]);

  // Determine backdrop artwork URL — the IGDB hero is the default, with the
  // Steam CDN hero / screenshots as fallbacks.
  const backdropArtUrl = useMemo(() => {
    if (!activeGame) return "";
    if (metadata?.images?.hero) return metadata.images.hero;
    if (metadata?.images?.banner) return metadata.images.banner;
    if (steamAppId) {
      return `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/library_hero.jpg`;
    }
    if (metadata?.screenshots && metadata.screenshots.length > 0) {
      return metadata.screenshots[0];
    }
    return activeGame.coverUrl ?? "";
  }, [activeGame, metadata, steamAppId]);

  // Determine silent background video trailer URL
  const trailerVideoSrc = useMemo(() => {
    if (videoFailed || !activeGame) return null;
    if (steamAppId) {
      return `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/movie480_vp9.webm`;
    }
    return null;
  }, [videoFailed, activeGame, steamAppId]);

  // Synchronize video element playback with visibility and user pause state
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (!videoInView || isPaused || manualVideoPaused || videoMotionDisabled || pauseMotion) {
      video.pause();
    } else {
      video.play().catch(() => {});
    }
  }, [videoInView, isPaused, manualVideoPaused, videoMotionDisabled, trailerVideoSrc, pauseMotion]);

  // Subtle pointer parallax for the hero backdrop + poster. Normalized
  // pointer position (0..1) is published as --spot-x / --spot-y on the
  // stage; the CSS translates the artwork by a few pixels against the
  // cursor. Skipped entirely under prefers-reduced-motion.
  const handleStageMouseMove = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (isStoreScrolling()) return;
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    stage.style.setProperty("--spot-x", x.toFixed(3));
    stage.style.setProperty("--spot-y", y.toFixed(3));
  }, []);

  const handleStageMouseLeave = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.style.setProperty("--spot-x", "0.5");
    stage.style.setProperty("--spot-y", "0.5");
  }, []);


  const isWishlisted = activeGame && wishlistCtx ? wishlistCtx.isWishlisted(activeGame.slug) : false;
  const [coverUrl] = useProgressiveImage(activeGame?.coverUrl);
  const [backdropLoadedUrl] = useProgressiveImage(backdropArtUrl);

  // Poster defaults to the IGDB cover (community grid fills in when there's
  // no cover). The hero backdrop prefers the animated SteamGridDB hero,
  // then the Steam CDN banner, then the SteamGridDB banner, then the IGDB
  // hero/cover. Assets are prefetched so animation is ready when a slide
  // becomes active.
  const steamAppIdNum = steamAppId ? parseInt(steamAppId, 10) : null;
  const sgdb = useSteamGridArt(steamAppIdNum);
  // Animated hero/grid WebPs decode a frame forever while mounted; only warm
  // them when the user has animated media enabled, motion is allowed, and the
  // spotlight is on screen.
  const warmAnimated = animatedMediaEnabled && !reduceMotion && isInView;
  usePrefetchImage(warmAnimated ? sgdb?.gridAnimatedUrl : null);
  usePrefetchImage(warmAnimated ? sgdb?.heroAnimatedUrl : null);
  const steamCdnHero = steamAppId
    ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/library_hero.jpg`
    : null;
  const posterSrc = coverUrl ?? sgdb?.gridUrl ?? null;
  // Only honour a measured ratio for the artwork currently shown: a slide
  // change falls back to the 2:3 frame until the new image reports its size.
  const posterAspect =
    posterSrc && posterRatio?.src === posterSrc ? posterRatio.ratio : null;
  const staticBackdrop =
    steamCdnHero ?? sgdb?.heroUrl ?? backdropLoadedUrl ?? coverUrl;
  const spotlightBackdrop = pauseMotion
    ? (sgdb?.heroUrl ?? staticBackdrop)
    : reduceMotion || !animatedMediaEnabled
      ? staticBackdrop
      : (sgdb?.heroAnimatedUrl ?? staticBackdrop);
  const trailerPoster = staticBackdrop || undefined;


  const descriptiveText = useMemo(() => {
    if (!activeGame) return "";
    if (aboutBundle?.byLanguage) {
      const targetSteamLang = steamCodeForUi(language);
      const currentLangPayload = aboutBundle.byLanguage[targetSteamLang];
      const localizedText =
        currentLangPayload?.shortDescription?.trim() || currentLangPayload?.aboutText?.trim();
      if (localizedText) return localizedText;

      const englishPayload =
        aboutBundle.byLanguage["english"] ??
        aboutBundle.byLanguage[aboutBundle.defaultLanguage];
      const englishText =
        englishPayload?.shortDescription?.trim() || englishPayload?.aboutText?.trim();
      if (englishText) return englishText;
    }
    return activeGame.summary || metadata?.description || metadata?.storyline || "";
  }, [activeGame, aboutBundle, language, metadata]);

  const releaseYear = useMemo(() => {
    if (!activeGame?.firstReleaseDate) return null;
    const y = new Date(activeGame.firstReleaseDate).getFullYear();
    return isNaN(y) ? null : y;
  }, [activeGame?.firstReleaseDate]);

  const releaseInfo = useMemo(() => {
    if (!activeGame) return null;
    const targetSteamLang = steamCodeForUi(language);
    const steamReleaseDate =
      aboutBundle?.byLanguage[targetSteamLang]?.releaseDate ||
      aboutBundle?.byLanguage["english"]?.releaseDate ||
      aboutBundle?.byLanguage[aboutBundle?.defaultLanguage || ""]?.releaseDate;
    const platformDate =
      metadata?.releases?.find((r) =>
        r.platform.toLowerCase().includes("pc") || r.platform.toLowerCase().includes("win")
      )?.dateStr || metadata?.releases?.[0]?.dateStr;

    const rawDate =
      activeGame.firstReleaseDate || metadata?.releaseDate || steamReleaseDate || platformDate;
    if (!rawDate) return null;

    const trimmed = rawDate.trim();
    if (/^\d{4}$/.test(trimmed)) {
      const yearNum = parseInt(trimmed, 10);
      return { display: String(yearNum), isUpcoming: yearNum > new Date().getFullYear() };
    }

    const d = new Date(trimmed);
    if (!isNaN(d.getTime())) {
      const now = Date.now();
      const isUpcoming = d.getTime() > now;
      const hasTime = d.getHours() !== 0 || d.getMinutes() !== 0 || d.getSeconds() !== 0;
      const dateString = formatDate(d, language, {
        year: "numeric",
        month: "short",
        day: "numeric",
        ...(hasTime ? { hour: "2-digit", minute: "2-digit" } : {}),
      });
      return { display: dateString, isUpcoming };
    }

    return { display: trimmed, isUpcoming: true };
  }, [activeGame, metadata, aboutBundle, language]);

  return (
    <section
      ref={containerRef}
      className="store-spotlight"
      aria-label={t("store.highlightsAria")}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
    >
      {/* Category selector & slide navigator */}
      <div className="store-spotlight-top">
        <SubTabs
          className="store-spotlight-subtabs"
          ariaLabel={t("store.featuredCategoriesAria")}
          value={tab}
          onChange={setTab}
          items={TABS.map((tabItem) => ({
            id: tabItem.id,
            label: t(tabItem.labelKey),
            icon: tabItem.icon,
          }))}
        />

        <div className="store-spotlight-top-right">
          {games.length > 1 && (
            <div className="store-spotlight-quick-nav">
              <span className="store-spotlight-counter">
                <strong>{String(currentIndex + 1).padStart(2, "0")}</strong>
                <small>/{String(games.length).padStart(2, "0")}</small>
              </span>
              <div className="store-spotlight-nav-arrows">
                <button
                  type="button"
                  className="store-spotlight-arrow-btn"
                  onClick={handlePrev}
                  aria-label={t("store.spotlight.prev")}
                  title={t("store.spotlight.prev")}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" width="14" height="14" aria-hidden="true">
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="store-spotlight-arrow-btn"
                  onClick={handleNext}
                  aria-label={t("store.spotlight.next")}
                  title={t("store.spotlight.next")}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" width="14" height="14" aria-hidden="true">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Main Spotlight Showcase */}
      {loading ? (
        <div className="store-spotlight-stage store-spotlight-stage--loading">
          <div className="store-spotlight-skeleton-backdrop" />
          <div className="store-spotlight-skeleton-info">
            <div className="skeleton-line skeleton-title" style={{ width: "60%" }} />
            <div className="skeleton-line skeleton-subtitle" style={{ width: "40%" }} />
            <div className="skeleton-line skeleton-subtitle" style={{ width: "80%", marginTop: "var(--space-md)" }} />
          </div>
        </div>
      ) : !activeGame ? (
        <div className="store-spotlight-stage store-spotlight-stage--empty">
          <div className="store-spotlight-body">
            <h2 className="store-spotlight-title">{t("store.noGames")}</h2>
            <p style={{ color: "var(--color-text-secondary)", margin: "var(--space-sm) 0 var(--space-lg)" }}>{t("store.noGamesHint")}</p>
            <Button variant="secondary" size="sm" onClick={() => setTab("hot")}>
              {t("common.reset")}
            </Button>
          </div>
        </div>
      ) : (
        <div
          className="store-spotlight-stage"
          ref={stageRef}
          data-game-detail-route={`/store/${activeGame.slug}`}
          data-game-detail-title={activeGame.name}
          onMouseMove={reduceMotion ? undefined : handleStageMouseMove}
          onMouseLeave={reduceMotion ? undefined : handleStageMouseLeave}
        >
          {/* Animated Background Mesh, Backdrop & Silent Video Trailer */}
          <div className="store-spotlight-bg" aria-hidden="true">
            {trailerVideoSrc && isInView && !videoMotionDisabled ? (
              <video
                ref={videoRef}
                key={trailerVideoSrc}
                src={trailerVideoSrc}
                poster={trailerPoster}
                preload="metadata"
                autoPlay={!manualVideoPaused}
                muted
                loop
                playsInline
                className="store-spotlight-bg-video"
                onError={() => setVideoFailed(true)}
              />
            ) : spotlightBackdrop && isInView ? (
              <img
                key={`${activeGame.id}-${spotlightBackdrop}`}
                src={spotlightBackdrop}
                alt=""
                className="store-spotlight-bg-img"
              />
            ) : null}
            <div className="store-spotlight-scrim" />
            <div className="store-spotlight-mesh" />
          </div>

          {/* Left Details Pane */}
          <div className="store-spotlight-body">
            <div className="store-spotlight-badge-cluster">
              <span className="store-spotlight-tag">
                <svg viewBox="0 0 24 24" fill="currentColor" width="11" height="11" aria-hidden="true">
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
                {t("store.spotlight.featuredTag")}
              </span>

              {trailerVideoSrc && !videoFailed && (
                <button
                  type="button"
                  className={`store-spotlight-trailer-pill${manualVideoPaused ? " is-paused" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setManualVideoPaused((p) => !p);
                  }}
                  title={manualVideoPaused ? t("store.spotlight.playTrailerVideo") : t("store.spotlight.pauseTrailerVideo")}
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" width="10" height="10" aria-hidden="true">
                    {manualVideoPaused ? (
                      <polygon points="5 3 19 12 5 21 5 3" />
                    ) : (
                      <>
                        <rect x="6" y="4" width="4" height="16" />
                        <rect x="14" y="4" width="4" height="16" />
                      </>
                    )}
                  </svg>
                  <span>{manualVideoPaused ? t("store.spotlight.playTrailer") : t("store.spotlight.trailer")}</span>
                </button>
              )}

              {activeGame.rating != null && (
                <span className="store-spotlight-rating" title={t("store.spotlight.rating", { score: formatNumber(Math.round(activeGame.rating), language) })}>
                  <svg viewBox="0 0 24 24" fill="currentColor" width="11" height="11" aria-hidden="true">
                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                  </svg>
                  {formatNumber(Math.round(activeGame.rating), language)}%
                </span>
              )}

              {releaseInfo ? (
                <span
                  className={`store-spotlight-release${releaseInfo.isUpcoming ? " store-spotlight-release--upcoming" : ""}`}
                  title={releaseInfo.display}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="11" height="11" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                    <line x1="16" y1="2" x2="16" y2="6" />
                    <line x1="8" y1="2" x2="8" y2="6" />
                    <line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                  <span>{releaseInfo.display}</span>
                </span>
              ) : releaseYear != null ? (
                <span className="store-spotlight-year">{releaseYear}</span>
              ) : null}
            </div>

            {/* Clear Logo or Styled Title Fallback */}
            {clearLogoSrc && !logoFailed ? (
              <div className="store-spotlight-logo-wrap" onClick={() => onPickGame(activeGame)}>
                <img
                  key={clearLogoSrc}
                  src={clearLogoSrc}
                  alt={activeGame.name}
                  className="store-spotlight-logo"
                  onError={() => setLogoFailed(true)}
                />
              </div>
            ) : (
              <h2 className="store-spotlight-title" title={activeGame.name} onClick={() => onPickGame(activeGame)}>
                {activeGame.name}
              </h2>
            )}

            {/* Synopsis / Summary */}
            {descriptiveText && (
              <p className="store-spotlight-summary">
                {descriptiveText}
              </p>
            )}

            {/* Genres & Platforms Cluster */}
            <div className="store-spotlight-meta-row">
              {activeGame.genres && activeGame.genres.length > 0 && (
                <div className="store-spotlight-genres">
                  {activeGame.genres.slice(0, 3).map((genre) => (
                    <span key={genre} className="store-spotlight-genre-pill">
                      {genre}
                    </span>
                  ))}
                </div>
              )}

              {activeGame.platforms && activeGame.platforms.length > 0 && (
                <div className="store-spotlight-platforms">
                  {activeGame.platforms.slice(0, 3).map((plat) => {
                    const icon = renderPlatformIcon(plat);
                    return (
                      <span key={plat} className="store-spotlight-platform-item" title={plat}>
                        {icon}
                        <span>{plat.replace(/\s*\(.*?\)\s*/g, "")}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            {/* CTAs & Slide Navigation */}
            <div className="store-spotlight-actions">
              <Button
                variant="primary"
                size="md"
                className="store-spotlight-cta"
                onClick={() => onPickGame(activeGame)}
              >
                <span>{t("store.spotlight.explore")}</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" width="16" height="16" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              </Button>

              {wishlistCtx && (
                <button
                  type="button"
                  className={`store-spotlight-wishlist${isWishlisted ? " active" : ""}`}
                  onClick={() => wishlistCtx.toggle(activeGame)}
                  title={isWishlisted ? t("store.spotlight.wishlisted") : t("store.spotlight.addToWishlist")}
                  aria-pressed={isWishlisted}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill={isWishlisted ? "currentColor" : "none"}
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    width="16"
                    height="16"
                    aria-hidden="true"
                  >
                    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                  </svg>
                  <span>{isWishlisted ? t("store.spotlight.wishlisted") : t("store.spotlight.addToWishlist")}</span>
                </button>
              )}
            </div>
          </div>

          {/* Right Showcase 3D Poster / Preview */}
          <div className="store-spotlight-media" onClick={() => onPickGame(activeGame)}>
            <div
              className="store-spotlight-card-wrap"
              style={
                posterAspect
                  ? ({ "--poster-aspect": String(posterAspect) } as CSSProperties)
                  : undefined
              }
            >
              {posterSrc ? (
                <img
                  src={posterSrc}
                  alt={activeGame.name}
                  className="store-spotlight-poster"
                  onLoad={(event) => {
                    const img = event.currentTarget;
                    if (!img.naturalWidth || !img.naturalHeight) return;
                    const src = img.getAttribute("src");
                    if (!src) return;
                    // Clamp so a stray landscape asset cannot flatten the
                    // poster slot into a banner.
                    const ratio = Math.min(
                      1,
                      Math.max(0.5, img.naturalWidth / img.naturalHeight)
                    );
                    setPosterRatio((prev) =>
                      prev && prev.src === src && Math.abs(prev.ratio - ratio) < 0.001
                        ? prev
                        : { src, ratio }
                    );
                  }}
                />
              ) : (
                <div className="store-spotlight-poster-placeholder" />
              )}
              <div className="store-spotlight-poster-gloss" />
            </div>
          </div>
        </div>
      )}

      {/* Slide indicator: one dot per pick, with a progress fill on the active one */}
      {games.length > 1 && (
        <div
          className="store-spotlight-dots"
          role="tablist"
          aria-label={t("store.spotlight.slideIndicator", { current: currentIndex + 1, total: games.length })}
          style={{ "--store-dot-duration": `${SLIDE_DURATION_MS}ms` } as CSSProperties}
        >
          {games.map((game, idx) => {
            const isActive = idx === currentIndex;
            return (
              <button
                key={game.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`store-spotlight-dot${isActive ? " active" : ""}${
                  isActive && !isPaused && !reduceMotion ? " is-ticking" : ""
                }`}
                onClick={() => setCurrentIndex(idx)}
                aria-label={game.name}
                title={game.name}
              >
                <span className="store-spotlight-dot-fill" />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
