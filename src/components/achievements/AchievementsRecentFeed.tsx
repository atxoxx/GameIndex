import { useNavigate } from "react-router-dom";
import { type KeyboardEvent } from "react";
import { useLanguage } from "../../context/LanguageContext";
import {
  type Achievement,
  type AchievementRarity,
  type Game,
  gameDisplayName,
  getAchievementRarity,
  RARITY_COLORS,
} from "../../types/game";
import { formatRelativeTime, formatUnlockDate } from "./achievementUtils";

export interface RecentAchievementFeedItem {
  achievement: Achievement;
  /** The library game this unlock belongs to. Absent for orphan cache rows. */
  game?: Game;
  gameId: string;
  gameCover?: string | null;
}

interface AchievementsRecentFeedProps {
  recentAchievements: RecentAchievementFeedItem[];
}

export default function AchievementsRecentFeed({
  recentAchievements,
}: AchievementsRecentFeedProps) {
  const { t, language } = useLanguage();
  const navigate = useNavigate();

  const activateOnKey = (gameId: string) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      navigate(`/library/${gameId}`);
    }
  };

  if (recentAchievements.length === 0) return null;

  return (
    <div className="ach-card-section ach-recent-feed-section">
      <div className="ach-card-section-head">
        <div className="ach-card-section-title-wrap">
          <h3 className="achievements-section-title">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
              <polyline points="23 4 23 10 17 10" />
              <polyline points="1 20 1 14 7 14" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
            </svg>
            {t("achievementsPage.recentUnlocks")}
          </h3>
          <span className="ach-section-subtitle">
            {t("achievementsPage.recentUnlocksSubtitle")}
          </span>
        </div>
      </div>

      <div className="ach-recent-feed-grid">
        {recentAchievements.map((item, i) => {
          const rarity: AchievementRarity = getAchievementRarity(item.achievement.percent);
          const rarityColor = RARITY_COLORS[rarity];
          const gameLabel = item.game ? gameDisplayName(item.game) : t("splash.unknown");

          return (
            <div
              key={`${item.gameId}-${item.achievement.apiName}-${i}`}
              className="ach-recent-feed-card"
              data-rarity={rarity}
              data-game-detail-route={`/library/${item.gameId}`}
              data-game-detail-title={item.game ? gameDisplayName(item.game) : undefined}
              role="button"
              tabIndex={0}
              aria-label={item.achievement.displayName}
              style={{
                borderColor: `color-mix(in srgb, ${rarityColor} 35%, var(--color-border))`,
              }}
              onClick={() => navigate(`/library/${item.gameId}`)}
              onKeyDown={activateOnKey(item.gameId)}
            >
              <div className="ach-recent-feed-icon-wrap">
                <img
                  className="ach-recent-feed-icon"
                  src={item.achievement.icon}
                  alt={item.achievement.displayName}
                  loading="lazy"
                  decoding="async"
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = "none";
                  }}
                />
                {item.gameCover && (
                  <img
                    className="ach-recent-feed-game-thumb"
                    src={item.gameCover}
                    alt={gameLabel}
                    loading="lazy"
                    decoding="async"
                  />
                )}
              </div>

              <div className="ach-recent-feed-body">
                <div className="ach-recent-feed-top">
                  <span className="ach-recent-feed-name" title={item.achievement.displayName}>
                    {item.achievement.displayName}
                  </span>
                  <span
                    className="ach-recent-feed-rarity-pill"
                    style={{ color: rarityColor, borderColor: rarityColor }}
                  >
                    {item.achievement.percent.toFixed(1)}%
                  </span>
                </div>

                <span className="ach-recent-feed-game" title={gameLabel}>
                  {gameLabel}
                </span>

                {item.achievement.description && (
                  <p className="ach-recent-feed-desc" title={item.achievement.description}>
                    {item.achievement.description}
                  </p>
                )}

                <div className="ach-recent-feed-footer">
                  <span className="ach-recent-feed-date" title={formatUnlockDate(item.achievement.unlockTime, language)}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="11" height="11">
                      <circle cx="12" cy="12" r="10" />
                      <polyline points="12 6 12 12 16 14" />
                    </svg>
                    {formatRelativeTime(item.achievement.unlockTime)}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
