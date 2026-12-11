import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import PageWidget from "../PageWidget";
import { gameDisplayName, type Game } from "../../types/game";
import { useGameAccent } from "../../hooks/useGameAccent";
import { useSettings, useHeroElementLayout, useAnimatedMediaEnabled } from "../../context/SettingsContext";
import "../../styles/game-hero.css";
import { useAchievements } from "../../context/AchievementContext";
import { useToast } from "../../context/ToastContext";
import { HERO_ELEMENTS, type HeroElementKey } from "../../context/interfaceLayout";
import { AppWindow, EyeOff, Heart, Pin, RefreshCw } from "lucide-react";
import { useGameActions } from "../../context/GameContext";
import { loadPinnedIds, savePinnedIds } from "../sidebar/utils";
import { openGameDetailWindow } from "../../utils/gameDetailWindow";
import {
  useSteamGridArt,
  usePrefetchImage,
} from "../../context/SteamGridDbContext";
import { resolveSteamAppId } from "../../hooks/useGameCardArt";
import PlayerCountBadge from "../PlayerCountBadge";
import GameLaunchActions from "./GameLaunchActions";
import FriendsPlayingStrip from "../hero/FriendsPlayingStrip";
import {
  IconClock,
  IconPlatform,
  IconShield,
  IconUsers,
  IconStar,
  IconMaximize,
  IconCopy,
  IconChevronLeft,
  IconChevronRight,
  IconImage,
  IconTag,
} from "./icons";
import GameStatusDropdown from "./GameStatusDropdown";
import { useGameAchievementSummary } from "../achievements/useAchievementSummary";
import { formatDateTime } from "../../utils/localeFormat";
import ImageLightbox from "./ImageLightbox";
import { useLanguage } from "../../context/LanguageContext";
import { useTheme } from "../../context/ThemeContext";
import { usePublishGameArtwork } from "../../utils/activeGameArtwork";

/**
 * GameHero
 *
 *  Shared, presentational hero used by BOTH the Library game page and the
 *  Store detail page (normal / desktop mode — BigScreen has its own hero).
 *
 *  It is deliberately not a card: the artwork bleeds edge-to-edge across the
 *  content panel, dissolves into the page through a mask, and the page's top
 *  bar floats over it (see `.game-page--immersive`). A crisp 2:3 poster
 *  anchors the inline start, and the content column carries the eyebrow +
 *  logo/title, the meta line, the genre labels, and a footer holding the
 *  hairline stat row and the action cluster.
 *
 *  Settings → Interface can hide and reorder the elements per scope (`game`
 *  for the Library page, `store` for the Store detail page). The persisted
 *  order is applied with CSS `order` on a stable wrapper per element, so the
 *  layout is content-driven: hiding elements collapses cleanly instead of
 *  leaving gaps.
 */

/** Stable empty fallback so genre-less heroes keep one array identity. */
const EMPTY_GENRES: string[] = [];

interface GameHeroProps {
  /** Full library game — drives the Library game-page variant. */
  game?: Game;
  /** Launch handler (Library game page). */
  onLaunch?: () => void;

  /* ── Store / explicit overrides ────────────────────────────── */
  name?: string;
  coverUrl?: string | null;
  bannerUrl?: string | null;
  logoUrl?: string | null;
  /** Source image for the per-game accent tint (defaults to cover/banner). */
  accentSrc?: string | null;
  /** Small label above the logo/title (e.g. "GameLib Store"). */
  eyebrow?: ReactNode;
  /** One-line product lede shown under the logo/title (Store). */
  tagline?: string;
  /** Resolved Steam app id for the "Players Now" stat. */
  steamAppId?: number | null;
  /** IGDB id for store pages; the library variant derives it from `game`. */
  igdbId?: number | null;
  /** Info-row meta fragments (Store). Library derives its own when omitted. */
  metaItems?: ReactNode[];
  /** Right-aligned action cluster (Store). Library uses <GameLaunchActions>. */
  actions?: ReactNode;
  /** Friends-playing strip target (defaults to the game when present). */
  friends?: { gameName: string; gameId: string } | null;
  /** Banner height profile. Defaults to "cinematic" for Library, "compact" for Store. */
  variant?: "cinematic" | "compact";
  /** Optional rating score to show in the stat row (0-100) */
  rating?: number | null;
  /** Genre tags to show as labels */
  genres?: string[];
  /** Callback to change tabs (e.g. "achievements", "activity", "reviews") */
  onTabChange?: (tab: any) => void;
  /** Available screenshot URLs for cycling and full-art inspection */
  screenshots?: string[];
  /** Optional custom lightbox opener (delegates to parent if provided) */
  onOpenLightbox?: (src: string, index?: number) => void;
  /** Poster click override (Library page: open Edit at the Media section). */
  onPosterClick?: () => void;
  /** Open launch options in Edit (forwarded to GameLaunchActions' chevron). */
  onLaunchOptions?: () => void;
  /** Right-click on the hero opens the game context menu (Library page). */
  onContextMenu?: (event: React.MouseEvent) => void;
}

/** Content-column elements, in their shipped order. `background` and `poster`
 *  live outside the column (absolute layer / inner flex row) and are handled
 *  separately in the dock logic below. */
const CONTENT_KEYS: HeroElementKey[] = ["title", "meta", "genres", "kpis", "actions"];

/** The two elements that form the footer row when they are adjacent. */
const FOOTER_KEYS: HeroElementKey[] = ["kpis", "actions"];

function formatHeroPlayTime(playTime: string): string {
  if (!playTime) return "0h";
  return playTime;
}

/** Release dates arrive as ISO strings, years, or free text. Keep whatever the
 *  source gave us and only shorten an unambiguous full date to its year. */
function heroReleaseLabel(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime()) && /^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return String(parsed.getFullYear());
  }
  return trimmed;
}

interface HeroStatProps {
  icon?: ReactNode;
  value: ReactNode;
  label?: string;
  /** Tooltip / accessible name when the stat is a shortcut. */
  title?: string;
  onClick?: () => void;
}

/**
 * One entry of the hairline stat row. Rendered as a button when it shortcuts
 * into a tab, otherwise as plain text — no tiles, no pills.
 */
function HeroStat({ icon, value, label, title, onClick }: HeroStatProps) {
  const body = (
    <>
      {icon && <span className="game-hero__stat-icon">{icon}</span>}
      <span className="game-hero__stat-value">{value}</span>
      {label && <span className="game-hero__stat-label">{label}</span>}
    </>
  );

  if (!onClick) {
    return <div className="game-hero__stat">{body}</div>;
  }

  return (
    <button
      type="button"
      className="game-hero__stat game-hero__stat--interactive"
      title={title}
      onClick={onClick}
    >
      {body}
    </button>
  );
}

function GameHero({
  game,
  onLaunch,
  name: nameProp,
  coverUrl: coverProp,
  bannerUrl: bannerProp,
  logoUrl: logoProp,
  accentSrc: accentProp,
  eyebrow,
  tagline,
  steamAppId: steamAppIdProp,
  igdbId: igdbIdProp,
  metaItems,
  actions,
  friends: friendsProp,
  variant: variantProp,
  rating: ratingProp,
  genres: genresProp,
  onTabChange,
  screenshots,
  onOpenLightbox,
  onPosterClick,
  onLaunchOptions,
  onContextMenu,
}: GameHeroProps) {
  const { t } = useLanguage();

  const isGame = !!game;
  const name = game?.name ?? nameProp ?? "";
  const displayName = game ? gameDisplayName(game) : name;
  const coverUrl = game?.coverArtUrl ?? coverProp ?? null;
  const bannerUrl = game?.bannerUrl ?? bannerProp ?? null;
  const accentSrc = accentProp ?? coverUrl ?? bannerUrl ?? null;
  const logoUrl = game?.logoUrl ?? logoProp ?? null;
  const genres = game?.genres ?? genresProp ?? EMPTY_GENRES;
  const steamAppId = useMemo(
    () => (steamAppIdProp != null ? resolveSteamAppId(undefined, steamAppIdProp) : game ? resolveSteamAppId(game) : null),
    [steamAppIdProp, game]
  );
  const rating = ratingProp ?? (game?.igdbRating || game?.criticRating) ?? null;
  /** Read once: the aliased `isGame` check narrows `game` inside JSX. */
  const heroIgdbId = game?.igdbId ?? igdbIdProp ?? null;

  const [coverErrored, setCoverErrored] = useState(false);
  /** The cover URL failed but SteamGridDB art may still stand in. */
  const [coverFailed, setCoverFailed] = useState(false);
  const [logoErrored, setLogoErrored] = useState(false);
  const [sgdbPosterFailed, setSgdbPosterFailed] = useState(false);
  const {
    autoGameAccent,
    showGameArtBackdrop,
    showHeroTilt = true,
    showHeroBackdropControls = true,
    showHeroInteractiveControls = true,
  } = useSettings();
  const { currentTheme } = useTheme();
  const isAdaptive = currentTheme === "adaptive";
  const gamePalette = useGameAccent(accentSrc || undefined);

  // Publish the game's artwork URL so AdaptiveThemeSync and GameAccentSync
  // apply and retain this game's palette app-wide across navigation.
  usePublishGameArtwork(accentSrc);

  // The poster defaults to the game's own IGDB cover, falling back to the
  // SteamGridDB grid. The animated SteamGridDB hero is the preferred hero
  // background (it animates in the backdrop), else the Steam CDN banner,
  // else the SteamGridDB banner.
  const sgdb = useSteamGridArt(steamAppId);
  const sgdbHeroAnimated = sgdb?.heroAnimatedUrl ?? null;
  const sgdbHeroStatic = sgdb?.heroUrl ?? null;
  const sgdbGridUrl = sgdb?.gridUrl && !sgdbPosterFailed ? sgdb.gridUrl : null;

  useEffect(() => {
    setLogoErrored(false);
    setCoverErrored(false);
    setCoverFailed(false);
    setSgdbPosterFailed(false);
  }, [logoUrl, coverUrl, steamAppId, name]);

  // Accent vars live on the page root (`.game-page`), not `<html>`: every
  // consumer (hero, top bar, tab strip, launch buttons) is inside the
  // detail page, so the tint must not leak app-wide after navigation.
  // Portaled surfaces (docked bars/menus) fall back to the theme accent.
  useEffect(() => {
    if (isAdaptive || !autoGameAccent || !gamePalette) return;
    const root = heroRef.current?.closest(".game-page") as HTMLElement | null;
    if (!root) return;
    root.style.setProperty("--game-accent-2", gamePalette.secondary);
    root.style.setProperty("--game-accent-deep", gamePalette.deep);
    root.style.setProperty("--game-accent", gamePalette.primary);
    return () => {
      root.style.removeProperty("--game-accent-2");
      root.style.removeProperty("--game-accent-deep");
      root.style.removeProperty("--game-accent");
    };
  }, [isAdaptive, autoGameAccent, gamePalette]);

  const heroRef = useRef<HTMLDivElement | null>(null);
  const [isInView, setIsInView] = useState(true);

  const reduceMotion = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    []
  );
  const animatedMediaEnabled = useAnimatedMediaEnabled();

  useEffect(() => {
    const el = heroRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsInView(entry.isIntersecting && entry.intersectionRatio > 0.05);
      },
      { threshold: [0, 0.05, 0.2] }
    );

    observer.observe(el);

    const handleVisibility = () => {
      if (document.hidden) {
        setIsInView(false);
      } else {
        const rect = el.getBoundingClientRect();
        const inViewport = rect.top < window.innerHeight && rect.bottom > 0;
        setIsInView(inViewport);
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // Warm the animated hero only while motion is allowed and the hero is
  // actually on screen. `usePrefetchImage` releases the queued URL when this
  // resolves to null, so navigating away cancels work that has not started.
  usePrefetchImage(
    animatedMediaEnabled && !reduceMotion && isInView ? sgdbHeroAnimated : null,
  );

  const navigate = useNavigate();
  const { showToast } = useToast();

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (reduceMotion || !showHeroTilt || !heroRef.current) return;
      const rect = heroRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const el = heroRef.current;
      el.style.setProperty("--mouse-x", `${(x * 100).toFixed(1)}%`);
      el.style.setProperty("--mouse-y", `${(y * 100).toFixed(1)}%`);
      el.style.setProperty("--tilt-x", ((x - 0.5) * 2).toFixed(3));
      el.style.setProperty("--tilt-y", ((y - 0.5) * 2).toFixed(3));
      el.style.setProperty("--hero-hovered", "1");
    },
    [reduceMotion, showHeroTilt]
  );

  const handlePointerLeave = useCallback(() => {
    const el = heroRef.current;
    if (!el) return;
    el.style.setProperty("--tilt-x", "0");
    el.style.setProperty("--tilt-y", "0");
    el.style.setProperty("--hero-hovered", "0");
  }, []);

  // Ambient background ladder — animated SteamGridDB hero leads (unless reduced
  // motion is requested), then Steam CDN banner, SteamGridDB banner, screenshots, and game cover.
  const steamCdnBanner =
    isGame && steamAppId != null
      ? `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/library_hero.jpg`
      : null;

  const allBackdrops = useMemo(() => {
    const list: string[] = [];
    if (!reduceMotion && animatedMediaEnabled && sgdbHeroAnimated) {
      list.push(sgdbHeroAnimated);
    }
    if (steamCdnBanner) list.push(steamCdnBanner);
    if (sgdbHeroStatic) list.push(sgdbHeroStatic);
    if (bannerUrl) list.push(bannerUrl);
    if (screenshots && screenshots.length > 0) {
      for (const s of screenshots) {
        if (s && !list.includes(s)) list.push(s);
      }
    }
    if (coverUrl && !list.includes(coverUrl)) {
      list.push(coverUrl);
    }
    return list;
  }, [
    reduceMotion,
    animatedMediaEnabled,
    sgdbHeroAnimated,
    steamCdnBanner,
    sgdbHeroStatic,
    bannerUrl,
    screenshots,
    coverUrl,
  ]);

  const [activeBackdropIdx, setActiveBackdropIdx] = useState(0);

  useEffect(() => {
    setActiveBackdropIdx(0);
  }, [name, steamAppId]);

  const currentBackdrop =
    allBackdrops.length > 0
      ? allBackdrops[Math.min(activeBackdropIdx, allBackdrops.length - 1)]
      : null;

  const handleNextBackdrop = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (allBackdrops.length <= 1) return;
      setActiveBackdropIdx((prev) => (prev + 1) % allBackdrops.length);
    },
    [allBackdrops.length]
  );

  const handlePrevBackdrop = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (allBackdrops.length <= 1) return;
      setActiveBackdropIdx((prev) => (prev - 1 + allBackdrops.length) % allBackdrops.length);
    },
    [allBackdrops.length]
  );

  // Lightbox for full artwork and poster inspection
  const [internalLightboxOpen, setInternalLightboxOpen] = useState(false);
  const [lightboxImages, setLightboxImages] = useState<string[]>([]);
  const [lightboxIdx, setLightboxIdx] = useState(0);

  const posterSrc = (coverUrl && !coverFailed ? coverUrl : null) ?? sgdbGridUrl;

  const handleOpenPoster = useCallback(() => {
    if (isGame && onPosterClick) {
      onPosterClick();
      return;
    }
    const src = posterSrc;
    if (!src) return;
    if (onOpenLightbox) {
      onOpenLightbox(src);
      return;
    }
    setLightboxImages([src]);
    setLightboxIdx(0);
    setInternalLightboxOpen(true);
  }, [posterSrc, onOpenLightbox, isGame, onPosterClick]);

  const handleOpenBackdrop = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!currentBackdrop) return;
      if (onOpenLightbox) {
        onOpenLightbox(currentBackdrop, activeBackdropIdx);
        return;
      }
      setLightboxImages(allBackdrops.length > 0 ? allBackdrops : [currentBackdrop]);
      setLightboxIdx(activeBackdropIdx);
      setInternalLightboxOpen(true);
    },
    [currentBackdrop, allBackdrops, activeBackdropIdx, onOpenLightbox]
  );

  const handleCopyTitle = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(displayName);
        showToast(t("hero.titleCopied"), "success");
      } catch {
        // ignore
      }
    },
    [displayName, showToast, t]
  );

  const handleGenreClick = useCallback(
    (g: string) => {
      if (isGame) {
        navigate(`/library?genre=${encodeURIComponent(g)}`);
      } else {
        navigate(`/store?genre=${encodeURIComponent(g)}`);
      }
    },
    [isGame, navigate]
  );

  // Quick toggles mirroring GameContextMenu actions (Library game only).
  const { updateGame: heroUpdateGame, enrichGameMetadata: heroEnrich } = useGameActions();
  const [heroPinned, setHeroPinned] = useState<boolean>(() =>
    game ? loadPinnedIds().has(game.id) : false
  );
  useEffect(() => {
    if (!game) return;
    const reload = () => setHeroPinned(loadPinnedIds().has(game.id));
    reload();
    window.addEventListener("gamelib:pinned-changed", reload);
    return () => window.removeEventListener("gamelib:pinned-changed", reload);
  }, [game?.id]);
  const heroToggleFavorite = () => {
    if (!game) return;
    const next = !game.favorite;
    heroUpdateGame(game.id, { favorite: next });
    showToast(
      next ? t("commandPalette.addedToFavorites") : t("commandPalette.removedFromFavorites"),
      "info"
    );
  };
  const heroToggleHidden = () => {
    if (!game) return;
    const next = !game.hidden;
    heroUpdateGame(game.id, { hidden: next });
    showToast(
      t(next ? "library.hidden.hiddenToast" : "library.hidden.unhiddenToast", {
        name: gameDisplayName(game),
      }),
      "info"
    );
  };
  const heroTogglePin = () => {
    if (!game) return;
    const next = new Set(loadPinnedIds());
    if (next.has(game.id)) next.delete(game.id);
    else next.add(game.id);
    savePinnedIds(next);
    setHeroPinned(next.has(game.id));
    window.dispatchEvent(new CustomEvent("gamelib:pinned-changed"));
  };
  const heroRefreshMetadata = () => {
    if (!game) return;
    showToast(t("sidebar.refreshingMetadata", { name: gameDisplayName(game) }), "info");
    void heroEnrich(game.id, game.name, game.steamAppId)
      .then(() =>
        showToast(t("sidebar.metadataRefreshed", { name: gameDisplayName(game) }), "success")
      )
      .catch((err) => {
        console.warn("Metadata refresh failed:", err);
        showToast(
          t("sidebar.metadataRefreshFailed", {
            name: gameDisplayName(game),
            error: err instanceof Error ? err.message : String(err),
          }),
          "error",
        );
      });
  };

  // Achievement progress via the shared summary hook (multi-source:
  // Steam / GOG / Epic / Retro / manual), falling back to the legacy
  // Steam-synced array for games that predate the cache. Library only.
  const { getAchievementSummary } = useAchievements();
  const achSummary = useGameAchievementSummary(game?.id ?? "");
  const achData = isGame && game ? getAchievementSummary(game.id) : null;
  const achievements = game?.steamAchievements;
  const achUnlocked = useMemo(
    () =>
      achSummary?.unlocked ??
      achData?.unlocked ??
      achievements?.filter((a) => a.achieved).length ??
      0,
    [achSummary, achData, achievements],
  );
  const achTotal =
    achSummary?.total ?? achData?.total ?? achievements?.length ?? 0;
  // The summary hook reports percent 0 (not null) when there is no data,
  // so gate on a non-zero total before showing the stat at all.
  const achPercent =
    achTotal > 0
      ? (achSummary?.percent ?? Math.round((achUnlocked / achTotal) * 100))
      : null;
  const achSource = achSummary?.source ?? null;
  const achLastSyncedAt = achSummary?.lastSyncedAt ?? null;
  const achResync = achSummary?.resync ?? null;

  const variant = variantProp ?? (isGame ? "cinematic" : "compact");
  const friends = friendsProp ?? (isGame ? { gameName: gameDisplayName(game), gameId: game.id } : null);

  // ── Layout Studio: per-scope element order + visibility ──────────────
  const heroScope = isGame ? "game" : "store";
  const { order, hidden } = useHeroElementLayout(heroScope);

  const isElementVisible = (key: HeroElementKey) => hidden[key] !== false;

  const orderIndex = (key: HeroElementKey) => {
    const index = order.indexOf(key);
    return index === -1 ? HERO_ELEMENTS.indexOf(key) : index;
  };

  const canInteract = showHeroInteractiveControls && !!onTabChange;

  // ── Info-row meta ────────────────────────────────────────────
  const libraryRelease = isGame ? heroReleaseLabel(game!.releaseDate) : null;
  const libraryMetaNodes: ReactNode[] = [];
  if (isGame) {
    if (game!.platform) {
      libraryMetaNodes.push(
        showHeroInteractiveControls ? (
          <button
            key="platform"
            type="button"
            className="game-hero-meta-item game-hero-meta-item--btn"
            onClick={() => {
              if (game?.platform) {
                navigate(`/library?platform=${encodeURIComponent(game.platform)}`);
              }
            }}
            title={t("hero.filterByPlatform", { platform: game!.platform })}
          >
            <IconPlatform size={12} />
            <span>{game!.platform}</span>
          </button>
        ) : (
          <span key="platform" className="game-hero-meta-item">
            <IconPlatform size={12} />
            <span>{game!.platform}</span>
          </span>
        ),
      );
    }
    if (game!.developer) {
      libraryMetaNodes.push(
        <span key="developer" className="game-hero-meta-item">
          {game!.developer}
        </span>,
      );
    }
    if (game!.publisher && game!.publisher !== game!.developer) {
      libraryMetaNodes.push(
        <span key="publisher" className="game-hero-meta-item">
          {game!.publisher}
        </span>,
      );
    }
    if (libraryRelease) {
      libraryMetaNodes.push(
        <span key="release" className="game-hero-meta-item">
          {libraryRelease}
        </span>,
      );
    }
    if (game!.version?.trim()) {
      libraryMetaNodes.push(
        <span key="version" className="game-hero-meta-item" title={t("info.version")}>
          <IconTag size={12} />
          <span>{game!.version.trim()}</span>
        </span>,
      );
    }
    libraryMetaNodes.push(
      <span
        key="install"
        className={`game-hero-status${
          game!.installed ? " game-hero-status--installed" : ""
        }`}
      >
        <span className="game-hero-status__dot" aria-hidden="true" />
        {game!.installed ? t("filter.installed") : t("game.notInstalled")}
      </span>,
    );
  }

  const metaNodeList: ReactNode[] = isGame
    ? libraryMetaNodes
    : (metaItems ?? []).map((item, index) => (
        <span key={index} className="game-hero-meta-item">
          {item}
        </span>
      ));

  const metaRow = (
    <>
      {metaNodeList.map((item, i) => (
        <Fragment key={i}>
          {item}
          {i < metaNodeList.length - 1 && <span className="game-hero-meta-dot" />}
        </Fragment>
      ))}
    </>
  );

  // ── Hairline stat row ────────────────────────────────────────
  const stats = (
    <div className="game-hero__stats">
      {isGame && (
        <HeroStat
          icon={<IconClock size={13} />}
          value={formatHeroPlayTime(game!.playTime)}
          label={t("hero.playTime")}
          title={canInteract ? t("hero.viewActivity") : undefined}
          onClick={canInteract ? () => onTabChange!("activity") : undefined}
        />
      )}
      {achPercent != null && (
        <>
          <HeroStat
            icon={<IconShield size={13} />}
            value={`${achPercent}%`}
            label={t("nav.achievements")}
            title={[
              canInteract ? `${t("hero.viewAchievements")} — ${achUnlocked}/${achTotal}` : `${achUnlocked}/${achTotal}`,
              achSource ? `Source: ${achSource}` : null,
              achLastSyncedAt
                ? `Synced ${formatDateTime(new Date(achLastSyncedAt))}`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            onClick={canInteract ? () => onTabChange!("achievements") : undefined}
          />
          {isGame && achResync && (
            <button
              type="button"
              className="game-hero__ach-resync"
              onClick={(e) => {
                e.stopPropagation();
                void achResync();
              }}
              title={
                [
                  "Resync achievements",
                  achSource ? `Source: ${achSource}` : null,
                  achLastSyncedAt
                    ? `Last synced ${formatDateTime(new Date(achLastSyncedAt))}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              }
              aria-label={t("achievements.resync")}
            >
              <RefreshCw size={12} />
            </button>
          )}
        </>
      )}
      {rating != null && (
        <HeroStat
          icon={<IconStar size={13} />}
          value={Math.round(rating)}
          label={t("ratings.title")}
          title={canInteract ? t("hero.viewReviews") : t("ratings.title")}
          onClick={canInteract ? () => onTabChange!("reviews") : undefined}
        />
      )}
      {(isGame || steamAppId != null || heroIgdbId != null) && (
        <HeroStat
          icon={<IconUsers size={13} />}
          value={
            <PlayerCountBadge
              appId={steamAppId ?? undefined}
              igdbId={heroIgdbId ?? undefined}
              gameName={game ? gameDisplayName(game) : name || undefined}
            />
          }
        />
      )}
    </div>
  );

  // ── Element payloads ─────────────────────────────────────────────────
  const blockInner: Record<string, ReactNode> = {
    title: (
      <div className="game-hero__head">
        {eyebrow && <span className="game-hero__eyebrow">{eyebrow}</span>}

        {logoUrl && !logoErrored ? (
          <img
            src={logoUrl}
            alt={displayName}
            className="game-hero-logo"
            decoding="async"
            onError={() => setLogoErrored(true)}
          />
        ) : (
          <h1 className="game-hero-title">{displayName}</h1>
        )}
        {tagline && <p className="game-hero__tagline">{tagline}</p>}
      </div>
    ),
    meta: <div className="game-hero-meta">{metaRow}</div>,
    genres: (
      <>
        {genres.length > 0 && (
          <div className="game-hero-genres">
            {genres.slice(0, 5).map((g) =>
              showHeroInteractiveControls ? (
                <button
                  key={g}
                  type="button"
                  className="game-hero-genre-chip"
                  onClick={() => handleGenreClick(g)}
                  title={t("hero.filterByGenre", { genre: g })}
                >
                  {g}
                </button>
              ) : (
                <span key={g} className="game-hero-genre-chip">
                  {g}
                </span>
              ),
            )}
          </div>
        )}
        {friends && (
          <FriendsPlayingStrip gameName={friends.gameName} gameId={friends.gameId} />
        )}
      </>
    ),
    kpis: (
      <PageWidget page={isGame ? "game" : "storeGame"} widget="kpis">
        {stats}
      </PageWidget>
    ),
    actions: (
      <div className="game-hero__actions">
        {actions ??
          (isGame ? (
            <>
              <GameLaunchActions game={game!} onLaunch={onLaunch!} onLaunchOptions={onLaunchOptions} size="sm" />
              {/* Small buttons (status + toggles): DOM order stays after Play
                  for tab order; CSS `order` paints this row above it. */}
              <div className="game-hero__actions-small">
              <span className="game-hero__status-toggle">
                <GameStatusDropdown
                  game={game!}
                  onChange={(status) => heroUpdateGame(game!.id, { playStatus: status })}
                />
              </span>
              <button
                type="button"
                className="game-hero__toggle-btn"
                onClick={heroToggleFavorite}
                aria-pressed={!!game!.favorite}
                title={game!.favorite ? t("gameMenu.unfavorite") : t("gameMenu.favorite")}
                aria-label={game!.favorite ? t("gameMenu.unfavorite") : t("gameMenu.favorite")}
              >
                <Heart size={14} fill={game!.favorite ? "currentColor" : "none"} />
              </button>
              <button
                type="button"
                className="game-hero__toggle-btn"
                onClick={heroToggleHidden}
                aria-pressed={!!game!.hidden}
                title={game!.hidden ? t("gameMenu.unhideGame") : t("gameMenu.hideGame")}
                aria-label={game!.hidden ? t("gameMenu.unhideGame") : t("gameMenu.hideGame")}
              >
                <EyeOff size={14} />
              </button>
              <button
                type="button"
                className="game-hero__toggle-btn"
                onClick={heroTogglePin}
                aria-pressed={heroPinned}
                title={heroPinned ? t("sidebar.unpin") : t("sidebar.pinToTop")}
                aria-label={heroPinned ? t("sidebar.unpin") : t("sidebar.pinToTop")}
              >
                <Pin size={14} fill={heroPinned ? "currentColor" : "none"} />
              </button>
              <button
                type="button"
                className="game-hero__toggle-btn"
                onClick={heroRefreshMetadata}
                title={t("sidebar.refreshMetadata")}
                aria-label={t("sidebar.refreshMetadata")}
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                className="game-hero__toggle-btn"
                onClick={() =>
                  openGameDetailWindow(`/library/${game!.id}`, gameDisplayName(game!))
                }
                title={t("gameMenu.openInNewWindow")}
                aria-label={t("gameMenu.openInNewWindow")}
              >
                <AppWindow size={14} />
              </button>
              </div>
            </>
          ) : null)}
      </div>
    ),
  };

  // The genre block only exists when it has something to show; the others
  // always render so the footer keeps its structure.
  const canRenderBlock = (key: HeroElementKey) =>
    key === "genres" ? genres.length > 0 || !!friends : true;

  // Visible content keys, sorted into their persisted order. Memoized on
  // the layout slices the helpers read (`canRenderBlock` only cares whether
  // a friends strip exists, hence the boolean dep).
  const hasFriends = !!friends;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const visibleContentKeys = useMemo(
    () =>
      CONTENT_KEYS.filter(
        (key) => isElementVisible(key) && canRenderBlock(key)
      ).sort((a, b) => orderIndex(a) - orderIndex(b)),
    [order, hidden, genres.length, hasFriends],
  );

  // `kpis` + `actions` sit side by side as a footer row when they are
  // adjacent in the order. Grouping them and positioning the group at the
  // earlier index is equivalent to placing each individually, so the row can
  // both stay together and move above/below the other blocks.
  const kpisPos = visibleContentKeys.indexOf("kpis");
  const actionsPos = visibleContentKeys.indexOf("actions");
  const groupFooter =
    kpisPos !== -1 && actionsPos !== -1 && Math.abs(kpisPos - actionsPos) === 1;

  // Pin the trailing run of footer blocks to the bottom of the hero (as the
  // shipped layout does) with an auto top margin, so hiding the head blocks
  // doesn't leave the footer floating mid-card. If the footer isn't last, we
  // let it follow the chosen order naturally.
  let trailingStart = visibleContentKeys.length;
  while (trailingStart > 0) {
    const key = visibleContentKeys[trailingStart - 1];
    if (FOOTER_KEYS.includes(key)) trailingStart--;
    else break;
  }
  const pinTrailingFooter =
    trailingStart < visibleContentKeys.length && trailingStart > 0;
  const boundaryKey = pinTrailingFooter ? visibleContentKeys[trailingStart] : null;

  // The content column docks against the poster: whichever side has the
  // smaller order index sits first in the `.game-hero__inner` row, so moving
  // the poster after a content block docks it to the right.
  const contentOrder = visibleContentKeys.length
    ? Math.min(...visibleContentKeys.map(orderIndex))
    : Number.POSITIVE_INFINITY;
  const posterOrder = orderIndex("poster");

  const showPoster = !!posterSrc && !coverErrored;
  const posterHiddenByUser = !isElementVisible("poster");
  const posterVisible = !posterHiddenByUser && showPoster;
  const showAmbientArt =
    isElementVisible("background") && !!currentBackdrop && showGameArtBackdrop && isInView;

  const heroClassName = [
    "game-hero",
    `game-hero--${variant}`,
    isGame ? "" : "game-hero--store",
    posterHiddenByUser ? "game-hero--no-poster" : "",
    !showHeroTilt ? "game-hero--no-tilt" : "",
    !showHeroInteractiveControls ? "game-hero--no-interactive" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const blockStyle = (index: number, pinned: boolean): CSSProperties => ({
    order: index,
    marginTop: pinned ? "auto" : undefined,
  });

  const renderBlock = (key: HeroElementKey, pinned: boolean) => (
    <div
      key={key}
      className={`game-hero__block game-hero__block--${key}`}
      style={blockStyle(orderIndex(key), pinned)}
    >
      {blockInner[key]}
    </div>
  );

  const contentNodes: ReactNode[] = [];
  if (groupFooter) {
    const footerPinned =
      pinTrailingFooter && (boundaryKey === "kpis" || boundaryKey === "actions");
    contentNodes.push(
      <div
        key="footer"
        className="game-hero__footer"
        style={{
          order: Math.min(orderIndex("kpis"), orderIndex("actions")),
          marginTop: footerPinned ? "auto" : undefined,
        }}
      >
        {renderBlock("kpis", false)}
        {renderBlock("actions", false)}
      </div>
    );
  }
  for (const key of visibleContentKeys) {
    if (groupFooter && FOOTER_KEYS.includes(key)) continue;
    contentNodes.push(renderBlock(key, pinTrailingFooter && boundaryKey === key));
  }

  const posterNode = (
    <div
      className={`game-hero__poster${!showHeroInteractiveControls ? " game-hero__poster--static" : ""}`}
      style={{ order: posterOrder }}
      onClick={showHeroInteractiveControls ? handleOpenPoster : undefined}
      onKeyDown={
        showHeroInteractiveControls
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleOpenPoster();
              }
            }
          : undefined
      }
      tabIndex={showHeroInteractiveControls ? 0 : undefined}
      role={showHeroInteractiveControls ? "button" : undefined}
      aria-label={showHeroInteractiveControls ? t("hero.viewPoster") : undefined}
    >
      <img
        src={posterSrc!}
        alt={displayName}
        className="game-hero__poster-img"
        decoding="async"
        onError={() => {
          // Drop a broken cover for the SteamGridDB grid before giving up on
          // the poster entirely.
          if (coverUrl && !coverFailed && sgdbGridUrl) {
            setCoverFailed(true);
          } else if (sgdbGridUrl) {
            setSgdbPosterFailed(true);
          } else {
            setCoverErrored(true);
          }
        }}
      />
      {showHeroTilt && <div className="game-hero__poster-sheen" aria-hidden="true" />}
      {showHeroInteractiveControls && (
        <div className="game-hero__poster-overlay" aria-hidden="true">
          <span className="game-hero__poster-inspect-pill">
            <IconMaximize size={11} />
            <span>{t("hero.viewPoster")}</span>
          </span>
        </div>
      )}
      {isGame && game!.installed && (
        <span className="game-hero__poster-badge game-hero__poster-badge--installed">
          {t("filter.installed")}
        </span>
      )}
    </div>
  );

  return (
    <div
      ref={heroRef}
      className={heroClassName}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onContextMenu={onContextMenu}
      style={
        gamePalette
          ? ({
              "--game-accent": gamePalette.primary,
              "--game-accent-2": gamePalette.secondary,
              "--game-accent-deep": gamePalette.deep,
            } as CSSProperties)
          : undefined
      }
    >
      {/* Art layer: full-bleed backdrop that dissolves into the page. */}
      {showAmbientArt && currentBackdrop ? (
        <>
          <img
            src={currentBackdrop}
            alt=""
            aria-hidden="true"
            style={{ display: "none" }}
            onError={() => {
              if (allBackdrops.length > 1) {
                setActiveBackdropIdx((prev) => (prev + 1) % allBackdrops.length);
              }
            }}
          />
          <div
            className={`game-hero__bg${isInView ? "" : " is-paused"}`}
            style={{ backgroundImage: `url("${currentBackdrop}")` }}
            aria-hidden="true"
          />
        </>
      ) : (
        <div className="game-hero__bg game-hero__bg--fallback" aria-hidden="true" />
      )}
      <div className="game-hero__scrim" aria-hidden="true" />
      {showHeroTilt && <div className="game-hero__spotlight" aria-hidden="true" />}

      {/* Artwork rail: cycle the wallpapers and inspect the current one. */}
      {showHeroBackdropControls && (
        <div className="game-hero__backdrop-controls">
          {allBackdrops.length > 1 && (
            <>
              <button
                type="button"
                className="game-hero__backdrop-btn"
                onClick={handlePrevBackdrop}
                title={t("hero.prevArtwork")}
                aria-label={t("hero.prevArtwork")}
              >
                <IconChevronLeft size={13} />
              </button>
              <span className="game-hero__ctrl-counter">
                <IconImage size={11} className="game-hero__ctrl-icon" />
                <span>{activeBackdropIdx + 1}/{allBackdrops.length}</span>
              </span>
              <button
                type="button"
                className="game-hero__backdrop-btn"
                onClick={handleNextBackdrop}
                title={t("hero.nextArtwork")}
                aria-label={t("hero.nextArtwork")}
              >
                <IconChevronRight size={13} />
              </button>
              <div className="game-hero__ctrl-divider" aria-hidden="true" />
            </>
          )}
          {currentBackdrop && (
            <button
              type="button"
              className="game-hero__backdrop-btn game-hero__backdrop-btn--view"
              onClick={handleOpenBackdrop}
              title={t("hero.viewWallpaper")}
              aria-label={t("hero.viewWallpaper")}
            >
              <IconMaximize size={12} />
              <span className="game-hero__ctrl-label">{t("hero.viewWallpaper")}</span>
            </button>
          )}
          <button
            type="button"
            className="game-hero__backdrop-btn"
            onClick={handleCopyTitle}
            title={t("hero.copyTitle")}
            aria-label={t("hero.copyTitle")}
          >
            <IconCopy size={13} />
          </button>
        </div>
      )}

      <div className="game-hero__inner">
        {/* 2:3 poster — docks left or right based on its order index. */}
        {posterVisible && posterNode}

        {/* Content column — an orderable block stack. */}
        {visibleContentKeys.length > 0 && (
          <div className="game-hero__content" style={{ order: contentOrder }}>
            {contentNodes}
          </div>
        )}
      </div>

      {/* Built-in Lightbox for inspecting poster or wallpaper */}
      {internalLightboxOpen && (
        <ImageLightbox
          images={lightboxImages}
          currentIndex={lightboxIdx}
          isOpen={internalLightboxOpen}
          onClose={() => setInternalLightboxOpen(false)}
          onSelectIndex={setLightboxIdx}
          title={displayName}
        />
      )}
    </div>
  );
}

export default memo(GameHero);
