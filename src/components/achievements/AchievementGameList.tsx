import { useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useVirtualCollection } from "../../hooks/useVirtualCollection";
import type {
  AchievementRarity,
  AchievementSource,
  Game,
} from "../../types/game";
import GameAchievementCard from "./GameAchievementCard";
import GameAchievementRow from "./GameAchievementRow";
import { VirtualGridRows, useVirtualGridColumns } from "../ui/VirtualGridRows";

export interface AchievementGameItem {
  game: Game;
  total: number;
  unlocked: number;
  pct: number;
  pointsEarned: number;
  pointsTotal: number;
  lastSynced: number;
  source: AchievementSource;
  rarity: Record<AchievementRarity, number>;
}

interface AchievementGameListProps {
  items: AchievementGameItem[];
  viewMode: "grid" | "list";
  resetKey: string;
  onResync?: (game: Game) => void;
}

const GAME_WINDOW_THRESHOLD = 60;
const getGameKey = (item: AchievementGameItem) => item.game.id;

export default function AchievementGameList({
  items,
  viewMode,
  resetKey,
  onResync,
}: AchievementGameListProps) {
  const navigate = useNavigate();
  const gridRef = useRef<HTMLDivElement | null>(null);
  const columns = useVirtualGridColumns(gridRef, 3, viewMode === "grid");

  // Both collections keep a stable hook order when the persisted view changes.
  const gridItems = viewMode === "grid" ? items : [];
  const listItems = viewMode === "list" ? items : [];
  const list = useVirtualCollection({
    items: listItems,
    getItemKey: getGameKey,
    estimateHeight: 96,
    threshold: GAME_WINDOW_THRESHOLD,
    overscan: 3,
    resetKey: `${resetKey}:list`,
    containerKey: "achievement-games-list",
  });

  if (viewMode === "grid") {
    return (
      <VirtualGridRows
        items={gridItems}
        columns={columns}
        getItemKey={getGameKey}
        itemThreshold={GAME_WINDOW_THRESHOLD}
        className="ach-virtual-grid"
        rowClassName="ach-games-cards-grid ach-virtual-grid-row"
        minWidthVar="--ach-game-grid-min"
        fallbackMinWidth={260}
        estimateHeight={280}
        resetKey={`${resetKey}:grid`}
        containerKey="achievement-games-grid"
        containerRef={gridRef}
        renderItem={(item) => (
          <GameAchievementCard
            {...item}
            onClick={() => navigate(`/library/${item.game.id}`)}
            onResync={onResync}
          />
        )}
      />
    );
  }

  return (
    <div
      ref={list.containerRef}
      className="achievements-games-list"
      data-virtualized={list.active ? "true" : "false"}
    >
      {list.topSpacer > 0 && <div aria-hidden="true" style={{ height: list.topSpacer }} />}
      {list.visibleItems.map((item) => (
        <div
          key={item.game.id}
          ref={list.registerItem(item.game.id)}
          className="ach-virtual-list-item"
        >
          <GameAchievementRow
            {...item}
            virtualKey={item.game.id}
            onClick={() => navigate(`/library/${item.game.id}`)}
            onResync={onResync}
          />
        </div>
      ))}
      {list.bottomSpacer > 0 && <div aria-hidden="true" style={{ height: list.bottomSpacer }} />}
    </div>
  );
}
