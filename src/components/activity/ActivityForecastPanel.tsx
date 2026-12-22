import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  CalendarDays,
  Clock3,
  Gamepad2,
  Minus,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  Trophy,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useActivityGoals } from "../../state/activityGoals";
import type { Game, GameSession } from "../../types/game";
import { formatPlayTime } from "../../types/game";
import type { ActivityRange, ActivityRangeKey } from "../../utils/activity/range";
import { localDayKey, parseLocalDayKey } from "../../utils/activity/range";
import {
  buildForecastPeriodInsights,
  buildForecastTimeInsights,
  forecastWeekdayLabel,
  resolveForecastRange,
  type ForecastDaypart,
} from "../../utils/activity/forecast";
import { Panel } from "../ui";
import "./activity-extras.css";

export interface ActivityForecastPanelProps {
  /** Period-scoped sessions (e.g. current range + source/game scope). */
  sessions: GameSession[];
  /** History used for pace, completion, time-to-beat and comparisons. */
  allSessions: GameSession[];
  games: Game[];
  /** Optional resolved range override; defaults to the last 30 days. */
  range?: { startDate?: string; endDate?: string; key?: ActivityRangeKey };
  onOpenGame?: (id: string) => void;
}

function formatDay(dayKey: string, language: string): string {
  const date = parseLocalDayKey(dayKey);
  if (!date) return dayKey;
  return date.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
}

function formatMonthKey(key: string, language: string): string {
  const [year, month] = key.split("-").map(Number);
  if (!year || !month) return key;
  return new Date(year, month - 1, 1).toLocaleDateString(language, {
    month: "long",
    year: "numeric",
  });
}

function daypartLabelKey(key: ForecastDaypart): string {
  return `activityForecast.daypart.${key}`;
}

function TrendTile({
  label,
  value,
  delta,
  suffix,
}: {
  label: string;
  value: string;
  delta: { direction: "up" | "down" | "flat"; pct: number } | null;
  suffix: string;
}) {
  const { t } = useLanguage();
  return (
    <div className="activity-forecast-trend">
      <span className="activity-forecast-trend__label">{label}</span>
      <span className="activity-forecast-trend__value">{value}</span>
      {delta ? (
        <span
          className={`activity-forecast-trend__delta activity-forecast-trend__delta--${delta.direction}`}
        >
          {delta.direction === "up" ? (
            <TrendingUp size={12} aria-hidden="true" />
          ) : delta.direction === "down" ? (
            <TrendingDown size={12} aria-hidden="true" />
          ) : (
            <Minus size={12} aria-hidden="true" />
          )}
          {delta.pct}% {suffix}
        </span>
      ) : (
        <span className="activity-forecast-trend__delta activity-forecast-trend__delta--none">
          {t("activityForecast.trend.noBaseline")}
        </span>
      )}
    </div>
  );
}

/**
 * Forecast & insight cards computed from local history only. Every projection
 * carries its own caveat and is omitted when the data is too thin to support
 * it (fewer than 2 recent sessions / 30 minutes in the last 30 days).
 */
export function ActivityForecastPanel({
  sessions,
  allSessions,
  games,
  range,
  onOpenGame,
}: ActivityForecastPanelProps) {
  const { t, language } = useLanguage();
  const { goals } = useActivityGoals();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (typeof document === "undefined") return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(new Date());
    }, 5 * 60_000);
    const onVisibility = () => {
      if (!document.hidden) setNow(new Date());
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // `resolveForecastRange` only uses date-level fields of `now`; keying on the
  // local day keeps the range (and every period-scoped insight) stable across
  // the 5-minute ticker.
  const todayKey = localDayKey(now);
  const hasRange = range !== undefined;
  const rangeStartDate = range?.startDate;
  const rangeEndDate = range?.endDate;
  const rangeKey = range?.key;
  const resolvedRange = useMemo<ActivityRange>(() => {
    const dayAnchor = parseLocalDayKey(todayKey) ?? new Date();
    return resolveForecastRange(
      hasRange
        ? { startDate: rangeStartDate, endDate: rangeEndDate, key: rangeKey }
        : undefined,
      dayAnchor,
    );
  }, [hasRange, rangeStartDate, rangeEndDate, rangeKey, todayKey]);
  const periodInsights = useMemo(
    () =>
      buildForecastPeriodInsights({
        sessions,
        allSessions,
        games,
        range: resolvedRange,
      }),
    [sessions, allSessions, games, resolvedRange],
  );
  const timeInsights = useMemo(
    () =>
      buildForecastTimeInsights({
        allSessions,
        games,
        goals,
        now,
      }),
    [allSessions, games, goals, now],
  );
  const insights = useMemo(
    () => ({ ...periodInsights, ...timeInsights }),
    [periodInsights, timeInsights],
  );

  const topForecasts = insights.timeToBeat.slice(0, 6);
  const totalFpsSessions = insights.fpsByDaypart.reduce((sum, row) => sum + row.sessions, 0);
  const hasFpsInsight = insights.fpsByDaypart.length >= 2 && totalFpsSessions >= 3;
  const bestFps = insights.fpsByDaypart[0];
  const worstFps = insights.fpsByDaypart[insights.fpsByDaypart.length - 1];
  const bestDay = insights.bestDay;
  const bestDaypart = insights.bestDaypart;
  const lengthTelemetry = insights.sessionLengthTelemetry;
  const hasAnyData =
    insights.periodSessions > 0 || topForecasts.length > 0 || insights.monthlyPace.minutes > 0;

  return (
    <Panel
      className="activity-forecast-panel"
      eyebrow={t("activityForecast.eyebrow")}
      heading={t("activityForecast.title")}
      icon={<Sparkles size={15} />}
      actions={<span className="activity-forecast-caveat">{t("activityForecast.caveat")}</span>}
    >
      {!hasAnyData ? (
        <p className="activity-forecast-empty">{t("activityForecast.empty")}</p>
      ) : (
        <div className="activity-forecast-sections">
          <section className="activity-forecast-section" aria-labelledby="activity-forecast-ttb">
            <header className="activity-forecast-section__head">
              <h3 className="activity-forecast-section__title" id="activity-forecast-ttb">
                <Target size={14} aria-hidden="true" />
                {t("activityForecast.ttf.title")}
              </h3>
              <span className="activity-forecast-section__hint">
                {t("activityForecast.ttf.caveat")}
              </span>
            </header>
            {topForecasts.length === 0 ? (
              <p className="activity-forecast-muted">{t("activityForecast.ttf.empty")}</p>
            ) : (
              <ul className="activity-forecast-ttf">
                {topForecasts.map((item) => (
                  <li key={item.gameId} className="activity-forecast-ttf__item">
                    <div className="activity-forecast-ttf__top">
                      {onOpenGame ? (
                        <button
                          type="button"
                          className="activity-forecast-ttf__game"
                          onClick={() => onOpenGame(item.gameId)}
                        >
                          <Gamepad2 size={13} aria-hidden="true" />
                          {item.gameName}
                        </button>
                      ) : (
                        <span className="activity-forecast-ttf__game activity-forecast-ttf__game--static">
                          <Gamepad2 size={13} aria-hidden="true" />
                          {item.gameName}
                        </span>
                      )}
                      <span className="activity-forecast-ttf__pct">{item.progressPct}%</span>
                    </div>
                    <div
                      className="activity-forecast-ttf__bar"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={item.progressPct}
                      aria-label={item.gameName}
                    >
                      <span
                        className="activity-forecast-ttf__fill"
                        style={{ width: `${Math.max(2, item.progressPct)}%` }}
                      />
                    </div>
                    <div className="activity-forecast-ttf__meta">
                      <span>
                        {t("activityForecast.ttf.progress", {
                          played: formatPlayTime(item.playedMinutes),
                          target: formatPlayTime(item.targetMinutes),
                          remaining: formatPlayTime(item.remainingMinutes),
                        })}
                      </span>
                      <span>
                        {item.sessionsNeeded !== null && item.averageSessionMinutes !== null
                          ? t("activityForecast.ttf.sessionsNeeded", {
                              count: item.sessionsNeeded,
                              avg: formatPlayTime(item.averageSessionMinutes),
                            })
                          : t("activityForecast.ttf.noAverage")}
                      </span>
                      <span
                        className={`activity-forecast-ttf__eta activity-forecast-ttf__eta--${item.status}`}
                      >
                        {item.projectedDate && item.projectedDays !== null
                          ? t("activityForecast.ttf.projected", {
                              date: formatDay(item.projectedDate, language),
                              days: item.projectedDays,
                            })
                          : item.status === "limited"
                            ? t("activityForecast.ttf.limited")
                            : t("activityForecast.ttf.noPace")}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="activity-forecast-section" aria-labelledby="activity-forecast-pace">
            <header className="activity-forecast-section__head">
              <h3 className="activity-forecast-section__title" id="activity-forecast-pace">
                <Clock3 size={14} aria-hidden="true" />
                {t("activityForecast.pace.title")}
              </h3>
              <span className="activity-forecast-section__hint">
                {t("activityForecast.pace.caveat")}
              </span>
            </header>
            <div className="activity-forecast-pace-grid">
              <article className="activity-forecast-pace-card">
                <header className="activity-forecast-pace-card__head">
                  <span className="activity-forecast-pace-card__label">
                    {t("activityForecast.pace.weekly")}
                  </span>
                  <span className="activity-forecast-pace-card__value">
                    {formatPlayTime(insights.weeklyPace.minutes)}
                  </span>
                </header>
                {insights.weeklyPace.targetMin > 0 ? (
                  <>
                    <div
                      className="activity-forecast-ttf__bar"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={insights.weeklyPace.percent}
                      aria-label={t("activityForecast.pace.weekly")}
                    >
                      <span
                        className="activity-forecast-ttf__fill"
                        style={{ width: `${Math.max(2, insights.weeklyPace.percent)}%` }}
                      />
                    </div>
                    <p className="activity-forecast-pace-card__line">
                      {insights.weeklyPace.reached
                        ? t("activityForecast.pace.weeklyReached", {
                            target: formatPlayTime(insights.weeklyPace.targetMin),
                          })
                        : t("activityForecast.pace.weeklyRemaining", {
                            target: formatPlayTime(insights.weeklyPace.targetMin),
                            remaining: formatPlayTime(insights.weeklyPace.remainingMin),
                            perDay:
                              insights.weeklyPace.neededPerDay !== null
                                ? formatPlayTime(insights.weeklyPace.neededPerDay)
                                : "—",
                          })}
                    </p>
                  </>
                ) : (
                  <p className="activity-forecast-pace-card__line">
                    {t("activityForecast.pace.noWeeklyGoal")}
                  </p>
                )}
                <p className="activity-forecast-pace-card__sub">
                  {insights.weeklyPace.projectedMinutes !== null
                    ? t("activityForecast.pace.weeklyProjected", {
                        time: formatPlayTime(insights.weeklyPace.projectedMinutes),
                        avg: formatPlayTime(
                          Math.round(insights.weeklyPace.recentDailyAverage * 10) / 10,
                        ),
                      })
                    : t("activityForecast.pace.noRecentPace")}
                </p>
              </article>

              <article className="activity-forecast-pace-card">
                <header className="activity-forecast-pace-card__head">
                  <span className="activity-forecast-pace-card__label">
                    {formatMonthKey(insights.monthlyPace.month, language)}
                  </span>
                  <span className="activity-forecast-pace-card__value">
                    {formatPlayTime(insights.monthlyPace.minutes)}
                  </span>
                </header>
                <p className="activity-forecast-pace-card__line">
                  {t("activityForecast.pace.monthlySummary", {
                    sessions: insights.monthlyPace.sessions,
                    days: insights.monthlyPace.activeDays,
                    avg: formatPlayTime(insights.monthlyPace.dailyAverage),
                  })}
                </p>
                <p className="activity-forecast-pace-card__sub">
                  {insights.monthlyPace.projectedMinutes !== null
                    ? t("activityForecast.pace.monthlyProjected", {
                        time: formatPlayTime(insights.monthlyPace.projectedMinutes),
                        days: insights.monthlyPace.daysLeftAfterToday,
                      })
                    : t("activityForecast.pace.noRecentPace")}
                </p>
                <div className="activity-forecast-pace-card__completed">
                  {insights.monthlyPace.completedTarget > 0 ? (
                    <>
                      <div
                        className="activity-forecast-ttf__bar"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={insights.monthlyPace.completedPercent}
                        aria-label={t("activityForecast.pace.monthlyCompleted")}
                      >
                        <span
                          className="activity-forecast-ttf__fill"
                          style={{ width: `${Math.max(2, insights.monthlyPace.completedPercent)}%` }}
                        />
                      </div>
                      <span className="activity-forecast-pace-card__sub">
                        {t("activityForecast.pace.completedProgress", {
                          count: insights.monthlyPace.completedGames,
                          target: insights.monthlyPace.completedTarget,
                        })}
                      </span>
                    </>
                  ) : (
                    <span className="activity-forecast-pace-card__sub">
                      {t("activityForecast.pace.completedNoTarget", {
                        count: insights.monthlyPace.completedGames,
                      })}
                    </span>
                  )}
                  {insights.monthlyPace.completedList.length > 0 && (
                    <span className="activity-forecast-pace-card__games">
                      {insights.monthlyPace.completedList
                        .slice(0, 3)
                        .map((game) => game.gameName)
                        .join(", ")}
                    </span>
                  )}
                </div>
              </article>
            </div>
          </section>

          <section className="activity-forecast-section" aria-labelledby="activity-forecast-trend">
            <header className="activity-forecast-section__head">
              <h3 className="activity-forecast-section__title" id="activity-forecast-trend">
                <TrendingUp size={14} aria-hidden="true" />
                {t("activityForecast.trend.title")}
              </h3>
              <span className="activity-forecast-section__hint">
                {t("activityForecast.trend.caveat")}
              </span>
            </header>
            {insights.comparison ? (
              <div className="activity-forecast-trends">
                <TrendTile
                  label={t("activityForecast.trend.playtime")}
                  value={formatPlayTime(insights.comparison.current.minutes)}
                  delta={insights.comparison.playtime}
                  suffix={t("activityForecast.vsPrevious")}
                />
                <TrendTile
                  label={t("activityForecast.trend.sessions")}
                  value={String(insights.comparison.current.sessions)}
                  delta={insights.comparison.sessions}
                  suffix={t("activityForecast.vsPrevious")}
                />
                <TrendTile
                  label={t("activityForecast.trend.games")}
                  value={String(insights.comparison.current.games)}
                  delta={insights.comparison.games}
                  suffix={t("activityForecast.vsPrevious")}
                />
                <TrendTile
                  label={t("activityForecast.trend.activeDays")}
                  value={String(insights.comparison.current.activeDays)}
                  delta={insights.comparison.activeDays}
                  suffix={t("activityForecast.vsPrevious")}
                />
              </div>
            ) : (
              <p className="activity-forecast-muted">{t("activityForecast.trend.unavailable")}</p>
            )}
          </section>

          <section className="activity-forecast-section" aria-labelledby="activity-forecast-habits">
            <header className="activity-forecast-section__head">
              <h3 className="activity-forecast-section__title" id="activity-forecast-habits">
                <Activity size={14} aria-hidden="true" />
                {t("activityForecast.habits.title")}
              </h3>
              <span className="activity-forecast-section__hint">
                {t("activityForecast.habits.caveat")}
              </span>
            </header>
            <div className="activity-forecast-insights">
              {insights.genre && (
                <article className="activity-forecast-insight">
                  <span className="activity-forecast-insight__label">
                    <Trophy size={13} aria-hidden="true" />
                    {t("activityForecast.habits.topGenre")}
                  </span>
                  <span className="activity-forecast-insight__value">{insights.genre.genre}</span>
                  <span className="activity-forecast-insight__hint">
                    {t("activityForecast.habits.genreHint", {
                      time: formatPlayTime(insights.genre.minutes),
                      pct: insights.genre.pct,
                    })}
                  </span>
                </article>
              )}
              {bestDay && bestDay.weekday !== undefined && (
                <article className="activity-forecast-insight">
                  <span className="activity-forecast-insight__label">
                    <CalendarDays size={13} aria-hidden="true" />
                    {t("activityForecast.habits.bestDay")}
                  </span>
                  <span className="activity-forecast-insight__value">
                    {forecastWeekdayLabel(bestDay.weekday, language)}
                  </span>
                  <span className="activity-forecast-insight__hint">
                    {t("activityForecast.habits.dayHint", {
                      time: formatPlayTime(bestDay.minutes),
                      pct: bestDay.sharePct,
                    })}
                  </span>
                </article>
              )}
              {bestDaypart && bestDaypart.daypart && (
                <article className="activity-forecast-insight">
                  <span className="activity-forecast-insight__label">
                    <Clock3 size={13} aria-hidden="true" />
                    {t("activityForecast.habits.bestTime")}
                  </span>
                  <span className="activity-forecast-insight__value">
                    {t(daypartLabelKey(bestDaypart.daypart))}
                  </span>
                  <span className="activity-forecast-insight__hint">
                    {t("activityForecast.habits.dayHint", {
                      time: formatPlayTime(bestDaypart.minutes),
                      pct: bestDaypart.sharePct,
                    })}
                  </span>
                </article>
              )}
              {hasFpsInsight && bestFps && worstFps && (
                <article className="activity-forecast-insight">
                  <span className="activity-forecast-insight__label">
                    <Activity size={13} aria-hidden="true" />
                    {t("activityForecast.telemetry.fpsByTime")}
                  </span>
                  <span className="activity-forecast-insight__value">
                    {t("activityForecast.telemetry.fpsTop", {
                      time: t(daypartLabelKey(bestFps.key)),
                      fps: bestFps.avgFps,
                    })}
                  </span>
                  <span className="activity-forecast-insight__hint">
                    {t("activityForecast.telemetry.fpsCompare", {
                      best: t(daypartLabelKey(bestFps.key)),
                      bestFps: bestFps.avgFps,
                      worst: t(daypartLabelKey(worstFps.key)),
                      worstFps: worstFps.avgFps,
                      sessions: totalFpsSessions,
                    })}
                  </span>
                </article>
              )}
              {lengthTelemetry && (
                <article className="activity-forecast-insight">
                  <span className="activity-forecast-insight__label">
                    <Clock3 size={13} aria-hidden="true" />
                    {t("activityForecast.telemetry.sessionLength")}
                  </span>
                  <span className="activity-forecast-insight__value">
                    {t("activityForecast.telemetry.fpsLongVsShort", {
                      long: lengthTelemetry.longAvgFps,
                      short: lengthTelemetry.shortAvgFps,
                    })}
                  </span>
                  <span className="activity-forecast-insight__hint">
                    {lengthTelemetry.longAvgGpuTemp !== null &&
                    lengthTelemetry.shortAvgGpuTemp !== null
                      ? t("activityForecast.telemetry.tempLongVsShort", {
                          threshold: lengthTelemetry.longThresholdMin,
                          long: lengthTelemetry.longAvgGpuTemp,
                          short: lengthTelemetry.shortAvgGpuTemp,
                        })
                      : t("activityForecast.telemetry.lengthHint", {
                          threshold: lengthTelemetry.longThresholdMin,
                          longCount: lengthTelemetry.longCount,
                          shortCount: lengthTelemetry.shortCount,
                        })}
                  </span>
                </article>
              )}
              {!insights.genre &&
                !bestDay &&
                !bestDaypart &&
                !hasFpsInsight &&
                !lengthTelemetry && (
                  <p className="activity-forecast-muted">{t("activityForecast.habits.empty")}</p>
                )}
            </div>
          </section>
        </div>
      )}
    </Panel>
  );
}
