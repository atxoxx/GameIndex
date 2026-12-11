import { useState, useMemo, useDeferredValue, useEffect, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import "../styles/page-achievements.css";
import "../styles/achievements.css";
import { useAchievementOverview, useAchievementActions, useAchievementDetails, useAchievementSync } from "../context/AchievementContext";
import { useGames } from "../context/GameContext";
import { useToast } from "../context/ToastContext";
import { useLanguage } from "../context/LanguageContext";
import { usePersistedState } from "../hooks/usePersistedState";
import {
  type AchievementRarity,
  type AchievementSource,
  gameDisplayName,
} from "../types/game";
import {
  ACHIEVEMENT_SOURCES,
} from "../components/achievements/AchievementSourceBadge";
import { PageHeader, Skeleton } from "../components/ui";
import type { Game } from "../types/game";
import { DocsHelpButton } from "../components/docs/DocsHelp";
import PageWidget from "../components/PageWidget";
import { formatDate } from "../utils/localeFormat";

import type { MonthlyActivityItem } from "../components/achievements/achievementUtils";
import AchievementsSummaryHero from "../components/achievements/AchievementsSummaryHero";
import AchievementsRarityChart from "../components/achievements/AchievementsRarityChart";
import AchievementsActivityChart from "../components/achievements/AchievementsActivityChart";
import AchievementsAlmostDoneShelf, {
  type AlmostDoneGameItem,
} from "../components/achievements/AchievementsAlmostDoneShelf";
import AchievementsRecentFeed, {
  type RecentAchievementFeedItem,
} from "../components/achievements/AchievementsRecentFeed";
import AchievementGameList from "../components/achievements/AchievementGameList";

type CompletionFilter = "all" | "perfect" | "in_progress" | "almost_done" | "not_started";
type SortBy = "completion" | "gamerscore" | "name" | "total" | "recent";
type SourceFilter = "all" | AchievementSource;
type ViewMode = "grid" | "list";

/** Stable fallback so memoised cards keep their `rarity` prop identity. */
const EMPTY_RARITY: Record<AchievementRarity, number> = {
  common: 0,
  uncommon: 0,
  rare: 0,
  ultra_rare: 0,
};

export default function AchievementsPage() {
  const { games } = useGames();
  const {
    summaries,
    stats: achStats,
    monthly: overviewMonthly,
    recentUnlocks,
  } = useAchievementOverview();
  const { links } = useAchievementDetails();
  const {
    syncAllAchievements,
    syncRetroAchievements,
    syncManualAchievements,
    syncGameAchievements,
  } = useAchievementActions();
  const { isSyncing, syncProgress } = useAchievementSync();
  const { showToast } = useToast();
  const { t, language } = useLanguage();
  const navigate = useNavigate();

  const [completionFilter, setCompletionFilter] = usePersistedState<CompletionFilter>(
    "gamelib.achievements_page.completion_filter_v1",
    "all",
    ["all", "perfect", "in_progress", "almost_done", "not_started"]
  );
  const [sourceFilter, setSourceFilter] = usePersistedState<SourceFilter>(
    "gamelib.achievements_page.source_filter_v1",
    "all",
    ["all", ...ACHIEVEMENT_SOURCES]
  );
  const [sortBy, setSortBy] = usePersistedState<SortBy>(
    "gamelib.achievements_page.sort_v1",
    "completion",
    ["completion", "gamerscore", "name", "total", "recent"]
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [syncFailures, setSyncFailures] = useState<{ label: string; error: string }[]>([]);
  const [retroProgress, setRetroProgress] = useState<{ current: number; total: number; name: string } | null>(null);
  const syncCancelRef = useRef(false);
  const [overviewSettled, setOverviewSettled] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setOverviewSettled(true), 700);
    return () => window.clearTimeout(id);
  }, []);
  useEffect(() => {
    if (achStats) setOverviewSettled(true);
  }, [achStats]);
  // The search pass decorates and names every game with achievements; defer
  // it so the typed character paints before the filter/sort runs.
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [viewMode, setViewMode] = usePersistedState<ViewMode>("gamelib.achievements_page.view_mode_v1", "grid", ["grid", "list"]);
  const [bulkSyncing, setBulkSyncing] = useState(false);

  // Aggregate gamerscore points across the library (backend-computed).
  const gamerscore = useMemo(() => {
    const earned = achStats?.gamerscoreEarned ?? 0;
    const total = achStats?.gamerscoreTotal ?? 0;
    return { earned, total, pct: total > 0 ? Math.round((earned / total) * 100) : 0 };
  }, [achStats]);

  // Build enriched base game list from the backend-computed summaries (only
  // recomputed when the library or the summary map changes).
  const baseAchievementGames = useMemo(() => {
    return games
      .filter(
        (g) =>
          g.steamAppId ||
          summaries[g.id] ||
          g.gogGameId ||
          g.epicNamespace ||
          g.emulatorId ||
          g.romPath ||
          (links[g.id]?.length ?? 0) > 0
      )
      .map((g) => {
        const data = summaries[g.id];
        return {
          game: g,
          data,
          total: data?.total ?? 0,
          unlocked: data?.unlocked ?? 0,
          pct: data && data.total > 0 ? Math.round((data.unlocked / data.total) * 100) : 0,
          pointsEarned: data?.pointsEarned ?? 0,
          pointsTotal: data?.pointsTotal ?? 0,
          lastSynced: data?.lastSynced ?? 0,
          source: data?.source ?? "steam",
          rarity: data?.rarity ?? EMPTY_RARITY,
        };
      });
  }, [games, summaries, links]);

  // Filtered & sorted games (fast, without re-analyzing raw achievement arrays)
  const gamesWithAchievements = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    // Decorate once: gameDisplayName is non-trivial, so compute it per game
    // up front instead of inside the name-sort comparator, which would run
    // it in O(n log n) comparison pairs.
    const decorated = baseAchievementGames
      .map((item) => ({ item, name: gameDisplayName(item.game) }))
      .filter(({ item, name }) => {
        if (q && !name.toLowerCase().includes(q)) {
          return false;
        }
        // Source is a second axis, so it has to narrow the status buckets
        // instead of being skipped by their early returns.
        if (sourceFilter !== "all" && item.source !== sourceFilter) return false;
        if (completionFilter === "perfect") return item.pct === 100 && item.total > 0;
        if (completionFilter === "almost_done") return item.pct >= 70 && item.pct < 100 && item.total > 0;
        if (completionFilter === "in_progress") return item.unlocked > 0 && item.pct < 100;
        if (completionFilter === "not_started") return item.unlocked === 0 || !item.data;
        return true;
      });
    if (sortBy === "name") {
      decorated.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sortBy === "completion") {
      decorated.sort((a, b) => b.item.pct - a.item.pct || b.item.unlocked - a.item.unlocked);
    } else if (sortBy === "gamerscore") {
      decorated.sort((a, b) => b.item.pointsEarned - a.item.pointsEarned || b.item.pointsTotal - a.item.pointsTotal);
    } else if (sortBy === "total") {
      decorated.sort((a, b) => b.item.total - a.item.total);
    } else if (sortBy === "recent") {
      decorated.sort((a, b) => b.item.lastSynced - a.item.lastSynced);
    }
    return decorated.map((d) => d.item);
  }, [baseAchievementGames, completionFilter, sourceFilter, sortBy, deferredSearchQuery]);

  // Aggregate stats (backend-computed).
  const stats = useMemo(() => ({
    totalAchievements: achStats?.total ?? 0,
    totalUnlocked: achStats?.unlocked ?? 0,
    overallPct: achStats?.overallPct ?? 0,
    perfectGames: achStats?.perfectGames ?? 0,
    gamesWithData: achStats?.gamesWithData ?? 0,
    avgCompletion: achStats?.avgCompletion ?? 0,
  }), [achStats]);

  // Unlocked achievement counts per source (backend-computed).
  const bySource = useMemo((): Record<AchievementSource, number> => ({
    steam: achStats?.bySource.steam ?? 0,
    retro: achStats?.bySource.retro ?? 0,
    manual: achStats?.bySource.manual ?? 0,
    gog: achStats?.bySource.gog ?? 0,
    epic: achStats?.bySource.epic ?? 0,
  }), [achStats]);

  const bySourceTotal = useMemo(
    () => ACHIEVEMENT_SOURCES.reduce((sum, s) => sum + bySource[s], 0),
    [bySource]
  );

  // Rarity distribution across all achievements (backend-computed).
  const rarityTotal = achStats?.rarityTotal ?? {
    common: 0,
    uncommon: 0,
    rare: 0,
    ultra_rare: 0,
  };
  const rarityUnlocked = achStats?.rarityUnlocked ?? {
    common: 0,
    uncommon: 0,
    rare: 0,
    ultra_rare: 0,
  };

  // Monthly unlock activity — the backend ships monthKey/count/points; the
  // chart needs localized labels, so derive them here.
  const monthlyActivity = useMemo<MonthlyActivityItem[]>(() => {
    return overviewMonthly.map((m) => {
      const [year, month] = m.monthKey.split("-");
      const d = new Date(Number(year), Number(month) - 1, 1);
      return {
        monthKey: m.monthKey,
        label: formatDate(d, language, { month: "short", year: "numeric" }),
        shortLabel: formatDate(d, language, { month: "short" }),
        count: m.count,
        points: m.points,
      };
    });
  }, [overviewMonthly, language]);

  // Almost Done games (>= 70% and < 100%)
  const almostDoneGames = useMemo<AlmostDoneGameItem[]>(() => {
    const list: AlmostDoneGameItem[] = [];
    for (const g of games) {
      const data = summaries[g.id];
      if (data && data.total > 0) {
        const pct = Math.round((data.unlocked / data.total) * 100);
        if (pct >= 70 && pct < 100) {
          list.push({
            game: g,
            total: data.total,
            unlocked: data.unlocked,
            pct,
            remaining: data.total - data.unlocked,
            source: data.source ?? "steam",
          });
        }
      }
    }
    return list.sort((a, b) => b.pct - a.pct).slice(0, 8);
  }, [games, summaries]);

  // Recent achievements (backend-computed, newest first).
  const recentAchievements = useMemo<RecentAchievementFeedItem[]>(() => {
    const gameMap = new Map<string, (typeof games)[0]>();
    for (const g of games) gameMap.set(g.id, g);

    return recentUnlocks.slice(0, 16).map((r) => {
      const game = gameMap.get(r.gameId);
      return {
        achievement: r.achievement,
        game,
        gameId: r.gameId,
        gameCover: game?.coverArtUrl,
      };
    });
  }, [recentUnlocks, games]);

  /**
   * Sync All — Steam + non-Steam sources in parallel lanes
   */
  async function handleSyncAll() {
    const steamGames = games.filter((g) => g.steamAppId && g.platform === "Steam");
    const retroGames = games.filter((g) => g.emulatorId || g.romPath);
    const manualGames = games.filter((g) =>
      (links[g.id] ?? []).some((l) => l.source === "manual")
    );

    let total = 0;
    const failures: { label: string; error: string }[] = [];
    const run = async (label: string, fn: () => Promise<unknown>) => {
      total++;
      try {
        await fn();
      } catch (err) {
        failures.push({ label, error: String(err) });
        console.warn(`[AchievementsPage] ${label} sync failed:`, err);
      }
    };

    syncCancelRef.current = false;
    setSyncFailures([]);
    setBulkSyncing(true);
    try {
      if (steamGames.length > 0 && !syncCancelRef.current) {
        await run("Steam", () => syncAllAchievements(games));
      }
      // Retro sync is sequential and frontend-driven: show progress + allow cancel.
      for (let i = 0; i < retroGames.length; i += 1) {
        if (syncCancelRef.current) break;
        const g = retroGames[i];
        setRetroProgress({ current: i + 1, total: retroGames.length, name: g.name });
        await run(`Retro (${g.name})`, () => syncRetroAchievements(g.id));
      }
      setRetroProgress(null);
      if (manualGames.length > 0 && !syncCancelRef.current) {
        await run("Manual", () =>
          Promise.all(manualGames.map((g) => syncManualAchievements(g.id)))
        );
      }
    } finally {
      setBulkSyncing(false);
      setRetroProgress(null);
    }

    const failed = failures.length;
    if (failed > 0) setSyncFailures(failures);
    if (syncCancelRef.current) {
      showToast(t("achievementsPage.syncCancelled", { failed, plural: failed === 1 ? "" : "s" }), "warning");
    } else if (total === 0 || failed === 0) {
      showToast(t("achievements.allSynced"), "success");
    } else if (failed === total) {
      showToast(
        t("achievements.syncFailed", { error: failures[0]?.error ?? t("achievements.unknownError") }),
        "error"
      );
    } else {
      showToast(t("achievementsPage.syncPartial", { failed }), "warning");
    }
  }

  const handleResyncGame = useCallback(
    async (game: Game) => {
      try {
        if (game.emulatorId || game.romPath) {
          await syncRetroAchievements(game.id);
        } else if ((links[game.id] ?? []).some((l) => l.source === "manual")) {
          await syncManualAchievements(game.id);
        } else if (game.steamAppId) {
          await syncGameAchievements(game.id, game.steamAppId);
        } else {
          showToast(t("achievementsPage.noSourceLinked"), "warning");
          return;
        }
        showToast(t("achievementsPage.syncedGame", { name: gameDisplayName(game) }), "success");
      } catch (err) {
        showToast(String(err), "error");
      }
    },
    [links, syncGameAchievements, syncManualAchievements, syncRetroAchievements, showToast, t]
  );

  const syncing = isSyncing || bulkSyncing;
  // The empty state has to distinguish "nothing to show" from "nothing matches
  // what you filtered down to" — and offer a way back from the latter.
  const hasActiveFilters =
    searchQuery.trim() !== "" || completionFilter !== "all" || sourceFilter !== "all";

  return (
    <div className="achievements-page page">
      {/* Page header */}
      <PageWidget page="achievements" widget="achievementsHeader">
      <div className="ui-item-achievementsHeader">
        <PageHeader
          eyebrow={t("achievementsPage.yourProgress")}
          title={t("achievements.title")}
          icon={
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="24" height="24">
              <circle cx="12" cy="8" r="6" />
              <path d="M15.477 12.89L17 22l-5-3-5 3 1.523-9.11" />
            </svg>
          }
          actions={
            <>
              <DocsHelpButton articleId="achievements" />
              <button
                className="achievements-sync-btn"
              onClick={handleSyncAll}
              disabled={syncing}
            >
              {syncing ? (
                <>
                  <span className="achievements-spinner" />
                  {syncProgress
                    ? t("achievementsPage.syncingProgress", { current: syncProgress.current, total: syncProgress.total })
                    : t("achievements.syncing")}
                </>
              ) : (
                <>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="14" height="14">
                    <polyline points="23 4 23 10 17 10" />
                    <polyline points="1 20 1 14 7 14" />
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                  </svg>
                  {t("achievementsPage.syncAll")}
                </>
              )}
              </button>
              {bulkSyncing && (
                <button
                  type="button"
                  className="achievements-sync-btn achievements-sync-btn--cancel"
                  onClick={() => {
                    syncCancelRef.current = true;
                  }}
                >
                  {t("achievementsPage.cancelSync")}
                </button>
              )}
            </>
          }
        />
      </div>
      </PageWidget>

      {retroProgress && (
        <p className="ach-sync-progress" role="status" aria-live="polite">
          {t("achievementsPage.syncingRetro", { current: retroProgress.current, total: retroProgress.total, name: retroProgress.name })}
        </p>
      )}

      {syncFailures.length > 0 && (
        <div className="ach-sync-failures" role="alert">
          <strong>{t("achievementsPage.someSourcesFailed")}</strong>
          <ul>
            {syncFailures.map((f, i) => (
              <li key={`${f.label}-${i}`}>
                {f.label}: {f.error}
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => setSyncFailures([])} aria-label={t("toast.dismiss")}>
            {t("toast.dismiss")}
          </button>
        </div>
      )}

      {/* Hero Summary & Gamerscore Panel */}
      <PageWidget page="achievements" widget="achievementsHero">
      <div className="ui-item-achievementsHero">
        <AchievementsSummaryHero gamerscore={gamerscore} stats={stats} />
      </div>
      </PageWidget>

      {/* Visual Analytics Grid: Rarity Distribution + Monthly Activity + Source Breakdown + Shelves */}
      <PageWidget page="achievements" widget="dashboard">
      <div className="ui-complete-only ui-item-dashboard" style={{ display: "contents" }}>
        {stats.totalAchievements > 0 && (
          <PageWidget page="achievements" widget="achievementsCharts">
          <div className="achievements-analytics-grid ui-item-achievementsCharts">
            <AchievementsRarityChart
              rarityTotal={rarityTotal}
              rarityUnlocked={rarityUnlocked}
              totalAchievements={stats.totalAchievements}
            />
            <AchievementsActivityChart activity={monthlyActivity} />
          </div>
          </PageWidget>
        )}

        {/* Source Platform Breakdown */}
        {bySourceTotal > 0 && (
          <PageWidget page="achievements" widget="achievementsSourceBreakdown">
          <div className="ach-card-section ach-source-breakdown-section ui-item-achievementsSourceBreakdown">
            <div className="ach-card-section-head">
              <h3 className="achievements-section-title">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <line x1="8" y1="21" x2="16" y2="21" />
                  <line x1="12" y1="17" x2="12" y2="21" />
                </svg>
                {t("achievementsPage.achievementsBySource")}
              </h3>
            </div>
            <div className="achievements-bysource-bar-wrap">
              <div className="achievements-bysource-bar">
                {ACHIEVEMENT_SOURCES.map((src) => {
                  const count = bySource[src];
                  if (count === 0) return null;
                  return (
                    <div
                      key={src}
                      className="ach-bysource-segment"
                      data-source={src}
                      style={{ width: `${(count / bySourceTotal) * 100}%` }}
                      title={`${t(`achievements.source.${src}`)}: ${count} (${Math.round((count / bySourceTotal) * 100)}%)`}
                    />
                  );
                })}
              </div>
              <div className="achievements-bysource-legend">
                {ACHIEVEMENT_SOURCES.map((src) => (
                  <button
                    type="button"
                    key={src}
                    className={`ach-bysource-item ${sourceFilter === src ? "active" : ""}`}
                    data-source={src}
                    onClick={() => setSourceFilter(sourceFilter === src ? "all" : src)}
                  >
                    {t(`achievements.source.${src}`)} ({bySource[src]})
                  </button>
                ))}
              </div>
            </div>
          </div>
          </PageWidget>
        )}

        {/* Almost Done / Next Up Shelf & Recent Feed */}
        {(almostDoneGames.length > 0 || recentAchievements.length > 0) && (
          <PageWidget page="achievements" widget="achievementsShelves">
          <div className="ui-item-achievementsShelves" style={{ display: "flex", flexDirection: "column", gap: "var(--space-xl)" }}>
            {almostDoneGames.length > 0 && (
              <AchievementsAlmostDoneShelf games={almostDoneGames} />
            )}
            {recentAchievements.length > 0 && (
              <AchievementsRecentFeed recentAchievements={recentAchievements} />
            )}
          </div>
          </PageWidget>
        )}
      </div>
      </PageWidget>

      {/* Games List / Leaderboard Section */}
      <PageWidget page="achievements" widget="achievementsList">
      <div className="achievements-games-section ui-item-achievementsList">
        <div className="ach-section-header-row">
          <div className="ach-section-title-group">
            <h3 className="achievements-section-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                <rect x="2" y="7" width="20" height="14" rx="2" ry="2" />
                <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
              </svg>
              {t("achievementsPage.games")}
            </h3>
            <span className="ach-section-count">
              ({gamesWithAchievements.length})
            </span>
          </div>

          {/* View Mode Switcher */}
          <div className="ach-view-mode-toggle" role="group" aria-label={t("achievements.viewMode")}>
            <button
              type="button"
              className={`ach-view-btn ${viewMode === "grid" ? "active" : ""}`}
              onClick={() => setViewMode("grid")}
              title={t("achievementsPage.viewGrid")}
              aria-pressed={viewMode === "grid"}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="15" height="15">
                <rect x="3" y="3" width="7" height="7" />
                <rect x="14" y="3" width="7" height="7" />
                <rect x="14" y="14" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" />
              </svg>
            </button>
            <button
              type="button"
              className={`ach-view-btn ${viewMode === "list" ? "active" : ""}`}
              onClick={() => setViewMode("list")}
              title={t("achievementsPage.viewList")}
              aria-pressed={viewMode === "list"}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="15" height="15">
                <line x1="8" y1="6" x2="21" y2="6" />
                <line x1="8" y1="12" x2="21" y2="12" />
                <line x1="8" y1="18" x2="21" y2="18" />
                <line x1="3" y1="6" x2="3.01" y2="6" />
                <line x1="3" y1="12" x2="3.01" y2="12" />
                <line x1="3" y1="18" x2="3.01" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        {/* Toolbar: Filters, Search, Sort */}
        <div className="achievements-toolbar">
          {/* Status Filter Dropdown */}
          <div className="achievements-sort">
            <label className="achievements-sort-label">{t("library.filter.status")}</label>
            <div className="achievements-sort-control">
              <select
                value={completionFilter}
                onChange={(e) => setCompletionFilter(e.target.value as CompletionFilter)}
                className="achievements-sort-select"
                aria-label={t("library.filter.status")}
              >
                <option value="all">{t("common.all")}</option>
                <option value="perfect">{t("achievementsPage.filterPerfect")}</option>
                <option value="in_progress">{t("achievementsPage.filterInProgress")}</option>
                <option value="almost_done">{t("achievementsPage.filterAlmostDone")}</option>
                <option value="not_started">{t("achievementsPage.filterNotStarted")}</option>
              </select>
              <svg
                className="achievements-sort-chevron"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </div>
          </div>

          {/* Source Filter Dropdown */}
          <div className="achievements-sort">
            <label className="achievements-sort-label">{t("library.filter.source")}</label>
            <div className="achievements-sort-control">
              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value as SourceFilter)}
                className="achievements-sort-select"
                aria-label={t("library.filter.source")}
              >
                <option value="all">{t("achievements.source.all")}</option>
                {ACHIEVEMENT_SOURCES.map((src) => (
                  <option key={src} value={src}>
                    {t(`achievements.source.${src}`)}
                  </option>
                ))}
              </select>
              <svg
                className="achievements-sort-chevron"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </div>
          </div>

          {/* Search bar */}
          <div className="achievements-search-wrap">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              className="achievements-search-input"
              placeholder={t("achievements.searchPlaceholder")}
              aria-label={t("achievements.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {/* Sort dropdown */}
          <div className="achievements-sort">
            <label className="achievements-sort-label">{t("achievementsPage.sort")}</label>
            <div className="achievements-sort-control">
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
                className="achievements-sort-select"
                aria-label={t("achievementsPage.sort")}
              >
                <option value="completion">{t("achievementsPage.completionPct")}</option>
                <option value="gamerscore">{t("achievementsPage.sortGamerscore")}</option>
                <option value="name">{t("achievementsPage.name")}</option>
                <option value="total">{t("achievementsPage.totalAchievements")}</option>
                <option value="recent">{t("achievementsPage.recentlySynced")}</option>
              </select>
              <svg
                className="achievements-sort-chevron"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </div>
          </div>
        </div>

        {/* Games display: Grid or List */}
        {!overviewSettled && stats.totalAchievements === 0 && gamesWithAchievements.length === 0 ? (
          <div className="ach-loading-skeleton" role="status" aria-label={t("achievements.loading")}>
            <Skeleton shape="rect" height="180px" />
            <Skeleton shape="rect" height="180px" />
            <Skeleton shape="rect" height="180px" />
          </div>
        ) : (
          <AchievementGameList
            items={gamesWithAchievements}
            viewMode={viewMode}
            resetKey={`${completionFilter}:${sourceFilter}:${sortBy}:${deferredSearchQuery}:${viewMode}`}
            onResync={handleResyncGame}
          />
        )}

        {gamesWithAchievements.length === 0 && (
          <div className="achievements-no-results" role="status">
            <div className="ach-no-results-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="40" height="40">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </div>
            <h4>{hasActiveFilters ? t("achievements.noMatchSearch") : t("achievementsPage.noGames")}</h4>
            {!hasActiveFilters && overviewSettled && (
              <div className="ach-first-run-actions">
                <button type="button" className="achievements-btn achievements-btn--primary" onClick={() => void handleSyncAll()} disabled={syncing}>
                  {t("achievementsPage.syncNow")}
                </button>
                <button type="button" className="achievements-btn achievements-btn--secondary" onClick={() => navigate("/settings")}>
                  {t("achievementsPage.linkSourceSettings")}
                </button>
              </div>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                className="achievements-btn achievements-btn--secondary"
                onClick={() => {
                  setSearchQuery("");
                  setCompletionFilter("all");
                  setSourceFilter("all");
                }}
              >
                {t("common.reset")}
              </button>
            )}
          </div>
        )}
      </div>
      </PageWidget>
    </div>
  );
}
