import {
  useCallback,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowLeftRight,
  Calendar,
  CalendarDays,
  Clock,
  Gamepad2,
  Plus,
  Share2,
  Target,
  TrendingUp,
  Zap,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import type { Game, GameSession } from "../../types/game";
import { formatPlayTime, gameDisplayName } from "../../types/game";
import PageWidget from "../../components/PageWidget";
import { Button, Panel, StatBand, type StatBandItem } from "../../components/ui";
import DonutChart from "../../components/charts/DonutChart";
import {
  ActivityCalendar,
  BacklogCompletionHub,
  DayOfWeekDistribution,
  GameThumbnail,
  GamerPersonaCard,
  Milestones,
  RecordsStrip,
  Segmented,
  SessionLengthDistribution,
  TimeOfDayDistribution,
  WeeklyHeatmap,
  buildDayOfWeekDistribution,
  buildGamerPersona,
  buildMilestoneLadders,
  buildRecords,
  buildSessionLengthDistribution,
  buildTimeOfDayDistribution,
} from "../../components/activity";
import type { SegmentedOption } from "../../components/activity";
import { computeDelta, type Delta } from "../../components/activity/insights";
import { ActivityGameRail } from "../../components/activity/ActivityGameRail";
import { ActivityGoalRing } from "../../components/activity/ActivityGoalRing";
import { ActivityLiveStrip } from "../../components/activity/ActivityLiveStrip";
import { ActivityPlaytimeChart, type PlaytimeChartMode, type PlaytimeChartStyle } from "../../components/activity/ActivityPlaytimeChart";
import { ActivityValueCard } from "../../components/activity/ActivityValueCard";
import type { ActivityGameSummary } from "../../utils/activity/scoping";
import type { ActivityRange } from "../../utils/activity/range";
import { rangeDayCount } from "../../utils/activity/range";
import { buildRangeComparison } from "../../utils/activity/comparison";
import { longestDayStreak, sessionDayKey, formatSessionClockRange } from "../../utils/activity/sessionTime";
import type { PlaytimeAggregation } from "../../utils/activity/chartSeries";
import type { WeeklyGoalProgress } from "../../utils/activity/weeklyGoal";

export interface ActivityOverviewProps {
  /** Range + source scoped sessions (all games in the scope). */
  sessions: GameSession[];
  /** Every session, unfiltered, for all-time backlog progress. */
  allSessions: GameSession[];
  /** Range + source + game scoped sessions. */
  scopedSessions: GameSession[];
  /** Same source + game scope, unfiltered by range — the baseline for deltas. */
  comparisonSessions: GameSession[];
  games: Game[];
  range: ActivityRange;
  gameSummaries: ActivityGameSummary[];
  selectedGameId: string | null;
  selectedGameName?: string;
  railCollapsed: boolean;
  onToggleRail: () => void;
  aggregation: PlaytimeAggregation;
  onAggregationChange: (value: PlaytimeAggregation) => void;
  chartStyle: PlaytimeChartStyle;
  onChartStyleChange: (value: PlaytimeChartStyle) => void;
  chartMode: PlaytimeChartMode;
  onChartModeChange: (value: PlaytimeChartMode) => void;
  goal: {
    progress: WeeklyGoalProgress;
    setTarget: (minutes: number) => void;
    clear: () => void;
  };
  onSelectGame: (gameId: string | null) => void;
  onOpenGame: (gameId: string) => void;
  onLaunchGame: (gameId: string) => void;
  onRequestDeleteGame: (gameId: string, name: string) => void;
  onRequestLink: (gameId: string, name: string) => void;
  onRequestAdd: (gameId: string, name: string) => void;
  onLogSession: () => void;
  /** Selected heatmap/calendar day for the inline day-detail panel. */
  selectedDay?: string | null;
  onSelectDay?: (day: string) => void;
  onInspectSession?: (sessionId: string) => void;
  onOpenDay?: (day: string) => void;
  onCompareGames?: () => void;
  onShareCard?: () => void;
}

type HeatView = "heatmap" | "calendar";

/** Stable formatter identity so the memoised donut charts can bail out. */
const formatDonutHours = (value: number) => `${Math.round(value * 10) / 10}h`;

function DeltaNote({ delta, label }: { delta?: Delta | null; label: string }) {
  if (!delta) return null;
  const arrow = delta.direction === "up" ? "▲" : delta.direction === "down" ? "▼" : "•";
  return (
    <span className={`activity-delta activity-delta--${delta.direction}`}>
      {arrow} {delta.pct}%
      <span className="activity-delta__label">{label}</span>
    </span>
  );
}

/**
 * Trend first: live state, the period figures, the playtime curve and the
 * game rail. Records, persona, backlog and breakdown follow in descending
 * importance so the first screen answers the scanning questions.
 */
export function ActivityOverview({
  sessions,
  allSessions,
  scopedSessions,
  comparisonSessions,
  games,
  range,
  gameSummaries,
  selectedGameId,
  selectedGameName,
  railCollapsed,
  onToggleRail,
  aggregation,
  onAggregationChange,
  chartStyle,
  onChartStyleChange,
  chartMode,
  onChartModeChange,
  goal,
  onSelectGame,
  onOpenGame,
  onLaunchGame,
  onRequestDeleteGame,
  onRequestLink,
  onRequestAdd,
  onLogSession,
  selectedDay,
  onSelectDay,
  onInspectSession,
  onOpenDay,
  onCompareGames,
  onShareCard,
}: ActivityOverviewProps) {
  const { t, language } = useLanguage();
  const [heatView, setHeatView] = useState<HeatView>("heatmap");
  const days = useMemo(() => rangeDayCount(range), [range]);
  const hasData = scopedSessions.length > 0;
  const gameById = useMemo(() => new Map(games.map((game) => [game.id, game])), [games]);

  const comparison = useMemo(
    () => buildRangeComparison(comparisonSessions, range),
    [comparisonSessions, range],
  );

  const stats = useMemo(() => {
    const totalMinutes = scopedSessions.reduce((sum, session) => sum + session.durationMin, 0);
    const activeDays = new Set(scopedSessions.map((session) => sessionDayKey(session)));
    return {
      totalMinutes,
      games: new Set(scopedSessions.map((session) => session.gameId)).size,
      sessions: scopedSessions.length,
      avgPerDay: Math.round(totalMinutes / Math.max(1, days)),
      longestStreak: longestDayStreak(activeDays),
      activeDays: activeDays.size,
    };
  }, [scopedSessions, days]);

  const avgDelta = useMemo(() => {
    if (!comparison) return null;
    return computeDelta(comparison.current.avgPerDay, comparison.previous.avgPerDay);
  }, [comparison]);

  const records = useMemo(
    () =>
      buildRecords({
        sessions: scopedSessions,
        games,
        language,
        scope: selectedGameId ? "game" : "all",
      }),
    [scopedSessions, games, language, selectedGameId],
  );

  const milestones = useMemo(
    () => buildMilestoneLadders(scopedSessions, selectedGameId ? "game" : "all"),
    [scopedSessions, selectedGameId],
  );

  const persona = useMemo(() => buildGamerPersona(sessions, games), [sessions, games]);

  const timeOfDay = useMemo(() => buildTimeOfDayDistribution(scopedSessions), [scopedSessions]);
  const sessionLengths = useMemo(
    () => buildSessionLengthDistribution(scopedSessions),
    [scopedSessions],
  );
  const dayOfWeek = useMemo(
    () => buildDayOfWeekDistribution(scopedSessions, language),
    [scopedSessions, language],
  );

  const platformSlices = useMemo(() => {
    const byPlatform = new Map<string, number>();
    for (const session of scopedSessions) {
      const platform = gameById.get(session.gameId)?.platform || "Local";
      byPlatform.set(platform, (byPlatform.get(platform) || 0) + session.durationMin);
    }
    return Array.from(byPlatform.entries()).map(([label, minutes]) => ({
      label,
      value: Math.round((minutes / 60) * 10) / 10,
      color: "",
    }));
  }, [scopedSessions, gameById]);

  const genreSlices = useMemo(() => {
    const byGenre = new Map<string, number>();
    for (const session of scopedSessions) {
      const game = gameById.get(session.gameId);
      const genres = game?.genres?.length ? game.genres : [t("splash.unknown")];
      for (const genre of genres) {
        byGenre.set(genre, (byGenre.get(genre) || 0) + session.durationMin);
      }
    }
    return Array.from(byGenre.entries())
      .map(([label, minutes]) => ({
        label,
        value: Math.round((minutes / 60) * 10) / 10,
        color: "",
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);
  }, [scopedSessions, gameById, t]);

  const statItems = useMemo<StatBandItem[]>(
    () => [
    {
      id: "playtime",
      icon: <Clock size={15} />,
      label: t("activityDash.totalPlaytime"),
      value: formatPlayTime(stats.totalMinutes),
      detail: (
        <DeltaNote
          delta={comparison?.playtime}
          label={t("activityWs.overview.vsPrevious")}
        />
      ),
    },
    {
      id: "games",
      icon: <Gamepad2 size={15} />,
      label: t("activityDash.gamesPlayed"),
      value: stats.games,
      detail: (
        <DeltaNote delta={comparison?.games} label={t("activityWs.overview.vsPrevious")} />
      ),
    },
    {
      id: "average",
      icon: <TrendingUp size={15} />,
      label: t("activityDash.averagePerDay"),
      value: formatPlayTime(stats.avgPerDay),
      detail: <DeltaNote delta={avgDelta} label={t("activityWs.overview.vsPrevious")} />,
    },
    {
      id: "sessions",
      icon: <Calendar size={15} />,
      label: t("activityDash.sessions"),
      value: stats.sessions,
      detail: (
        <DeltaNote delta={comparison?.sessions} label={t("activityWs.overview.vsPrevious")} />
      ),
    },
    {
      id: "streak",
      icon: <Zap size={15} />,
      label: t("activityDash.longestStreak"),
      value: stats.longestStreak > 0 ? `${stats.longestStreak}d` : "—",
      detail: (
        <span className="activity-delta activity-delta--muted">
          {stats.activeDays} {t("activity.activeDays").toLowerCase()}
        </span>
      ),
    },
    ],
    [stats, comparison, avgDelta, t],
  );

  const handleLaunchGameObject = useCallback(
    (game: Game) => onLaunchGame(game.id),
    [onLaunchGame],
  );

  const chartEmptyAction = useMemo(
    () => (
      <Button
        variant="primary"
        size="sm"
        leftIcon={<Plus size={13} />}
        onClick={onLogSession}
      >
        {t("activityManual.logSessionBtn")}
      </Button>
    ),
    [onLogSession, t],
  );

  const heatmapDays = Math.min(365, days);

  const heatViewOptions = useMemo<SegmentedOption<HeatView>[]>(
    () => [
      { value: "heatmap", label: t("activityCalendar.heatmap") },
      { value: "calendar", label: t("activityCalendar.calendar") },
    ],
    [t],
  );

  const selectedDayLabel = useMemo(() => {
    if (!selectedDay) return "";
    const date = new Date(`${selectedDay}T12:00:00`);
    if (Number.isNaN(date.getTime())) return selectedDay;
    return date.toLocaleDateString(language, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  }, [selectedDay, language]);

  const selectedDaySessions = useMemo(() => {
    if (!selectedDay) return [];
    const matches: { session: GameSession; time: number }[] = [];
    for (const session of scopedSessions) {
      if (sessionDayKey(session) === selectedDay) {
        matches.push({ session, time: Date.parse(session.date) });
      }
    }
    matches.sort((a, b) => b.time - a.time);
    return matches.map((entry) => entry.session);
  }, [scopedSessions, selectedDay]);

  const selectedDayMinutes = useMemo(
    () => selectedDaySessions.reduce((sum, session) => sum + session.durationMin, 0),
    [selectedDaySessions],
  );

  const handleOpenSelectedDay = useCallback(() => {
    if (selectedDay) onOpenDay?.(selectedDay);
  }, [onOpenDay, selectedDay]);

  const handleCloseSelectedDay = useCallback(() => {
    if (selectedDay) onSelectDay?.(selectedDay);
  }, [onSelectDay, selectedDay]);

  const handleDaySessionClick = useCallback(
    (event: ReactMouseEvent<HTMLUListElement>) => {
      if (!onInspectSession) return;
      const target = event.target as HTMLElement | null;
      const button = target?.closest<HTMLButtonElement>("[data-session-id]");
      const sessionId = button?.dataset.sessionId;
      if (sessionId) onInspectSession(sessionId);
    },
    [onInspectSession],
  );

  return (
    <div className="activity-overview">
      <PageWidget page="activity" widget="activityKpis">
        <div className="ui-item-activityKpis">
          <ActivityLiveStrip onOpenGame={onOpenGame} />
          <div className="activity-kpis">
            <StatBand items={statItems} ariaLabel={t("activity.title")} />
            <ActivityGoalRing
              progress={goal.progress}
              setTarget={goal.setTarget}
              clear={goal.clear}
            />
          </div>
        </div>
      </PageWidget>

      <PageWidget page="activity" widget="activityChart">
        <div className={`ui-item-activityChart activity-overview__main${railCollapsed || gameSummaries.length === 0 ? " is-rail-collapsed" : ""}${gameSummaries.length === 0 ? " is-rail-hidden" : ""}`}>
          {gameSummaries.length > 0 && (
            <ActivityGameRail
              games={gameSummaries}
              selectedGameId={selectedGameId}
              collapsed={railCollapsed}
              onToggleCollapsed={onToggleRail}
              onSelect={onSelectGame}
              onOpenGame={onOpenGame}
              onLaunchGame={onLaunchGame}
              onRequestDelete={onRequestDeleteGame}
              onRequestLink={onRequestLink}
              onRequestAdd={onRequestAdd}
            />
          )}
          <ActivityPlaytimeChart
            sessions={scopedSessions}
            range={range}
            aggregation={aggregation}
            onAggregationChange={onAggregationChange}
            style={chartStyle}
            onStyleChange={onChartStyleChange}
            mode={chartMode}
            onModeChange={onChartModeChange}
            title={
              selectedGameId
                ? t("activityWs.overview.gameChartTitle", {
                    game: selectedGameName ?? t("activityDash.unknownGame"),
                  })
                : t("activityWs.overview.chartTitle")
            }
            emptyAction={chartEmptyAction}
          />
        </div>
      </PageWidget>

      {hasData && (
        <>
          <PageWidget page="activity" widget="activityInsights">
        <div className="ui-item-activityInsights activity-overview__insights">
          <Panel
            heading={t("activityInsights.timeOfDayTitle")}
            icon={<Clock size={15} />}
          >
            <TimeOfDayDistribution distribution={timeOfDay} compact />
          </Panel>
          <Panel
            heading={t("activityInsights.sessionLengthsTitle")}
            icon={<Target size={15} />}
          >
            <SessionLengthDistribution
              buckets={sessionLengths.buckets}
              averageMinutes={sessionLengths.averageMinutes}
              longestMinutes={sessionLengths.longestMinutes}
              totalSessions={sessionLengths.totalSessions}
            />
          </Panel>
          <Panel
            heading={t("activityInsights.dayOfWeekTitle")}
            icon={<Calendar size={15} />}
          >
            <DayOfWeekDistribution distribution={dayOfWeek} compact />
          </Panel>
        </div>
      </PageWidget>

      <PageWidget page="activity" widget="activityRecords">
        <div className="ui-item-activityRecords activity-overview__records">
          <RecordsStrip records={records} />
          <Milestones ladders={milestones} />
        </div>
      </PageWidget>

      {!selectedGameId && (
        <div className="activity-overview__lower">
          <div className="activity-overview__lower-side">
            <PageWidget page="activity" widget="activityPersona">
              <div className="ui-item-activityPersona activity-overview__persona">
                <GamerPersonaCard persona={persona} />
              </div>
            </PageWidget>
            <PageWidget page="activity" widget="activityValue">
              <div className="ui-item-activityValue activity-overview__value">
                <ActivityValueCard games={games} />
              </div>
            </PageWidget>
          </div>
          <PageWidget page="activity" widget="activityBacklog">
            <div className="ui-item-activityBacklog activity-overview__backlog">
              <BacklogCompletionHub
                games={games}
                sessions={allSessions}
                onLaunchGame={handleLaunchGameObject}
              />
            </div>
          </PageWidget>
        </div>
      )}

      <PageWidget page="activity" widget="activityBreakdown">
        <div className="ui-item-activityBreakdown activity-overview__breakdown">
          {(onCompareGames || onShareCard) && (
            <div className="activity-overview__quick-actions">
              {onCompareGames && (
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  leftIcon={<ArrowLeftRight size={14} />}
                  onClick={onCompareGames}
                >
                  {t("activityCompare.games.trigger")}
                </Button>
              )}
              {onShareCard && (
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  leftIcon={<Share2 size={14} />}
                  onClick={onShareCard}
                >
                  {t("wrapped.share.button")}
                </Button>
              )}
            </div>
          )}
          <Panel heading={t("activityDash.platformBreakdown")}>
            {platformSlices.length > 0 ? (
              <DonutChart
                slices={platformSlices}
                size={168}
                formatValue={formatDonutHours}
              />
            ) : (
              <p className="activity-panel-empty">{t("activityDash.noPlatformData")}</p>
            )}
          </Panel>
          <Panel heading={t("activityDash.playtimeByGenre")}>
            {genreSlices.length > 0 ? (
              <DonutChart
                slices={genreSlices}
                size={168}
                formatValue={formatDonutHours}
              />
            ) : (
              <p className="activity-panel-empty">{t("activityDash.noGenreData")}</p>
            )}
          </Panel>
          <Panel
            className="activity-overview__heatmap"
            heading={
              heatView === "calendar"
                ? t("activityCalendar.title")
                : t("activityDash.weeklyHeatmap")
            }
            icon={<Calendar size={15} />}
            actions={
              <Segmented
                size="sm"
                ariaLabel={t("activityCalendar.viewToggle")}
                value={heatView}
                onChange={setHeatView}
                options={heatViewOptions}
              />
            }
          >
            {heatView === "heatmap" ? (
              <WeeklyHeatmap
                sessions={scopedSessions}
                timeframeDays={heatmapDays}
                endDate={range.endDate}
                selectedDate={selectedDay ?? null}
                onSelectDay={onSelectDay}
              />
            ) : (
              <ActivityCalendar
                sessions={scopedSessions}
                selectedDay={selectedDay ?? null}
                onSelectDay={onSelectDay}
              />
            )}

            {selectedDay && (
              <section
                className="activity-day-panel"
                aria-label={t("activityCalendar.dayPanel.title", {
                  date: selectedDayLabel,
                })}
              >
                <div className="activity-day-panel__head">
                  <div className="activity-day-panel__heading">
                    <span className="activity-day-panel__eyebrow">
                      {t("activityCalendar.dayPanel.eyebrow")}
                    </span>
                    <h3 className="activity-day-panel__title">{selectedDayLabel}</h3>
                    <span className="activity-day-panel__summary">
                      {t("activityCalendar.dayPanel.summary", {
                        sessions: selectedDaySessions.length,
                        time: formatPlayTime(selectedDayMinutes),
                      })}
                    </span>
                  </div>
                  <div className="activity-day-panel__head-actions">
                    {onOpenDay && (
                      <Button
                        variant="primary"
                        size="sm"
                        type="button"
                        leftIcon={<CalendarDays size={13} />}
                        onClick={handleOpenSelectedDay}
                      >
                        {t("activityCalendar.dayPanel.openDay")}
                      </Button>
                    )}
                    {onSelectDay && (
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={handleCloseSelectedDay}
                      >
                        {t("common.close")}
                      </Button>
                    )}
                  </div>
                </div>

                {selectedDaySessions.length === 0 ? (
                  <p className="activity-day-panel__empty">
                    {t("activityCalendar.dayPanel.empty")}
                  </p>
                ) : (
                  <ul className="activity-day-panel__list" onClick={handleDaySessionClick}>
                    {selectedDaySessions.map((session) => {
                      const game = gameById.get(session.gameId);
                      const name = game
                        ? gameDisplayName(game)
                        : session.gameName || t("activityDash.unknownGame");
                      return (
                        <li key={session.id}>
                          <button
                            type="button"
                            className="activity-day-panel__session"
                            data-session-id={session.id}
                          >
                            <span className="activity-day-panel__thumb" aria-hidden="true">
                              <GameThumbnail
                                iconUrl={game?.iconUrl}
                                coverArtUrl={game?.coverArtUrl}
                                steamAppId={game?.steamAppId}
                                name={name}
                                className="activity-day-panel__thumb-img"
                              />
                            </span>
                            <span className="activity-day-panel__session-info">
                              <span className="activity-day-panel__session-name">
                                {name}
                              </span>
                              <span className="activity-day-panel__session-meta">
                                {formatSessionClockRange(session, language)} ·{" "}
                                {formatPlayTime(session.durationMin)}
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}
          </Panel>
        </div>
      </PageWidget>
        </>
      )}
    </div>
  );
}
