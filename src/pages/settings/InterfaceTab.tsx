import { lazy, Suspense } from "react";
import { Gamepad2, Info } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useSettings } from "../../context/SettingsContext";
import { useHandheldMode } from "../../hooks/useHandheldMode";
import type { HandheldPref } from "../../utils/handheld";
import { useSettingsUi } from "./SettingsUiContext";
const LayoutStudio = lazy(() => import("./layoutStudio/LayoutStudio"));
import InterfaceDefaults from "./InterfaceDefaults";
import SettingsSection from "./SettingsSection";
import SettingsToggleCard from "./SettingsToggleCard";
import { Button } from "../../components/ui";
import "./InterfaceTab.css";

const HANDHELD_MODE_OPTIONS: { value: HandheldPref; labelKey: string }[] = [
  { value: "auto", labelKey: "settings.handheld.auto" },
  { value: "on", labelKey: "settings.handheld.on" },
  { value: "off", labelKey: "settings.handheld.off" },
];

/**
 * InterfaceTab
 * ────────────
 * The Interface tab leads with the Layout Studio: a single editable map of the
 * app shell whose live preview is the one place for every navigational and
 * visual element — navbar tabs and buttons, sidebar side and sections, page
 * widgets (per page and app-wide masters), card badges, the now-playing
 * indicator, hero elements and detail tabs.
 *
 * Below it, InterfaceDefaults hosts the two groups the preview cannot express:
 * the app-wide display modes (scale, Simple UI, compact navbar, simple command
 * palette, art backdrop) and the overview detail sections.
 *
 * The Handheld section sits at the end: it drives the compact shell and the
 * layout hand-off owned by `HandheldModeBridge`.
 */
export default function InterfaceTab() {
  const { t } = useLanguage();
  const { isSimpleUi, handheldPerformanceEnabled, setHandheldPerformanceEnabled } =
    useSettings();
  const { pref, setPref, detected } = useHandheldMode();
  const { showAdvanced, setShowAdvanced } = useSettingsUi();

  return (
    <>
      <div className="interface-tab-shell">
        {/* Only worth showing while Simple UI strips every marked element: it
         *  explains the dimmed preview and where to turn the mode off. */}
        {isSimpleUi && (
          <div className="settings-behavior-card interface-tab-note">
            <Info size={16} aria-hidden />
            <span>{t("settings.interface.masterNoteSimple")}</span>
          </div>
        )}

        {showAdvanced ? (
          <Suspense fallback={<p className="interface-tab-note-hint">{t("common.loading")}</p>}>
            <LayoutStudio />
          </Suspense>
        ) : (
          <div className="interface-tab-note-hint">
            <span>{t("settings.interface.studioHiddenHint")}</span>{" "}
            <Button variant="secondary" size="sm" onClick={() => setShowAdvanced(true)}>
              {t("settings.interface.studioHiddenAction")}
            </Button>
          </div>
        )}
      </div>

      {/* App-wide display modes and the overview detail sections — the only
       *  settings the live preview cannot change by itself. */}
      <InterfaceDefaults />

      <SettingsSection
        id="interface-handheld"
        helpArticle="steam-deck"
        icon={<Gamepad2 size={18} />}
        title={t("settings.handheld.title")}
      >
        <div className="settings-control" id="setting-handheld-mode">
          <label className="settings-label">{t("settings.handheld.mode")}</label>
          <p className="settings-helper-lead">{t("settings.handheld.modeDesc")}</p>
          <div
            className="settings-segmented"
            role="group"
            aria-label={t("settings.handheld.mode")}
          >
            {HANDHELD_MODE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={pref === option.value ? "active" : undefined}
                aria-pressed={pref === option.value}
                onClick={() => setPref(option.value)}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
          <p className="settings-helper-lead" data-testid="handheld-detected">
            {detected
              ? t("settings.handheld.detected")
              : t("settings.handheld.notDetected")}
          </p>
        </div>

        <div className="interface-defaults-grid">
          <SettingsToggleCard
            title={t("settings.handheld.performance")}
            desc={t("settings.handheld.performanceDesc")}
            checked={handheldPerformanceEnabled}
            onChange={setHandheldPerformanceEnabled}
          />
        </div>

        <p className="settings-helper-lead">
          {t("settings.handheld.layoutHint")}
        </p>
      </SettingsSection>
    </>
  );
}
