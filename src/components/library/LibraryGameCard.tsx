import { memo, useEffect, useRef, useState } from "react";
import { MoreHorizontal, Play } from "lucide-react";
import type { Game, LibraryDensity } from "../../types/game";
import { PLAY_STATUS_DETAILS, gameDisplayName, gameIsRecomp, gameIsVr } from "../../types/game";
import { useGameCardActions } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { useCardDisplaySettings } from "../../context/SettingsContext";
import { useGameCardArt } from "../../hooks/useGameCardArt";
import { useProgressiveImage } from "../../hooks/useProgressiveImages";
import { useSharedViewportVisibility } from "../../hooks/useSharedViewportVisibility";
import { useSharedScroll } from "../../hooks/useSharedScroll";
import { ArtworkImage } from "../ui/ArtworkImage";
import { playLaunchSound } from "../../utils/soundEffects";
import { isLibraryScrolling } from "./libraryScroll";
import { useStoreInstallFor } from "../../hooks/useStoreInstalls";
import { preloadGameDetail } from "../../utils/routePreload";
import StoreInstallBar from "../store/StoreInstallBar";
import { formatNumber } from "../../utils/localeFormat";

interface LibraryGameCardProps {
  game: Game;
  density: LibraryDensity;
  isRunning: boolean;
  onClick: () => void;
  /** Right-click or the ⋯ button — both open the same page-level menu. */
  onContextMenu: (event: React.MouseEvent) => void;
  onLaunch?: (game: Game) => void;
  className?: string;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (game: Game) => void;
  /** Modifier-aware activation (Ctrl/Shift multi-select) from the host page. */
  onActivateWithModifiers?: (
    event: React.MouseEvent | React.KeyboardEvent,
    game: Game
  ) => void;
}

// Coverless-card enrichment guard: debounce batches of viewport arrivals and
// skip a game whose fetch was already attempted very recently (failed fetches
// remount on every scroll tick otherwise).
const enrichAttemptedAt = new Map<string, number>();
const ENRICH_RETRY_MS = 5 * 60 * 1000;
const ENRICH_DEBOUNCE_MS = 250;

function formatRelativeTime(
  timestamp: number | undefined,
  t: (key: string, vars?: Record<string, unknown>) => string,
  language: string
): string {
  if (!timestamp) return t("lib.rail.continue.never");
  const diffMs = Date.now() - timestamp;
  if (diffMs < 0) return t("lib.rail.continue.justNow");
  const hours = Math.floor(diffMs / (1000 * 60 * 60));
  if (hours < 24)
    return t("lib.rail.continue.hoursAgo", { n: formatNumber(Math.max(1, hours), language) });
  const days = Math.floor(hours / 24);
  if (days < 7) return t("lib.rail.continue.daysAgo", { n: formatNumber(days, language) });
  const weeks = Math.floor(days / 7);
  return t("lib.rail.continue.weeksAgo", { n: formatNumber(weeks, language) });
}

function LibraryGameCardBase({
  game,
  density,
  isRunning,
  onClick,
  onContextMenu,
  onLaunch,
  className,
  selectable = false,
  selected = false,
  onToggleSelect,
  onActivateWithModifiers,
}: LibraryGameCardProps) {
  const { enqueueEnrich, launchGame } = useGameCardActions();
  const { t, language } = useLanguage();
  const { showCardBadges, isSimpleUi, badgePlatform, badgeInstall, badgePlaytime, badgeRating } =
    useCardDisplaySettings();
  const coverRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);

  // A store client (Steam / Epic) working on this game right now. The card
  // is memoized against prop churn, but this subscription re-renders it on
  // its own when the transfer advances.
  const storeTransfer = useStoreInstallFor(game.id);

  // Skip the hover state (and the animated poster it enables) while the grid
  // is still moving under the pointer.
  const handlePointerEnter = () => {
    // Warm the game-detail chunk while the pointer is over the card, so the
    // click that follows navigates without a skeleton flash. The preloader
    // dedupes itself; this costs nothing once warmed (sidebar items already
    // do the same on hover — the grid cards are the primary click target).
    preloadGameDetail();
    if (isLibraryScrolling()) return;
    setHovered(true);
  };

  // A card can enter its hover state and then be scrolled under the sticky bar
  // without ever receiving mouseleave. Drop the state as soon as the page
  // moves so no animated poster decodes during the scroll. One listener is
  // shared by every hovered card (installed/removed by refcount) instead of a
  // global listener per card.
  useSharedScroll(hovered, () => setHovered(false));

  const displayName = gameDisplayName(game);
  const isList = density === "list";

  const { displayUrl, isIcon, handleError, staticPosterUrl, animatedPosterUrl } = useGameCardArt({
    game,
    isHovered: hovered,
    isListOrSmall: isList,
  });

  // List rows render a plain <img>; give it the same async decode hint and
  // compositor-only reveal the store's cover hook uses. (Grid covers go
  // through ArtworkImage, whose shared observer already owns their load.)
  const [, listArtRef] = useProgressiveImage(displayUrl);

  const canAutoFetchCover = !game.coverArtUrl && !!game.name;

  // One shared observer for every mounted card (see the hook) instead of an
  // IntersectionObserver per card, and the missing-cover fetch rides the paced
  // background queue so a 300-card import scrolling into view can't fire 300
  // concurrent IGDB pipelines.
  const enrichTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (enrichTimerRef.current !== null) window.clearTimeout(enrichTimerRef.current);
    },
    []
  );
  useSharedViewportVisibility({
    targetRef: coverRef,
    enabled: canAutoFetchCover,
    // Density swaps which branch (list thumb vs grid cover) owns coverRef,
    // so it must re-observe when density changes.
    dep: `${game.id}:${density}`,
    onVisible: () => {
      const now = Date.now();
      const last = enrichAttemptedAt.get(game.id);
      if (last !== undefined && now - last < ENRICH_RETRY_MS) return;
      enrichAttemptedAt.set(game.id, now);
      if (enrichTimerRef.current !== null) window.clearTimeout(enrichTimerRef.current);
      enrichTimerRef.current = window.setTimeout(() => {
        enrichTimerRef.current = null;
        enqueueEnrich({ id: game.id, name: game.name, steamAppId: game.steamAppId }, true);
      }, ENRICH_DEBOUNCE_MS);
    },
  });

  const rating = game.igdbRating ?? game.criticRating;
  const isVr = gameIsVr(game);
  const isRecomp = gameIsRecomp(game);
  const playStatus = game.playStatus || "backlog";
  const statusMeta = PLAY_STATUS_DETAILS[playStatus];

  const handleActivate = (event?: React.MouseEvent | React.KeyboardEvent) => {
    if (event && onActivateWithModifiers) {
      onActivateWithModifiers(event, game);
      return;
    }
    if (selectable && onToggleSelect) onToggleSelect(game);
    else onClick();
  };

  const handleLaunch = (event: React.MouseEvent) => {
    event.stopPropagation();
    playLaunchSound();
    if (onLaunch) onLaunch(game);
    else launchGame(game);
  };

  const handleCardFocus = () => {
    preloadGameDetail();
    setHovered(true);
  };
  const handleCardBlur = (event: React.FocusEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setHovered(false);
    }
  };

  // Accessible name carries a status/platform/playtime summary, not just title.
  const accessibleName = [
    displayName,
    game.platform,
    t(statusMeta.labelKey),
    game.playTime || "0h",
    isRunning ? t("library.running") : "",
  ]
    .filter(Boolean)
    .join(", ");

  const launchLabel = isRunning ? t("game.resume") : t("game.play");

  if (isList) {
    return (
      <article
        className={`lib-card lib-card--list${isRunning ? " running" : ""}${selectable ? " selectable" : ""}${selected ? " selected" : ""}${className ? ` ${className}` : ""}`}
        data-game-card={game.id}
        data-game-detail-route={`/library/${game.id}`}
        data-game-detail-title={displayName}
        aria-current={isRunning ? "true" : undefined}
        onClick={handleActivate}
        onContextMenu={onContextMenu}
        onMouseEnter={handlePointerEnter}
        onMouseLeave={() => setHovered(false)}
        onPointerDown={() => preloadGameDetail()}
        onFocus={handleCardFocus}
        onBlur={handleCardBlur}
      >
        <div className={`lib-card-list-thumb${isIcon ? " has-icon" : ""}`} ref={coverRef}>
          {selectable && (
            <span className={`lib-card-select${selected ? " checked" : ""}`} aria-hidden="true">
              {selected && (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              )}
            </span>
          )}
          {displayUrl ? (
            <img
              ref={listArtRef}
              src={displayUrl}
              alt={displayName}
              loading="lazy"
              decoding="async"
              onError={handleError}
              className={isIcon ? "lib-card-icon-img" : "lib-card-poster-img"}
            />
          ) : (
            <div className="lib-card-placeholder">
              <span className="lib-card-placeholder-letter">{displayName.charAt(0)}</span>
            </div>
          )}
        </div>

        <div className="lib-card-list-info">
          <h3 className="lib-card-name" title={displayName}>
            <button
              type="button"
              className="lib-card-name-link lib-card-stretched-link"
              aria-label={accessibleName}
              onFocus={handleCardFocus}
            >
              {displayName}
            </button>
          </h3>
          {storeTransfer ? (
            <StoreInstallBar entry={storeTransfer} variant="inline" updating={game.installed} />
          ) : (
            game.developer && (
              <span className="lib-card-list-dev" title={game.developer}>
                {game.developer}
              </span>
            )
          )}
        </div>

        <div className="lib-card-list-platform">
          <span className="lib-card-chip lib-card-chip--platform">{game.platform}</span>
        </div>

        <div className="lib-card-list-status">
          {/* List cells always show real values, regardless of card-badge settings. */}
          <span className={`lib-card-chip lib-card-chip--status is-${statusMeta.variant}`}>
            <span className="lib-card-chip-dot" aria-hidden="true" />
            {t(statusMeta.labelKey)}
          </span>
          {isRecomp && (
            <span className="lib-card-chip lib-card-chip--recomp">{t("library.recompBadge")}</span>
          )}
          {game.hidden && (
            <span className="lib-card-chip lib-card-chip--hidden">{t("library.hiddenScope")}</span>
          )}
        </div>

        <div className="lib-card-list-playtime">
          {game.playTime ? (
            <span className="lib-card-list-mono">{game.playTime}</span>
          ) : (
            <span className="lib-card-list-muted">0h</span>
          )}
        </div>

        <div className="lib-card-list-rating">
          {rating != null && rating > 0 ? (
            <span className="lib-card-list-mono">{formatNumber(Math.round(rating), language)}%</span>
          ) : (
            <span className="lib-card-list-muted">–</span>
          )}
        </div>

        <div className="lib-card-list-last-played">
          <span>{formatRelativeTime(game.lastPlayed, t, language)}</span>
        </div>

        <div className="lib-card-list-actions" onClick={(event) => event.stopPropagation()}>
          <button
            type="button"
            className={`lib-card-icon-btn lib-card-icon-btn--play${isRunning ? " running" : ""}`}
            onClick={handleLaunch}
            title={launchLabel}
            aria-label={
              isRunning
                ? t("game.resumeAria", { name: displayName })
                : t("game.playAria", { name: displayName })
            }
          >
            <Play size={12} fill="currentColor" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="lib-card-icon-btn"
            onClick={onContextMenu}
            title={t("library.moreActions")}
            aria-label={`${t("library.moreActions")}: ${displayName}`}
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
        </div>
      </article>
    );
  }

  const isCompact = density === "compact";

  return (
    <article
      className={`lib-card density-${density}${isRunning ? " running" : ""}${selectable ? " selectable" : ""}${selected ? " selected" : ""}${className ? ` ${className}` : ""}`}
      data-game-card={game.id}
      data-game-detail-route={`/library/${game.id}`}
      data-game-detail-title={displayName}
      onClick={handleActivate}
      onContextMenu={onContextMenu}
      onMouseEnter={handlePointerEnter}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={() => preloadGameDetail()}
      onFocus={handleCardFocus}
      onBlur={handleCardBlur}
      aria-current={isRunning ? "true" : undefined}
    >
      <div className="lib-card-cover" ref={coverRef}>
        {selectable && (
          <span className={`lib-card-select${selected ? " checked" : ""}`} aria-hidden="true">
            {selected && (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </span>
        )}

        {staticPosterUrl || displayUrl ? (
          <>
            <ArtworkImage
              src={(staticPosterUrl || displayUrl)!}
              alt={displayName}
              onError={handleError}
              className="lib-card-cover-static"
            />
            {animatedPosterUrl && hovered && (
              <img
                src={animatedPosterUrl}
                alt=""
                aria-hidden="true"
                decoding="async"
                className="lib-card-cover-animated is-active"
                onError={handleError}
              />
            )}
          </>
        ) : (
          <div className="lib-card-placeholder">
            <span className="lib-card-placeholder-letter">{displayName.charAt(0)}</span>
          </div>
        )}

        <span className="lib-card-cover-scrim" aria-hidden="true" />

        {isRunning && (
          <span className="lib-card-running">
            <span className="lib-card-running-dot" aria-hidden="true" />
            {t("library.running")}
          </span>
        )}

        {storeTransfer && <StoreInstallBar entry={storeTransfer} updating={game.installed} />}

        <div className="lib-card-actions" onClick={(event) => event.stopPropagation()}>
          <button
            type="button"
            className={`lib-card-play${isRunning ? " running" : ""}`}
            onClick={handleLaunch}
            title={launchLabel}
            aria-label={
              isRunning
                ? t("game.resumeAria", { name: displayName })
                : t("game.playAria", { name: displayName })
            }
          >
            <Play size={12} fill="currentColor" aria-hidden="true" />
            <span>{launchLabel}</span>
          </button>
          <button
            type="button"
            className="lib-card-more"
            onClick={onContextMenu}
            title={t("library.moreActions")}
            aria-label={`${t("library.moreActions")}: ${displayName}`}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="lib-card-body">
        <h3 className="lib-card-name" title={displayName}>
          <button
            type="button"
            className="lib-card-name-link lib-card-stretched-link"
            aria-label={accessibleName}
            aria-current={isRunning ? "true" : undefined}
            onFocus={handleCardFocus}
          >
            {displayName}
          </button>
        </h3>

        {isCompact ? (
          <p className="lib-card-meta">
            <span>{game.platform}</span>
            {showCardBadges && badgePlaytime && game.playTime ? (
              <>
                <span className="lib-card-meta-sep" aria-hidden="true">·</span>
                <span>{game.playTime}</span>
              </>
            ) : null}
          </p>
        ) : (
          <div className="lib-card-chips">
            {showCardBadges && badgePlatform && game.platform && (
              <span className="lib-card-chip lib-card-chip--platform">{game.platform}</span>
            )}
            {showCardBadges && badgeRating && !isSimpleUi && rating != null && rating > 0 && (
              <span
                className="lib-card-chip lib-card-chip--rating"
                title={`${t(game.igdbRating != null ? "gameInfo.igdbRating" : "gameInfo.criticRating")}: ${formatNumber(Math.round(rating), language)}%`}
              >
                {formatNumber(Math.round(rating), language)}%
              </span>
            )}
            {showCardBadges && badgeInstall && !isSimpleUi && (
              <span className={`lib-card-chip lib-card-chip--status is-${statusMeta.variant}`}>
                <span className="lib-card-chip-dot" aria-hidden="true" />
                {t(statusMeta.labelKey)}
              </span>
            )}
            {isVr && (
              <span className="lib-card-chip lib-card-chip--vr">{t("library.vrBadge")}</span>
            )}
            {game.emulatorId && game.romPath && (
              <span className="lib-card-chip lib-card-chip--rom">{t("library.romBadge")}</span>
            )}
            {isRecomp && (
              <span className="lib-card-chip lib-card-chip--recomp">{t("library.recompBadge")}</span>
            )}
            {game.hidden && (
              <span className="lib-card-chip lib-card-chip--hidden">{t("library.hiddenScope")}</span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

// The shared (non-per-game) callbacks are compared: the sole caller passes
// `onActivateWithModifiers` directly, and it closes over the current filtered
// list (Shift-range selection) — ignoring it would keep acting on a stale
// list after the filters change. The per-game `onClick`/`onContextMenu`
// wrappers are recreated on every caller render and derive solely from
// `game` plus stable handlers, so they stay excluded.
const LibraryGameCard = memo(LibraryGameCardBase, (prev, next) => {
  return (
    prev.game === next.game &&
    prev.density === next.density &&
    prev.isRunning === next.isRunning &&
    prev.onLaunch === next.onLaunch &&
    prev.onToggleSelect === next.onToggleSelect &&
    prev.onActivateWithModifiers === next.onActivateWithModifiers &&
    prev.selectable === next.selectable &&
    prev.selected === next.selected &&
    prev.className === next.className
  );
});

export default LibraryGameCard;
