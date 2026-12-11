// Main "Mods" page — a games rail on the left and the shared ModWorkspace on
// the right, with a quiet stat band that doubles as navigation. The selected
// game and workspace tab live in the URL so a view can be shared or refreshed.

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { useGames } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { usePresence } from "../../context/PresenceContext";
import {
  Boxes,
  Compass,
  Settings2,
} from "lucide-react";
import { Button, PageHeader } from "../../components/ui";
import { DocsHelpButton } from "../../components/docs/DocsHelp";
import PageWidget from "../../components/PageWidget";
import ModsCockpit from "../../components/mods/ModsCockpit";
import GameRail, { type RailFilter, type RailSort } from "../../components/mods/GameRail";
import ModWorkspace from "../../components/mods/workspace/ModWorkspace";
import type { WorkspaceTab } from "../../components/mods/workspace/WorkspaceHeader";
import type { ModsOverviewEntry, ModWorkspaceStats } from "../../types/mods";
import { gameDisplayName, type Game } from "../../types/game";
import "../../styles/page-mods.css";
import "../../styles/page-mods-workspace-v2.css";
import "../../components/mods/discover/mods-discover.css";

const TABS: WorkspaceTab[] = [
  "installed",
  "discover",
  "updates",
  "conflicts",
  "profiles",
  "mo2",
];

function formatStorage(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export default function ModsPage() {
  const { games, updateGame } = useGames();
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [overview, setOverview] = useState<Map<string, ModsOverviewEntry>>(new Map());
  const [overviewReady, setOverviewReady] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [overviewUpdatedAt, setOverviewUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [railFilter, setRailFilter] = useState<RailFilter>("all");
  const [railSort, setRailSort] = useState<RailSort>("mods");
  const [isRailCollapsed, setIsRailCollapsed] = useState(false);
  const { setModsGameName } = usePresence();

  // Counts reported by the workspace for the game being viewed. The DB
  // overview cannot see MO2-only mods (they live in the MO2 profile until a
  // rescan persists them), so overlay the merged counts the workspace header
  // shows — and keep them for the session so the rail/cockpit stay truthful
  // across overview refreshes.
  const [liveStats, setLiveStats] = useState<Map<string, ModWorkspaceStats>>(new Map());
  const rememberStats = useCallback((gameId: string, stats: ModWorkspaceStats) => {
    setLiveStats((prev) => {
      const existing = prev.get(gameId);
      if (
        existing &&
        existing.total === stats.total &&
        existing.enabled === stats.enabled &&
        existing.updates === stats.updates &&
        existing.sizeBytes === stats.sizeBytes
      ) {
        return prev;
      }
      const next = new Map(prev);
      next.set(gameId, stats);
      return next;
    });
  }, []);

  const effectiveOverview = useMemo(() => {
    if (liveStats.size === 0) return overview;
    const merged = new Map(overview);
    for (const [gameId, stats] of liveStats) {
      const base = merged.get(gameId);
      merged.set(gameId, {
        gameId,
        total: stats.total,
        enabled: stats.enabled,
        updates: stats.updates,
        engines: base?.engines ?? [],
        modsRoot: base?.modsRoot,
        totalSizeBytes: Math.max(base?.totalSizeBytes ?? 0, stats.sizeBytes),
      });
    }
    return merged;
  }, [overview, liveStats]);

  const gameParam = searchParams.get("game");
  const tabParam = searchParams.get("tab");
  const tab: WorkspaceTab = TABS.includes(tabParam as WorkspaceTab)
    ? (tabParam as WorkspaceTab)
    : "installed";

  const candidates = useMemo(
    () =>
      games
        .filter(
          (g) =>
            (g.installed !== false && (!!g.path || g.steamAppId != null)) ||
            (effectiveOverview.get(g.id)?.total ?? 0) > 0
        )
        .sort((a, b) => gameDisplayName(a).localeCompare(gameDisplayName(b))),
    [games, effectiveOverview]
  );

  const overviewRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshOverview = useCallback(() => {
    // The mount-time fetch can land while the backend is still booting
    // (commands refused or an empty first answer); without retries the rail
    // stayed at zero until a later focus/tab refresh. Retry a bounded
    // number of times: failures retry longer, empty answers only briefly.
    const emptyRetryDelays = [400, 800, 1600, 3000];
    const attempt = (attemptNo: number) => {
      setRefreshing(true);
      invoke<ModsOverviewEntry[]>("mods_overview")
        .then((rows) => {
          setOverview(new Map(rows.map((r) => [r.gameId, r])));
          setOverviewError(null);
          setOverviewUpdatedAt(Date.now());
          setOverviewReady(true);
          setRefreshing(false);
          if (rows.length === 0 && attemptNo < emptyRetryDelays.length) {
            overviewRetryTimer.current = setTimeout(
              () => attempt(attemptNo + 1),
              emptyRetryDelays[attemptNo],
            );
          }
        })
        .catch((err) => {
          if (attemptNo < 20) {
            overviewRetryTimer.current = setTimeout(() => attempt(attemptNo + 1), 500);
            return;
          }
          // Keep any previous overview; never fake "0 mods" on failure.
          setOverviewError(String(err));
          setOverviewReady(true);
          setRefreshing(false);
        });
    };
    attempt(0);
  }, []);

  useEffect(
    () => () => {
      if (overviewRetryTimer.current) clearTimeout(overviewRetryTimer.current);
    },
    [],
  );


  useEffect(() => {
    refreshOverview();
  }, [refreshOverview]);

  // Refresh when the window regains focus (external mod edits on disk) and
  // whenever the workspace tab switches (tab mount).
  useEffect(() => {
    const onFocus = () => refreshOverview();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshOverview]);

  const firstTabRef = useRef(true);
  useEffect(() => {
    if (firstTabRef.current) {
      firstTabRef.current = false;
      return;
    }
    refreshOverview();
  }, [tab, refreshOverview]);

  const globalStats = useMemo(() => {
    let moddedGames = 0;
    let totalMods = 0;
    let enabledMods = 0;
    let totalUpdates = 0;
    let totalStorageBytes = 0;

    for (const g of candidates) {
      const entry = effectiveOverview.get(g.id);
      if (entry && entry.total > 0) {
        moddedGames++;
        totalMods += entry.total;
        enabledMods += entry.enabled;
        totalUpdates += entry.updates;
      }
      totalStorageBytes += entry?.totalSizeBytes ?? g.modsSizeBytes ?? 0;
    }

    const activeRatio = totalMods > 0 ? Math.round((enabledMods / totalMods) * 100) : 0;

    return { moddedGames, totalMods, enabledMods, activeRatio, totalUpdates, totalStorageBytes };
  }, [candidates, effectiveOverview]);

  const selectedGame: Game | null = useMemo(() => {
    if (gameParam) {
      const hit = games.find((g) => g.id === gameParam);
      if (hit) return hit;
    }
    const withMods = candidates.find((g) => (effectiveOverview.get(g.id)?.total ?? 0) > 0);
    return withMods ?? candidates[0] ?? games[0] ?? null;
  }, [gameParam, games, candidates, effectiveOverview]);

  const selectedGameIdForModsSized = selectedGame?.id ?? null;
  const handleModsSized = useCallback(
    (info: { totalBytes: number; folder?: string }) => {
      if (!selectedGameIdForModsSized) return;
      updateGame(selectedGameIdForModsSized, {
        modsSizeBytes: info.totalBytes > 0 ? info.totalBytes : undefined,
        modsFolder: info.folder,
        modsDetectedAt:
          info.totalBytes > 0 ? new Date().toISOString() : undefined,
      });
    },
    [updateGame, selectedGameIdForModsSized]
  );

  // Canonicalise the URL once the default game resolves.
  useEffect(() => {
    if (!selectedGame || !overviewReady) return;
    if (gameParam === selectedGame.id) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("game", selectedGame.id);
        return next;
      },
      { replace: true }
    );
  }, [selectedGame, gameParam, overviewReady, setSearchParams]);

  const selectGame = useCallback(
    (id: string) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("game", id);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const setTab = useCallback(
    (next: WorkspaceTab) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          if (next === "installed") params.delete("tab");
          else params.set("tab", next);
          return params;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const handleToggleModdedFilter = useCallback(() => {
    setRailFilter((prev) => (prev === "modded" ? "all" : "modded"));
  }, []);
  const handleOpenUpdatesTab = useCallback(() => setTab("updates"), [setTab]);
  const handleFilterAll = useCallback(() => setRailFilter("all"), []);
  const handleToggleRailCollapsed = useCallback(() => {
    setIsRailCollapsed((v) => !v);
  }, []);

  // Every tab keeps the rail; only search expands the candidate pool when the
  // query is non-empty, so the default list stays "games we can mod". The
  // input paints immediately and the filtered/sorted rail lags behind while a
  // long library is typed into.
  const deferredSearch = useDeferredValue(search);
  const ordered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    let list = q ? games : candidates;

    if (railFilter === "modded") {
      list = list.filter((g) => (effectiveOverview.get(g.id)?.total ?? 0) > 0);
    } else if (railFilter === "updates") {
      list = list.filter((g) => (effectiveOverview.get(g.id)?.updates ?? 0) > 0);
    }

    if (q) {
      list = list.filter((g) => {
        if (
          gameDisplayName(g).toLowerCase().includes(q) ||
          g.name.toLowerCase().includes(q)
        )
          return true;
        if (g.platform.toLowerCase().includes(q)) return true;
        const engines = effectiveOverview.get(g.id)?.engines ?? [];
        return engines.some((e) => e.toLowerCase().includes(q));
      });
    }

    return [...list].sort((a, b) => {
      const aEntry = effectiveOverview.get(a.id);
      const bEntry = effectiveOverview.get(b.id);
      const aMods = aEntry?.total ?? 0;
      const bMods = bEntry?.total ?? 0;

      if (railSort === "mods") {
        if (aMods !== bMods) return bMods - aMods;
      } else if (railSort === "size") {
        const aSize = aEntry?.totalSizeBytes ?? a.modsSizeBytes ?? 0;
        const bSize = bEntry?.totalSizeBytes ?? b.modsSizeBytes ?? 0;
        if (aSize !== bSize) return bSize - aSize;
      }

      if ((aMods > 0) !== (bMods > 0)) return aMods > 0 ? -1 : 1;
      const ai = a.installed !== false && (!!a.path || a.steamAppId != null);
      const bi = b.installed !== false && (!!b.path || b.steamAppId != null);
      if (ai !== bi) return ai ? -1 : 1;
      return gameDisplayName(a).localeCompare(gameDisplayName(b));
    });
  }, [candidates, games, effectiveOverview, deferredSearch, railFilter, railSort]);

  useEffect(() => {
    setModsGameName(selectedGame ? gameDisplayName(selectedGame) : null);
  }, [selectedGame, setModsGameName]);

  return (
    <div className="mods-page mods-page--v2">
      <PageWidget page="mods" widget="modsHeader">
        <div className="ui-item-modsHeader">
          <PageHeader
            eyebrow={t("mods.eyebrow")}
            title={t("mods.title")}
            description={t("mods.subtitle")}
            actions={
              <>
                <DocsHelpButton
                  articleId={tab === "discover" ? "mods-discover" : "mods"}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<Compass size={14} />}
                  onClick={() =>
                    navigate(
                      selectedGame
                        ? `/mods/discover?gameId=${selectedGame.id}`
                        : "/mods/discover"
                    )
                  }
                >
                  {t("mods.discover.title")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<Settings2 size={14} />}
                  onClick={() => navigate("/settings/integrations?section=section-mods")}
                >
                  {t("mods.openSettings")}
                </Button>
              </>
            }
          />
        </div>
      </PageWidget>

      {overviewError && (
        <div className="mods-overview-error" role="alert">
          <span>{t("mods.overviewLoadFailed", { error: overviewError })}</span>
          <Button variant="secondary" size="sm" onClick={refreshOverview} disabled={refreshing}>
            {t("mods.discover.retry")}
          </Button>
        </div>
      )}
      {overviewUpdatedAt && !overviewError && (
        <p className="mods-overview-updated">
          {t("mods.updatedAt", { time: new Date(overviewUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })}
        </p>
      )}

      {candidates.length > 0 && (
        <PageWidget page="mods" widget="modsCockpit">
          <div className="ui-item-modsCockpit mods-v2-cockpit">
            <ModsCockpit
              moddedGames={globalStats.moddedGames}
              totalGames={candidates.length}
              totalMods={globalStats.totalMods}
              enabledMods={globalStats.enabledMods}
              activeRatio={globalStats.activeRatio}
              updates={globalStats.totalUpdates}
              storageLabel={formatStorage(globalStats.totalStorageBytes)}
              onToggleModded={handleToggleModdedFilter}
              onOpenUpdates={handleOpenUpdatesTab}
              onFilterAll={handleFilterAll}
            />
          </div>
        </PageWidget>
      )}

      {candidates.length === 0 ? (
        <div className="mods-empty ui-item-modsWorkspace">
          <div className="mods-empty-glyph">
            <Boxes size={44} strokeWidth={1.5} />
          </div>
          <h3>{t("mods.noGames")}</h3>
          <p>{t("mods.noGamesHint")}</p>
          <div className="mods-empty-actions">
            {games.length > 0 ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => navigate("/mods/discover")}
                >
                  {t("mods.redetectSources")}
                </Button>
                <Button variant="secondary" size="sm" onClick={refreshOverview} disabled={refreshing}>
                  {t("mods.refreshOverview")}
                </Button>
              </>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => navigate("/library")}>
                {t("nav.library")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className={`mods-page__split${isRailCollapsed ? " is-rail-collapsed" : ""}`}>
          <PageWidget page="mods" widget="modsRail">
            <div className="ui-item-modsRail">
              <GameRail
                games={ordered}
                totalGames={candidates.length}
                overview={effectiveOverview}
                selectedGameId={selectedGame?.id ?? null}
                onSelect={selectGame}
                search={search}
                onSearchChange={setSearch}
                filter={railFilter}
                onFilterChange={setRailFilter}
                sort={railSort}
                onSortChange={setRailSort}
                moddedCount={globalStats.moddedGames}
                updatesCount={globalStats.totalUpdates}
                refreshing={refreshing}
                onRefresh={refreshOverview}
                collapsed={isRailCollapsed}
                onToggleCollapsed={handleToggleRailCollapsed}
              />
            </div>
          </PageWidget>

          <PageWidget page="mods" widget="modsWorkspace">
            <div className="ui-item-modsWorkspace mods-page__workspace">
              {selectedGame ? (
                <ModWorkspace
                  key={selectedGame.id}
                  game={selectedGame}
                  variant="page"
                  tab={tab}
                  onTabChange={setTab}
                  onChanged={refreshOverview}
                  onStatsChange={rememberStats}
                  onModsSized={handleModsSized}
                />
              ) : (
                <div className="mods-detail-empty">{t("mods.selectGame")}</div>
              )}
            </div>
          </PageWidget>
        </div>
      )}
    </div>
  );
}
