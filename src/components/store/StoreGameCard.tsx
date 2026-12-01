import { Fragment, useContext, useState, useEffect, useRef, memo, type MouseEvent } from "react";
import { BarChart3, Copy, Eye, EyeOff, Heart, AppWindow, Plug } from "lucide-react";
import { useProgressiveImage } from "../../hooks/useProgressiveImages";
import { useCrackWatch } from "../../context/CrackWatchContext";
import { usePrice } from "../../context/PriceContext";
import { useWishlistStatus, useIsWishlisted } from "../../context/WishlistContext";
import { DensityContext } from "../../context/DensityContext";
import { useGameCardArt } from "../../hooks/useGameCardArt";
import type { StoreGameSummary, ViewDensity } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";
import { formatNumber } from "../../utils/localeFormat";
import { useToast } from "../../context/ToastContext";
import { useCardDisplaySettings } from "../../context/SettingsContext";
import { useContextMenu } from "../../hooks/useContextMenu";
import { copyTextToClipboard } from "../../utils/clipboard";
import { openGameDetailWindow } from "../../utils/gameDetailWindow";
import ContextMenu, { type ContextMenuItem } from "../ui/ContextMenu";
import { ArtworkImage } from "../ui/ArtworkImage";
import StoreHighlightText from "./StoreHighlightText";
import { isStoreScrolling } from "./storeCardHover";
import { preloadStoreDetail } from "../../utils/routePreload";
import "../../styles/crackwatch.css";

interface StoreGameCardProps {
  game: StoreGameSummary;
  onClick: (game: StoreGameSummary) => void;
  searchQuery?: string;
  density?: ViewDensity;
  wishlisted?: boolean;
  onToggleWishlist?: (game: StoreGameSummary, event: MouseEvent) => void;
  inLibrary?: boolean;
  onHide?: (game: StoreGameSummary, event: MouseEvent) => void;
  onCompare?: (game: StoreGameSummary, event: MouseEvent) => void;
  /** True while this game is pinned in the compare tray. */
  inCompare?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (game: StoreGameSummary, event: MouseEvent) => void;
  /**
   * Number of enabled plugins with a download hit for this game. Only set
   * while the plugin availability filter is active, so the badge doubles as
   * the reason the card survived the filter.
   */
  pluginsAvailable?: number;
  /** Reports pointer enter/leave so callers can pause ambient media (e.g. the spotlight trailer). */
  onHoverChange?: (hovering: boolean) => void;
}

function ratingColor(score: number): string {
  if (score >= 75) return "var(--color-success)";
  if (score >= 50) return "var(--color-warning)";
  return "var(--color-danger)";
}

/**
 * Grace period before a hovered poster swaps in its animated preview. A
 * pointer swept across the grid can cross a dozen cards; without the delay
 * each one would start downloading and decoding a multi-megabyte animated
 * WebP that unmounts a few frames later.
 */
export const ANIMATED_PREVIEW_DELAY_MS = 140;

function StoreGameCardBase({
  game,
  onClick,
  searchQuery,
  density: densityProp,
  wishlisted: wishlistedProp,
  onToggleWishlist: onToggleWishlistProp,
  inLibrary = false,
  onHide,
  onCompare,
  inCompare = false,
  selectable = false,
  selected = false,
  onToggleSelect,
  pluginsAvailable,
  onHoverChange,
}: StoreGameCardProps) {
  const wishlistStatus = useWishlistStatus();
  const contextWishlisted = useIsWishlisted(game.slug);
  const densityCtx = useContext(DensityContext);

  const density: ViewDensity = densityProp ?? densityCtx?.density ?? "cozy";
  const wishlisted: boolean = wishlistedProp ?? contextWishlisted;

  const onToggleWishlist =
    onToggleWishlistProp ??
    (wishlistStatus
      ? (g: StoreGameSummary) => {
          wishlistStatus.toggle(g);
        }
      : undefined);

  const crackStatus = useCrackWatch(game.name);
  const price = usePrice(game.name);
  const [coverUrl, imgRef] = useProgressiveImage(game.coverUrl);
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const storeMenu = useContextMenu();
  const [previewActive, setPreviewActive] = useState(false);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Prices arrive as plain numbers; format the digits for the active UI
  // language while keeping the existing "$" prefix.
  const money = (value: number) =>
    `$${formatNumber(value, language, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  const percent = (value: number) => formatNumber(Math.round(value), language);

  const menuEvent = () =>
    ({ preventDefault: () => {}, stopPropagation: () => {} }) as unknown as MouseEvent;

  const handleWishlistFromMenu = () => {
    if (wishlistStatus) {
      wishlistStatus.toggle(game);
      return;
    }
    onToggleWishlist?.(game, menuEvent());
  };

  const handleCopyName = async () => {
    const copied = await copyTextToClipboard(game.name);
    showToast(
      copied ? t("sidebar.copiedToClipboard") : t("sidebar.copyFailed"),
      copied ? "success" : "error"
    );
  };

  const storeMenuItems: ContextMenuItem[] = [
    {
      id: "view",
      label: t("game.viewDetails"),
      icon: <Eye size={15} />,
      onSelect: () => onClick(game),
    },
    {
      id: "view-window",
      label: t("gameMenu.openInNewWindow"),
      icon: <AppWindow size={15} />,
      onSelect: () => {
        storeMenu.close();
        openGameDetailWindow(`/store/${game.slug}`, game.name);
      },
    },
    { id: "sep-1", separator: true },
    ...(onToggleWishlist
      ? [
          {
            id: "wishlist",
            label: wishlisted ? t("ctx.removeFromWishlist") : t("ctx.addToWishlist"),
            icon: <Heart size={15} fill={wishlisted ? "currentColor" : "none"} />,
            accent: !wishlisted,
            onSelect: handleWishlistFromMenu,
          } as ContextMenuItem,
        ]
      : []),
    ...(onCompare
      ? [
          {
            id: "compare",
            label: inCompare
              ? t("store.compare.removeFromCompare", { name: game.name })
              : t("store.addToCompare"),
            icon: <BarChart3 size={15} />,
            active: inCompare,
            onSelect: () => onCompare(game, menuEvent()),
          } as ContextMenuItem,
        ]
      : []),
    ...(onHide
      ? [
          {
            id: "hide",
            label: t("store.notInterested"),
            icon: <EyeOff size={15} />,
            onSelect: () => onHide(game, menuEvent()),
          } as ContextMenuItem,
        ]
      : []),
    { id: "sep-2", separator: true },
    {
      id: "copy-name",
      label: t("gameMenu.copyName"),
      icon: <Copy size={15} />,
      onSelect: handleCopyName,
    },
  ];

  useEffect(
    () => () => {
      if (previewTimerRef.current !== null) clearTimeout(previewTimerRef.current);
    },
    []
  );

  // Drop an already-playing hover preview the moment the wheel starts again.
  useEffect(() => {
    if (!previewActive) return;
    const onScroll = () => {
      if (isStoreScrolling(120)) setPreviewActive(false);
    };
    document.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () => document.removeEventListener("scroll", onScroll, true);
  }, [previewActive]);

  const handleMouseEnter = () => {
    onHoverChange?.(true);
    // Warm the store-detail chunk while the pointer is over the card so the
    // click that follows navigates instantly (deduped by the preloader).
    preloadStoreDetail();
    // Never start decoding an animated poster while the page is still moving.
    // If the pointer lands during a scroll, wait for the wheel to settle and
    // then start the preview; dropping the hover made the next card the user
    // looked at appear to have no animation until they re-entered it.
    const schedulePreview = () => {
      if (previewTimerRef.current !== null) clearTimeout(previewTimerRef.current);
      previewTimerRef.current = setTimeout(() => {
        previewTimerRef.current = null;
        if (isStoreScrolling()) {
          schedulePreview();
          return;
        }
        setPreviewActive(true);
      }, ANIMATED_PREVIEW_DELAY_MS);
    };
    schedulePreview();
  };

  const handleMouseLeave = (e: MouseEvent) => {
    if (previewTimerRef.current !== null) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPreviewActive(false);
    const next = e.relatedTarget;
    if (next instanceof Element && next.closest(".store-game-card")) return;
    onHoverChange?.(false);
  };

  const isList = density === "list";
  const { displayUrl, staticPosterUrl, animatedPosterUrl, isIcon, handleError } = useGameCardArt({
    game,
    defaultCoverUrl: coverUrl,
    isHovered: previewActive,
    isListOrSmall: isList,
    lazySgdb: true,
  });

  const showBody = density !== "compact";
  const genresToShow = density === "cinematic" ? 4 : density === "list" ? 3 : 2;
  const showHeart = Boolean(onToggleWishlist);

  // The store grid windows long catalogues by a fixed row stride, so every card
  // in the default "cozy" grid must resolve to the same height. The genre and
  // price rows are always rendered there — invisible ghosts stand in when a
  // game has no data — so a missing field or an async price load can't change a
  // row's height while the list is scrolling. Cinematic overlays its body on
  // the cover, so it keeps the conditional rows untouched.
  const reserveRowHeight = density === "cozy";
  const hasGenres = (game.genres?.length ?? 0) > 0;
  const hasPrice = price != null && price.salePrice != null;
  const { badgeCrackwatch: showCrack, badgeCompare: showCompare } = useCardDisplaySettings();

  const releaseYear = game.firstReleaseDate
    ? new Date(game.firstReleaseDate).getFullYear()
    : null;

  // List view representation
  if (density === "list") {
    return (
      <div
        className={`store-game-card store-game-card-list${selectable ? " selectable" : ""}${selected ? " selected" : ""}`}
        data-game-detail-route={`/store/${game.slug}`}
        data-game-detail-title={game.name}
        onClick={(e) => {
          if (selectable && onToggleSelect) {
            onToggleSelect(game, e);
          } else {
            onClick(game);
          }
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onPointerDown={() => preloadStoreDetail()}
        onFocus={preloadStoreDetail}
        onContextMenu={(e) => storeMenu.open(e)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (selectable && onToggleSelect) {
              onToggleSelect(game, e as unknown as MouseEvent);
            } else {
              onClick(game);
            }
          }
        }}
        role="button"
        tabIndex={0}
        aria-label={`${game.name}${game.rating != null ? `, ${t("store.gameCard.rated", { rating: Math.round(game.rating) })}` : ""}`}
      >
        {selectable && (
          <span className={`store-card-select${selected ? " checked" : ""}`} aria-hidden="true">
            {selected && (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </span>
        )}

        <div className={`store-card-list-thumb${isIcon ? " has-icon" : ""}`}>
          {displayUrl ? (
            <ArtworkImage
              ref={displayUrl === coverUrl ? imgRef : undefined}
              src={displayUrl}
              alt={game.name}
              onError={handleError}
              className={isIcon ? "store-card-icon-img" : "store-card-poster-img"}
            />
          ) : (
            <div className="store-card-cover-skeleton" />
          )}
        </div>

        <div className="store-card-list-info">
          <h3 className="store-card-name" title={game.name}>
            <StoreHighlightText text={game.name} query={searchQuery} />
          </h3>
          <div className="store-card-list-sub">
            {releaseYear && <span className="store-card-list-year">{releaseYear}</span>}
            {inLibrary && (
              <span className="store-card-inlib-pill">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" width="10" height="10">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                {t("store.inLibrary")}
              </span>
            )}
          </div>
        </div>

        <div className="store-card-list-genres">
          {game.genres && game.genres.length > 0 ? (
            game.genres.slice(0, 3).map((g) => (
              <span key={g} className="store-card-genre">
                <StoreHighlightText text={g} query={searchQuery} />
              </span>
            ))
          ) : (
            <span className="store-card-empty-dash">–</span>
          )}
        </div>

        <div className="store-card-list-platforms" title={game.platforms?.join(", ")}>
          {game.platforms && game.platforms.length > 0 ? (
            game.platforms.slice(0, 2).map((p, idx, arr) => (
              <Fragment key={p}>
                <StoreHighlightText text={p} query={searchQuery} />
                {idx < arr.length - 1 ? " · " : null}
              </Fragment>
            ))
          ) : (
            <span className="store-card-empty-dash">–</span>
          )}
        </div>

        <div className="store-card-list-badges">
          {game.rating != null ? (
            <span
              className="store-card-rating"
              style={{ background: ratingColor(game.rating) }}
              title={`IGDB: ${Math.round(game.rating)}%`}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" width="10" height="10">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
              {Math.round(game.rating)}%
            </span>
          ) : (
            <span className="store-card-empty-dash">–</span>
          )}

          {pluginsAvailable ? (
            <span
              className="store-card-plugin"
              title={t("store.gameCard.pluginAvailable", {
                count: pluginsAvailable,
              })}
            >
              <Plug size={10} aria-hidden="true" />
              {pluginsAvailable}
            </span>
          ) : null}

          {showCrack && crackStatus && (
            <span
              className={`store-card-cw-badge${crackStatus.isCracked ? " cw-cracked" : " cw-uncracked"}`}
              title={crackStatus.isCracked ? t("store.gameCard.cracked") : t("store.gameCard.uncracked")}
            >
              {crackStatus.isCracked ? t("crackwatch.cracked") : t("crackwatch.uncracked")}
            </span>
          )}
        </div>

        <div className="store-card-list-price">
          {price && price.salePrice != null ? (
            <>
              {price.isOnSale && price.discountPercent > 0 && (
                <span className="store-card-price-discount">
                  -{percent(price.discountPercent)}%
                </span>
              )}
              <span className="store-card-price-now">
                {money(price.salePrice)}
              </span>
            </>
          ) : (
            <span className="store-card-empty-dash">–</span>
          )}
        </div>

        <div className="store-card-list-actions" onClick={(e) => e.stopPropagation()}>
          {onCompare && (
            <button
              type="button"
              className={`store-card-action-btn store-card-action-btn--compare${inCompare ? " active" : ""}`}
              onClick={(e) => onCompare(game, e)}
              title={inCompare ? t("store.compare.removeFromCompare", { name: game.name }) : t("store.addToCompare")}
              aria-label={inCompare ? t("store.compare.removeFromCompare", { name: game.name }) : t("store.gameCard.addToCompareAria", { name: game.name })}
              aria-pressed={inCompare}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="14" height="14" aria-hidden="true">
                <line x1="18" y1="20" x2="18" y2="10" />
                <line x1="12" y1="20" x2="12" y2="4" />
                <line x1="6" y1="20" x2="6" y2="14" />
              </svg>
            </button>
          )}

          {showHeart && (
            <button
              type="button"
              className={`store-card-action-btn${wishlisted ? " active" : ""}`}
              onClick={(e) => onToggleWishlist!(game, e)}
              title={wishlisted ? t("store.spotlight.wishlisted") : t("store.spotlight.addToWishlist")}
              aria-label={
                wishlisted
                  ? t("store.gameCard.removeWishlistAria", { name: game.name })
                  : t("store.gameCard.addWishlistAria", { name: game.name })
              }
              aria-pressed={wishlisted}
            >
              <svg
                viewBox="0 0 24 24"
                fill={wishlisted ? "currentColor" : "none"}
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                width="14"
                height="14"
              >
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
              </svg>
            </button>
          )}
        </div>
        {storeMenu.state && (
          <ContextMenu
            x={storeMenu.state.x}
            y={storeMenu.state.y}
            items={storeMenuItems}
            onClose={storeMenu.close}
            ariaLabel={game.name}
          />
        )}
      </div>
    );
  }

  // Grid/Cinematic/Compact view representation
  return (
    <div
      className={`store-game-card density-${density}${selectable ? " selectable" : ""}${selected ? " selected" : ""}`}
      data-game-detail-route={`/store/${game.slug}`}
      data-game-detail-title={game.name}
      onClick={(e) => {
        if (selectable && onToggleSelect) {
          onToggleSelect(game, e);
        } else {
          onClick(game);
        }
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onPointerDown={() => preloadStoreDetail()}
      onFocus={preloadStoreDetail}
      onContextMenu={(e) => storeMenu.open(e)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (selectable && onToggleSelect) {
            onToggleSelect(game, e as unknown as MouseEvent);
          } else {
            onClick(game);
          }
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`${game.name}${game.rating != null ? `, ${t("store.gameCard.rated", { rating: Math.round(game.rating) })}` : ""}${inLibrary ? `, ${t("storeCard.inLibrary")}` : ""}`}
      data-density={density}
      data-wishlisted={wishlisted ? "true" : "false"}
    >
      <div className="store-card-cover">
        {selectable && (
          <span
            className={`store-card-select${selected ? " checked" : ""}`}
            aria-hidden="true"
          >
            {selected && (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </span>
        )}

        {(staticPosterUrl || displayUrl) ? (
          <>
            <ArtworkImage
              ref={displayUrl === coverUrl ? imgRef : undefined}
              src={staticPosterUrl || displayUrl!}
              alt={game.name}
              onError={handleError}
              className="store-card-cover-static"
            />
            {animatedPosterUrl && previewActive && (
              <img
                src={animatedPosterUrl}
                alt=""
                aria-hidden="true"
                decoding="async"
                className="store-card-cover-animated is-active"
                onError={handleError}
              />
            )}
          </>
        ) : (
          <div className="store-card-cover-skeleton">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              opacity={0.3}
            >
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </div>
        )}

        {game.rating != null && (
          <span
            className="store-card-rating"
            style={{ background: ratingColor(game.rating) }}
          >
            <svg
              viewBox="0 0 24 24"
              fill="currentColor"
              width="10"
              height="10"
            >
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
            {Math.round(game.rating)}%
          </span>
        )}

        {pluginsAvailable ? (
          <span
            className="store-card-plugin"
            title={t("store.gameCard.pluginAvailable", {
              count: pluginsAvailable,
            })}
          >
            <Plug size={10} aria-hidden="true" />
            {pluginsAvailable}
          </span>
        ) : null}

        {showCrack && crackStatus && (
          <span
            className={`store-card-cw-badge ui-complete-only${crackStatus.isCracked ? " cw-cracked" : " cw-uncracked"}`}
            title={crackStatus.isCracked ? t("store.gameCard.cracked") : t("store.gameCard.uncracked")}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              width="10"
              height="10"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
            {crackStatus.isCracked ? t("crackwatch.cracked") : t("crackwatch.uncracked")}
          </span>
        )}

        {inLibrary && (
          <span className="store-card-inlib" title={t("storeCard.inLibrary")}>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              width="10"
              height="10"
              aria-hidden="true"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
            {t("store.inLibrary")}
          </span>
        )}

        <div className="store-card-cover-scrim" aria-hidden="true" />

        <div className="store-card-actions" onClick={(e) => e.stopPropagation()}>
          {showCompare && onCompare && (
            <button
              type="button"
              className={`store-card-compare ui-complete-only${inCompare ? " active" : ""}`}
              aria-label={inCompare ? t("store.compare.removeFromCompare", { name: game.name }) : t("store.gameCard.addToCompareAria", { name: game.name })}
              aria-pressed={inCompare}
              title={inCompare ? t("store.compare.removeFromCompare", { name: game.name }) : t("store.addToCompare")}
              onClick={(e) => {
                e.stopPropagation();
                onCompare(game, e);
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="18" y1="20" x2="18" y2="10" />
                <line x1="12" y1="20" x2="12" y2="4" />
                <line x1="6" y1="20" x2="6" y2="14" />
              </svg>
            </button>
          )}

          {showHeart && (
            <button
              type="button"
              className={`store-card-heart${wishlisted ? " active" : ""}`}
              aria-label={
                wishlisted
                  ? t("store.gameCard.removeWishlistAria", { name: game.name })
                  : t("store.gameCard.addWishlistAria", { name: game.name })
              }
              aria-pressed={wishlisted}
              title={wishlisted ? t("store.spotlight.wishlisted") : t("store.spotlight.addToWishlist")}
              onClick={(e) => {
                e.stopPropagation();
                onToggleWishlist!(game, e);
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill={wishlisted ? "currentColor" : "none"}
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
              </svg>
            </button>
          )}

          {onHide && (
            <button
              type="button"
              className="store-card-hide"
              aria-label={t("store.gameCard.hideAria", { name: game.name })}
              title={t("store.notInterested")}
              onClick={(e) => {
                e.stopPropagation();
                onHide(game, e);
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                <line x1="1" y1="1" x2="23" y2="23" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {showBody && (
        <div className="store-card-body">
          <h3 className="store-card-name" title={game.name}>
            <StoreHighlightText text={game.name} query={searchQuery} />
          </h3>

          {(hasGenres || reserveRowHeight) && (
            <div className="store-card-genres">
              {hasGenres ? (
                game.genres!.slice(0, genresToShow).map((g) => (
                  <span key={g} className="store-card-genre">
                    <StoreHighlightText text={g} query={searchQuery} />
                  </span>
                ))
              ) : (
                <span className="store-card-genre store-card-genre--ghost" aria-hidden="true">
                  {"\u00A0"}
                </span>
              )}
            </div>
          )}

          {(hasPrice || reserveRowHeight) && (
            <div className="store-card-price">
              {hasPrice ? (
                <>
                  {price!.isOnSale && price!.discountPercent > 0 && (
                    <span className="store-card-price-discount">
                      -{percent(price!.discountPercent)}%
                    </span>
                  )}
                  <span className="store-card-price-now">
                    {money(price!.salePrice!)}
                  </span>
                  {price!.isOnSale && price!.normalPrice != null && (
                    <span className="store-card-price-was">
                      {money(price!.normalPrice)}
                    </span>
                  )}
                </>
              ) : (
                <span className="store-card-price-now store-card-price--ghost" aria-hidden="true">
                  {"\u00A0"}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {storeMenu.state && (
        <ContextMenu
          x={storeMenu.state.x}
          y={storeMenu.state.y}
          items={storeMenuItems}
          onClose={storeMenu.close}
          ariaLabel={game.name}
        />
      )}
    </div>
  );
}

const StoreGameCard = memo(StoreGameCardBase, (prev, next) => {
  return (
    prev.game === next.game &&
    prev.searchQuery === next.searchQuery &&
    prev.density === next.density &&
    prev.wishlisted === next.wishlisted &&
    prev.inLibrary === next.inLibrary &&
    prev.inCompare === next.inCompare &&
    prev.onCompare === next.onCompare &&
    prev.selectable === next.selectable &&
    prev.selected === next.selected &&
    prev.pluginsAvailable === next.pluginsAvailable &&
    prev.onHoverChange === next.onHoverChange
  );
});

export default StoreGameCard;
