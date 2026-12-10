import { useLanguage } from "../../../../context/LanguageContext";
import SettingsSection from "../../SettingsSection";
import SettingsToggleCard from "../../SettingsToggleCard";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";

export function SyncEngineSubtab() {
  const { t } = useLanguage();
  const { settings, updateSettings } = useCompatibility();

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-sync-engine"
        helpArticle="graphics-flags"
        icon={<CompatibilityIcon />}
        title={t("compatibility.subtabSyncEngine")}
        desc={t("compatibility.subtabSyncEngineDesc")}
      >
        <div className="settings-launcher-grid">
          <SettingsToggleCard
            title={t("compatibility.enableFsync")}
            desc={t("compatibility.enableFsyncDesc")}
            checked={settings.enableFsync}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableFsync: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableEsync")}
            desc={t("compatibility.enableEsyncDesc")}
            checked={settings.enableEsync}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableEsync: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableNtsync")}
            desc={t("compatibility.enableNtsyncDesc")}
            checked={settings.enableNtsync}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableNtsync: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableWayland")}
            desc={t("compatibility.enableWaylandDesc")}
            checked={settings.enableWayland}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableWayland: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableWow64")}
            desc={t("compatibility.enableWow64Desc")}
            checked={settings.enableWow64}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableWow64: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableLargeAddressAware")}
            desc={t("compatibility.enableLargeAddressAwareDesc")}
            checked={settings.enableLargeAddressAware}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableLargeAddressAware: v }))}
          />

          {/* Debug Channels */}
          <div className="settings-behavior-card">
            <div className="settings-control">
              <label className="settings-label" htmlFor="compat-wine-debug">
                {t("compatibility.wineDebug")}
              </label>
              <p className="settings-helper-lead">{t("compatibility.wineDebugDesc")}</p>
              <select
                id="compat-wine-debug"
                className="settings-select"
                style={{ marginTop: "var(--space-xs)" }}
                value={settings.wineDebug || "-all"}
                onChange={(e) => updateSettings((prev) => ({ ...prev, wineDebug: e.target.value }))}
              >
                <option value="-all">{t("compatibility.debugDisabled")}</option>
                <option value="warn+all">{t("compatibility.debugWarnOnly")}</option>
                <option value="fixme-all">{t("compatibility.debugFixmeOnly")}</option>
                <option value="+loaddll">{t("compatibility.debugDllLoads")}</option>
                <option value="all">{t("compatibility.debugAllVerbose")}</option>
              </select>
            </div>
          </div>

          {/* Audio Driver */}
          <div className="settings-behavior-card">
            <div className="settings-control">
              <label className="settings-label" htmlFor="compat-audio-driver">
                {t("compatibility.audioDriver")}
              </label>
              <p className="settings-helper-lead">{t("compatibility.audioDriverDesc")}</p>
              <select
                id="compat-audio-driver"
                className="settings-select"
                style={{ marginTop: "var(--space-xs)" }}
                value={settings.audioDriver || ""}
                onChange={(e) => updateSettings((prev) => ({ ...prev, audioDriver: e.target.value || null }))}
              >
                <option value="">{t("compatibility.audioDriverAuto")}</option>
                <option value="pulse">PulseAudio</option>
                <option value="alsa">ALSA</option>
                <option value="oss">OSS</option>
              </select>
            </div>
          </div>
        </div>
      </SettingsSection>
    </div>
  );
}
