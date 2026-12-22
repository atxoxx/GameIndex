import { memo, useCallback, useMemo, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import type { GameSession } from "../../types/game";
import { formatPlayTime } from "../../types/game";
import { sessionDayKey } from "../../utils/activity/sessionTime";
import * as Icons from "./Icons";
import "../../styles/activity-heatmap.css";

interface HeatmapCellData {
  date: string;
  minutes: number;
  games: string[];
  sessionsCount: number;
  ariaLabel: string;
  dateLabel: string;
}

const EMPTY_GAMES: string[] = [];

function intensityForMinutes(minutes: number): string {
  if (minutes <= 0) return "act-heatmap__cell--empty";
  if (minutes < 15) return "act-heatmap__cell--low";
  if (minutes < 45) return "act-heatmap__cell--medium";
  if (minutes < 120) return "act-heatmap__cell--high";
  return "act-heatmap__cell--peak";
}

export interface WeeklyHeatmapProps {
  sessions: GameSession[];
  timeframeDays?: number;
  /** Last day of the matrix; defaults to today. Historical/custom ranges
   *  pass their own end so the grid does not always finish on today. */
  endDate?: string;
  onSelectDate?: (date: string) => void;
  /** Alias for `onSelectDate` for calendar drill-down callers. */
  onSelectDay?: (date: string) => void;
  selectedDate?: string | null;
}

export function WeeklyHeatmap({
  sessions,
  timeframeDays = 365,
  endDate,
  onSelectDate,
  onSelectDay,
  selectedDate,
}: WeeklyHeatmapProps) {
  const { t, language } = useLanguage();
  const [hoveredCell, setHoveredCell] = useState<{
    date: string;
    dateLabel: string;
    minutes: number;
    games: string[];
    sessionsCount: number;
    clientX: number;
    clientY: number;
  } | null>(null);

  const { cells, activeDaysCount, totalMinutes, currentStreak, bestStreak } = useMemo(() => {
    const dayMap = new Map<string, number>();
    const dayGames = new Map<string, Set<string>>();
    const daySessCount = new Map<string, number>();
    let totalMins = 0;

    for (const s of sessions) {
      const key = sessionDayKey(s);
      dayMap.set(key, (dayMap.get(key) || 0) + s.durationMin);
      daySessCount.set(key, (daySessCount.get(key) || 0) + 1);
      totalMins += s.durationMin;

      if (!dayGames.has(key)) dayGames.set(key, new Set());
      if (s.gameName) dayGames.get(key)!.add(s.gameName);
    }

    const list: HeatmapCellData[] = [];
    const end = endDate ? new Date(`${endDate}T00:00:00`) : new Date();
    // One formatter per render pass beats 365 `toLocaleDateString` calls.
    const ariaDateFormat = new Intl.DateTimeFormat(language, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    const popoverDateFormat = new Intl.DateTimeFormat(language, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const start = new Date(
      end.getFullYear(),
      end.getMonth(),
      end.getDate() - timeframeDays + 1,
      12,
    );

    let activeDays = 0;
    for (let i = 0; i < timeframeDays; i++) {
      const date = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
      const minutes = dayMap.get(date) || 0;
      const gameSet = dayGames.get(date);
      const games = gameSet ? Array.from(gameSet) : EMPTY_GAMES;
      const sessCount = daySessCount.get(date) || 0;
      if (minutes > 0) activeDays++;
      // Precomputed once per data change: formatting 365 dates on every
      // hover re-render (the old render path) is the expensive part.
      list.push({
        date,
        minutes,
        games,
        sessionsCount: sessCount,
        ariaLabel: t("activityDash.heatmapCellTitle", {
          date: ariaDateFormat.format(start),
          hours: Math.round((minutes / 60) * 10) / 10,
        }),
        dateLabel: popoverDateFormat.format(start),
      });
      start.setDate(start.getDate() + 1);
    }

    // Calculate streaks across chronological days
    let curStreak = 0;
    let bStreak = 0;
    let tempStreak = 0;

    for (let i = 0; i < list.length; i++) {
      if (list[i].minutes > 0) {
        tempStreak++;
        if (tempStreak > bStreak) bStreak = tempStreak;
      } else {
        tempStreak = 0;
      }
    }

    // Current streak ending today or yesterday
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].minutes > 0) {
        curStreak++;
      } else if (i === list.length - 1) {
        // Today hasn't had sessions yet, check yesterday
        continue;
      } else {
        break;
      }
    }

    return {
      cells: list,
      activeDaysCount: activeDays,
      totalMinutes: totalMins,
      currentStreak: curStreak,
      bestStreak: bStreak,
    };
  }, [sessions, timeframeDays, endDate, t, language]);

  const padded = useMemo<(HeatmapCellData | null)[]>(() => {
    if (cells.length === 0) return [];
    const leading = new Date(cells[0].date + "T00:00:00").getDay();
    const pad: (HeatmapCellData | null)[] = Array.from(
      { length: leading },
      () => null,
    );
    return pad.concat(cells);
  }, [cells]);

  const monthLabels = useMemo(() => {
    const list: { col: number; label: string }[] = [];
    if (cells.length === 0) return list;
    const leading = new Date(cells[0].date + "T00:00:00").getDay();
    const monthFormat = new Intl.DateTimeFormat(language, { month: "short" });
    let prevMonth = "";
    cells.forEach((c, i) => {
      const month = c.date.slice(0, 7);
      if (month !== prevMonth) {
        list.push({
          col: Math.floor((leading + i) / 7),
          label: monthFormat.format(new Date(c.date + "T00:00:00")),
        });
        prevMonth = month;
      }
    });
    return list;
  }, [cells, language]);

  const dayLabels = useMemo(
    () => [
      t("activityDash.sun"),
      t("activityDash.mon"),
      t("activityDash.tue"),
      t("activityDash.wed"),
      t("activityDash.thu"),
      t("activityDash.fri"),
      t("activityDash.sat"),
    ],
    [t],
  );

  // Stable cell callbacks: cells are memoised, so hover state changes in this
  // component must not hand every cell a new handler identity.
  const selectable = Boolean(onSelectDate || onSelectDay);
  const handleSelect = useCallback(
    (date: string) => {
      onSelectDate?.(date);
      onSelectDay?.(date);
    },
    [onSelectDate, onSelectDay],
  );
  const handleHover = useCallback(
    (cell: HeatmapCellData, clientX: number, clientY: number) => {
      setHoveredCell({
        date: cell.date,
        dateLabel: cell.dateLabel,
        minutes: cell.minutes,
        games: cell.games,
        sessionsCount: cell.sessionsCount,
        clientX,
        clientY,
      });
    },
    [],
  );
  const handleLeave = useCallback(() => setHoveredCell(null), []);

  return (
    <div className="act-heatmap">
      <div className="act-heatmap__header">
        <div className="act-heatmap__summary">
          <span className="act-heatmap__stat-badge">
            <strong>{activeDaysCount}</strong> {t("activity.activeDays")}
          </span>
          <span className="act-heatmap__stat-badge">
            <strong>{formatPlayTime(totalMinutes)}</strong> {t("activity.totalPlaytime")}
          </span>
          {currentStreak > 0 && (
            <span className="act-heatmap__stat-badge act-heatmap__stat-badge--streak">
              <Icons.Zap size={12} style={{ color: "var(--color-warning)" }} />
              <strong>{currentStreak}d</strong> {t("activity.currentStreak").toLowerCase()}
            </span>
          )}
          {bestStreak > 0 && (
            <span className="act-heatmap__stat-badge">
              <Icons.Trophy size={12} style={{ color: "var(--color-accent)" }} />
              <strong>{bestStreak}d</strong> {t("gameActivity.bestStreakSub", { days: bestStreak })}
            </span>
          )}
        </div>
      </div>

      <div className="act-heatmap__scroll">
        <div className="act-heatmap__body">
          <div className="act-heatmap__labels">
            {dayLabels.map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <div className="act-heatmap__cols">
            <div className="act-heatmap__months" aria-hidden="true">
              {monthLabels.map((m) => (
                <span key={m.label + m.col} style={{ left: `calc(${m.col} * (13px + var(--space-3xs)))` }}>
                  {m.label}
                </span>
              ))}
            </div>
            <div className="act-heatmap__grid">
              {padded.map((cell, i) => {
                if (cell === null) {
                  return <div key={`pad-${i}`} className="act-heatmap__cell act-heatmap__cell--pad" />;
                }

                const isSelected = selectedDate === cell.date;

                return (
                  <HeatmapCell
                    key={cell.date}
                    cell={cell}
                    className={`act-heatmap__cell ${intensityForMinutes(cell.minutes)}${isSelected ? " act-heatmap__cell--selected" : ""}`}
                    tabIndex={selectable ? 0 : -1}
                    pressed={isSelected}
                    onSelect={handleSelect}
                    onHover={handleHover}
                    onLeave={handleLeave}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Floating rich tooltip on hover. Fixed positioning escapes the
          scroll container, so the anchor is clamped to the viewport and
          flipped below the row when the cell sits near the top edge. */}
      {hoveredCell && (
        <div
          className="act-heatmap__popover"
          style={{
            position: "fixed",
            left: `clamp(140px, ${hoveredCell.clientX}px, calc(100vw - 140px))`,
            top:
              hoveredCell.clientY < 160
                ? hoveredCell.clientY + 24
                : hoveredCell.clientY - 10,
            transform:
              hoveredCell.clientY < 160
                ? "translate(-50%, 0)"
                : "translate(-50%, -100%)",
            pointerEvents: "none",
            zIndex: "var(--z-popover)",
          }}
        >
          <div className="act-heatmap__popover-date">
            {hoveredCell.dateLabel}
          </div>
          <div className="act-heatmap__popover-time">
            <strong>
              {hoveredCell.minutes > 0 ? formatPlayTime(hoveredCell.minutes) : t("activity.noPlaytimeData")}
            </strong>
            {hoveredCell.sessionsCount > 0 && (
              <span className="act-heatmap__popover-count">
                ({hoveredCell.sessionsCount} {hoveredCell.sessionsCount === 1 ? t("activity.sessionOne") : t("activity.sessionsMany")})
              </span>
            )}
          </div>
          {hoveredCell.games.length > 0 && (
            <div className="act-heatmap__popover-games">
              {hoveredCell.games.map((g) => (
                <span key={g} className="act-heatmap__popover-game-tag">
                  {g}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="act-heatmap__footer">
        <span>{t("activityDash.less")}</span>
        <span className="act-heatmap__cell act-heatmap__cell--empty" />
        <span className="act-heatmap__cell act-heatmap__cell--low" />
        <span className="act-heatmap__cell act-heatmap__cell--medium" />
        <span className="act-heatmap__cell act-heatmap__cell--high" />
        <span className="act-heatmap__cell act-heatmap__cell--peak" />
        <span>{t("activityDash.more")}</span>
      </div>
    </div>
  );
}

/**
 * One day cell. Memoised on its (stable) cell data plus primitive props:
 * hovering re-renders the heatmap for the tooltip, and without this every
 * one of the ~365 cells re-rendered and re-created its handlers per hover.
 */
const HeatmapCell = memo(function HeatmapCell({
  cell,
  className,
  tabIndex,
  pressed,
  onSelect,
  onHover,
  onLeave,
}: {
  cell: HeatmapCellData;
  className: string;
  tabIndex: number;
  pressed: boolean;
  onSelect: (date: string) => void;
  onHover: (cell: HeatmapCellData, clientX: number, clientY: number) => void;
  onLeave: () => void;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={cell.ariaLabel}
      aria-pressed={pressed}
      title={cell.ariaLabel}
      onClick={() => onSelect(cell.date)}
      tabIndex={tabIndex}
      onMouseEnter={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onHover(cell, rect.left + rect.width / 2, rect.top);
      }}
      onMouseLeave={onLeave}
      onFocus={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onHover(cell, rect.left + rect.width / 2, rect.top);
      }}
      onBlur={onLeave}
    />
  );
});
