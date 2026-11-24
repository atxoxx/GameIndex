import { memo, useRef, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { useFocusable } from "../../hooks/useFocusable";
import { ArtworkImage } from "../ui/ArtworkImage";
import { safeArtworkUrl } from "../../utils/artworkUrl";
import {
  type Achievement,
  type AchievementRarity,
  getAchievementRarity,
  RARITY_COLORS,
} from "../../types/game";
import {
  getAchievementPoints,
  formatUnlockDateTime,
  formatRelativeTime,
} from "./achievementUtils";

interface AchievementItemRowProps {
  achievement: Achievement;
  globalRevealSecret?: boolean;
  revealed?: boolean;
  onReveal?: () => void;
  virtualKey?: string;
}

const TIER_ICONS: Record<AchievementRarity, string> = {
  ultra_rare: "💎",
  rare: "🌟",
  uncommon: "✨",
  common: "🔹",
};

function AchievementItemRow({
  achievement: a,
  globalRevealSecret = false,
  revealed = false,
  onReveal,
  virtualKey,
}: AchievementItemRowProps) {
  const { t, language } = useLanguage();
  const [localReveal, setLocalReveal] = useState(false);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const reveal = () => {
    setLocalReveal(true);
    onReveal?.();
    window.requestAnimationFrame(() => {
      rowRef.current?.focus({ preventScroll: true });
    });
  };
  const revealFocus = useFocusable(reveal);

  const rarity: AchievementRarity = getAchievementRarity(a.percent);
  const rarityColor = RARITY_COLORS[rarity];
  const points = getAchievementPoints(a.percent);

  const isHidden = !a.achieved && a.description.toLowerCase().includes("hidden");
  const isRevealed = globalRevealSecret || revealed || localReveal || a.achieved;

  return (
    <div
      ref={rowRef}
      className={`ach-compact-row ${a.achieved ? "unlocked" : "locked"} rarity-${rarity}`}
      data-achievement-key={a.apiName}
      data-virtual-key={virtualKey}
      tabIndex={virtualKey ? -1 : undefined}
    >
      <div className="ach-compact-status-col">
        <div className="ach-compact-icon">
          <ArtworkImage
            src={safeArtworkUrl((a.achieved ? a.icon : a.iconGray) || a.icon)}
            alt={a.displayName}
            onError={(e) => {
              (e.target as HTMLImageElement).style.display = "none";
            }}
          />
        </div>
      </div>

      <div className="ach-compact-info-col">
        <div className="ach-compact-title-row">
          <span className="ach-compact-name">{a.displayName}</span>
          <span className="ach-compact-points" style={{ color: rarityColor }}>
            +{points} {t("achievementsPage.pointsShort")}
          </span>
        </div>

        {isHidden && !isRevealed ? (
          <div className="ach-compact-secret-row">
            <span className="ach-compact-secret-label">
              🔒 {t("achievements.secretAchievement")}
            </span>
            <button
              type="button"
              className="ach-compact-reveal-btn"
              {...revealFocus}
            >
              {t("achievements.reveal")}
            </button>
          </div>
        ) : (
          <span className="ach-compact-desc">{a.description}</span>
        )}
      </div>

      <div className="ach-compact-rarity-col">
        <span className="ach-compact-rarity-pill" style={{ color: rarityColor }}>
          {TIER_ICONS[rarity]} {a.percent.toFixed(1)}%
        </span>
      </div>

      <div className="ach-compact-date-col">
        {a.achieved && a.unlockTime > 0 ? (
          <span
            className="ach-compact-date-text"
            title={formatUnlockDateTime(a.unlockTime, language)}
          >
            {formatRelativeTime(a.unlockTime)}
          </span>
        ) : (
          <span className="ach-compact-locked-label">
            {t("achievements.locked")}
          </span>
        )}
      </div>
    </div>
  );
}

/** Same skip rule as the card: identical payload + unchanged reveal outcome. */
export default memo(
  AchievementItemRow,
  (prev, next) =>
    prev.achievement === next.achievement &&
    (prev.revealed ?? false) === (next.revealed ?? false) &&
    ((prev.globalRevealSecret ?? false) || prev.achievement.achieved) ===
      ((next.globalRevealSecret ?? false) || next.achievement.achieved),
);
