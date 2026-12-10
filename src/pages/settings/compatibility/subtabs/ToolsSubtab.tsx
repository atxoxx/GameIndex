import { Download, Loader2 } from "lucide-react";

import { useLanguage } from "../../../../context/LanguageContext";
import { Button, Card, Badge } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import SettingsToggleCard from "../../SettingsToggleCard";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";

export function ToolsSubtab() {
  const { t } = useLanguage();
  const {
    settings,
    systemStatus,
    installingRuntimes,
    updateSettings,
    handleInstallRuntimes,
  } = useCompatibility();

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-tools"
        helpArticle="compatibility"
        icon={<CompatibilityIcon />}
        title={t("settings.compatibility.sectionTools")}
        desc={t("settings.compatibility.sectionToolsDesc")}
      >
        <div className="settings-launcher-grid">
          <SettingsToggleCard
            title={t("compatibility.enableMangoHud")}
            desc={t("compatibility.enableMangoHudDesc")}
            checked={settings.enableMangoHud}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableMangoHud: v }))}
          />

          {settings.enableMangoHud && (
            <SettingsToggleCard
              title={t("compatibility.mangohudHidden")}
              desc={t("compatibility.mangohudHiddenDesc")}
              checked={settings.mangohudHidden}
              onChange={(v) => updateSettings((prev) => ({ ...prev, mangohudHidden: v }))}
            />
          )}

          <SettingsToggleCard
            title={t("compatibility.enableUmuLauncher")}
            desc={t("compatibility.enableUmuLauncherDesc")}
            checked={settings.enableUmuLauncher}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableUmuLauncher: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableControllerSupport")}
            desc={t("compatibility.enableControllerSupportDesc")}
            checked={settings.enableControllerSupport}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableControllerSupport: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableAnticheatSupport")}
            desc={t("compatibility.enableAnticheatSupportDesc")}
            checked={settings.enableAnticheatSupport}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableAnticheatSupport: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableGameMode")}
            desc={t("compatibility.enableGameModeDesc")}
            checked={settings.enableGameMode}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableGameMode: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.primeRenderOffload")}
            desc={t("compatibility.primeRenderOffloadDesc")}
            checked={settings.primeRenderOffload}
            onChange={(v) => updateSettings((prev) => ({ ...prev, primeRenderOffload: v }))}
          />
        </div>

        {settings.enableAnticheatSupport && (
          <Card className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
            <div className="settings-control">
              <label className="settings-label">{t("compatibility.anticheatRuntimes")}</label>
              <p className="settings-helper-lead">{t("compatibility.anticheatRuntimesDesc")}</p>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "var(--space-sm)",
                  marginTop: "var(--space-sm)",
                  alignItems: "center",
                }}
              >
                <Badge variant={systemStatus?.eacRuntimeAvailable ? "success" : "default"}>
                  {t("compatibility.eacRuntime")}: {systemStatus?.eacRuntimeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
                <Badge variant={systemStatus?.battleyeRuntimeAvailable ? "success" : "default"}>
                  {t("compatibility.battleyeRuntime")}: {systemStatus?.battleyeRuntimeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
                {!(systemStatus?.eacRuntimeAvailable && systemStatus?.battleyeRuntimeAvailable) && (
                  <Button size="sm" onClick={handleInstallRuntimes} disabled={installingRuntimes}>
                    {installingRuntimes ? (
                      <>
                        <Loader2 size={14} className="runner-spin" />
                        {t("compatibility.installingRuntimes")}
                      </>
                    ) : (
                      <>
                        <Download size={14} />
                        {t("compatibility.installRuntimes")}
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          </Card>
        )}
      </SettingsSection>
    </div>
  );
}
