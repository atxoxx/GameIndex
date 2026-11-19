// SettingsView — System hub sub-view with the couch-relevant quick
// preferences: the Big Screen layout preset, the active theme and the
// app landing page. Everything else belongs to the desktop Settings
// page.

import { useCallback } from "react";
import { useLanguage } from "../../../context/LanguageContext";
import { useSettings } from "../../../context/SettingsContext";
import { useTheme } from "../../../context/ThemeContext";
import { useBigScreenPrefs } from "../../../context/BigScreenPrefsContext";
import { useHandheldMode } from "../../../hooks/useHandheldMode";
import type { HandheldPref } from "../../../utils/handheld";
import { useFocusable } from "../../../hooks/useFocusable";
import PresetPicker from "../shell/PresetPicker";

const HANDHELD_MODE_LABEL: Record<HandheldPref, string> = {
  auto: "settings.handheld.auto",
  on: "settings.handheld.on",
  off: "settings.handheld.off",
};

const HANDHELD_MODE_CYCLE: readonly HandheldPref[] = ["auto", "on", "off"];

export default function SettingsView() {
  const { t } = useLanguage();
  const { currentTheme, setTheme, themes } = useTheme();
  const {
    landingPage,
    setLandingPage,
    handheldPerformanceEnabled,
    setHandheldPerformanceEnabled,
  } = useSettings();
  const { prefs, setPreset } = useBigScreenPrefs();
  const { pref: handheldPref, setPref: setHandheldPref } = useHandheldMode();

  const handleCycleTheme = useCallback(() => {
    const ids = themes.map((t) => t.id);
    const idx = ids.indexOf(currentTheme);
    const nextIdx = (idx + 1) % ids.length;
    setTheme(ids[nextIdx]);
  }, [currentTheme, setTheme, themes]);

  const handleCycleLanding = useCallback(() => {
    const pages: ("library" | "store" | "activity" | "settings")[] = [
      "library",
      "store",
      "activity",
      "settings",
    ];
    const curPage = landingPage === "deals" || landingPage === "wishlist" || landingPage === "news" || landingPage === "community" || landingPage === "downloads" || landingPage === "storage" || landingPage === "achievements" ? "library" : landingPage;
    const idx = pages.indexOf(curPage as any);
    const nextIdx = (idx + 1) % pages.length;
    setLandingPage(pages[nextIdx] as any);
  }, [landingPage, setLandingPage]);

  const themeBtnProps = useFocusable(handleCycleTheme);
  const landingBtnProps = useFocusable(handleCycleLanding);

  const handleCycleHandheldMode = useCallback(() => {
    const index = HANDHELD_MODE_CYCLE.indexOf(handheldPref);
    const next = HANDHELD_MODE_CYCLE[(index + 1) % HANDHELD_MODE_CYCLE.length];
    setHandheldPref(next ?? "auto");
  }, [handheldPref, setHandheldPref]);

  const handleToggleHandheldPerformance = useCallback(() => {
    setHandheldPerformanceEnabled(!handheldPerformanceEnabled);
  }, [handheldPerformanceEnabled, setHandheldPerformanceEnabled]);

  const handheldBtnProps = useFocusable(handleCycleHandheldMode);
  const handheldPerfBtnProps = useFocusable(handleToggleHandheldPerformance);

  return (
    <div className="bigscreen-system-section-view">
      <h3>{t("bigscreen.system.preferencesTitle")}</h3>
      <div className="system-settings-list">
        <div className="system-setting-row system-setting-row--stacked">
          <div className="setting-info">
            <span className="setting-label">
              {t("bigscreen.system.layoutStyle")}
            </span>
            <span className="setting-desc">
              {t("bigscreen.system.layoutStyleDesc")}
            </span>
          </div>
          <PresetPicker value={prefs.preset} onChange={setPreset} />
          <span className="setting-hint">
            {t("bigscreen.system.layoutStyleHint")}
          </span>
        </div>

        <div className="system-setting-row">
          <div className="setting-info">
            <span className="setting-label">{t("bigscreen.system.appearance")}</span>
            <span className="setting-desc">{t("bigscreen.system.appearanceDesc")}</span>
          </div>
          <button type="button" className="setting-cycle-btn" {...themeBtnProps}>
            {currentTheme.toUpperCase()}
          </button>
        </div>

        <div className="system-setting-row">
          <div className="setting-info">
            <span className="setting-label">{t("bigscreen.system.defaultPage")}</span>
            <span className="setting-desc">{t("bigscreen.system.defaultPageDesc")}</span>
          </div>
          <button type="button" className="setting-cycle-btn" {...landingBtnProps}>
            {landingPage.toUpperCase()}
          </button>
        </div>

        <div className="system-setting-row">
          <div className="setting-info">
            <span className="setting-label">{t("settings.handheld.mode")}</span>
            <span className="setting-desc">{t("settings.handheld.modeDesc")}</span>
          </div>
          <button type="button" className="setting-cycle-btn" {...handheldBtnProps}>
            {t(HANDHELD_MODE_LABEL[handheldPref]).toUpperCase()}
          </button>
        </div>

        <div className="system-setting-row">
          <div className="setting-info">
            <span className="setting-label">
              {t("settings.handheld.performance")}
            </span>
            <span className="setting-desc">
              {t("settings.handheld.performanceDesc")}
            </span>
          </div>
          <button type="button" className="setting-cycle-btn" {...handheldPerfBtnProps}>
            {t(
              handheldPerformanceEnabled
                ? "settings.handheld.on"
                : "settings.handheld.off",
            ).toUpperCase()}
          </button>
        </div>
      </div>
    </div>
  );
}
