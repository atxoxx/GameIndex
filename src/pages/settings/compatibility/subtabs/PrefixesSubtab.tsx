import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  Archive,
  ArchiveRestore,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  HardDrive,
  Layers,
  Loader2,
  Package,
  Plus,
  Power,
  RefreshCw,
  Search,
  Sliders,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";

import { useLanguage } from "../../../../context/LanguageContext";
import { useToast } from "../../../../context/ToastContext";
import { formatDate } from "../../../../utils/localeFormat";
import { Button, Badge, ConfirmModal } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { formatBytes, QUICK_WINETRICKS_PACKAGES, type WinePrefixInfo } from "../types";
import { useCompatibility } from "../CompatibilityContext";

// ── Prefix health check / repair (mirror of `prefixHealth.ts` IPC shapes) ──
// Labels are plain English on purpose, like the existing "Packages" button
// in this file; the backend detail strings are already in plain words.

type PrefixHealthStatus = "healthy" | "needs_attention" | "broken";

interface PrefixHealthCheckItem {
  id: string;
  label: string;
  status: "ok" | "warning" | "error";
  detail: string;
}

interface PrefixHealthReport {
  prefixPath: string;
  status: PrefixHealthStatus;
  layout: "proton" | "wine";
  arch: string | null;
  isProton: boolean;
  runnerPath: string | null;
  winebootPath: string | null;
  repairable: boolean;
  checkedAt: number;
  checks: PrefixHealthCheckItem[];
}

interface PrefixRepairOutcome {
  prefixPath: string;
  success: boolean;
  timedOut: boolean;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  runnerPath: string | null;
  winebootPath: string | null;
  command: string;
  output: string;
  outputTruncated: boolean;
  before: PrefixHealthReport;
  after: PrefixHealthReport;
}

function healthStatusLabel(status: PrefixHealthStatus): string {
  return status === "healthy" ? "Healthy" : status === "broken" ? "Broken" : "Needs attention";
}

function healthStatusVariant(status: PrefixHealthStatus): "success" | "warning" | "danger" {
  return status === "healthy" ? "success" : status === "broken" ? "danger" : "warning";
}

// ── Prefix backup / restore (mirror of `prefixBackup.ts` IPC shapes) ──────
// Plain-English labels on purpose, like "Packages" and the health buttons
// above; add i18n keys later if these strings move.

interface PrefixBackupProgressPayload {
  phase: string;
  percent: number;
  filesDone: number;
  totalFiles: number;
  bytesDone: number;
  totalBytes: number;
  message: string;
}

interface PrefixBackupInspectResult {
  archivePath: string;
  fileName: string;
  fileCount: number;
  totalBytes: number;
  prefixName: string | null;
  createdAt: number | null;
  suggestedPrefixName: string;
  hasManifest: boolean;
  targetPath: string | null;
  targetExists: boolean;
  targetNonEmpty: boolean;
}

interface PrefixBackupOutcomeResult {
  prefixPath: string;
  prefixName: string;
  filePath: string;
  sizeBytes: number;
  fileCount: number;
  totalBytes: number;
  skippedFiles: number;
  createdAt: number;
}

interface PrefixRestoreOutcomeResult {
  archivePath: string;
  targetPath: string;
  prefixName: string | null;
  restoredFiles: number;
  restoredBytes: number;
}

export function PrefixesSubtab() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const {
    settings,
    runners,
    prefixes,
    loadingPrefixes,
    prefixSearch,
    prefixFilter,
    prefixSort,
    filteredPrefixes,
    totalPrefixStorage,
    healthyPrefixCount,
    win64Count,
    win32Count,
    createPrefixOpen,
    newPrefixName,
    newPrefixCustomPath,
    newPrefixPath,
    newPrefixArch,
    newPrefixRunner,
    creatingPrefix,
    duplicateTarget,
    duplicateName,
    duplicatingPrefix,
    deleteTarget,
    deletingPrefix,
    clearTarget,
    clearingPrefix,
    orphanPrefixes,
    loadingOrphans,
    orphanScanDone,
    orphanTotalBytes,
    orphanDeleteTarget,
    deletingOrphan,
    quickVerbsTarget,
    installingVerb,
    activeDropdownPrefixId,
    activeFolderDropdownId,
    killingWineserver,
    setPrefixSearch,
    setPrefixFilter,
    setPrefixSort,
    setCreatePrefixOpen,
    setNewPrefixName,
    setNewPrefixCustomPath,
    setNewPrefixPath,
    setNewPrefixArch,
    setNewPrefixRunner,
    setDuplicateTarget,
    setDuplicateName,
    setDeleteTarget,
    setClearTarget,
    setOrphanDeleteTarget,
    setQuickVerbsTarget,
    setActiveDropdownPrefixId,
    setActiveFolderDropdownId,
    fetchPrefixes,
    fetchOrphanPrefixes,
    handleKillAllWineservers,
    handleImportPrefix,
    handleOpenPrefixFolder,
    handleRunToolOnPrefix,
    handleSetDefaultPrefix,
    handleCreatePrefix,
    handleDuplicatePrefix,
    handleDeletePrefix,
    handleDeleteOrphanPrefix,
    handleClearPrefix,
    handleInstallVerb,
  } = useCompatibility();

  // ── Prefix health check / repair state ───────────────────────────────
  const [healthByPath, setHealthByPath] = useState<Record<string, PrefixHealthReport>>({});
  const [checkingPaths, setCheckingPaths] = useState<Record<string, true>>({});
  const [repairTarget, setRepairTarget] = useState<WinePrefixInfo | null>(null);
  const [repairingPath, setRepairingPath] = useState<string | null>(null);
  const [repairResult, setRepairResult] = useState<{
    prefixName: string;
    result: PrefixRepairOutcome;
  } | null>(null);

  const handleCheckHealth = async (prefix: WinePrefixInfo) => {
    setCheckingPaths((prev) => ({ ...prev, [prefix.path]: true }));
    try {
      const report = await invoke<PrefixHealthReport>("check_wine_prefix_health", {
        path: prefix.path,
        prefixPath: prefix.path,
        runnerPath: settings.defaultRunnerPath || null,
      });
      setHealthByPath((prev) => ({ ...prev, [prefix.path]: report }));
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setCheckingPaths((prev) => {
        const next = { ...prev };
        delete next[prefix.path];
        return next;
      });
    }
  };

  // Only reached from the Repair confirm modal — repair is never automatic.
  const handleRepairHealth = async () => {
    if (!repairTarget) return;
    const target = repairTarget;
    setRepairingPath(target.path);
    try {
      const result = await invoke<PrefixRepairOutcome>("repair_wine_prefix", {
        path: target.path,
        prefixPath: target.path,
        runnerPath: settings.defaultRunnerPath || null,
      });
      setHealthByPath((prev) => ({ ...prev, [target.path]: result.after }));
      setRepairResult({ prefixName: target.name, result });
      showToast(
        result.success
          ? `Prefix "${target.name}" repaired — wineboot finished successfully.`
          : `Repair of "${target.name}" did not finish cleanly — see the details.`,
        result.success ? "success" : "error",
      );
      fetchPrefixes();
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setRepairingPath(null);
      setRepairTarget(null);
    }
  };

  // ── Prefix backup / restore state ──────────────────────────────────────
  const [backupProgress, setBackupProgress] = useState<{ percent: number; message: string } | null>(null);
  const [backupBusyPrefixPath, setBackupBusyPrefixPath] = useState<string | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [cardRestore, setCardRestore] = useState<{
    prefix: WinePrefixInfo;
    archivePath: string;
    inspect: PrefixBackupInspectResult;
  } | null>(null);
  const [toolbarRestore, setToolbarRestore] = useState<{
    archivePath: string;
    inspect: PrefixBackupInspectResult;
    targetPath: string;
  } | null>(null);
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    archivePath: string;
    targetPath: string;
  } | null>(null);
  const busyWithBackupRestore = backupBusyPrefixPath !== null || restoreBusy;

  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | null = null;
    listen<PrefixBackupProgressPayload>("prefix-backup-progress", (event) => {
      if (cancelled) return;
      setBackupProgress({ percent: event.payload.percent, message: event.payload.message });
    })
      .then((un) => {
        if (cancelled) un();
        else unlisten = un;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  const pickPrefixBackupArchive = async (): Promise<string | null> => {
    try {
      const picked = await openDialog({
        directory: false,
        multiple: false,
        title: "Select a prefix backup archive",
        filters: [{ name: "Zip archive", extensions: ["zip"] }],
      });
      return typeof picked === "string" ? picked : null;
    } catch (err) {
      showToast(String(err), "error");
      return null;
    }
  };

  const handleBackupPrefix = async (prefix: WinePrefixInfo) => {
    if (busyWithBackupRestore) return;
    let picked: string | null = null;
    try {
      picked = await saveDialog({
        title: "Back up Wine prefix",
        defaultPath: `${prefix.name}-backup.zip`,
        filters: [{ name: "Zip archive", extensions: ["zip"] }],
      });
    } catch (err) {
      showToast(String(err), "error");
      return;
    }
    if (!picked) return;
    setBackupBusyPrefixPath(prefix.path);
    setBackupProgress({ percent: 0, message: `Backing up "${prefix.name}"…` });
    try {
      // The native save dialog already confirmed the destination/overwrite.
      const outcome = await invoke<PrefixBackupOutcomeResult>("backup_wine_prefix", {
        prefixPath: prefix.path,
        targetPath: picked,
        overwrite: true,
      });
      showToast(`Prefix backed up to ${outcome.filePath} (${formatBytes(outcome.sizeBytes)})`, "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setBackupBusyPrefixPath(null);
      setBackupProgress(null);
    }
  };

  // `confirmOverwrite` is set only after a confirm dialog in this file —
  // the backend refuses to replace a non-empty prefix without it.
  const doRestorePrefix = async (
    archivePath: string,
    targetPath: string,
    confirmOverwrite: boolean,
    registerAfter: boolean,
  ) => {
    setRestoreBusy(true);
    setBackupProgress({ percent: 0, message: "Restoring prefix…" });
    try {
      const outcome = await invoke<PrefixRestoreOutcomeResult>("restore_wine_prefix", {
        archivePath,
        targetPath,
        confirmOverwrite,
      });
      if (registerAfter) {
        await invoke("register_custom_prefix", { path: outcome.targetPath }).catch(() => {});
      }
      showToast(`Prefix restored to ${outcome.targetPath}`, "success");
      setCardRestore(null);
      setToolbarRestore(null);
      setPendingOverwrite(null);
      fetchPrefixes();
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setRestoreBusy(false);
      setBackupProgress(null);
    }
  };

  const handleRestoreIntoPrefix = async (prefix: WinePrefixInfo) => {
    if (busyWithBackupRestore) return;
    const archivePath = await pickPrefixBackupArchive();
    if (!archivePath) return;
    try {
      const inspect = await invoke<PrefixBackupInspectResult>("inspect_prefix_backup", {
        archivePath,
        targetPath: prefix.path,
      });
      setCardRestore({ prefix, archivePath, inspect });
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleToolbarRestoreStart = async () => {
    if (busyWithBackupRestore) return;
    const archivePath = await pickPrefixBackupArchive();
    if (!archivePath) return;
    try {
      const inspect = await invoke<PrefixBackupInspectResult>("inspect_prefix_backup", { archivePath });
      const base = (settings.defaultPrefixBaseDir || "").trim();
      const targetPath = base
        ? `${base.replace(/\\/g, "/").replace(/\/+$/, "")}/${inspect.suggestedPrefixName}`
        : "";
      setToolbarRestore({ archivePath, inspect, targetPath });
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleToolbarRestoreConfirm = async () => {
    if (!toolbarRestore || restoreBusy) return;
    const targetPath = toolbarRestore.targetPath.trim();
    if (!targetPath) {
      showToast("Enter the folder to restore the prefix into", "error");
      return;
    }
    let nonEmpty = false;
    try {
      const inspect = await invoke<PrefixBackupInspectResult>("inspect_prefix_backup", {
        archivePath: toolbarRestore.archivePath,
        targetPath,
      });
      nonEmpty = inspect.targetNonEmpty;
    } catch (err) {
      showToast(String(err), "error");
      return;
    }
    if (nonEmpty) {
      setPendingOverwrite({ archivePath: toolbarRestore.archivePath, targetPath });
      return;
    }
    await doRestorePrefix(toolbarRestore.archivePath, targetPath, false, true);
  };

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-prefixes"
        helpArticle="prefixes" helpHeading="prefix-modes"
        icon={<CompatibilityIcon />}
        title={t("compatibility.subtabPrefixes")}
        desc={t("compatibility.prefixesDesc")}
      >
        {/* KPI Grid */}
        <div className="runner-kpi-grid">
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><Layers size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{prefixes.length}</span>
              <span className="runner-kpi-label">{t("compatibility.totalPrefixes")}</span>
            </div>
          </div>
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><HardDrive size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{formatBytes(totalPrefixStorage)}</span>
              <span className="runner-kpi-label">{t("compatibility.totalPrefixStorage")}</span>
            </div>
          </div>
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><CheckCircle2 size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{healthyPrefixCount}</span>
              <span className="runner-kpi-label">{t("compatibility.healthyPrefixes")}</span>
            </div>
          </div>
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><Sliders size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{win64Count} / {win32Count}</span>
              <span className="runner-kpi-label">win64 / win32</span>
            </div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="prefix-toolbar">
          <div className="prefix-toolbar-top">
            <div className="prefix-search-wrap">
              <Search size={14} className="prefix-search-icon" />
              <input
                type="text"
                className="settings-input prefix-search-input"
                placeholder={t("compatibility.searchPrefixes")}
                value={prefixSearch}
                onChange={(e) => setPrefixSearch(e.target.value)}
              />
            </div>

            <div className="prefix-toolbar-actions">
              <Button size="sm" variant="primary" onClick={() => setCreatePrefixOpen(true)}>
                <Plus size={14} /> {t("compatibility.createPrefix")}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleImportPrefix}>
                <FolderPlus size={14} /> {t("compatibility.importPrefix")}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleToolbarRestoreStart} disabled={busyWithBackupRestore}>
                <ArchiveRestore size={14} /> Restore prefix
              </Button>
              <Button size="sm" variant="ghost" onClick={() => handleOpenPrefixFolder(settings.defaultPrefixBaseDir || "", "")}>
                <FolderOpen size={14} /> {t("compatibility.openPrefixBase")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => fetchPrefixes()}>
                <RefreshCw size={14} className={loadingPrefixes ? "runner-spin" : ""} /> {t("compatibility.refreshPrefixes")}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleKillAllWineservers} disabled={killingWineserver}>
                <Power size={14} /> {t("compatibility.killWineserver")}
              </Button>
            </div>
          </div>

          <div className="prefix-toolbar-bottom">
            <div className="prefix-filter-group">
              {(["all", "games", "standalone", "win64", "win32"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`prefix-filter-pill ${prefixFilter === f ? "active" : ""}`}
                  onClick={() => setPrefixFilter(f)}
                >
                  {t(`compatibility.filter${f === "all" ? "AllPrefixes" : f === "games" ? "GameLinked" : f === "standalone" ? "Standalone" : f === "win64" ? "Win64" : "Win32"}`)}
                </button>
              ))}
            </div>

            <select
              className="settings-select prefix-sort-select"
              value={prefixSort}
              onChange={(e) => setPrefixSort(e.target.value as typeof prefixSort)}
            >
              <option value="name">{t("compatibility.sortPrefixName")}</option>
              <option value="size">{t("compatibility.sortPrefixSize")}</option>
              <option value="date">{t("compatibility.sortPrefixDate")}</option>
              <option value="games">{t("compatibility.sortPrefixGames")}</option>
            </select>
          </div>
        </div>

        {/* Backup / restore progress (prefix-backup-progress events) */}
        {backupProgress !== null && (
          <div style={{ marginTop: "var(--space-sm)" }} role="status" aria-live="polite">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: "var(--space-sm)",
                fontSize: "var(--text-xs)",
                color: "var(--color-text-muted)",
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {backupProgress.message}
              </span>
              <span>{Math.round(Math.min(100, Math.max(0, backupProgress.percent)))}%</span>
            </div>
            <div
              style={{
                height: 6,
                borderRadius: 999,
                background: "var(--color-border, rgba(127, 127, 127, 0.3))",
                overflow: "hidden",
                marginTop: 4,
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${Math.min(100, Math.max(0, backupProgress.percent))}%`,
                  background: "var(--color-accent, var(--color-primary, #888888))",
                  transition: "width 0.2s ease",
                }}
              />
            </div>
          </div>
        )}

        {/* Prefix Cards */}
        {loadingPrefixes ? (
          <div className="runner-loading-state" style={{ padding: "var(--space-xl)", textAlign: "center" }}>
            <Loader2 size={24} className="spin" style={{ margin: "0 auto" }} />
          </div>
        ) : filteredPrefixes.length === 0 ? (
          <div className="runner-empty-state" style={{ padding: "var(--space-xl)", textAlign: "center" }}>
            <Package size={36} style={{ color: "var(--color-text-muted)", margin: "0 auto var(--space-sm)" }} />
            <p style={{ color: "var(--color-text-muted)", margin: 0 }}>
              {prefixes.length === 0
                ? t("compatibility.noPrefixesDetected")
                : t("compatibility.noPrefixesMatching")}
            </p>
            {prefixes.length === 0 && (
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", margin: "var(--space-xs) 0 0" }}>
                {t("compatibility.createFirstPrefix")}
              </p>
            )}
          </div>
        ) : (
          <div className="prefix-cards-container">
            {filteredPrefixes.map((p) => (
              <div key={p.id} className="prefix-card">
                <div className="prefix-card-header">
                  <div className="prefix-card-identity">
                    <div className="prefix-card-title-row">
                      <span className={`prefix-health-indicator ${p.isValid ? "is-valid" : "is-invalid"}`} />
                      <span className="prefix-card-name">{p.name}</span>
                      <Badge variant={p.arch === "win64" ? "info" : "warning"} size="sm">{p.arch}</Badge>
                      {p.isProton && <Badge variant="accent" size="sm">Proton</Badge>}
                      {p.isDefaultBase && <Badge variant="default" size="sm">{t("compatibility.badgeDefault")}</Badge>}
                      {settings.defaultPrefix === p.path && (
                        <Badge variant="success" size="sm" dot>{t("compatibility.activeDefault")}</Badge>
                      )}
                      {p.isCustom && <Badge variant="default" size="sm">{t("compatibility.badgeCustom")}</Badge>}
                      {p.winVersion && <Badge variant="default" size="sm">{p.winVersion}</Badge>}
                      {healthByPath[p.path] ? (
                        <Badge
                          variant={healthStatusVariant(healthByPath[p.path].status)}
                          size="sm"
                          dot
                          title={`Checked ${new Date(healthByPath[p.path].checkedAt).toLocaleString(language)}`}
                        >
                          {healthStatusLabel(healthByPath[p.path].status)}
                        </Badge>
                      ) : (
                        <Badge variant="default" size="sm">Not checked</Badge>
                      )}
                    </div>
                    <div className="prefix-card-meta">
                      <span className="prefix-card-path" title={p.path}>
                        {p.path}
                      </span>
                      <span className="prefix-card-stat">
                        <HardDrive size={12} /> {formatBytes(p.sizeBytes || 0)}
                      </span>
                      {p.lastModified && (
                        <span className="prefix-card-stat">
                          {formatDate(p.lastModified * 1000, language)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Games linked to this prefix */}
                {p.associatedGames.length > 0 ? (
                  <div className="prefix-games-chips">
                    <Gamepad2 size={13} style={{ color: "var(--color-text-muted)" }} />
                    <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                      {t("compatibility.prefixCardGames", { count: p.associatedGames.length })}:
                    </span>
                    {p.associatedGames.slice(0, 5).map((g) => (
                      <span key={g.id} className="prefix-game-chip">{g.title}</span>
                    ))}
                    {p.associatedGames.length > 5 && (
                      <Badge variant="default" size="sm">+{p.associatedGames.length - 5}</Badge>
                    )}
                  </div>
                ) : (
                  <div className="prefix-games-chips">
                    <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                      {t("compatibility.prefixCardStandalone")}
                    </span>
                  </div>
                )}

                {/* Health check problems (plain words from the backend) */}
                {healthByPath[p.path] && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                      marginTop: "var(--space-sm)",
                      fontSize: "var(--text-xs)",
                      color: "var(--color-text-muted)",
                    }}
                  >
                    {healthByPath[p.path].checks.filter((c) => c.status !== "ok").length === 0 ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <CheckCircle2 size={13} style={{ color: "var(--color-success, #3fb68b)", flexShrink: 0 }} />
                        No problems found — registry files, Drive C layout and runner architecture all check out.
                      </span>
                    ) : (
                      healthByPath[p.path].checks
                        .filter((c) => c.status !== "ok")
                        .map((c) => (
                          <span key={c.id} style={{ display: "inline-flex", gap: 6 }}>
                            <AlertTriangle
                              size={13}
                              style={{
                                color: c.status === "error" ? "var(--color-danger, #e5534b)" : "var(--color-warning, #d29922)",
                                flexShrink: 0,
                                marginTop: 1,
                              }}
                            />
                            <span>
                              <strong style={{ color: "var(--color-text, inherit)" }}>{c.label}:</strong> {c.detail}
                            </span>
                          </span>
                        ))
                    )}
                    <span style={{ overflowWrap: "anywhere" }}>
                      Checked {new Date(healthByPath[p.path].checkedAt).toLocaleString(language)}
                      {healthByPath[p.path].runnerPath ? ` · Runner: ${healthByPath[p.path].runnerPath}` : " · No runner found"}
                      {healthByPath[p.path].arch ? ` · ${healthByPath[p.path].arch}` : ""}
                    </span>
                  </div>
                )}

                {/* Action Toolbar */}
                <div className="prefix-card-actions">
                  <Button size="sm" variant="ghost" disabled={!!checkingPaths[p.path]} onClick={() => handleCheckHealth(p)}>
                    {checkingPaths[p.path] ? <Loader2 size={13} className="spin" /> : <Activity size={13} />} Check health
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={
                      repairingPath === p.path ||
                      (!!healthByPath[p.path] && !healthByPath[p.path].repairable)
                    }
                    title={
                      healthByPath[p.path] && !healthByPath[p.path].repairable
                        ? "Repair is not available for this prefix (see the problems above — usually a missing runner or wineboot)."
                        : "Re-run wineboot --update for this prefix (never deletes your files)"
                    }
                    onClick={() => setRepairTarget(p)}
                  >
                    {repairingPath === p.path ? <Loader2 size={13} className="spin" /> : <Wrench size={13} />} Repair
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => handleRunToolOnPrefix(p.path, "winecfg")}>
                    <Sliders size={13} /> {t("compatibility.runWinecfg")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => handleRunToolOnPrefix(p.path, "winetricks")}>
                    <Terminal size={13} /> {t("compatibility.runWinetricks")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setQuickVerbsTarget(p)}>
                    <Package size={13} /> Packages
                  </Button>

                  {/* Open Folder Dropdown */}
                  <div className="prefix-action-dropdown-wrap">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setActiveFolderDropdownId(activeFolderDropdownId === p.id ? null : p.id)}
                    >
                      <FolderOpen size={13} /> {t("compatibility.openPrefixDir")} <ChevronDown size={11} />
                    </Button>
                    {activeFolderDropdownId === p.id && (
                      <div className="prefix-dropdown-menu">
                        <button className="prefix-dropdown-item" onClick={() => handleOpenPrefixFolder(p.path, "drive_c")}>
                          <FolderOpen size={13} /> {t("compatibility.openDriveC")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleOpenPrefixFolder(p.path, "appdata")}>
                          <FolderOpen size={13} /> {t("compatibility.openAppData")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleOpenPrefixFolder(p.path, "documents")}>
                          <FolderOpen size={13} /> {t("compatibility.openDocuments")}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Tools Dropdown */}
                  <div className="prefix-action-dropdown-wrap">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setActiveDropdownPrefixId(activeDropdownPrefixId === p.id ? null : p.id)}
                    >
                      <Sliders size={13} /> {t("compatibility.prefixTools")} <ChevronDown size={11} />
                    </Button>
                    {activeDropdownPrefixId === p.id && (
                      <div className="prefix-dropdown-menu">
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "regedit")}>
                          <ExternalLink size={13} /> {t("compatibility.runRegedit")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "taskmgr")}>
                          <Layers size={13} /> {t("compatibility.runTaskmgr")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "control")}>
                          <Sliders size={13} /> {t("compatibility.runControl")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "cmd")}>
                          <Terminal size={13} /> {t("compatibility.runCmd")}
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={{ flex: 1 }} />

                  {settings.defaultPrefix !== p.path && (
                    <Button size="sm" variant="ghost" onClick={() => handleSetDefaultPrefix(p.path)}>
                      <CheckCircle2 size={13} /> {t("compatibility.setAsDefault")}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => { setDuplicateTarget(p); setDuplicateName(`${p.name}-copy`); }}>
                    <Copy size={13} /> {t("compatibility.duplicatePrefix")}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busyWithBackupRestore} onClick={() => handleBackupPrefix(p)}>
                    {backupBusyPrefixPath === p.path ? <Loader2 size={13} className="spin" /> : <Archive size={13} />} Back up
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busyWithBackupRestore} onClick={() => handleRestoreIntoPrefix(p)}>
                    <ArchiveRestore size={13} /> Restore
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setClearTarget(p)}>
                    <RefreshCw size={13} /> {t("compatibility.clearPrefix")}
                  </Button>
                  {p.isCustom ? (
                    <Button size="sm" variant="ghost" className="prefix-delete-btn" onClick={() => {
                      invoke("unregister_custom_prefix", { path: p.path })
                        .then(async () => {
                          showToast(t("compatibility.deleteSuccess"), "success");
                          if (settings.defaultPrefix === p.path) {
                            await handleSetDefaultPrefix(null);
                          } else {
                            fetchPrefixes();
                          }
                        })
                        .catch((err) => showToast(String(err), "error"));
                    }}>
                      <X size={13} /> {t("compatibility.unregisterPrefix")}
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" className="prefix-delete-btn" onClick={() => setDeleteTarget(p)}>
                      <Trash2 size={13} /> {t("compatibility.deletePrefix")}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsSection>

      {/* ── Orphan Prefix Finder ─────────────────────────────────────── */}
      <SettingsSection
        id="compat-orphan-prefixes"
        icon={<CompatibilityIcon />}
        title={t("compatibility.orphanPrefixesTitle")}
        desc={t("compatibility.orphanPrefixesDesc")}
        actions={
          <Button size="sm" variant="ghost" onClick={() => fetchOrphanPrefixes()} disabled={loadingOrphans}>
            <RefreshCw size={14} className={loadingOrphans ? "runner-spin" : ""} /> {t("compatibility.findOrphanPrefixes")}
          </Button>
        }
      >
        {loadingOrphans ? (
          <div className="runner-loading-state" style={{ padding: "var(--space-xl)", textAlign: "center" }}>
            <Loader2 size={24} className="spin" style={{ margin: "0 auto" }} />
          </div>
        ) : !orphanScanDone ? (
          <p className="settings-helper-lead">{t("compatibility.orphanScanHint")}</p>
        ) : orphanPrefixes.length === 0 ? (
          <div className="runner-empty-state" style={{ padding: "var(--space-xl)", textAlign: "center" }}>
            <CheckCircle2 size={36} style={{ color: "var(--color-text-muted)", margin: "0 auto var(--space-sm)" }} />
            <p style={{ color: "var(--color-text-muted)", margin: 0 }}>
              {t("compatibility.noOrphanPrefixes")}
            </p>
          </div>
        ) : (
          <>
            <p className="settings-helper-lead">
              {t("compatibility.orphanPrefixesSummary", {
                count: orphanPrefixes.length,
                size: formatBytes(orphanTotalBytes),
              })}
            </p>
            <div className="prefix-cards-container">
              {orphanPrefixes.map((p) => (
                <div key={p.id} className="prefix-card">
                  <div className="prefix-card-header">
                    <div className="prefix-card-identity">
                      <div className="prefix-card-title-row">
                        <span className={`prefix-health-indicator ${p.isValid ? "is-valid" : "is-invalid"}`} />
                        <span className="prefix-card-name">{p.name}</span>
                        <Badge variant={p.arch === "win64" ? "info" : "warning"} size="sm">{p.arch}</Badge>
                        {p.isProton && <Badge variant="accent" size="sm">Proton</Badge>}
                        {p.isCustom && <Badge variant="default" size="sm">{t("compatibility.badgeCustom")}</Badge>}
                      </div>
                      <div className="prefix-card-meta">
                        <span className="prefix-card-path" title={p.path}>
                          {p.path}
                        </span>
                        <span className="prefix-card-stat">
                          <HardDrive size={12} /> {formatBytes(p.sizeBytes || 0)}
                        </span>
                        {p.lastModified && (
                          <span className="prefix-card-stat">
                            {formatDate(p.lastModified * 1000, language)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="prefix-card-actions">
                    <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                      {t("compatibility.prefixCardStandalone")}
                    </span>
                    <div style={{ flex: 1 }} />
                    <Button size="sm" variant="ghost" className="prefix-delete-btn" onClick={() => setOrphanDeleteTarget(p)}>
                      <Trash2 size={13} /> {t("compatibility.deletePrefix")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </SettingsSection>

      {/* ── Create Prefix Modal ──────────────────────────────────────────── */}
      {createPrefixOpen && (
        <div className="prefix-modal-backdrop" onClick={() => setCreatePrefixOpen(false)}>
          <div className="prefix-modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">{t("compatibility.createPrefixTitle")}</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setCreatePrefixOpen(false)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-sm)", margin: 0 }}>
                {t("compatibility.createPrefixDesc")}
              </p>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.prefixNameLabel")}</label>
                <input
                  type="text"
                  className="settings-input"
                  placeholder={t("compatibility.prefixNamePlaceholder")}
                  value={newPrefixName}
                  onChange={(e) => setNewPrefixName(e.target.value)}
                />
              </div>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.prefixArchLabel")}</label>
                <select
                  className="settings-select"
                  value={newPrefixArch}
                  onChange={(e) => setNewPrefixArch(e.target.value as "win64" | "win32")}
                >
                  <option value="win64">{t("compatibility.prefixArch64")}</option>
                  <option value="win32">{t("compatibility.prefixArch32")}</option>
                </select>
              </div>
              <div className="prefix-modal-field">
                <label className="settings-checkbox-label" style={{ display: "flex", alignItems: "center", gap: "var(--space-xs)", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={newPrefixCustomPath}
                    onChange={(e) => setNewPrefixCustomPath(e.target.checked)}
                  />
                  <span className="settings-label" style={{ margin: 0 }}>{t("compatibility.prefixCustomPathToggle")}</span>
                </label>
                {newPrefixCustomPath && (
                  <input
                    type="text"
                    className="settings-input"
                    placeholder={t("compatibility.prefixCustomPathPlaceholder")}
                    value={newPrefixPath}
                    onChange={(e) => setNewPrefixPath(e.target.value)}
                  />
                )}
              </div>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.prefixRunnerLabel")}</label>
                <select
                  className="settings-select"
                  value={newPrefixRunner}
                  onChange={(e) => setNewPrefixRunner(e.target.value)}
                >
                  <option value="">{t("compatibility.prefixRunnerAuto")}</option>
                  {runners.map((r) => (
                    <option key={r.id} value={r.path}>{r.name} {r.version ? `(${r.version})` : ""}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setCreatePrefixOpen(false)}>
                {t("compatibility.cancelInstall")}
              </Button>
              <Button variant="primary" disabled={!newPrefixName.trim() || creatingPrefix} onClick={handleCreatePrefix}>
                {creatingPrefix ? <><Loader2 size={14} className="spin" /> {t("compatibility.creatingPrefix")}</> : <><Plus size={14} /> {t("compatibility.createPrefix")}</>}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Duplicate Prefix Modal ──────────────────────────────────────── */}
      {duplicateTarget !== null && (
        <div className="prefix-modal-backdrop" onClick={() => setDuplicateTarget(null)}>
          <div className="prefix-modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">{t("compatibility.duplicatePrefixTitle")}</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setDuplicateTarget(null)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-sm)", margin: 0 }}>
                {t("compatibility.duplicatePrefixDesc")}
              </p>
              <p
                style={{
                  color: "var(--color-text-muted)",
                  fontSize: "var(--text-xs)",
                  margin: 0,
                  wordBreak: "break-all",
                }}
                title={duplicateTarget.path}
              >
                {duplicateTarget.path}
              </p>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.newPrefixNameLabel")}</label>
                <input
                  type="text"
                  className="settings-input"
                  value={duplicateName}
                  onChange={(e) => setDuplicateName(e.target.value)}
                />
              </div>
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setDuplicateTarget(null)}>
                {t("compatibility.cancelInstall")}
              </Button>
              <Button variant="primary" disabled={!duplicateName.trim() || duplicatingPrefix} onClick={handleDuplicatePrefix}>
                {duplicatingPrefix ? <><Loader2 size={14} className="spin" /> {t("compatibility.duplicatingPrefix")}</> : <><Copy size={14} /> {t("compatibility.duplicatePrefix")}</>}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete Prefix Confirm ──────────────────────────────────────── */}
      {deleteTarget !== null && (
        <ConfirmModal
          open={true}
          title={t("compatibility.deletePrefixConfirmTitle")}
          message={t("compatibility.deletePrefixConfirmDesc", {
            name: deleteTarget.name,
            path: deleteTarget.path,
            size: formatBytes(deleteTarget.sizeBytes || 0),
          })}
          warning={
            settings.defaultPrefix === deleteTarget.path
              ? t("compatibility.deleteDefaultPrefixWarning")
              : deleteTarget.associatedGames.length > 0
                ? t("compatibility.deletePrefixWarning", {
                    games: deleteTarget.associatedGames.map((g) => g.title).join(", "),
                  })
                : undefined
          }
          confirmLabel={t("compatibility.deletePrefix")}
          cancelLabel={t("compatibility.cancelInstall")}
          busy={deletingPrefix}
          onConfirm={handleDeletePrefix}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {/* ── Clear Prefix Confirm ───────────────────────────────────────── */}
      {clearTarget !== null && (
        <ConfirmModal
          open={true}
          title={t("compatibility.clearPrefixConfirmTitle")}
          message={t("compatibility.clearPrefixConfirmDesc", { name: clearTarget.name })}
          confirmLabel={t("compatibility.clearPrefix")}
          cancelLabel={t("compatibility.cancelInstall")}
          busy={clearingPrefix}
          onConfirm={handleClearPrefix}
          onCancel={() => setClearTarget(null)}
        />
      )}

      {/* ── Repair Prefix Confirm (explicit click only; runs wineboot) ─── */}
      {repairTarget !== null && (
        <ConfirmModal
          open={true}
          title={`Repair "${repairTarget.name}"?`}
          message={`This re-runs wineboot --update with ${settings.defaultRunnerPath ? "the configured runner" : "the available Wine/Proton runner"} on ${repairTarget.path}. It recreates missing registry files and the standard drive_c layout, and updates Wine's built-in files. It never deletes your prefix contents. It runs headless in the background with its output captured, and is stopped automatically after 2 minutes.`}
          warning={
            healthByPath[repairTarget.path]
              ? `Problems found: ${healthByPath[repairTarget.path].checks
                  .filter((c) => c.status !== "ok")
                  .map((c) => c.label)
                  .join(", ") || "none"}`
              : undefined
          }
          confirmLabel="Repair (wineboot)"
          confirmVariant="primary"
          cancelLabel={t("compatibility.cancelInstall")}
          busy={repairingPath !== null}
          onConfirm={handleRepairHealth}
          onCancel={() => setRepairTarget(null)}
        />
      )}

      {/* ── Repair Result (captured wineboot output + before/after) ─────── */}
      {repairResult !== null && (
        <div className="prefix-modal-backdrop" onClick={() => setRepairResult(null)}>
          <div className="prefix-modal-dialog" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">Prefix repair — {repairResult.prefixName}</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setRepairResult(null)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ fontSize: "var(--text-sm)", margin: 0, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-sm)" }}>
                <Badge
                  variant={repairResult.result.success ? healthStatusVariant(repairResult.result.after.status) : "danger"}
                  size="sm"
                  dot
                >
                  {repairResult.result.success
                    ? `wineboot finished (${(repairResult.result.durationMs / 1000).toFixed(1)}s)`
                    : repairResult.result.timedOut
                      ? "Stopped after 2 minutes"
                      : `wineboot failed (exit ${repairResult.result.exitCode ?? "?"})`}
                </Badge>
                <span style={{ color: "var(--color-text-muted)" }}>
                  Health: {healthStatusLabel(repairResult.result.before.status)} →{" "}
                  {healthStatusLabel(repairResult.result.after.status)}
                </span>
              </p>
              {repairResult.result.timedOut && (
                <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", margin: 0 }}>
                  wineboot ran for over 2 minutes and was stopped, so the prefix may only be partly updated.
                  Check its health again before launching a game from it.
                </p>
              )}
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", margin: 0, wordBreak: "break-all" }}>
                <code>{repairResult.result.command}</code>
              </p>
              <pre
                style={{
                  margin: 0,
                  maxHeight: 240,
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  fontSize: "var(--text-xs)",
                  lineHeight: 1.5,
                  padding: "var(--space-sm)",
                  background: "var(--color-bg-tertiary)",
                  border: "1px solid var(--color-border)",
                  borderRadius: "var(--radius-sm)",
                  fontFamily: "var(--font-mono, monospace)",
                }}
              >
                {repairResult.result.output}
                {repairResult.result.outputTruncated ? "\n… (output truncated)" : ""}
              </pre>
              {repairResult.result.after.checks.filter((c) => c.status !== "ok").length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                  <span>Still to fix:</span>
                  {repairResult.result.after.checks
                    .filter((c) => c.status !== "ok")
                    .map((c) => (
                      <span key={c.id} style={{ display: "inline-flex", gap: 6 }}>
                        <AlertTriangle
                          size={13}
                          style={{
                            color: c.status === "error" ? "var(--color-danger, #e5534b)" : "var(--color-warning, #d29922)",
                            flexShrink: 0,
                            marginTop: 1,
                          }}
                        />
                        <span>
                          <strong>{c.label}:</strong> {c.detail}
                        </span>
                      </span>
                    ))}
                </div>
              )}
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setRepairResult(null)}>
                {t("common.close")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete Orphan Prefix Confirm ────────────────────────────────── */}
      {orphanDeleteTarget !== null && (
        <ConfirmModal
          open={true}
          title={t("compatibility.orphanDeleteConfirmTitle")}
          message={t("compatibility.orphanDeleteConfirmDesc", {
            name: orphanDeleteTarget.name,
            path: orphanDeleteTarget.path,
            size: formatBytes(orphanDeleteTarget.sizeBytes || 0),
          })}
          warning={t("compatibility.orphanDeleteWarning")}
          confirmLabel={t("compatibility.deletePrefix")}
          cancelLabel={t("compatibility.cancelInstall")}
          busy={deletingOrphan}
          onConfirm={handleDeleteOrphanPrefix}
          onCancel={() => setOrphanDeleteTarget(null)}
        />
      )}

      {/* ── Quick Winetricks Packages Modal ────────────────────────────── */}
      {quickVerbsTarget !== null && (
        <div className="prefix-modal-backdrop" onClick={() => setQuickVerbsTarget(null)}>
          <div className="prefix-modal-dialog" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">{t("compatibility.quickVerbsTitle")}</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setQuickVerbsTarget(null)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-sm)", margin: 0 }}>
                {t("compatibility.quickVerbsDesc", { name: quickVerbsTarget.name })}
              </p>
              <div className="quick-verbs-list">
                {QUICK_WINETRICKS_PACKAGES.map((pkg) => (
                  <div key={pkg.verb} className="quick-verb-item">
                    <div className="quick-verb-info">
                      <span className="quick-verb-code">{pkg.verb}</span>
                      <span className="quick-verb-name">{pkg.name} — {t(pkg.descKey)}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={installingVerb !== null}
                      onClick={() => handleInstallVerb(quickVerbsTarget.path, pkg.verb)}
                    >
                      {installingVerb === pkg.verb
                        ? <Loader2 size={13} className="spin" />
                        : <Download size={13} />}
                      {" "}{t("compatibility.installVerb")}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setQuickVerbsTarget(null)}>
                {t("compatibility.cancelInstall")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Restore Into Prefix Confirm ──────────────────────────────── */}
      {cardRestore !== null && (
        <ConfirmModal
          open={true}
          title={`Restore "${cardRestore.prefix.name}" from backup?`}
          message={`This extracts ${cardRestore.inspect.fileCount} file(s) (${formatBytes(cardRestore.inspect.totalBytes)}) from ${cardRestore.inspect.fileName} into ${cardRestore.prefix.path}.`}
          warning={
            cardRestore.inspect.targetNonEmpty
              ? `"${cardRestore.prefix.path}" already contains a prefix. Restoring replaces its contents permanently — back up first if you are unsure.`
              : undefined
          }
          confirmLabel="Restore"
          cancelLabel={t("compatibility.cancelInstall")}
          busy={restoreBusy}
          onConfirm={() =>
            doRestorePrefix(
              cardRestore.archivePath,
              cardRestore.prefix.path,
              cardRestore.inspect.targetNonEmpty,
              false,
            )
          }
          onCancel={() => setCardRestore(null)}
        />
      )}

      {/* ── Restore Overwrite Confirm (toolbar flow, occupied target) ── */}
      {pendingOverwrite !== null && (
        <ConfirmModal
          open={true}
          title="Replace existing prefix?"
          message={`The folder ${pendingOverwrite.targetPath} already contains files. Restoring the backup replaces them permanently.`}
          warning="This cannot be undone. Back up the existing prefix first if this might be the wrong folder."
          confirmLabel="Replace and restore"
          cancelLabel={t("compatibility.cancelInstall")}
          busy={restoreBusy}
          onConfirm={() => doRestorePrefix(pendingOverwrite.archivePath, pendingOverwrite.targetPath, true, true)}
          onCancel={() => setPendingOverwrite(null)}
        />
      )}

      {/* ── Restore Prefix From Archive (toolbar flow) ────────────────── */}
      {toolbarRestore !== null && (
        <div className="prefix-modal-backdrop" onClick={() => setToolbarRestore(null)}>
          <div className="prefix-modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">Restore prefix from backup</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setToolbarRestore(null)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-sm)", margin: 0 }}>
                Restore {toolbarRestore.inspect.fileCount} file(s) ({formatBytes(toolbarRestore.inspect.totalBytes)}) from{" "}
                {toolbarRestore.inspect.fileName}
                {toolbarRestore.inspect.prefixName ? ` (prefix "${toolbarRestore.inspect.prefixName}")` : ""}.
              </p>
              <div className="prefix-modal-field">
                <label className="settings-label">Restore into folder</label>
                <input
                  type="text"
                  className="settings-input"
                  placeholder="Absolute path for the restored prefix"
                  value={toolbarRestore.targetPath}
                  onChange={(e) =>
                    setToolbarRestore((prev) => (prev ? { ...prev, targetPath: e.target.value } : prev))
                  }
                />
                <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", margin: "var(--space-xs) 0 0" }}>
                  A new folder is created when it does not exist yet. If the folder already contains a prefix, you
                  will be asked to confirm replacing it.
                </p>
              </div>
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setToolbarRestore(null)}>
                {t("compatibility.cancelInstall")}
              </Button>
              <Button
                variant="primary"
                disabled={!toolbarRestore.targetPath.trim() || restoreBusy}
                onClick={handleToolbarRestoreConfirm}
              >
                {restoreBusy ? <><Loader2 size={14} className="spin" /> Restoring…</> : <><ArchiveRestore size={14} /> Restore</>}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
