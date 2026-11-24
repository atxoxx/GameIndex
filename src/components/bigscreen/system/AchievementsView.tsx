// AchievementsView — System hub sub-view ranking games by unlocked
// achievements and linking each row to the game's hub page.

import { useCallback, useMemo, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useLanguage } from "../../../context/LanguageContext";
import { useLibraryTitleIndex } from "../../../context/GameContext";
import { useAchievementOverview } from "../../../context/AchievementContext";
import type { Game, AchievementSummary } from "../../../types/game";
import { gameDisplayName } from "../../../types/game";
import { useFocusable } from "../../../hooks/useFocusable";
import { useVirtualCollection } from "../../../hooks/useVirtualCollection";
import { BigScreenEmptyState } from "../BigScreenState";
import { useKeyedCollectionFocus } from "../useKeyedCollectionFocus";
import "../../../styles/achievements.css";

const ACHIEVEMENTS_VIRTUAL_THRESHOLD = 40;

interface AchievementGame {
  game: Game;
  summary: AchievementSummary;
}

export default function AchievementsView() {
  const { t } = useLanguage();
  const location = useLocation();
  const { byId } = useLibraryTitleIndex();
  const { summaries } = useAchievementOverview();
  const navigate = useNavigate();

  const gamesWithAchievements = useMemo(() => {
    const rows: AchievementGame[] = [];
    for (const game of byId.values()) {
      const summary = summaries[game.id];
      if (summary && summary.total > 0) rows.push({ game, summary });
    }
    return rows.sort((a, b) => b.summary.unlocked - a.summary.unlocked);
  }, [byId, summaries]);

  const virtual = useVirtualCollection({
    items: gamesWithAchievements,
    getItemKey: ({ game }) => game.id,
    estimateHeight: 92,
    threshold: ACHIEVEMENTS_VIRTUAL_THRESHOLD,
    overscan: 1,
  });

  const itemsKey = useMemo(
    () => gamesWithAchievements.map(({ game }) => game.id).join("|"),
    [gamesWithAchievements],
  );
  const resolveFocusKey = useCallback(
    (focusKey: string) => {
      const prefix = "achievement:";
      if (!focusKey.startsWith(prefix)) return null;
      const id = focusKey.slice(prefix.length);
      return id || null;
    },
    [gamesWithAchievements],
  );

  useKeyedCollectionFocus({
    pathname: location.pathname,
    resolveFocusKey,
    scrollToKey: virtual.scrollToKey,
    itemsKey,
  });

  const lastId = gamesWithAchievements[gamesWithAchievements.length - 1]?.game.id;

  return (
    <div className="bigscreen-system-section-view">
      <h3>{t("bigscreen.system.achievementsTracker")}</h3>
      {gamesWithAchievements.length === 0 ? (
        <BigScreenEmptyState message={t("bigscreen.system.noAchievements")} />
      ) : (
        <div
          ref={virtual.containerRef}
          className="system-achievements-list"
          style={{ gap: 0 }}
          data-virtual-collection="achievements"
        >
          {virtual.active ? <div style={{ height: virtual.topSpacer }} /> : null}
          {virtual.visibleItems.map(({ game, summary }) => (
            <AchievementGameRow
              key={game.id}
              game={game}
              summary={summary}
              rowRef={virtual.registerItem(game.id)}
              focusKey={`achievement:${game.id}`}
              virtualKey={game.id}
              style={
                game.id === lastId
                  ? undefined
                  : { marginBottom: "var(--bs-space-2)" }
              }
              onOpen={() => navigate(`/library/${game.id}`)}
            />
          ))}
          {virtual.active ? <div style={{ height: virtual.bottomSpacer }} /> : null}
        </div>
      )}
    </div>
  );
}

function AchievementGameRow({
  game,
  summary,
  rowRef,
  focusKey,
  virtualKey,
  style,
  onOpen,
}: {
  game: Game;
  summary: AchievementSummary | null;
  rowRef: (element: HTMLElement | null) => void;
  focusKey: string;
  virtualKey: string;
  style?: CSSProperties;
  onOpen: () => void;
}) {
  const { t } = useLanguage();
  const { ref: focusRef, ...cardProps } = useFocusable(onOpen);
  const setRowRef = useCallback(
    (element: HTMLElement | null) => {
      focusRef(element);
      rowRef(element);
    },
    [focusRef, rowRef],
  );
  const pct = summary ? Math.round((summary.unlocked / summary.total) * 100) : 0;

  return (
    <div
      ref={setRowRef}
      className="system-achievement-game-row"
      {...cardProps}
      role="link"
      data-focus-key={focusKey}
      data-virtual-key={virtualKey}
      style={style}
    >
      <div className="ach-game-header">
        <span className="ach-game-name">{gameDisplayName(game)}</span>
        <span className="ach-game-counts">
          {t("bigscreen.system.achCounts", { unlocked: summary?.unlocked ?? 0, total: summary?.total ?? 0, pct })}
        </span>
      </div>
      <div className="dl-progress-bar">
        <div className="dl-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
