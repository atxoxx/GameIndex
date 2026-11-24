import { useLanguage } from "../../context/LanguageContext";
import type { Achievement } from "../../types/game";
import type { TimelineGroup } from "./achievementUtils";
import AchievementItemCard from "./AchievementItemCard";

interface AchievementTimelineGroupProps {
  group: TimelineGroup;
  globalRevealSecret?: boolean;
  showMarker?: boolean;
  markerCount?: number;
  revealedApiNames?: ReadonlySet<string>;
  onReveal?: (apiName: string) => void;
}

export default function AchievementTimelineGroup({
  group,
  globalRevealSecret = false,
  showMarker = true,
  markerCount = group.items.length,
  revealedApiNames,
  onReveal,
}: AchievementTimelineGroupProps) {
  const { t } = useLanguage();

  return (
    <div className="ach-journey-group">
      {showMarker && (
        <div className="ach-journey-date-marker">
          <div className="ach-journey-dot" />
          <span className="ach-journey-date-label">{group.dateLabel}</span>
          <span className="ach-journey-count-badge">
            {t("achievements.unlockedCount", { count: markerCount })}
          </span>
        </div>
      )}

      <div className="ach-journey-grid">
        {group.items.map((item: Achievement) => (
          <AchievementItemCard
            key={item.apiName}
            achievement={item}
            globalRevealSecret={globalRevealSecret}
            revealed={revealedApiNames?.has(item.apiName)}
            onReveal={onReveal ? () => onReveal(item.apiName) : undefined}
          />
        ))}
      </div>
    </div>
  );
}
