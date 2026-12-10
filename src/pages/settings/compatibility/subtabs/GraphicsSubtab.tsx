import { useLanguage } from "../../../../context/LanguageContext";
import SettingsSection from "../../SettingsSection";
import SettingsToggleCard from "../../SettingsToggleCard";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";

export function GraphicsSubtab() {
  const { t } = useLanguage();
  const { settings, updateSettings } = useCompatibility();

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-graphics"
        helpArticle="graphics-flags" helpHeading="performance-toggles"
        icon={<CompatibilityIcon />}
        title={t("settings.compatibility.sectionGraphics")}
        desc={t("settings.compatibility.sectionGraphicsDesc")}
      >
        <div className="settings-launcher-grid">
          <SettingsToggleCard
            title={t("compatibility.enableDxvk")}
            desc={t("compatibility.enableDxvkDesc")}
            checked={settings.enableDxvk}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableDxvk: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableVkd3d")}
            desc={t("compatibility.enableVkd3dDesc")}
            checked={settings.enableVkd3d}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableVkd3d: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableVkd3dDescriptorHeap")}
            desc={t("compatibility.enableVkd3dDescriptorHeapDesc")}
            checked={settings.enableVkd3dDescriptorHeap}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableVkd3dDescriptorHeap: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableDxvkNvapi")}
            desc={t("compatibility.enableDxvkNvapiDesc")}
            checked={settings.enableDxvkNvapi}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableDxvkNvapi: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableDxvkAsync")}
            desc={t("compatibility.enableDxvkAsyncDesc")}
            checked={settings.enableDxvkAsync}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableDxvkAsync: v }))}
          />

          {/* DXVK HUD Option */}
          <div className="settings-behavior-card">
            <div className="settings-control">
              <label className="settings-label" htmlFor="compat-dxvk-hud">
                {t("compatibility.dxvkHud")}
              </label>
              <p className="settings-helper-lead">{t("compatibility.dxvkHudDesc")}</p>
              <select
                id="compat-dxvk-hud"
                className="settings-select"
                style={{ marginTop: "var(--space-xs)" }}
                value={settings.customEnvironmentVariables["DXVK_HUD"] || ""}
                onChange={(e) => {
                  const val = e.target.value;
                  updateSettings((prev) => {
                    const copy = { ...prev.customEnvironmentVariables };
                    if (val) copy["DXVK_HUD"] = val;
                    else delete copy["DXVK_HUD"];
                    return { ...prev, customEnvironmentVariables: copy };
                  });
                }}
              >
                <option value="">{t("compatibility.hudDisabled")}</option>
                <option value="fps">{t("compatibility.hudFpsOnly")}</option>
                <option value="fps,devinfo,memory">{t("compatibility.hudStandard")}</option>
                <option value="full">{t("compatibility.hudFull")}</option>
                <option value="compiler">{t("compatibility.hudCompilerOnly")}</option>
              </select>
            </div>
          </div>

          {/* Virtual Desktop Option */}
          <div className="settings-behavior-card">
            <div className="settings-control">
              <label className="settings-label">{t("compatibility.virtualDesktop")}</label>
              <p className="settings-helper-lead">{t("compatibility.virtualDesktopDesc")}</p>
              <div style={{ display: "flex", gap: "var(--space-md)", alignItems: "center", marginTop: "var(--space-xs)" }}>
                <input
                  type="checkbox"
                  id="compat-virtual-desktop"
                  checked={settings.virtualDesktop}
                  onChange={(e) => updateSettings((prev) => ({ ...prev, virtualDesktop: e.target.checked }))}
                />
                <label htmlFor="compat-virtual-desktop" style={{ fontSize: "var(--text-md)", cursor: "pointer" }}>
                  {t("compatibility.enableVirtualDesktop")}
                </label>
              </div>
              {settings.virtualDesktop && (
                <input
                  type="text"
                  className="settings-input"
                  style={{ marginTop: "var(--space-xs)" }}
                  placeholder="1920x1080"
                  value={settings.virtualDesktopRes || "1920x1080"}
                  onChange={(e) => updateSettings((prev) => ({ ...prev, virtualDesktopRes: e.target.value }))}
                />
              )}
            </div>
          </div>
        </div>
      </SettingsSection>
    </div>
  );
}
