import { useMemo, useRef, useState, memo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { gameDisplayName, type Game } from "../../types/game";
import { useGameActions } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { Card } from "../ui";
import { useCollapsedState } from "../../hooks/useCollapsedState";
import { useGameCardArt } from "../../hooks/useGameCardArt";
import { formatNumber } from "../../utils/localeFormat";

interface RecentlyAddedRailProps {
  games: Game[];
  /** Precomputed by Home to avoid a second full-library sort. */
  recentGames?: Game[];
  maxItems?: number;
  onCardClick?: (game: Game) => void;
}

// v2: expanded by default. The v1 key stored the old collapsed default for
// every first visit, which made the rail look like an empty section.
const COLLAPSED_STORAGE_KEY = "gamelib:rail:recently-added:collapsed:v2";

/**
 * "Recently Added" horizontal rail: the N most recently imported games as
 * compact cover-forward cards. Gated by the parent on `games.length >= 4`.
 */
function RecentlyAddedRail({
  games,
  recentGames,
  maxItems = 12,
  onCardClick,
}: RecentlyAddedRailProps) {
  const navigate = useNavigate();
  const { setSelectedGameId } = useGameActions();
  const { t, language } = useLanguage();
  const railRef = useRef<HTMLDivElement | null>(null);

  // Enforce maxItems on a caller-supplied list too (producers already cap at
  // 12, so this is identity-preserving in practice) — the subtitle count and
  // the fallback path both reflect this same capped length.
  const recent = useMemo(() => {
    if (recentGames) {
      return recentGames.length > maxItems ? recentGames.slice(0, maxItems) : recentGames;
    }
    return [...games].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)).slice(0, maxItems);
  }, [recentGames, games, maxItems]);

  const [collapsed, toggleCollapsed] = useCollapsedState(
    COLLAPSED_STORAGE_KEY,
    recent.length > 0,
    false
  );

  const handleClick = useCallback(
    (game: Game) => {
      if (onCardClick) return onCardClick(game);
      setSelectedGameId(game.id);
      navigate(`/library/${game.id}`);
    },
    [onCardClick, setSelectedGameId, navigate],
  );

  const viewportId = "lib-rail-recently-added-viewport";

  return (
    <section className={`lib-rail${collapsed ? " lib-rail--collapsed" : ""}`} aria-label={t("lib.rail.recentlyAdded.aria")}>
      <div className="lib-rail-header">
        <div className="lib-rail-title-row">
          <div className="lib-rail-icon lib-rail-icon--recent" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </div>
          <div style={{ minWidth: 0 }}>
            <h3 className="lib-rail-title">{t("lib.rail.recentlyAdded.title")}</h3>
            <p className="lib-rail-subtitle">
              {t("lib.rail.recentlyAdded.subtitle", { count: formatNumber(recent.length, language) })}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="lib-rail-toggle-btn"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          aria-controls={viewportId}
          aria-label={collapsed ? t("lib.rail.recentlyAdded.expand") : t("lib.rail.recentlyAdded.collapse")}
          title={collapsed ? t("common.expand") : t("common.collapse")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>

      <div id={viewportId} className={`lib-rail-body${collapsed ? " lib-rail-body--collapsed" : ""}`}>
        <div className="lib-rail-viewport">
          <div className="lib-rail-track" ref={railRef}>
            {recent.map((game, i) => (
              <div key={game.id} className={`lib-rail-item animate-fade-in stagger-${Math.min(i + 1, 8)}`}>
                <RecentlyAddedCard game={game} onClick={handleClick} />
              </div>
            ))}
          </div>
          <div className="lib-rail-fade lib-rail-fade--left" aria-hidden />
          <div className="lib-rail-fade lib-rail-fade--right" aria-hidden />
        </div>
      </div>
    </section>
  );
}

// Memoised so unrelated Home renders (same games/recentGames/onCardClick
// identities) don't rebuild the rail; the per-card memo below then also
// holds. Language changes still re-render through context.
export default memo(RecentlyAddedRail);

const RecentlyAddedCard = memo(function RecentlyAddedCard({
  game,
  onClick,
}: {
  game: Game;
  onClick: (game: Game) => void;
}) {
  const { t } = useLanguage();
  const [hovered, setHovered] = useState(false);
  const { displayUrl, staticPosterUrl, animatedPosterUrl, handleError } = useGameCardArt({
    game,
    isHovered: hovered,
  });
  const displayName = gameDisplayName(game);

  return (
    <Card
      variant="surface"
      elevation="1"
      hoverLift
      className="lib-rail-card"
      data-game-detail-route={`/library/${game.id}`}
      data-game-detail-title={displayName}
      onClick={() => onClick(game)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="lib-rail-cover">
        {(staticPosterUrl || displayUrl) ? (
          <>
            <img
              src={staticPosterUrl || displayUrl!}
              alt={displayName}
              loading="lazy"
              decoding="async"
              onError={handleError}
              className="lib-rail-cover-static"
            />
            {animatedPosterUrl && hovered && (
              <img
                src={animatedPosterUrl}
                alt=""
                aria-hidden="true"
                decoding="async"
                className="lib-rail-cover-animated is-active"
                onError={handleError}
              />
            )}
          </>
        ) : (
          <div className="lib-rail-cover-placeholder">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden>
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </div>
        )}
        <span className="lib-rail-platform">{game.platform}</span>
        <span className="lib-rail-new-badge">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" width="10" height="10" aria-hidden>
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          {t("store.tab.new")}
        </span>
      </div>
      <div className="lib-rail-card-body">
        <div className="lib-rail-name" title={displayName}>{displayName}</div>
        <div className="lib-rail-meta">{game.playTime}</div>
      </div>
    </Card>
  );
});

