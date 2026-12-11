import { useState } from "react";
import { useLanguage } from "../../../../context/LanguageContext";
import { Button, Badge, ConfirmModal } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";
import type { CompatibilityProfileImportMode } from "../useCompatibilityCore";

export function MaintenanceSubtab() {
  const { t } = useLanguage();
  const {
    systemStatus,
    runningMaintenance,
    handleRunTool,
    profileTransferBusy,
    handleExportCompatibilityProfile,
    pickCompatibilityProfileForImport,
    applyCompatibilityProfileImport,
  } = useCompatibility();

  // Import is merge-by-default; "replace" only takes effect after the user
  // confirms it in the modal below. The picked file's contents are held
  // until then so cancelling applies nothing.
  const [importMode, setImportMode] = useState<CompatibilityProfileImportMode>("merge");
  const [pendingImportJson, setPendingImportJson] = useState<string | null>(null);

  const handlePickImport = async () => {
    const json = await pickCompatibilityProfileForImport();
    if (json) setPendingImportJson(json);
  };

  const handleConfirmImport = async () => {
    if (!pendingImportJson) return;
    const applied = await applyCompatibilityProfileImport(pendingImportJson, importMode);
    if (applied) setPendingImportJson(null);
    // On failure the modal stays open (the error toast explains why) so the
    // user can retry with another file or cancel without changing anything.
  };

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-system"
        helpArticle="troubleshooting"
        icon={<CompatibilityIcon />}
        title={t("settings.compatibility.sectionSystem")}
        desc={t("settings.compatibility.sectionSystemDesc")}
      >
        <div className="settings-behavior-card">
          <div className="settings-control">
            <label className="settings-label">{t("compatibility.systemStatus")}</label>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
                gap: "var(--space-md)",
                marginTop: "var(--space-md)",
              }}
            >
              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  {t("compatibility.osKernel")}
                </span>
                <strong>{systemStatus?.osName || "..."} ({systemStatus?.kernelVersion || "..."})</strong>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  {t("compatibility.displayServer")}
                </span>
                <Badge variant="accent">{systemStatus?.displayServer || "..."}</Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  Vulkan
                </span>
                <Badge variant={systemStatus?.vulkanSupport ? "success" : "default"}>
                  {systemStatus?.vulkanSupport ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  GameMode
                </span>
                <Badge variant={systemStatus?.gamemodeAvailable ? "success" : "default"}>
                  {systemStatus?.gamemodeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  MangoHud
                </span>
                <Badge variant={systemStatus?.mangohudAvailable ? "success" : "default"}>
                  {systemStatus?.mangohudAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  Gamescope
                </span>
                <Badge variant={systemStatus?.gamescopeAvailable ? "success" : "default"}>
                  {systemStatus?.gamescopeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  Winetricks
                </span>
                <Badge variant={systemStatus?.winetricksAvailable ? "success" : "default"}>
                  {systemStatus?.winetricksAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  UMU-Launcher
                </span>
                <Badge variant={systemStatus?.umuAvailable ? "success" : "default"}>
                  {systemStatus?.umuAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  {t("compatibility.eacRuntime")}
                </span>
                <Badge variant={systemStatus?.eacRuntimeAvailable ? "success" : "default"}>
                  {systemStatus?.eacRuntimeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div className="compat-status-tile" style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  {t("compatibility.battleyeRuntime")}
                </span>
                <Badge variant={systemStatus?.battleyeRuntimeAvailable ? "success" : "default"}>
                  {systemStatus?.battleyeRuntimeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>
            </div>
          </div>
        </div>

        {/* Prefix Maintenance Tools */}
        <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
          <div className="settings-control">
            <label className="settings-label">{t("compatibility.maintenance")}</label>
            <p className="settings-helper-lead">{t("compatibility.maintenanceDesc")}</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-sm)", marginTop: "var(--space-sm)" }}>
              <Button
                variant="danger"
                size="sm"
                onClick={() => handleRunTool("kill")}
                disabled={runningMaintenance}
              >
                {t("compatibility.killAllWineProcesses")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleRunTool("winecfg")}
                disabled={runningMaintenance}
              >
                Winecfg
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleRunTool("winetricks")}
                disabled={runningMaintenance}
              >
                Winetricks
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleRunTool("regedit")}
                disabled={runningMaintenance}
              >
                Regedit
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleRunTool("taskmgr")}
                disabled={runningMaintenance}
              >
                Taskmgr
              </Button>
            </div>
          </div>
        </div>

        {/* Compatibility profile transfer */}
        <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
          <div className="settings-control">
            <label className="settings-label">{t("compatibility.profileTransfer")}</label>
            <p className="settings-helper-lead">{t("compatibility.profileTransferDesc")}</p>
            <p className="settings-helper-lead">{t("compatibility.profileMachinePathsNote")}</p>
            <div
              role="radiogroup"
              aria-label={t("compatibility.profileImportMode")}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-xs)", marginTop: "var(--space-sm)" }}
            >
              <label style={{ display: "flex", gap: "var(--space-sm)", alignItems: "flex-start", cursor: "pointer" }}>
                <input
                  type="radio"
                  name="compat-profile-import-mode"
                  checked={importMode === "merge"}
                  onChange={() => setImportMode("merge")}
                  disabled={profileTransferBusy}
                />
                <span>
                  <strong>{t("compatibility.profileImportModeMerge")}</strong>
                  <span className="settings-helper-lead" style={{ display: "block" }}>
                    {t("compatibility.profileImportModeMergeDesc")}
                  </span>
                </span>
              </label>
              <label style={{ display: "flex", gap: "var(--space-sm)", alignItems: "flex-start", cursor: "pointer" }}>
                <input
                  type="radio"
                  name="compat-profile-import-mode"
                  checked={importMode === "replace"}
                  onChange={() => setImportMode("replace")}
                  disabled={profileTransferBusy}
                />
                <span>
                  <strong>{t("compatibility.profileImportModeReplace")}</strong>
                  <span className="settings-helper-lead" style={{ display: "block" }}>
                    {t("compatibility.profileImportModeReplaceDesc")}
                  </span>
                </span>
              </label>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-sm)", marginTop: "var(--space-sm)" }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleExportCompatibilityProfile()}
                disabled={profileTransferBusy}
              >
                {t("compatibility.exportProfile")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handlePickImport()}
                disabled={profileTransferBusy}
              >
                {t("compatibility.importProfile")}
              </Button>
            </div>
          </div>
        </div>
      </SettingsSection>

      <ConfirmModal
        open={pendingImportJson !== null}
        title={t("compatibility.profileImportConfirmTitle")}
        message={
          importMode === "replace"
            ? t("compatibility.profileImportConfirmReplace")
            : t("compatibility.profileImportConfirmMerge")
        }
        confirmLabel={
          importMode === "replace"
            ? t("compatibility.profileImportReplaceAction")
            : t("compatibility.profileImportMergeAction")
        }
        confirmVariant={importMode === "replace" ? "danger" : "primary"}
        busy={profileTransferBusy}
        onConfirm={() => void handleConfirmImport()}
        onCancel={() => setPendingImportJson(null)}
      />
    </div>
  );
}
