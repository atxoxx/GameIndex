import { useLanguage } from "../../../../context/LanguageContext";
import { Button, Badge } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";

export function MaintenanceSubtab() {
  const { t } = useLanguage();
  const { systemStatus, runningMaintenance, handleRunTool } = useCompatibility();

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
              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  {t("compatibility.osKernel")}
                </span>
                <strong>{systemStatus?.osName || "..."} ({systemStatus?.kernelVersion || "..."})</strong>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  {t("compatibility.displayServer")}
                </span>
                <Badge variant="accent">{systemStatus?.displayServer || "..."}</Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  Vulkan
                </span>
                <Badge variant={systemStatus?.vulkanSupport ? "success" : "default"}>
                  {systemStatus?.vulkanSupport ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  GameMode
                </span>
                <Badge variant={systemStatus?.gamemodeAvailable ? "success" : "default"}>
                  {systemStatus?.gamemodeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  MangoHud
                </span>
                <Badge variant={systemStatus?.mangohudAvailable ? "success" : "default"}>
                  {systemStatus?.mangohudAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  Gamescope
                </span>
                <Badge variant={systemStatus?.gamescopeAvailable ? "success" : "default"}>
                  {systemStatus?.gamescopeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  Winetricks
                </span>
                <Badge variant={systemStatus?.winetricksAvailable ? "success" : "default"}>
                  {systemStatus?.winetricksAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  UMU-Launcher
                </span>
                <Badge variant={systemStatus?.umuAvailable ? "success" : "default"}>
                  {systemStatus?.umuAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
                <span style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", display: "block" }}>
                  {t("compatibility.eacRuntime")}
                </span>
                <Badge variant={systemStatus?.eacRuntimeAvailable ? "success" : "default"}>
                  {systemStatus?.eacRuntimeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
              </div>

              <div style={{ padding: "var(--space-sm)", background: "var(--color-surface-hover)", borderRadius: "var(--radius-sm)" }}>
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
      </SettingsSection>
    </div>
  );
}
