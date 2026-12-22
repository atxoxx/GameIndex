import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { formatPlayTime, type GameSession } from "../../types/game";
import { localDayKey } from "../../utils/activity/range";
import { sessionDayKey } from "../../utils/activity/sessionTime";
import "../../styles/activity-journal.css";

export interface ActivityCalendarProps {
  sessions: GameSession[];
  selectedDay?: string | null;
  onSelectDay?: (dayKey: string) => void;
  /** Optional `YYYY-MM` month to open on when no day is selected. */
  initialMonth?: string;
  /** Latest navigable month (`YYYY-MM`); defaults to the current month. */
  maxMonth?: string;
}

type DayLevel = "empty" | "low" | "medium" | "high" | "peak";

interface CalendarDay {
  day: string;
  dayNumber: number;
  minutes: number;
  sessions: number;
  level: DayLevel;
  ariaLabel: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function isMonthKey(value: string | null | undefined): value is string {
  if (!value) return false;
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
}

function shiftMonth(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

function resolveInitialMonth(
  sessions: GameSession[],
  selectedDay: string | null | undefined,
  initialMonth?: string,
): string {
  const selectedMonth = selectedDay?.slice(0, 7);
  if (isMonthKey(selectedMonth)) return selectedMonth;
  if (isMonthKey(initialMonth)) return initialMonth;
  let latestDay = "";
  for (const session of sessions) {
    const day = sessionDayKey(session);
    if (day > latestDay) latestDay = day;
  }
  const latestMonth = latestDay.slice(0, 7);
  if (isMonthKey(latestMonth)) return latestMonth;
  return localDayKey(new Date()).slice(0, 7);
}

function levelForMinutes(minutes: number): DayLevel {
  if (minutes <= 0) return "empty";
  if (minutes < 15) return "low";
  if (minutes < 45) return "medium";
  if (minutes < 120) return "high";
  return "peak";
}

/**
 * Month-calendar drill-down companion to the weekly heatmap. Each day shows
 * its playtime intensity and session count; selecting a day reuses the page's
 * day-detail panel.
 */
export function ActivityCalendar({
  sessions,
  selectedDay,
  onSelectDay,
  initialMonth,
  maxMonth,
}: ActivityCalendarProps) {
  const { t, language } = useLanguage();
  const todayKey = useMemo(() => localDayKey(new Date()), []);
  const latestMonth = isMonthKey(maxMonth) ? maxMonth : todayKey.slice(0, 7);
  const [month, setMonth] = useState(() => {
    const initial = resolveInitialMonth(sessions, selectedDay, initialMonth);
    return initial > latestMonth ? latestMonth : initial;
  });
  const lastSelectedRef = useRef(selectedDay);

  useEffect(() => {
    if (selectedDay === lastSelectedRef.current) return;
    lastSelectedRef.current = selectedDay;
    const selectedMonth = selectedDay?.slice(0, 7);
    if (isMonthKey(selectedMonth)) setMonth(selectedMonth);
  }, [selectedDay]);

  const dayStats = useMemo(() => {
    const map = new Map<string, { minutes: number; sessions: number }>();
    for (const session of sessions) {
      const day = sessionDayKey(session);
      const current = map.get(day);
      const minutes = Number.isFinite(session.durationMin)
        ? Math.max(0, session.durationMin)
        : 0;
      if (current) {
        current.minutes += minutes;
        current.sessions += 1;
      } else {
        map.set(day, { minutes, sessions: 1 });
      }
    }
    return map;
  }, [sessions]);

  const [year, monthNumber] = month.split("-").map(Number);
  const monthIndex = monthNumber - 1;
  const totalDays = new Date(year, monthNumber, 0).getDate();
  const leading = new Date(year, monthIndex, 1).getDay();

  const days = useMemo<CalendarDay[]>(() => {
    const list: CalendarDay[] = [];
    // One formatter for the whole month instead of constructing a Date and
    // running Intl formatting for every cell on every render.
    const dateFormat = new Intl.DateTimeFormat(language, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    for (let dayNumber = 1; dayNumber <= totalDays; dayNumber++) {
      const day = `${month}-${pad2(dayNumber)}`;
      const stat = dayStats.get(day);
      const minutes = stat?.minutes ?? 0;
      const sessions = stat?.sessions ?? 0;
      const dateLabel = dateFormat.format(new Date(year, monthIndex, dayNumber, 12));
      const ariaLabel = `${t("activityDash.heatmapCellTitle", {
        date: dateLabel,
        hours: Math.round((minutes / 60) * 10) / 10,
      })} · ${sessions} ${
        sessions === 1 ? t("activity.sessionOne") : t("activity.sessionsMany")
      }`;
      list.push({
        day,
        dayNumber,
        minutes,
        sessions,
        level: levelForMinutes(minutes),
        ariaLabel,
      });
    }
    return list;
  }, [month, year, monthIndex, totalDays, dayStats, language, t]);

  const slots = useMemo<(CalendarDay | null)[]>(() => {
    const next: (CalendarDay | null)[] = [];
    for (let i = 0; i < leading; i++) next.push(null);
    next.push(...days);
    while (next.length % 7 !== 0) next.push(null);
    return next;
  }, [days, leading]);

  const monthMinutes = useMemo(
    () => days.reduce((sum, day) => sum + day.minutes, 0),
    [days],
  );
  const monthActiveDays = useMemo(
    () => days.reduce((count, day) => count + (day.minutes > 0 ? 1 : 0), 0),
    [days],
  );

  const monthLabel = useMemo(
    () =>
      new Date(year, monthIndex, 1).toLocaleDateString(language, {
        month: "long",
        year: "numeric",
      }),
    [year, monthIndex, language],
  );

  const weekdayLabels = useMemo<ReactNode[]>(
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

  const nextDisabled = month >= latestMonth;
  const handlePrevMonth = useCallback(() => {
    setMonth((current) => shiftMonth(current, -1));
  }, []);
  const handleNextMonth = useCallback(() => {
    setMonth((current) => {
      const next = shiftMonth(current, 1);
      return next > latestMonth ? current : next;
    });
  }, [latestMonth]);
  const handleGridClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!onSelectDay) return;
      const target = event.target as HTMLElement | null;
      const button = target?.closest<HTMLButtonElement>("[data-day]");
      const day = button?.dataset.day;
      if (day) onSelectDay(day);
    },
    [onSelectDay],
  );

  return (
    <div className="act-calendar">
      <div className="act-calendar__toolbar">
        <div className="act-calendar__month-nav">
          <button
            type="button"
            className="act-calendar__nav"
            onClick={handlePrevMonth}
            aria-label={t("activityCalendar.prevMonth")}
            title={t("activityCalendar.prevMonth")}
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
          <span className="act-calendar__month" aria-live="polite">
            {monthLabel}
          </span>
          <button
            type="button"
            className="act-calendar__nav"
            onClick={handleNextMonth}
            disabled={nextDisabled}
            aria-label={t("activityCalendar.nextMonth")}
            title={t("activityCalendar.nextMonth")}
          >
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>
        <span className="act-calendar__month-summary">
          {t("activityCalendar.monthSummary", {
            time: formatPlayTime(monthMinutes),
            days: monthActiveDays,
          })}
        </span>
      </div>

      <div className="act-calendar__weekdays" aria-hidden="true">
        {weekdayLabels.map((label, index) => (
          <span key={index}>{label}</span>
        ))}
      </div>

      <div
        className="act-calendar__grid"
        role="group"
        aria-label={monthLabel}
        onClick={handleGridClick}
      >
        {slots.map((day, index) => {
          if (!day) {
            return (
              <span
                key={`pad-${index}`}
                className="act-calendar__day act-calendar__day--pad"
                aria-hidden="true"
              />
            );
          }
          const isSelected = selectedDay === day.day;
          const isToday = day.day === todayKey;
          const isFuture = day.day > todayKey;
          return (
            <button
              key={day.day}
              type="button"
              data-day={day.day}
              className={[
                "act-calendar__day",
                `act-calendar__day--${day.level}`,
                isSelected ? "is-selected" : "",
                isToday ? "is-today" : "",
                day.sessions > 0 ? "has-sessions" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              disabled={isFuture}
              aria-pressed={isSelected}
              aria-label={day.ariaLabel}
              title={day.ariaLabel}
            >
              <span className="act-calendar__day-number">{day.dayNumber}</span>
              {day.sessions > 0 && (
                <span className="act-calendar__day-count" aria-hidden="true">
                  {day.sessions}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="act-calendar__legend" aria-hidden="true">
        <span>{t("activityDash.less")}</span>
        <span className="act-calendar__legend-cell act-calendar__day--empty" />
        <span className="act-calendar__legend-cell act-calendar__day--low" />
        <span className="act-calendar__legend-cell act-calendar__day--medium" />
        <span className="act-calendar__legend-cell act-calendar__day--high" />
        <span className="act-calendar__legend-cell act-calendar__day--peak" />
        <span>{t("activityDash.more")}</span>
      </div>
    </div>
  );
}

export default ActivityCalendar;
