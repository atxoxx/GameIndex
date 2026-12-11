import { useLanguage } from "../../../../context/LanguageContext";
import SettingsSection from "../../SettingsSection";
import SettingsToggleCard from "../../SettingsToggleCard";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";
import { NotInstalledBadge } from "./NotInstalledBadge";

export function GamescopeSubtab() {
  const { t } = useLanguage();
  const { settings, systemStatus, updateSettings } = useCompatibility();

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-gamescope"
        helpArticle="steam-deck" helpHeading="gamescope-integration"
        icon={<CompatibilityIcon />}
        title={t("compatibility.subtabGamescope")}
        desc={t("compatibility.subtabGamescopeDesc")}
      >
        <SettingsToggleCard
          title={
            <>
              {t("compatibility.enableGamescope")}
              <NotInstalledBadge available={systemStatus?.gamescopeAvailable} />
            </>
          }
          desc={t("compatibility.enableGamescopeDesc")}
          checked={settings.enableGamescope}
          onChange={(v) => updateSettings((prev) => ({ ...prev, enableGamescope: v }))}
        />

        {settings.enableGamescope && (
          <div className="gamescope-config-card">
            {/* Window Mode */}
            <div className="gamescope-control-row">
              <label className="settings-label">{t("compatibility.gamescopeWindowMode")}</label>
              <div className="gamescope-pill-group">
                {(["fullscreen", "borderless", "windowed"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`gamescope-pill-btn ${(settings.gamescopeMode || "fullscreen") === m ? "active" : ""}`}
                    onClick={() => updateSettings((prev) => ({ ...prev, gamescopeMode: m }))}
                  >
                    {t(`compatibility.mode_${m}`)}
                  </button>
                ))}
              </div>
            </div>

            {/* Resolution Inputs */}
            <div className="gamescope-res-grid">
              <div className="gamescope-control-row">
                <label className="settings-label">{t("compatibility.renderResolution")}</label>
                <p className="settings-helper-lead">{t("compatibility.renderResolutionDesc")}</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-sm)", marginTop: "var(--space-2xs)" }}>
                  <input
                    type="number"
                    className="settings-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder={t("compatibility.renderWidthPlaceholder")}
                    value={settings.gamescopeGameWidth || ""}
                    onChange={(e) => {
                      const val = e.target.value ? parseInt(e.target.value, 10) : null;
                      updateSettings((prev) => ({ ...prev, gamescopeGameWidth: val }));
                    }}
                  />
                  <input
                    type="number"
                    className="settings-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder={t("compatibility.renderHeightPlaceholder")}
                    value={settings.gamescopeGameHeight || ""}
                    onChange={(e) => {
                      const val = e.target.value ? parseInt(e.target.value, 10) : null;
                      updateSettings((prev) => ({ ...prev, gamescopeGameHeight: val }));
                    }}
                  />
                </div>
                <div className="gamescope-chips">
                  {[
                    { label: "720p", w: 1280, h: 720 },
                    { label: "1080p", w: 1920, h: 1080 },
                    { label: "1440p", w: 2560, h: 1440 },
                    { label: "4K", w: 3840, h: 2160 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="gamescope-chip"
                      onClick={() => updateSettings((prev) => ({
                        ...prev,
                        gamescopeGameWidth: preset.w,
                        gamescopeGameHeight: preset.h,
                      }))}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="gamescope-control-row">
                <label className="settings-label">{t("compatibility.outputResolution")}</label>
                <p className="settings-helper-lead">{t("compatibility.outputResolutionDesc")}</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-sm)", marginTop: "var(--space-2xs)" }}>
                  <input
                    type="number"
                    className="settings-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder={t("compatibility.displayWidthPlaceholder")}
                    value={settings.gamescopeWindowWidth || ""}
                    onChange={(e) => {
                      const val = e.target.value ? parseInt(e.target.value, 10) : null;
                      updateSettings((prev) => ({ ...prev, gamescopeWindowWidth: val }));
                    }}
                  />
                  <input
                    type="number"
                    className="settings-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder={t("compatibility.displayHeightPlaceholder")}
                    value={settings.gamescopeWindowHeight || ""}
                    onChange={(e) => {
                      const val = e.target.value ? parseInt(e.target.value, 10) : null;
                      updateSettings((prev) => ({ ...prev, gamescopeWindowHeight: val }));
                    }}
                  />
                </div>
                <div className="gamescope-chips">
                  {[
                    { label: "1080p", w: 1920, h: 1080 },
                    { label: "1440p", w: 2560, h: 1440 },
                    { label: "4K", w: 3840, h: 2160 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="gamescope-chip"
                      onClick={() => updateSettings((prev) => ({
                        ...prev,
                        gamescopeWindowWidth: preset.w,
                        gamescopeWindowHeight: preset.h,
                      }))}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Upscaling Filter */}
            <div className="gamescope-control-row">
              <label className="settings-label">{t("compatibility.upscalingFilter")}</label>
              <div className="gamescope-pill-group">
                {[
                  { key: "fsr" },
                  { key: "nis" },
                  { key: "linear" },
                  { key: "nearest" },
                  { key: "integer" },
                ].map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    className={`gamescope-pill-btn ${(settings.gamescopeFilter || "fsr") === f.key ? "active" : ""}`}
                    onClick={() => updateSettings((prev) => ({ ...prev, gamescopeFilter: f.key }))}
                  >
                    {t(`compatibility.filter_${f.key}`)}
                  </button>
                ))}
              </div>
            </div>

            {/* FSR Sharpness slider */}
            {settings.gamescopeFilter === "fsr" && (
              <div className="gamescope-control-row">
                <label className="settings-label">{t("compatibility.fsrSharpness")}</label>
                <div className="gamescope-range-wrap">
                  <input
                    type="range"
                    min="0"
                    max="20"
                    className="gamescope-slider"
                    value={settings.gamescopeFsrSharpness ?? 5}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      updateSettings((prev) => ({ ...prev, gamescopeFsrSharpness: val }));
                    }}
                  />
                  <span className="gamescope-range-val">{settings.gamescopeFsrSharpness ?? 5}</span>
                </div>
              </div>
            )}

            {/* Frame rate limit & Refresh Rate */}
            <div className="gamescope-res-grid">
              <div className="gamescope-control-row">
                <label className="settings-label">{t("compatibility.frameRateLimit")}</label>
                <div className="gamescope-pill-group">
                  {[null, 30, 40, 60, 120, 144].map((fps) => (
                    <button
                      key={fps === null ? "off" : fps}
                      type="button"
                      className={`gamescope-pill-btn ${settings.gamescopeFpsLimit === fps ? "active" : ""}`}
                      onClick={() => updateSettings((prev) => ({ ...prev, gamescopeFpsLimit: fps }))}
                    >
                      {fps === null ? t("common.off") : `${fps} FPS`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="gamescope-control-row">
                <label className="settings-label">{t("compatibility.refreshRate")}</label>
                <div className="gamescope-pill-group">
                  {[null, 60, 120, 144, 165, 240].map((hz) => (
                    <button
                      key={hz === null ? "off" : hz}
                      type="button"
                      className={`gamescope-pill-btn ${settings.gamescopeRefreshRate === hz ? "active" : ""}`}
                      onClick={() => updateSettings((prev) => ({ ...prev, gamescopeRefreshRate: hz }))}
                    >
                      {hz === null ? t("common.off") : `${hz} Hz`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Toggles: VRR, HDR, Stretch */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-md)", marginTop: "var(--space-sm)" }}>
              <label className="settings-checkbox-label" style={{ display: "flex", alignItems: "center", gap: "var(--space-sm)", cursor: "pointer", fontSize: "var(--text-md)" }}>
                <input
                  type="checkbox"
                  checked={settings.gamescopeAdaptiveSync}
                  onChange={(e) => updateSettings((prev) => ({ ...prev, gamescopeAdaptiveSync: e.target.checked }))}
                />
                <span>{t("compatibility.adaptiveSync")}</span>
              </label>

              <label className="settings-checkbox-label" style={{ display: "flex", alignItems: "center", gap: "var(--space-sm)", cursor: "pointer", fontSize: "var(--text-md)" }}>
                <input
                  type="checkbox"
                  checked={settings.gamescopeHdr}
                  onChange={(e) => updateSettings((prev) => ({ ...prev, gamescopeHdr: e.target.checked }))}
                />
                <span>{t("compatibility.hdrEnabled")}</span>
              </label>

              <label className="settings-checkbox-label" style={{ display: "flex", alignItems: "center", gap: "var(--space-sm)", cursor: "pointer", fontSize: "var(--text-md)" }}>
                <input
                  type="checkbox"
                  checked={settings.gamescopeStretch}
                  onChange={(e) => updateSettings((prev) => ({ ...prev, gamescopeStretch: e.target.checked }))}
                />
                <span>{t("compatibility.stretchAspect")}</span>
              </label>
            </div>

            {/* Additional custom args */}
            <div className="gamescope-control-row" style={{ marginTop: "var(--space-sm)" }}>
              <label className="settings-label" htmlFor="compat-gamescope-args">
                {t("compatibility.additionalGamescopeArgs")}
              </label>
              <input
                id="compat-gamescope-args"
                type="text"
                className="settings-input"
                placeholder="e.g. --prefer-vk-device 1002:73bf"
                value={settings.gamescopeArgs || ""}
                onChange={(e) => {
                  const val = e.target.value || null;
                  updateSettings((prev) => ({ ...prev, gamescopeArgs: val }));
                }}
              />
            </div>
          </div>
        )}
      </SettingsSection>
    </div>
  );
}
