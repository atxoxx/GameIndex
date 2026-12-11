// ModWorkspace — the shared shell behind both the main Mods page and the
// game-detail Mods subtab. Owns the workspace header, the tab strip and the
// active body, so the two surfaces can never drift apart.

import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import type { Game } from "../../../types/game";
import type { ModConflict, ModHealthReport, ModWorkspaceStats } from "../../../types/mods";
import ModManager from "../ModManager";
import Mo2Manager from "../Mo2Manager";
import ModsDiscoverView from "../discover/ModsDiscoverView";
import ModIssuesTab from "./ModIssuesTab";
import ModProfilesTab from "./ModProfilesTab";
import ModUpdatesTab from "./ModUpdatesTab";
import { getGamePresets } from "../ModPresetsModal";
import { useGameMods } from "../../../hooks/useGameMods";
import WorkspaceHeader, { type WorkspaceTab } from "./WorkspaceHeader";
import "./mods-workspace.css";

interface ModWorkspaceProps {
  game: Game;
  variant: "page" | "subtab";
  onChanged?: () => void;
  onModsSized?: (info: { totalBytes: number; folder?: string }) => void;
  /** Merged mod counts (DB rows + MO2-only mods) for the installed tab. */
  onStatsChange?: (gameId: string, stats: ModWorkspaceStats) => void;
  initialTab?: WorkspaceTab;
  /** Controlled tab, used by the page so the URL stays shareable. */
  tab?: WorkspaceTab;
  onTabChange?: (tab: WorkspaceTab) => void;
}

export default function ModWorkspace({
  game,
  variant,
  onChanged,
  onModsSized,
  onStatsChange,
  initialTab = "installed",
  tab: controlledTab,
  onTabChange,
}: ModWorkspaceProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [internalTab, setInternalTab] = useState<WorkspaceTab>(initialTab);
  const tab = controlledTab ?? internalTab;
  const [stats, setStats] = useState<ModWorkspaceStats | null>(null);
  const [conflicts, setConflicts] = useState<ModConflict[]>([]);
  const [health, setHealth] = useState<ModHealthReport | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  // One shared mods_list fetch for the workspace: Manager and Updates both
  // read this payload instead of fetching separately on every tab switch.
  const sharedMods = useGameMods(game);

  const presetCount = useMemo(() => getGamePresets(game.id).length, [game.id]);

  const setTab = useCallback(
    (next: WorkspaceTab) => {
      if (controlledTab === undefined) setInternalTab(next);
      onTabChange?.(next);
    },
    [controlledTab, onTabChange]
  );

  const refreshDiagnostics = useCallback(async () => {
    try {
      const [conflictList, healthReport] = await Promise.all([
        invoke<ModConflict[]>("mods_conflicts", { gameId: game.id }),
        invoke<ModHealthReport>("mods_health_check", { gameId: game.id }),
      ]);
      setConflicts(conflictList);
      setHealth(healthReport);
      setDiagnosticsError(null);
    } catch (err) {
      // Diagnostics failure must surface (counts would otherwise read as a
      // fake "no issues"), but it must not break the workspace itself.
      setDiagnosticsError(String(err));
    }
  }, [game.id]);

  useEffect(() => {
    void refreshDiagnostics();
  }, [refreshDiagnostics]);

  const reloadShared = sharedMods.reload;

  // Installed-tab stats describe the merged list the user sees (DB rows plus
  // MO2-only mods); forward them so the page rail can remember the counts
  // even when the DB overview cannot see MO2-only mods yet.
  const handleStats = useCallback(
    (stats: ModWorkspaceStats) => {
      setStats(stats);
      onStatsChange?.(game.id, stats);
    },
    [game.id, onStatsChange]
  );

  const handleChanged = useCallback(() => {
    void refreshDiagnostics();
    void reloadShared();
    onChanged?.();
  }, [refreshDiagnostics, onChanged, reloadShared]);

  const handleOpenFolder = () => {
    if (!game.modsFolder) return;
    invoke("open_folder", { path: game.modsFolder }).catch((e) =>
      showToast(String(e), "error")
    );
  };

  const healthIssues =
    (health?.findings.filter((f) => f.severity !== "info").length ?? 0);

  return (
    <div className={`mods-workspace mods-workspace--${variant}`}>
      <WorkspaceHeader
        game={game}
        variant={variant}
        tab={tab}
        onTabChange={setTab}
        stats={stats}
        presetCount={presetCount}
        conflictCount={conflicts.length}
        healthCount={healthIssues}
        onOpenFolder={game.modsFolder ? handleOpenFolder : undefined}
        onViewGamePage={variant === "page" ? () => navigate(`/library/${game.id}`) : undefined}
        onOpenDiscoverFull={
          variant === "subtab"
            ? () => navigate(`/mods/discover?gameId=${game.id}`)
            : undefined
        }
      />

      {diagnosticsError && (
        <div className="mods-diagnostics-warning" role="alert">
          <span>{t("mods.diagnosticsWarning", { error: diagnosticsError })}</span>
          <button type="button" onClick={() => void refreshDiagnostics()}>
            {t("mods.discover.retry")}
          </button>
        </div>
      )}

      <div className="mods-workspace__body" key={tab}>
        {tab === "installed" && (
          <ModManager
            key={game.id}
            game={game}
            onChanged={handleChanged}
            onModsSized={onModsSized}
            onStats={handleStats}
            hideMo2Switcher={variant === "page"}
            sharedMods={sharedMods}
          />
        )}

        {tab === "discover" && (

          <ModsDiscoverView key={game.id} game={game} variant="subtab" />
        )}

        {tab === "updates" && (
          <ModUpdatesTab
            game={game}
            onChanged={handleChanged}
            onStats={setStats}
            sharedMods={{
              mods: sharedMods.payload?.mods ?? [],
              loading: sharedMods.loading,
              reload: reloadShared,
            }}
          />
        )}

        {tab === "conflicts" && (
          <ModIssuesTab
            game={game}
            conflicts={conflicts}
            health={health}
            onRefresh={handleChanged}
            sharedMods={sharedMods.payload?.mods ?? null}
          />
        )}

        {tab === "profiles" && (
          <ModProfilesTab game={game} onChanged={handleChanged} />
        )}

        {tab === "mo2" && (
          <Mo2Manager game={game} onOpenPresets={() => setTab("profiles")} />
        )}
      </div>
    </div>
  );
}
