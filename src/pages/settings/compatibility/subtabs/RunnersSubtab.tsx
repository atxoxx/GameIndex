import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileArchive,
  FolderOpen,
  HardDrive,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";

import { useLanguage } from "../../../../context/LanguageContext";
import { useToast } from "../../../../context/ToastContext";
import { formatDate } from "../../../../utils/localeFormat";
import { Button, Badge, ConfirmModal } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import SettingsToggleCard from "../../SettingsToggleCard";
import { CompatibilityIcon } from "../../settingsIcons";
import { formatBytes, PROTON_SOURCES, type ProtonRunnerUpdateCheckResult } from "../types";
import { useCompatibility } from "../CompatibilityContext";

/** Mirror of the backend `get_recommended_runner` result (recommend.ts). */
interface RunnerRecommendationResult {
  runner: { path: string; name: string } | null;
  reasonCode: string;
  reason: string;
  confidence: "strong" | "weak" | "none";
}

/** Mirror of the backend `RunnerTestResult` (runners.ts `testRunner`). */
interface RunnerTestResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  reason: string | null;
  command: string;
  args: string[];
  durationMs: number;
}

const RECOMMENDATION_REASON_KEYS: Record<string, string> = {
  windows_proton: "compatibility.recommendedReason.windowsProton",
  windows_ge_fallback: "compatibility.recommendedReason.windowsGeFallback",
  windows_wine_only: "compatibility.recommendedReason.windowsWineOnly",
  anti_cheat_ge: "compatibility.recommendedReason.antiCheatGe",
  anti_cheat_proton: "compatibility.recommendedReason.antiCheatProton",
  anti_cheat_wine_only: "compatibility.recommendedReason.antiCheatWineOnly",
  native_no_runner: "compatibility.recommendedReason.nativeNoRunner",
  unknown_game_type: "compatibility.recommendedReason.unknownGameType",
  no_runners: "compatibility.recommendedReason.noRunners",
};

export function RunnersSubtab() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const {
    settings,
    runners,
    prefixes,
    loadingRunners,
    totalRunnerStorage,
    activeDefaultRunner,
    filteredRunners,
    runnerViewMode,
    setRunnerViewMode,
    runnerSearch,
    setRunnerSearch,
    runnerFilter,
    setRunnerFilter,
    activeSource,
    setActiveSource,
    releases,
    loadingReleases,
    customUrl,
    setCustomUrl,
    customRunnerName,
    setCustomRunnerName,
    customTargetType,
    setCustomTargetType,
    activeProgress,
    installingRunners,
    scanningInstalledRunners,
    runnerToDelete,
    isDeletingRunner,
    updateSettings,
    fetchRunners,
    fetchReleases,
    handleScanInstalledRunners,
    handleInstallRelease,
    handleCancelInstall,
    handleInstallCustomUrl,
    handleInstallFromArchive,
    handleDeleteRunnerConfirm,
    handleOpenRunnerFolder,
    setRunnerToDelete,
    handleBrowseRunner,
    handleBrowsePrefixDir,
    handleBrowseDefaultPrefix,
    handleSetDefaultPrefix,
  } = useCompatibility();

  // Generic suggestion ("best installed runner for a Windows game"). The
  // per-game suggestion lives in the edit dialog's Runner section; here
  // there is no single game, so the backend is asked with Windows traits
  // only and the already-scanned runner list is passed through.
  const [genericRecommendation, setGenericRecommendation] =
    useState<RunnerRecommendationResult | null>(null);
  const runnerPathsSignature = useMemo(
    () => runners.map((runner) => runner.path).join("|"),
    [runners],
  );
  useEffect(() => {
    if (runners.length === 0) {
      setGenericRecommendation(null);
      return;
    }
    let cancelled = false;
    invoke<RunnerRecommendationResult>("get_recommended_runner", {
      isWindowsBinary: true,
      runners,
    })
      .then((result) => {
        if (!cancelled) setGenericRecommendation(result ?? null);
      })
      .catch(() => {
        if (!cancelled) setGenericRecommendation(null);
      });
    return () => {
      cancelled = true;
    };
    // Re-ask only when the installed set changes, not on every render.
  }, [runnerPathsSignature, runners]);
  const genericReasonKey = genericRecommendation
    ? RECOMMENDATION_REASON_KEYS[genericRecommendation.reasonCode]
    : undefined;
  const genericReason = genericRecommendation
    ? (genericReasonKey ? t(genericReasonKey) : "") || genericRecommendation.reason
    : "";

  // Per-row runner probe state, keyed by runner path (the row's React key).
  const [testingRunners, setTestingRunners] = useState<Record<string, boolean>>({});
  const [runnerTestResults, setRunnerTestResults] = useState<Record<string, RunnerTestResult>>(
    {},
  );

  const handleTestRunner = async (runner: { path: string; isProton: boolean; kind: string }) => {
    if (testingRunners[runner.path]) return;
    setTestingRunners((prev) => ({ ...prev, [runner.path]: true }));
    setRunnerTestResults((prev) => {
      const next = { ...prev };
      delete next[runner.path];
      return next;
    });
    try {
      const result = await invoke<RunnerTestResult>("test_compatibility_runner", {
        runnerPath: runner.path,
        isProton: runner.isProton,
        kind: runner.kind,
      });
      setRunnerTestResults((prev) => ({ ...prev, [runner.path]: result }));
    } catch (err) {
      setRunnerTestResults((prev) => ({
        ...prev,
        [runner.path]: {
          ok: false,
          exitCode: null,
          timedOut: false,
          output: "",
          reason: String(err),
          command: runner.path,
          args: [],
          durationMs: 0,
        },
      }));
    } finally {
      setTestingRunners((prev) => ({ ...prev, [runner.path]: false }));
    }
  };

  // Proton auto-update ("Check now"): the backend re-reads the toggle and
  // installs nothing while it is off; installs stream through the shared
  // runner-install-progress banner above (and its success/failure toasts).
  const [checkingProtonUpdates, setCheckingProtonUpdates] = useState(false);
  const handleCheckProtonUpdates = async () => {
    if (checkingProtonUpdates) return;
    if (!settings.autoUpdateProtonRunners) {
      showToast(t("compatibility.autoUpdateProtonDisabled"), "info");
      return;
    }
    setCheckingProtonUpdates(true);
    try {
      const result = await invoke<ProtonRunnerUpdateCheckResult>("check_proton_runner_updates", {
        forceRefresh: true,
      });
      if (!result.enabled) {
        showToast(t("compatibility.autoUpdateProtonDisabled"), "info");
        return;
      }
      const failed = result.results.find((entry) => entry.status === "failed");
      const updated = result.results.filter((entry) => entry.status === "updated");
      if (failed) {
        showToast(
          t("compatibility.autoUpdateProtonCheckFailed", {
            error: failed.error || failed.source,
          }),
          "error",
        );
      } else if (updated.length === 0) {
        showToast(t("compatibility.autoUpdateProtonUpToDate"), "success");
      }
      fetchRunners();
    } catch (err) {
      showToast(
        t("compatibility.autoUpdateProtonCheckFailed", { error: String(err) }),
        "error",
      );
    } finally {
      setCheckingProtonUpdates(false);
    }
  };

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-runners"
        helpArticle="compatibility" helpHeading="runners-and-prefixes"
        icon={<CompatibilityIcon />}
        title={t("settings.compatibility.sectionRunners")}
        desc={t("settings.compatibility.sectionRunnersDesc")}
      >
        {/* KPI Stats Grid */}
        <div className="runner-kpi-grid">
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon">
              <Layers size={18} />
            </div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{runners.length}</span>
              <span className="runner-kpi-label">{t("compatibility.detectedRunners", { count: runners.length })}</span>
            </div>
          </div>

          <div className="runner-kpi-card">
            <div className="runner-kpi-icon">
              <HardDrive size={18} />
            </div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{formatBytes(totalRunnerStorage)}</span>
              <span className="runner-kpi-label">{t("compatibility.totalDiskUsage")}</span>
            </div>
          </div>

          <div className="runner-kpi-card">
            <div className="runner-kpi-icon">
              <Sliders size={18} />
            </div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value runner-kpi-value-truncate">
                {activeDefaultRunner ? activeDefaultRunner.name : t("compatibility.autoDetectRunner")}
              </span>
              <span className="runner-kpi-label">{t("compatibility.activeDefault")}</span>
            </div>
          </div>
        </div>

        {/* Inner View Switcher */}
        <div className="runner-view-tabs">
          <div className="runner-view-pills" role="group">
            <button
              type="button"
              className={`runner-view-pill-btn ${runnerViewMode === "installed" ? "active" : ""}`}
              onClick={() => setRunnerViewMode("installed")}
              aria-pressed={runnerViewMode === "installed"}
            >
              <Layers size={14} />
              <span>{t("compatibility.tabInstalledRunners")}</span>
              <span className="runner-view-pill-badge">{runners.length}</span>
            </button>
            <button
              type="button"
              className={`runner-view-pill-btn ${runnerViewMode === "download" ? "active" : ""}`}
              onClick={() => setRunnerViewMode("download")}
              aria-pressed={runnerViewMode === "download"}
            >
              <Download size={14} />
              <span>{t("compatibility.tabDownloadRunners")}</span>
            </button>
            <button
              type="button"
              className={`runner-view-pill-btn ${runnerViewMode === "settings" ? "active" : ""}`}
              onClick={() => setRunnerViewMode("settings")}
              aria-pressed={runnerViewMode === "settings"}
            >
              <Sliders size={14} />
              <span>{t("compatibility.tabPrefixSettings")}</span>
            </button>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-xs)" }}>
            {runnerViewMode === "installed" && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleInstallFromArchive}
                  title={t("compatibility.selectArchiveFile")}
                >
                  <FileArchive size={14} />
                  {t("compatibility.installFromArchive")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleScanInstalledRunners}
                  disabled={scanningInstalledRunners || loadingRunners}
                  title={t("compatibility.scanInstalledRunners")}
                >
                  <Search size={14} className={scanningInstalledRunners ? "runner-spin" : ""} />
                  {scanningInstalledRunners
                    ? t("common.scanning")
                    : t("compatibility.scanInstalledRunners")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={fetchRunners}
                  disabled={loadingRunners}
                  title={t("compatibility.rescanRunners")}
                >
                  <RefreshCw size={14} className={loadingRunners ? "runner-spin" : ""} />
                  {loadingRunners ? t("common.scanning") : t("compatibility.scan")}
                </Button>
              </>
            )}
            {runnerViewMode === "download" && activeSource !== "custom" && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => fetchReleases(activeSource, true)}
                disabled={loadingReleases}
                title={t("compatibility.refreshReleases")}
              >
                <RefreshCw size={14} className={loadingReleases ? "runner-spin" : ""} />
                {loadingReleases ? t("common.scanning") : t("compatibility.refreshReleases")}
              </Button>
            )}
          </div>
        </div>

        {/* Live Download / Extraction Progress Banner */}
        {activeProgress && (
          <div className="runner-progress-card">
            <div className="runner-progress-header">
              <div className="runner-progress-title-row">
                <Loader2 size={16} className="runner-spin" />
                <strong>
                  {(activeProgress.status || activeProgress.phase) === "extracting"
                    ? t("compatibility.extractingRunner")
                    : `${t("compatibility.downloadingRunner")} (${Math.round(activeProgress.percent)}%)`}
                </strong>
              </div>
              {(activeProgress.status || activeProgress.phase) === "downloading" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleCancelInstall}
                  style={{ height: "24px", padding: "0 var(--space-xs)", fontSize: "var(--text-xs)" }}
                >
                  {t("compatibility.cancelInstall")}
                </Button>
              )}
            </div>

            <div className="runner-progress-bar-track">
              <div
                className="runner-progress-bar-fill"
                style={{ width: `${Math.max(0, Math.min(100, activeProgress.percent))}%` }}
              />
            </div>

            <div className="runner-progress-meta">
              <span>
                {activeProgress.totalBytes && activeProgress.totalBytes > 0
                  ? `${formatBytes(activeProgress.downloadedBytes)} / ${formatBytes(activeProgress.totalBytes)}`
                  : formatBytes(activeProgress.downloadedBytes)}
              </span>
              {activeProgress.speedBytesPerSec > 0 && (
                <span>
                  {`${formatBytes(activeProgress.speedBytesPerSec)}/s`}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Proton auto-update (opt-in; installs nothing while off) */}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-sm)" }}>
          <SettingsToggleCard
            title={t("compatibility.autoUpdateProtonRunners")}
            desc={t("compatibility.autoUpdateProtonRunnersDesc")}
            checked={settings.autoUpdateProtonRunners}
            disabled={checkingProtonUpdates}
            onChange={(v) => updateSettings((prev) => ({ ...prev, autoUpdateProtonRunners: v }))}
          />
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleCheckProtonUpdates}
              disabled={checkingProtonUpdates}
            >
              {checkingProtonUpdates ? (
                <>
                  <Loader2 size={14} className="runner-spin" />
                  {t("compatibility.autoUpdateProtonChecking")}
                </>
              ) : (
                <>
                  <RefreshCw size={14} />
                  {t("compatibility.checkProtonUpdatesNow")}
                </>
              )}
            </Button>
          </div>
        </div>

        {/* View 1: Installed Runners */}
        {runnerViewMode === "installed" && (
          <div className="settings-behavior-card" style={{ padding: "var(--space-md)" }}>
            {genericRecommendation?.runner && genericRecommendation.confidence !== "none" && (
              <p className="settings-helper-lead" style={{ marginBottom: "var(--space-sm)" }}>
                <Sparkles size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                <strong>{t("compatibility.recommendedRunner")}:</strong>{" "}
                {genericRecommendation.runner.name} — {genericReason}
              </p>
            )}
            {/* Search & Filter Toolbar */}
            <div className="runner-toolbar">
              <div className="runner-search-box">
                <Search size={14} className="runner-search-icon" />
                <input
                  type="text"
                  className="runner-search-input"
                  placeholder={t("compatibility.searchRunners")}
                  value={runnerSearch}
                  onChange={(e) => setRunnerSearch(e.target.value)}
                />
                {runnerSearch && (
                  <button
                    type="button"
                    className="runner-search-clear"
                    onClick={() => setRunnerSearch("")}
                    aria-label={t("common.clearSearch")}
                    title={t("common.clearSearch")}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="runner-filter-group">
                <button
                  type="button"
                  className={`runner-filter-pill ${runnerFilter === "all" ? "active" : ""}`}
                  onClick={() => setRunnerFilter("all")}
                >
                  {t("compatibility.filterAll")}
                </button>
                <button
                  type="button"
                  className={`runner-filter-pill ${runnerFilter === "proton" ? "active" : ""}`}
                  onClick={() => setRunnerFilter("proton")}
                >
                  {t("compatibility.filterProton")}
                </button>
                <button
                  type="button"
                  className={`runner-filter-pill ${runnerFilter === "wine" ? "active" : ""}`}
                  onClick={() => setRunnerFilter("wine")}
                >
                  {t("compatibility.filterWine")}
                </button>
              </div>
            </div>

            {/* Runner Cards Grid / List */}
            <div className="runner-list-container">
              {filteredRunners.length === 0 ? (
                <div className="runner-empty-state">
                  <Layers size={32} style={{ opacity: 0.4 }} />
                  <p>{t("compatibility.noRunnersDetected")}</p>
                  {runners.length === 0 && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setRunnerViewMode("download")}
                      style={{ marginTop: "var(--space-sm)" }}
                    >
                      <Download size={14} />
                      {t("compatibility.tabDownloadRunners")}
                    </Button>
                  )}
                </div>
              ) : (
                filteredRunners.map((r) => {
                  const isDefault = settings.defaultRunnerPath === r.path;
                  const sizeStr =
                    typeof r.sizeBytes === "number" ? formatBytes(r.sizeBytes) : null;
                  const openTarget = r.installDir || r.path;
                  const testResult = runnerTestResults[r.path];
                  const isTesting = !!testingRunners[r.path];
                  const testFirstLine =
                    testResult?.output
                      .split(/\r?\n/)
                      .map((line) => line.trim())
                      .find(Boolean) ?? "";

                  return (
                    <div key={r.path} className={`runner-card ${isDefault ? "is-default" : ""}`}>
                      <div className="runner-card-main">
                        <div className="runner-card-header">
                          <div className="runner-card-title-wrap">
                            <span className="runner-card-name">{r.name}</span>
                            <Badge variant={r.isProton ? "accent" : "default"}>
                              {(r.kind || "runner").toUpperCase()}
                            </Badge>
                            {r.version && (
                              <Badge variant="default">v{r.version}</Badge>
                            )}
                            {isDefault && (
                              <Badge variant="accent">
                                <Check size={11} style={{ marginRight: 2 }} />
                                {t("compatibility.activeDefault")}
                              </Badge>
                            )}
                            {genericRecommendation?.runner?.path === r.path &&
                              genericRecommendation.confidence !== "none" && (
                                <Badge
                                  variant="accent"
                                  title={genericReason || undefined}
                                >
                                  <Sparkles size={11} style={{ marginRight: 2 }} />
                                  {t("compatibility.recommendedRunner")}
                                </Badge>
                              )}
                          </div>
                        </div>

                        <div className="runner-card-meta">
                          <div className="runner-card-path" title={r.path}>
                            {r.path}
                          </div>
                          <div className="runner-card-footprint">
                            <HardDrive size={12} />
                            <span>
                              {t("compatibility.sizeDisk")}: {sizeStr ?? t("downloadModal.unknownSize")}
                            </span>
                          </div>
                        </div>

                        {testResult && (
                          <div
                            aria-live="polite"
                            style={{
                              fontSize: "var(--text-xs)",
                              color: testResult.ok
                                ? "var(--color-success, #22c55e)"
                                : "var(--color-danger, #ef4444)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={
                              testResult.ok
                                ? [
                                    testResult.output,
                                    testResult.exitCode !== null
                                      ? `exit ${testResult.exitCode}`
                                      : "",
                                  ]
                                    .filter(Boolean)
                                    .join("\n")
                                : (testResult.reason ?? testResult.output)
                            }
                          >
                            {testResult.ok
                              ? `${t("compatibility.runnerWorks")}${testFirstLine ? ` — ${testFirstLine}` : ""}`
                              : t("compatibility.runnerBroken", {
                                  reason:
                                    testResult.reason ||
                                    testFirstLine ||
                                    (testResult.exitCode !== null
                                      ? `exit code ${testResult.exitCode}`
                                      : "unknown error"),
                                })}
                          </div>
                        )}
                      </div>

                      <div className="runner-card-actions">
                        {!isDefault ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              updateSettings((prev) => ({ ...prev, defaultRunnerPath: r.path }))
                            }
                            title={t("compatibility.setAsDefault")}
                          >
                            <Check size={13} />
                            <span>{t("compatibility.setAsDefault")}</span>
                          </Button>
                        ) : null}

                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isTesting}
                          onClick={() => handleTestRunner(r)}
                          title={t("compatibility.testRunner")}
                        >
                          {isTesting ? (
                            <Loader2 size={13} className="runner-spin" />
                          ) : (
                            <Play size={13} />
                          )}
                          <span>
                            {isTesting
                              ? t("compatibility.testingRunner")
                              : t("compatibility.testRunner")}
                          </span>
                        </Button>

                        {openTarget && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleOpenRunnerFolder(openTarget)}
                            title={t("compatibility.openFolder")}
                          >
                            <FolderOpen size={14} />
                          </Button>
                        )}

                        {r.isDeletable && !isDefault && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="runner-delete-btn"
                            onClick={() => setRunnerToDelete(r)}
                            title={t("compatibility.uninstall")}
                          >
                            <Trash2 size={14} />
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* View 2: Download from Sources */}
        {runnerViewMode === "download" && (
          <div className="settings-behavior-card" style={{ padding: "var(--space-md)" }}>
            {/* Source Selection Pills */}
            <div className="runner-source-selector" role="tablist">
              <button
                type="button"
                className={`runner-source-pill ${activeSource === "ge-proton" ? "active" : ""}`}
                onClick={() => setActiveSource("ge-proton")}
              >
                <strong>{t("compatibility.sourceGeProton")}</strong>
              </button>
              <button
                type="button"
                className={`runner-source-pill ${activeSource === "cachyos" ? "active" : ""}`}
                onClick={() => setActiveSource("cachyos")}
              >
                <strong>{t("compatibility.sourceCachyos")}</strong>
              </button>
              <button
                type="button"
                className={`runner-source-pill ${activeSource === "proton-em" ? "active" : ""}`}
                onClick={() => setActiveSource("proton-em")}
              >
                <strong>{t("compatibility.sourceProtonEm")}</strong>
              </button>
              <button
                type="button"
                className={`runner-source-pill ${activeSource === "wine-ge" ? "active" : ""}`}
                onClick={() => setActiveSource("wine-ge")}
              >
                <strong>{t("compatibility.sourceWineGe")}</strong>
              </button>
              <button
                type="button"
                className={`runner-source-pill ${activeSource === "kron4ek" ? "active" : ""}`}
                onClick={() => setActiveSource("kron4ek")}
              >
                <strong>{t("compatibility.sourceKron4ek")}</strong>
              </button>
              <button
                type="button"
                className={`runner-source-pill ${activeSource === "soda" ? "active" : ""}`}
                onClick={() => setActiveSource("soda")}
              >
                <strong>{t("compatibility.sourceSoda")}</strong>
              </button>
              <button
                type="button"
                className={`runner-source-pill ${activeSource === "custom" ? "active" : ""}`}
                onClick={() => setActiveSource("custom")}
              >
                <strong>{t("compatibility.sourceCustomUrl")}</strong>
              </button>
            </div>

            {/* Source Description */}
            <p className="runner-source-description">
              {activeSource === "ge-proton" && t("compatibility.sourceGeProtonDesc")}
              {activeSource === "cachyos" && t("compatibility.sourceCachyosDesc")}
              {activeSource === "proton-em" && t("compatibility.sourceProtonEmDesc")}
              {activeSource === "wine-ge" && t("compatibility.sourceWineGeDesc")}
              {activeSource === "kron4ek" && t("compatibility.sourceKron4ekDesc")}
              {activeSource === "soda" && t("compatibility.sourceSodaDesc")}
              {activeSource === "custom" && t("compatibility.sourceCustomUrlDesc")}
            </p>

            {/* Custom URL Download Form */}
            {activeSource === "custom" ? (
              <div className="runner-custom-url-card">
                <div className="runner-custom-field">
                  <label className="settings-label" htmlFor="custom-runner-url">
                    {t("compatibility.sourceCustomUrl")}
                  </label>
                  <input
                    id="custom-runner-url"
                    type="url"
                    className="settings-input"
                    placeholder={t("compatibility.directUrlPlaceholder")}
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                  />
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: "var(--space-md)" }}>
                  <div className="runner-custom-field">
                    <label className="settings-label" htmlFor="custom-runner-name">
                      {t("compatibility.customRunnerBinary")}
                    </label>
                    <input
                      id="custom-runner-name"
                      type="text"
                      className="settings-input"
                      placeholder={t("compatibility.runnerNamePlaceholder")}
                      value={customRunnerName}
                      onChange={(e) => setCustomRunnerName(e.target.value)}
                    />
                  </div>

                  <div className="runner-custom-field">
                    <label className="settings-label" htmlFor="custom-runner-target">
                      {t("compatibility.selectTargetType")}
                    </label>
                    <select
                      id="custom-runner-target"
                      className="settings-select"
                      value={customTargetType}
                      onChange={(e) => setCustomTargetType(e.target.value as "proton" | "wine")}
                    >
                      <option value="proton">{t("compatibility.targetSteamCompat")}</option>
                      <option value="wine">{t("compatibility.targetWine")}</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "var(--space-sm)" }}>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!customUrl.trim() || !!installingRunners[customRunnerName || "custom-runner"]}
                    onClick={handleInstallCustomUrl}
                  >
                    <Download size={14} />
                    {t("compatibility.installRelease")}
                  </Button>
                </div>
              </div>
            ) : (
              /* GitHub Releases Catalog */
              <div className="runner-release-list">
                {loadingReleases ? (
                  <div className="runner-empty-state">
                    <Loader2 size={24} className="runner-spin" />
                    <p>{t("compatibility.fetchingReleases")}</p>
                  </div>
                ) : releases.length === 0 ? (
                  <div className="runner-empty-state">
                    <p>{t("compatibility.noReleasesFound")}</p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => fetchReleases(activeSource, true)}
                    >
                      {t("compatibility.refreshReleases")}
                    </Button>
                  </div>
                ) : (
                  releases.map((rel) => {
                    const targetType =
                      rel.targetType || (PROTON_SOURCES.includes(rel.source) ? "proton" : "wine");
                    const dateStr = rel.releaseDate || rel.publishedAt;
                    const formattedDate = dateStr
                      ? (() => {
                          const d = new Date(dateStr);
                          return isNaN(d.getTime()) ? null : formatDate(d, language);
                        })()
                      : null;
                    const isInstalled =
                      rel.isInstalled ||
                      runners.some(
                        (r) =>
                          r.name.toLowerCase() === rel.name.toLowerCase() ||
                          (r.version && r.version.toLowerCase() === rel.tag.toLowerCase())
                      );
                    const progressPhase = activeProgress?.status || activeProgress?.phase;
                    const isBusy =
                      !!installingRunners[rel.name] ||
                      (activeProgress?.runnerName === rel.name &&
                        (progressPhase === "downloading" || progressPhase === "extracting"));

                    return (
                      <div key={rel.downloadUrl} className="runner-release-item">
                        <div className="runner-release-main">
                          <div className="runner-release-title-row">
                            <strong>{rel.name}</strong>
                            <Badge variant="default">{rel.tag}</Badge>
                            <Badge variant={targetType === "proton" ? "accent" : "default"}>
                              {(targetType || "runner").toUpperCase()}
                            </Badge>
                            {isInstalled && (
                              <Badge variant="accent">
                                <CheckCircle2 size={12} style={{ marginRight: 2 }} />
                                {t("compatibility.installedBadge")}
                              </Badge>
                            )}
                          </div>

                          <div className="runner-release-meta-row">
                            {rel.sizeBytes && (
                              <span>
                                <HardDrive size={11} style={{ marginRight: 3, verticalAlign: "-1px" }} />
                                {formatBytes(rel.sizeBytes)}
                              </span>
                            )}
                            {formattedDate && <span>{formattedDate}</span>}
                            {rel.downloadUrl && (
                              <a
                                href={rel.downloadUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="runner-notes-link"
                                title={rel.filename}
                              >
                                <ExternalLink size={11} style={{ marginRight: 2 }} />
                                {t("compatibility.viewNotes")}
                              </a>
                            )}
                          </div>
                        </div>

                        <div className="runner-release-action">
                          <Button
                            variant={isInstalled ? "ghost" : "primary"}
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleInstallRelease(rel)}
                          >
                            {isBusy ? (
                              <>
                                <Loader2 size={13} className="runner-spin" />
                                {t("compatibility.downloadingRunner")}
                              </>
                            ) : isInstalled ? (
                              <>
                                <RefreshCw size={13} />
                                {t("compatibility.reinstallRelease")}
                              </>
                            ) : (
                              <>
                                <Download size={13} />
                                {t("compatibility.installRelease")}
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        {/* View 3: Default Runner & Prefix Configuration */}
        {runnerViewMode === "settings" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-md)" }}>
            {/* Default Runner Selector */}
            <div className="settings-behavior-card">
              <div className="settings-control">
                <label className="settings-label" htmlFor="compat-default-runner">
                  {t("compatibility.defaultRunner")}
                </label>
                <p className="settings-helper-lead">
                  {t("compatibility.defaultRunnerDesc")}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-md)", alignItems: "center", marginTop: "var(--space-sm)" }}>
                  <select
                    id="compat-default-runner"
                    className="settings-select"
                    style={{ flex: 1, minWidth: 0 }}
                    value={settings.defaultRunnerPath || ""}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      updateSettings((prev) => ({ ...prev, defaultRunnerPath: val }));
                    }}
                  >
                    <option value="">{t("compatibility.autoDetectRunner")}</option>
                    {runners.map((r) => (
                      <option key={r.path} value={r.path}>
                        {r.name} ({r.kind})
                      </option>
                    ))}
                  </select>

                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleBrowseRunner}
                    title={t("compatibility.browseRunnerBinary")}
                  >
                    {t("common.browse")}
                  </Button>
                </div>
              </div>
            </div>

            {/* Default Prefix Directory */}
            <div className="settings-behavior-card">
              <div className="settings-control">
                <label className="settings-label" htmlFor="compat-prefix-dir">
                  {t("compatibility.defaultPrefixLocation")}
                </label>
                <p className="settings-helper-lead">
                  {t("compatibility.defaultPrefixLocationDesc")}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-md)", alignItems: "center", marginTop: "var(--space-sm)" }}>
                  <input
                    id="compat-prefix-dir"
                    type="text"
                    className="settings-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder="~/.local/share/GameIndex/wineprefixes"
                    value={settings.defaultPrefixBaseDir || ""}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      updateSettings((prev) => ({ ...prev, defaultPrefixBaseDir: val }));
                    }}
                  />
                  <Button variant="secondary" size="sm" onClick={handleBrowsePrefixDir}>
                    {t("common.browse")}
                  </Button>
                </div>
              </div>
            </div>

            {/* Shared Default Prefix */}
            <div className="settings-behavior-card">
              <div className="settings-control">
                <label className="settings-label" htmlFor="compat-default-prefix">
                  {t("compatibility.defaultPrefix")}
                </label>
                <p className="settings-helper-lead">
                  {t("compatibility.defaultPrefixDesc")}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-md)", alignItems: "center", marginTop: "var(--space-sm)" }}>
                  <select
                    id="compat-default-prefix"
                    className="settings-select"
                    style={{ flex: 1, minWidth: 0 }}
                    value={settings.defaultPrefix || ""}
                    onChange={(e) => handleSetDefaultPrefix(e.target.value || null)}
                  >
                    <option value="">{t("compatibility.defaultPrefixIsolated")}</option>
                    {prefixes.map((p) => (
                      <option key={p.path} value={p.path}>
                        {p.name} ({p.path})
                      </option>
                    ))}
                  </select>
                  <Button variant="secondary" size="sm" onClick={handleBrowseDefaultPrefix}>
                    {t("common.browse")}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </SettingsSection>

      {/* Destructive Action Modal: Runner Uninstall */}
      <ConfirmModal
        open={runnerToDelete !== null}
        title={t("compatibility.uninstallConfirmTitle")}
        message={t("compatibility.uninstallConfirmDesc", {
          name: runnerToDelete?.name || "",
          size:
            typeof runnerToDelete?.sizeBytes === "number"
              ? formatBytes(runnerToDelete.sizeBytes)
              : t("downloadModal.unknownSize"),
        })}
        confirmLabel={t("compatibility.uninstall")}
        cancelLabel={t("compatibility.cancelInstall")}
        busy={isDeletingRunner}
        onConfirm={handleDeleteRunnerConfirm}
        onCancel={() => setRunnerToDelete(null)}
      />
    </div>
  );
}
