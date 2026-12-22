import { lazy, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BarChart3, BookOpen, History, LayoutDashboard, Sparkles } from "lucide-react";
import { useActivity } from "../context/ActivityContext";
import { useGames } from "../context/GameContext";
import { useLanguage } from "../context/LanguageContext";
import { useSettings } from "../context/SettingsContext";
import { useSessionNotes } from "../context/SessionNotesContext";
import { useToast } from "../context/ToastContext";
import { usePersistedState } from "../hooks/usePersistedState";
import { captureAndSaveScreenshot } from "../utils/screenshot";
import { copyTextToClipboard } from "../utils/clipboard";
import { formatPlayTime, gameDisplayName, type Game, type GameSession } from "../types/game";
import { PageHeader, SubTabs, ConfirmModal, Skeleton } from "../components/ui";
import { DocsHelpButton } from "../components/docs/DocsHelp";
import AsyncSurface from "../components/AsyncSurface";
import PageWidget from "../components/PageWidget";
import { ActivityActions } from "../components/activity/ActivityActions";
import { ActivityScopeBar } from "../components/activity/ActivityScopeBar";
import { ActivitySessionDrawer } from "../components/activity/ActivitySessionDrawer";
import { ActivityRecapModal } from "../components/activity/ActivityRecapModal";
import { ActivityExportModal } from "../components/activity/ActivityExportModal";
import { ManualSessionModal } from "../components/activity/ManualSessionModal";
import { SessionComparisonModal } from "../components/activity/SessionComparisonModal";
import { GameComparisonModal } from "../components/activity/GameComparisonModal";
import { WrappedShareModal } from "../components/activity/WrappedShareModal";
import { ActivityGoalsPanel } from "../components/activity/ActivityGoalsPanel";
import { ActivityForecastPanel } from "../components/activity/ActivityForecastPanel";
import { ActivityCostPanel } from "../components/activity/ActivityCostPanel";
import { ActivityImportModal } from "../components/activity/ActivityImportModal";
import { LinkGameModal } from "../components/activity/LinkGameModal";
import { AddActivityGameModal } from "../components/activity/AddActivityGameModal";
import { ActivityOverview } from "./activity/ActivityOverview";
import { ActivitySessionsTab } from "./activity/ActivitySessionsTab";
import { ActivityJournalTab } from "./activity/ActivityJournalTab";
import { useActivityWorkspace } from "./activity/useActivityWorkspace";
import { useSavedActivityViews } from "./activity/useSavedActivityViews";
import { useWeeklyGoal } from "./activity/useWeeklyGoal";
import type { ActivitySessionFilters } from "../utils/activity/sessionQuery";
import type { PlaytimeAggregation } from "../utils/activity/chartSeries";
import { recommendedAggregation } from "../utils/activity/chartSeries";
import type { PlaytimeChartMode, PlaytimeChartStyle } from "../components/activity/ActivityPlaytimeChart";
import {
  buildActivityGameSummaries,
  buildGamePickerOptions,
  buildSourceOptions,
  filterSessionsByGame,
  filterSessionsBySource,
} from "../utils/activity/scoping";
import { buildActivityRecap } from "../utils/activity/recap";
import { buildActivitySummaryText } from "../utils/activity/summary";
import {
  filterSessionsToRange,
  formatRangeLabel,
  localDayKey,
  rangeDayCount,
  resolveActivityRange,
  type ActivityRange,
} from "../utils/activity/range";
import "../styles/activity.css";
import "./activity/ActivityPage.css";
import "../styles/activity-workspace.css";
import "../styles/activity-journal.css";
import {
  preloadActivityPerformance,
  preloadWrappedView,
} from "../utils/preloads";

const ActivityPerformance = lazy(() =>
  import("../components/activity/ActivityPerformance").then((module) => ({
    default: module.ActivityPerformance,
  })),
);
const WrappedView = lazy(() => import("./activity/WrappedView"));

/**
 * Activity — the library's play-history workspace.
 *
 * The page is a scope plus four views. The scope strip below the tabs is the
 * single source of truth for the range, source and game; the overview, the
 * session list, the timeline and telemetry all read the same scoped sessions.
 */
export default function ActivityPage() {
  const { t, language } = useLanguage();
  const navigate = useNavigate();
  const { sessions, deleteSession, deleteSessionsForGame } = useActivity();
  const { games, launchGame } = useGames();
  const { tempUnit, isSimpleUi } = useSettings();
  const { getAllNotes } = useSessionNotes();
  const { showToast } = useToast();
  const workspace = useActivityWorkspace();
  const savedViews = useSavedActivityViews();
  const goal = useWeeklyGoal(sessions);
  const allNotes = getAllNotes();

  const [manualSessionOpen, setManualSessionOpen] = useState(false);
  const [pendingDeleteSession, setPendingDeleteSession] = useState<GameSession | null>(null);
  const [pendingDeleteGame, setPendingDeleteGame] = useState<{ id: string; name: string } | null>(null);
  const [pendingBatchDelete, setPendingBatchDelete] = useState<GameSession[] | null>(null);
  const [inspectedSessionId, setInspectedSessionId] = useState<string | null>(null);
  const [linkTarget, setLinkTarget] = useState<{ id: string; name: string } | null>(null);
  const [addTarget, setAddTarget] = useState<{ id: string; name: string } | null>(null);
  const [compareTarget, setCompareTarget] = useState<{ a: GameSession; b: GameSession } | null>(null);
  const [recapOpen, setRecapOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportSessions, setExportSessions] = useState<GameSession[] | null>(null);
  const [compareGamesOpen, setCompareGamesOpen] = useState(false);
  const [shareCardOpen, setShareCardOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  const [aggregation, setAggregation] = usePersistedState<PlaytimeAggregation>(
    "gamelib.activity.overview.aggregation_v2",
    "day",
    ["day", "week", "month"],
  );
  const [chartStyle, setChartStyle] = usePersistedState<PlaytimeChartStyle>(
    "gamelib.activity.overview.chart_style_v2",
    "bar",
    ["bar", "line"],
  );
  const [chartMode, setChartMode] = usePersistedState<PlaytimeChartMode>(
    "gamelib.activity.overview.chart_mode_v2",
    "periodic",
    ["periodic", "cumulative"],
  );
  const [railState, setRailState] = usePersistedState<"expanded" | "collapsed">(
    "gamelib.activity.overview.rail_v2",
    "expanded",
    ["expanded", "collapsed"],
  );

  const gameById = useMemo(() => new Map(games.map((game) => [game.id, game])), [games]);

  const range = useMemo<ActivityRange>(
    () =>
      resolveActivityRange({
        key: workspace.rangeKey,
        from: workspace.from,
        to: workspace.to,
        sessions,
      }),
    [workspace.rangeKey, workspace.from, workspace.to, sessions],
  );
  const rangeLabel = useMemo(() => formatRangeLabel(range, language), [range, language]);

  const rangeSessions = useMemo(() => filterSessionsToRange(sessions, range), [sessions, range]);
  const sourceSessions = useMemo(
    () => filterSessionsBySource(rangeSessions, games, workspace.source),
    [rangeSessions, games, workspace.source],
  );
  const scopedSessions = useMemo(
    () => filterSessionsByGame(sourceSessions, workspace.gameId),
    [sourceSessions, workspace.gameId],
  );

  // The same source + game scope without the date filter: the overview's
  // deltas compare against the window before the selected range.
  const scopedHistory = useMemo(
    () =>
      filterSessionsByGame(
        filterSessionsBySource(sessions, games, workspace.source),
        workspace.gameId,
      ),
    [sessions, games, workspace.source, workspace.gameId],
  );

  const sourceOptions = useMemo(
    () => buildSourceOptions(games, rangeSessions),
    [games, rangeSessions],
  );
  const gameSummaries = useMemo(
    () => buildActivityGameSummaries(sourceSessions, games, t("activityDash.unknownGame")),
    [sourceSessions, games, t],
  );
  const gameOptions = useMemo(() => buildGamePickerOptions(gameSummaries), [gameSummaries]);
  const selectedGameName = useMemo(() => {
    if (!workspace.gameId) return undefined;
    const game = gameById.get(workspace.gameId);
    if (game) return gameDisplayName(game);
    return gameSummaries.find((summary) => summary.id === workspace.gameId)?.name;
  }, [gameById, gameSummaries, workspace.gameId]);

  const telemetryCount = useMemo(
    () =>
      scopedSessions.filter(
        (session) =>
          session.metrics &&
          ((session.metrics.avgFps ?? 0) > 0 || (session.metrics.avgCpuUsage ?? 0) > 0),
      ).length,
    [scopedSessions],
  );

  const allTimeDescription = useMemo(() => {
    if (sessions.length === 0) return t("activityWs.header.empty");
    const totalMinutes = sessions.reduce((sum, session) => sum + session.durationMin, 0);
    return t("activityWs.header.description", {
      sessions: sessions.length,
      games: new Set(sessions.map((session) => session.gameId)).size,
      time: formatPlayTime(totalMinutes),
    });
  }, [sessions, t]);

  const inspectedSession = useMemo(
    () => (inspectedSessionId ? sessions.find((session) => session.id === inspectedSessionId) ?? null : null),
    [inspectedSessionId, sessions],
  );
  const inspectedGame = inspectedSession ? gameById.get(inspectedSession.gameId) : undefined;

  const effectiveTab = isSimpleUi && workspace.tab === "performance" ? "overview" : workspace.tab;

  // A simple-UI deep link to Performance must not leave a hidden tab in the
  // URL; rewrite it to the tab that is actually rendered.
  useEffect(() => {
    if (isSimpleUi && workspace.tab === "performance") {
      workspace.update({ tab: "overview" });
    }
  }, [isSimpleUi, workspace.tab, workspace.update]);

  const tabItems = useMemo(() => {
    const items = [
      {
        id: "overview" as const,
        label: t("activity.tab.dashboard"),
        icon: LayoutDashboard,
      },
      {
        id: "sessions" as const,
        label: t("activity.tab.sessions"),
        icon: History,
        count: scopedSessions.length,
      },
      {
        id: "journal" as const,
        label: t("activity.tab.journal"),
        icon: BookOpen,
      },
      {
        id: "performance" as const,
        label: t("activity.tab.performance"),
        icon: BarChart3,
        count: telemetryCount,
      },
      {
        id: "wrapped" as const,
        label: t("activity.tab.wrapped"),
        icon: Sparkles,
      },
    ];
    return isSimpleUi ? items.filter((item) => item.id !== "performance") : items;
  }, [isSimpleUi, scopedSessions.length, telemetryCount, t]);

  // Long ranges should not paint hundreds of daily bars, and a monthly
  // resolution on a short window leaves a single bar. Coarsen or refine the
  // default when the window changes; a manual choice made afterwards sticks.
  const rangeSignature = `${range.startDate}|${range.endDate}`;
  useEffect(() => {
    const recommended = recommendedAggregation(range);
    const dayCount = rangeDayCount(range);
    const points =
      aggregation === "day"
        ? dayCount
        : aggregation === "week"
          ? Math.ceil(dayCount / 7)
          : Math.ceil(dayCount / 30);
    if ((aggregation === "day" && recommended !== "day") || points < 2) {
      setAggregation(recommended);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeSignature]);

  // A daily bar for a multi-year window is unreadable and expensive; keep the
  // hard cap even if the user picks Daily afterwards.
  useEffect(() => {
    if (aggregation === "day" && rangeDayCount(range) > 366) setAggregation("month");
  }, [aggregation, range, setAggregation]);

  const updateWorkspace = workspace.update;
  const workspaceFilters = workspace.filters;

  const updateFilters = useCallback(
    (patch: Partial<ActivitySessionFilters>) => {
      updateWorkspace({ filters: { ...workspaceFilters, ...patch } });
    },
    [updateWorkspace, workspaceFilters],
  );

  const openGame = useCallback(
    (gameId: string) => {
      navigate(`/library/${gameId}`);
    },
    [navigate],
  );

  const handleSelectDay = useCallback((day: string) => {
    setSelectedDay((current) => (current === day ? null : day));
  }, []);

  const handleOpenDay = useCallback(
    (day: string) => {
      setSelectedDay(null);
      updateWorkspace(
        { rangeKey: "custom", from: day, to: day, tab: "sessions" },
        { push: true },
      );
    },
    [updateWorkspace],
  );

  const launchGameById = useCallback(
    (gameId: string) => {
      const game = gameById.get(gameId);
      if (game) launchGame(game);
    },
    [gameById, launchGame],
  );

  const capturePage = useCallback(async () => {
    const element = document.querySelector<HTMLElement>(".activity-page");
    if (!element) return;
    try {
      const height = element.scrollHeight;
      const filePath = await captureAndSaveScreenshot({
        element,
        fileName: "gameindex_activity",
        title: t("activity.saveScreenshot"),
        filterLabel: t("activity.pngImage"),
        height,
        prepareClone: (clonedDoc) => {
          clonedDoc
            .querySelectorAll<HTMLElement>(".activity-rail__list, .activity-rail__covers")
            .forEach((node) => {
              node.style.maxHeight = "none";
              node.style.overflow = "visible";
            });
        },
      });
      if (filePath) showToast(t("activity.screenshotSaved"), "success");
    } catch (error) {
      console.error("Activity screenshot failed:", error);
      showToast(t("activity.screenshotFailed", { error: String(error) }), "error");
    }
  }, [showToast, t]);

  const copySummary = useCallback(async () => {
    const recap = buildActivityRecap(scopedSessions, games, range);
    const text = buildActivitySummaryText({
      rangeLabel,
      recap,
      labels: {
        title: t("activity.title"),
        sessions: t("activityWs.recap.sessions"),
        games: t("activityWs.recap.games"),
        topGames: t("activityWs.recap.topGames"),
        footer: t("activityWs.recap.footer"),
        streakText: t("activityWs.recap.streakPhrase", {
          days: recap.longestStreak,
        }),
        activeDaysText: t("activityWs.recap.activeDaysPhrase", {
          days: recap.activeDays,
        }),
      },
    });
    const copied = await copyTextToClipboard(text);
    showToast(
      copied ? t("sidebar.copiedToClipboard") : t("sidebar.copyFailed"),
      copied ? "success" : "error",
    );
  }, [games, range, rangeLabel, scopedSessions, showToast, t]);

  const handleSaveView = useCallback(
    (name: string) => {
      savedViews.save({
        name,
        tab: effectiveTab,
        rangeKey: workspace.rangeKey,
        from: workspace.from,
        to: workspace.to,
        source: workspace.source,
        gameId: workspace.gameId,
        filters: workspace.filters,
      });
      showToast(t("activityWs.scope.viewSaved"), "success");
    },
    [effectiveTab, savedViews.save, showToast, t, workspace],
  );

  const requestDeleteSession = useCallback((session: GameSession) => {
    setPendingDeleteSession(session);
  }, []);

  const requestDeleteGame = useCallback((gameId: string, name: string) => {
    setPendingDeleteGame({ id: gameId, name });
  }, []);

  const requestLink = useCallback((gameId: string, name: string) => {
    setLinkTarget({ id: gameId, name });
  }, []);

  const requestAdd = useCallback((gameId: string, name: string) => {
    setAddTarget({ id: gameId, name });
  }, []);

  const gameForLaunch = useCallback(
    (game: Game) => {
      launchGame(game);
    },
    [launchGame],
  );

  const handleToggleRail = useCallback(() => {
    setRailState((current) => (current === "collapsed" ? "expanded" : "collapsed"));
  }, [setRailState]);
  const handleGameChange = useCallback(
    (gameId: string | null) => updateWorkspace({ gameId }),
    [updateWorkspace],
  );
  const handleRangeChange = useCallback(
    (rangeKey: typeof workspace.rangeKey) => updateWorkspace({ rangeKey }),
    [updateWorkspace],
  );
  const handleSourceChange = useCallback(
    (source: string) => updateWorkspace({ source }),
    [updateWorkspace],
  );
  const handleSessionViewChange = useCallback(
    (sessionView: typeof workspace.sessionView) => updateWorkspace({ sessionView }),
    [updateWorkspace],
  );
  const handleTabChange = useCallback(
    (tab: typeof workspace.tab) => updateWorkspace({ tab }, { push: true }),
    [updateWorkspace],
  );
  const handleTabIntent = useCallback((tab: typeof workspace.tab) => {
    if (tab === "performance") preloadActivityPerformance();
    else if (tab === "wrapped") preloadWrappedView();
  }, []);
  const handleOpenWrapped = useCallback(() => {
    updateWorkspace({ tab: "wrapped" }, { push: true });
  }, [updateWorkspace]);
  const handleUseDaily = useCallback(() => setAggregation("day"), [setAggregation]);
  const handleOpenManualSession = useCallback(() => setManualSessionOpen(true), []);
  const handleCloseManualSession = useCallback(() => setManualSessionOpen(false), []);
  const handleOpenExport = useCallback(() => {
    setExportSessions(null);
    setExportOpen(true);
  }, []);
  const handleCloseExport = useCallback(() => {
    setExportOpen(false);
    setExportSessions(null);
  }, []);
  const handleOpenRecap = useCallback(() => setRecapOpen(true), []);
  const handleCloseRecap = useCallback(() => setRecapOpen(false), []);
  const handleOpenShareCard = useCallback(() => setShareCardOpen(true), []);
  const handleCloseShareCard = useCallback(() => setShareCardOpen(false), []);
  const handleOpenCompareGames = useCallback(() => setCompareGamesOpen(true), []);
  const handleCloseCompareGames = useCallback(() => setCompareGamesOpen(false), []);
  const handleOpenImport = useCallback(() => setImportOpen(true), []);
  const handleCloseImport = useCallback(() => setImportOpen(false), []);
  const handleInspectSession = useCallback(
    (sessionId: string) => setInspectedSessionId(sessionId),
    [],
  );
  const handleInspectSessionObj = useCallback(
    (session: GameSession) => setInspectedSessionId(session.id),
    [],
  );
  const handleCloseInspected = useCallback(() => setInspectedSessionId(null), []);
  const handleCompareSessions = useCallback(
    (a: GameSession, b: GameSession) => setCompareTarget({ a, b }),
    [],
  );
  const handleCloseCompare = useCallback(() => setCompareTarget(null), []);
  const handleBatchDelete = useCallback(
    (list: GameSession[]) => setPendingBatchDelete(list),
    [],
  );
  const handleExportSelected = useCallback((list: GameSession[]) => {
    setExportSessions(list);
    setExportOpen(true);
  }, []);
  const handleCapturePage = useCallback(() => {
    void capturePage();
  }, [capturePage]);
  const handleCopySummary = useCallback(() => {
    void copySummary();
  }, [copySummary]);
  const handleCancelDeleteSession = useCallback(() => setPendingDeleteSession(null), []);
  const handleConfirmDeleteSession = useCallback(() => {
    if (pendingDeleteSession) {
      deleteSession(pendingDeleteSession.id);
      if (inspectedSessionId === pendingDeleteSession.id) setInspectedSessionId(null);
    }
    setPendingDeleteSession(null);
  }, [deleteSession, inspectedSessionId, pendingDeleteSession]);
  const handleCancelDeleteGame = useCallback(() => setPendingDeleteGame(null), []);
  const handleConfirmDeleteGame = useCallback(() => {
    if (pendingDeleteGame) {
      deleteSessionsForGame(pendingDeleteGame.id);
      if (workspace.gameId === pendingDeleteGame.id) updateWorkspace({ gameId: null });
      setInspectedSessionId(null);
    }
    setPendingDeleteGame(null);
  }, [deleteSessionsForGame, pendingDeleteGame, updateWorkspace, workspace.gameId]);
  const handleCancelBatchDelete = useCallback(() => setPendingBatchDelete(null), []);
  const handleConfirmBatchDelete = useCallback(() => {
    pendingBatchDelete?.forEach((session) => deleteSession(session.id));
    setPendingBatchDelete(null);
    setInspectedSessionId(null);
  }, [deleteSession, pendingBatchDelete]);
  const handleCloseLink = useCallback(() => setLinkTarget(null), []);
  const handleLinkedGame = useCallback(
    (target: Game) => updateWorkspace({ gameId: target.id }),
    [updateWorkspace],
  );
  const handleCloseAdd = useCallback(() => setAddTarget(null), []);
  const handleAddedGame = useCallback(
    (newGame: Game) => updateWorkspace({ gameId: newGame.id }),
    [updateWorkspace],
  );

  return (
    <div className="activity-page">
      <PageWidget page="activity" widget="activityHeader">
        <div className="ui-item-activityHeader">
          <PageHeader
            eyebrow={t("activity.eyebrow")}
            title={t("activity.title")}
            description={allTimeDescription}
            actions={
              <>
                <DocsHelpButton articleId="activity" />
                <ActivityActions
                  onLogSession={handleOpenManualSession}
                  onExport={handleOpenExport}
                  onShareRecap={handleOpenRecap}
                  onCapturePage={handleCapturePage}
                  onCopySummary={handleCopySummary}
                  onImportSessions={handleOpenImport}
                  onOpenWrapped={effectiveTab === "wrapped" ? undefined : handleOpenWrapped}
                />
              </>
            }
          />
        </div>
      </PageWidget>

      <PageWidget page="activity" widget="activityToolbar">
        <div className="ui-item-activityToolbar activity-page__toolbar">
          <SubTabs
            ariaLabel={t("nav.activity")}
            items={tabItems}
            value={effectiveTab}
            onChange={handleTabChange}
            onTabIntent={handleTabIntent}
            sticky
            className="activity-page__tabs"
          />
          {effectiveTab !== "wrapped" && (
            <ActivityScopeBar
              rangeKey={workspace.rangeKey}
              rangeLabel={rangeLabel}
              defaultFrom={range.startDate}
              defaultTo={range.endDate}
              maxDate={localDayKey(new Date())}
              from={workspace.from}
              to={workspace.to}
              source={workspace.source}
              sourceOptions={sourceOptions}
              gameId={workspace.gameId}
              gameOptions={gameOptions}
              selectedGameLabel={selectedGameName}
              isDefaultScope={workspace.isDefaultScope}
              savedViews={savedViews.views}
              onRangeChange={handleRangeChange}
              onCustomRange={workspace.setCustomRange}
              onSourceChange={handleSourceChange}
              onGameChange={handleGameChange}
              onReset={workspace.resetScope}
              onApplyView={workspace.applySavedView}
              onSaveView={handleSaveView}
              onDeleteView={savedViews.remove}
            />
          )}
        </div>
      </PageWidget>

      <div className="activity-page__body">
        {effectiveTab === "overview" && (
          <>
          {aggregation !== "day" && rangeDayCount(range) > 62 && (
            <div className="activity-aggregation-notice" role="note">
              <span>
                {aggregation === "week"
                  ? t("activity.aggregationNoticeWeek", { days: 62 })
                  : t("activity.aggregationNoticeMonth", { days: 366 })}
              </span>
              {rangeDayCount(range) <= 366 && (
                <button type="button" onClick={handleUseDaily}>
                  {t("activity.useDaily")}
                </button>
              )}
            </div>
          )}
          <ActivityOverview
            sessions={sourceSessions}
            allSessions={sessions}
            scopedSessions={scopedSessions}
            comparisonSessions={scopedHistory}
            games={games}
            range={range}
            gameSummaries={gameSummaries}
            selectedGameId={workspace.gameId}
            selectedGameName={selectedGameName}
            railCollapsed={railState === "collapsed"}
            onToggleRail={handleToggleRail}
            aggregation={aggregation}
            onAggregationChange={setAggregation}
            chartStyle={chartStyle}
            onChartStyleChange={setChartStyle}
            chartMode={chartMode}
            onChartModeChange={setChartMode}
            goal={goal}
            onSelectGame={handleGameChange}
            onOpenGame={openGame}
            onLaunchGame={launchGameById}
            onRequestDeleteGame={requestDeleteGame}
            onRequestLink={requestLink}
            onRequestAdd={requestAdd}
            onLogSession={handleOpenManualSession}
            selectedDay={selectedDay}
            onSelectDay={handleSelectDay}
            onInspectSession={handleInspectSession}
            onOpenDay={handleOpenDay}
            onCompareGames={handleOpenCompareGames}
            onShareCard={handleOpenShareCard}
          />
          <div className="activity-overview activity-page__extras">
            <ActivityGoalsPanel
              sessions={sessions}
              games={games}
              range={range}
              onOpenGame={openGame}
            />
            <ActivityForecastPanel
              sessions={scopedSessions}
              allSessions={sessions}
              games={games}
              range={range}
              onOpenGame={openGame}
            />
            <ActivityCostPanel
              sessions={scopedSessions}
              games={games}
              range={range}
              onOpenGame={openGame}
            />
          </div>
          </>
        )}

        {effectiveTab === "sessions" && (
          <ActivitySessionsTab
            sessions={scopedSessions}
            games={games}
            range={range}
            rangeLabel={rangeLabel}
            hasHistory={sessions.length > 0}
            filters={workspace.filters}
            onFiltersChange={updateFilters}
            view={workspace.sessionView}
            onViewChange={handleSessionViewChange}
            tempUnit={tempUnit}
            goal={goal}
            onLogSession={handleOpenManualSession}
            onClearScope={workspace.resetScope}
            sourceFilter={workspace.source}
            onInspect={handleInspectSessionObj}
            onDelete={requestDeleteSession}
            onRequestLink={requestLink}
            onRequestAdd={requestAdd}
            onLaunchGame={gameForLaunch}
            onOpenGame={openGame}
            onCompare={handleCompareSessions}
            onBatchDelete={handleBatchDelete}
            onExportSelected={handleExportSelected}
          />
        )}

        {effectiveTab === "journal" && (
          <ActivityJournalTab
            sessions={scopedSessions}
            historySessions={scopedHistory}
            games={games}
            notes={allNotes}
            range={range}
            scope={workspace.gameId ? "game" : "all"}
            rangeLabel={rangeLabel}
            onInspectSession={handleInspectSession}
            onOpenGame={openGame}
            onOpenDay={handleOpenDay}
            onLogSession={handleOpenManualSession}
          />
        )}

        {effectiveTab === "performance" && (
          <div className="activity-page__performance">
            <div className="activity-section-head">
              <div>
                <span className="activity-section-head__eyebrow">
                  {t("activity.tab.performance")}
                </span>
                <h2 className="activity-section-head__title">
                  {t("activityWs.performance.title")}
                </h2>
                <p className="activity-section-head__desc">
                  {t("activityWs.performance.subtitle", {
                    count: telemetryCount,
                    range: rangeLabel,
                  })}
                </p>
              </div>
            </div>
            <AsyncSurface timeoutMs={10_000} fallback={<Skeleton width="100%" height="260px" />}>
              <ActivityPerformance
                sessions={scopedSessions}
                games={games}
                startDate={range.startDate}
                endDate={range.endDate}
                sourceFilter={workspace.source}
                mode={workspace.gameId ? "game" : "library"}
              />
            </AsyncSurface>
          </div>
        )}

        {effectiveTab === "wrapped" && (
          <>
            <p className="activity-wrapped-scope-label" role="note">
              {t("activity.wrappedScopeNote")}
            </p>
            <AsyncSurface timeoutMs={10_000} fallback={<Skeleton width="100%" height="320px" />}>
              <WrappedView sessions={sessions} games={games} />
            </AsyncSurface>
          </>
        )}
      </div>

      <ManualSessionModal
        isOpen={manualSessionOpen}
        onClose={handleCloseManualSession}
        games={games}
      />

      <ActivitySessionDrawer
        session={inspectedSession}
        game={inspectedGame}
        tempUnit={tempUnit}
        onClose={handleCloseInspected}
        onDelete={requestDeleteSession}
        onLaunchGame={gameForLaunch}
        onOpenGame={openGame}
        onRequestLink={requestLink}
        onRequestAdd={requestAdd}
      />

      <ActivityRecapModal
        open={recapOpen}
        onClose={handleCloseRecap}
        sessions={scopedSessions}
        games={games}
        range={range}
        rangeLabel={rangeLabel}
      />

      <ActivityExportModal
        open={exportOpen}
        onClose={handleCloseExport}
        sessions={exportSessions ?? scopedSessions}
        games={games}
        notes={allNotes}
        range={range}
        fileBase={exportSessions ? "sessions" : "activity"}
      />

      <ConfirmModal
        open={pendingDeleteSession !== null}
        title={t("activitySessions.deleteConfirmTitle")}
        message={
          pendingDeleteSession
            ? t("activitySessions.deleteConfirmBody", {
                game: pendingDeleteSession.gameName,
                date: new Date(pendingDeleteSession.date).toLocaleDateString(language, {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                }),
              })
            : ""
        }
        confirmLabel={t("common.delete")}
        onCancel={handleCancelDeleteSession}
        onConfirm={handleConfirmDeleteSession}
      />

      <ConfirmModal
        open={pendingDeleteGame !== null}
        title={t("activityDash.deleteEntryTitle")}
        message={t("activityDash.deleteEntryBody", { name: pendingDeleteGame?.name ?? "" })}
        confirmLabel={t("activityDash.deleteEntry")}
        onCancel={handleCancelDeleteGame}
        onConfirm={handleConfirmDeleteGame}
      />

      <ConfirmModal
        open={pendingBatchDelete !== null}
        title={t("activitySessions.batchDeleteConfirmTitle")}
        message={t("activitySessions.batchDeleteConfirmBody", {
          count: pendingBatchDelete?.length ?? 0,
        })}
        confirmLabel={t("common.delete")}
        onCancel={handleCancelBatchDelete}
        onConfirm={handleConfirmBatchDelete}
      />

      <SessionComparisonModal
        isOpen={compareTarget !== null}
        onClose={handleCloseCompare}
        sessions={scopedSessions}
        initialSessionAId={compareTarget?.a.id}
        initialSessionBId={compareTarget?.b.id}
      />

      <GameComparisonModal
        isOpen={compareGamesOpen}
        onClose={handleCloseCompareGames}
        sessions={sourceSessions}
        games={games}
        rangeLabel={rangeLabel}
      />

      <WrappedShareModal
        open={shareCardOpen}
        onClose={handleCloseShareCard}
        sessions={scopedSessions}
        games={games}
        title={t("activityWs.recap.period")}
        subtitle={rangeLabel}
        filename={`gameindex_activity_${range.startDate}_${range.endDate}`}
      />

      <ActivityImportModal
        open={importOpen}
        onClose={handleCloseImport}
        sessions={sessions}
        games={games}
        onOpenGame={openGame}
      />

      {linkTarget && (
        <LinkGameModal
          isOpen
          onClose={handleCloseLink}
          unlinkedGameId={linkTarget.id}
          unlinkedGameTitle={linkTarget.name}
          games={games}
          onLinked={handleLinkedGame}
        />
      )}

      {addTarget && (
        <AddActivityGameModal
          isOpen
          onClose={handleCloseAdd}
          unlinkedGameId={addTarget.id}
          unlinkedGameTitle={addTarget.name}
          onAdded={handleAddedGame}
        />
      )}
    </div>
  );
}
