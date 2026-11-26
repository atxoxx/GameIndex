import { useMemo, useRef } from "react";
import { useVirtualCollection } from "../../hooks/useVirtualCollection";
import type { Achievement } from "../../types/game";
import AchievementItemCard from "./AchievementItemCard";
import AchievementItemRow from "./AchievementItemRow";
import AchievementTimelineGroup from "./AchievementTimelineGroup";
import type { TimelineGroup } from "./achievementUtils";
import { VirtualGridRows, useVirtualGridColumns } from "../ui/VirtualGridRows";

interface AchievementListProps {
  achievements: Achievement[];
  timelineGroups: TimelineGroup[];
  view: "grid" | "list" | "timeline";
  resetKey: string;
  globalRevealSecret: boolean;
  revealedApiNames: ReadonlySet<string>;
  onReveal: (apiName: string) => void;
}

interface TimelineRow {
  key: string;
  group: TimelineGroup;
  items: Achievement[];
  showMarker: boolean;
  lastInGroup: boolean;
}

const ACHIEVEMENT_WINDOW_THRESHOLD = 60;
const getAchievementKey = (achievement: Achievement) => achievement.apiName;
const getTimelineRowKey = (row: TimelineRow) => row.key;

function makeTimelineRows(
  groups: TimelineGroup[],
  columns: number,
): TimelineRow[] {
  const rows: TimelineRow[] = [];
  const size = Math.max(1, columns);
  for (const group of groups) {
    for (let start = 0; start < group.items.length; start += size) {
      const items = group.items.slice(start, start + size);
      rows.push({
        key: `${group.dateKey}:${items[0].apiName}`,
        group,
        items,
        showMarker: start === 0,
        lastInGroup: start + size >= group.items.length,
      });
    }
  }
  return rows;
}

export default function AchievementList({
  achievements,
  timelineGroups,
  view,
  resetKey,
  globalRevealSecret,
  revealedApiNames,
  onReveal,
}: AchievementListProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const columns = useVirtualGridColumns(gridRef, 3, view === "grid");
  const timelineColumns = useVirtualGridColumns(timelineRef, 3, view === "timeline");
  const gridItems = view === "grid" ? achievements : [];
  const listItems = view === "list" ? achievements : [];
  const groups = view === "timeline" ? timelineGroups : [];

  const list = useVirtualCollection({
    items: listItems,
    getItemKey: getAchievementKey,
    estimateHeight: 58,
    threshold: ACHIEVEMENT_WINDOW_THRESHOLD,
    overscan: 4,
    resetKey: `${resetKey}:list`,
    containerKey: "achievement-list",
  });
  const timelineRows = useMemo(
    () => makeTimelineRows(groups, timelineColumns),
    [groups, timelineColumns],
  );
  const timeline = useVirtualCollection({
    items: timelineRows,
    getItemKey: getTimelineRowKey,
    estimateHeight: 190,
    threshold: Math.max(1, Math.floor(ACHIEVEMENT_WINDOW_THRESHOLD / Math.max(1, timelineColumns))),
    overscan: 2,
    resetKey: `${resetKey}:timeline`,
    containerKey: "achievement-timeline",
  });

  if (view === "grid") {
    return (
      <VirtualGridRows
        items={gridItems}
        columns={columns}
        getItemKey={getAchievementKey}
        itemThreshold={ACHIEVEMENT_WINDOW_THRESHOLD}
        className="ach-virtual-grid"
        rowClassName="achievements-grid ach-virtual-grid-row"
        minWidthVar="--achievement-grid-min"
        fallbackMinWidth={310}
        estimateHeight={132}
        resetKey={`${resetKey}:grid`}
        containerKey="achievement-grid"
        containerRef={gridRef}
        renderItem={(achievement) => (
          <AchievementItemCard
            achievement={achievement}
            globalRevealSecret={globalRevealSecret}
            revealed={revealedApiNames.has(achievement.apiName)}
            onReveal={() => onReveal(achievement.apiName)}
          />
        )}
      />
    );
  }

  if (view === "list") {
    return (
      <div
        ref={list.containerRef}
        className="ach-compact-list"
        data-virtualized={list.active ? "true" : "false"}
      >
        {list.topSpacer > 0 && <div aria-hidden="true" style={{ height: list.topSpacer }} />}
        {list.visibleItems.map((achievement) => (
          <div
            key={achievement.apiName}
            ref={list.registerItem(achievement.apiName)}
            className="ach-virtual-list-item"
          >
            <AchievementItemRow
              achievement={achievement}
              globalRevealSecret={globalRevealSecret}
              revealed={revealedApiNames.has(achievement.apiName)}
              onReveal={() => onReveal(achievement.apiName)}
              virtualKey={achievement.apiName}
            />
          </div>
        ))}
        {list.bottomSpacer > 0 && <div aria-hidden="true" style={{ height: list.bottomSpacer }} />}
      </div>
    );
  }

  return (
    <div
      ref={timeline.containerRef}
      className="ach-journey-timeline-wrap"
      data-virtualized={timeline.active ? "true" : "false"}
    >
      <div
        data-virtual-grid-probe
        aria-hidden="true"
        className="virtual-grid-probe"
        style={{ width: "var(--achievement-grid-min, 310px)" }}
      />
      {timeline.topSpacer > 0 && <div aria-hidden="true" style={{ height: timeline.topSpacer }} />}
      {timeline.visibleItems.map((row) => (
        <div
          key={row.key}
          ref={timeline.registerItem(row.key)}
          className={`ach-journey-group ach-virtual-journey-group${
            row.lastInGroup ? " is-group-end" : ""
          }`}
        >
          <AchievementTimelineGroup
            group={{ ...row.group, items: row.items }}
            globalRevealSecret={globalRevealSecret}
            showMarker={row.showMarker}
            markerCount={row.group.items.length}
            revealedApiNames={revealedApiNames}
            onReveal={onReveal}
          />
        </div>
      ))}
      {timeline.bottomSpacer > 0 && <div aria-hidden="true" style={{ height: timeline.bottomSpacer }} />}
    </div>
  );
}
