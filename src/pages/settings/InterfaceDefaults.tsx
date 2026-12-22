import { useMemo } from "react";
import { List, SlidersHorizontal } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useShelves } from "../../context/ShelfContext";
import { useLayoutSettings, useSettings, type DetailSectionKey, type UiScale } from "../../context/SettingsContext";
import { buildDetailSectionItems } from "./interfaceItems";
import SettingsSection from "./SettingsSection";
import SettingsToggleCard from "./SettingsToggleCard";
import { PALETTE_SCOPES } from "../../components/command-palette/commandPaletteScopes";
import "./InterfaceDefaults.css";

const UI_SCALE_OPTIONS: { value: UiScale; labelKey: string }[] = [
  { value: "auto", labelKey: "settings.appearance.uiScaleAuto" },
  { value: "85", labelKey: "settings.appearance.uiScale85" },
  { value: "100", labelKey: "settings.appearance.uiScale100" },
  { value: "110", labelKey: "settings.appearance.uiScale110" },
  { value: "125", labelKey: "settings.appearance.uiScale125" },
  { value: "150", labelKey: "settings.appearance.uiScale150" },
  { value: "175", labelKey: "settings.appearance.uiScale175" },
  { value: "200", labelKey: "settings.appearance.uiScale200" },
];

/** Detail-page tabs are edited per page inside the Layout Studio's page
 *  editor. Keep only the overview sections here so every toggle has a single
 *  owner and the two surfaces never fight over the same setting. */
const TAB_DETAIL_KEYS: ReadonlySet<DetailSectionKey> = new Set([
  "reviews",
  "activity",
  "gallery",
  "notes",
  "achievements",
  "mods",
  "weblinks",
  "pcgamingwiki",
  "news",
  "map",
]);

/**
 * InterfaceDefaults
 * ─────────────────
 * The app-wide controls that sit outside the Layout Studio's live preview:
 * the interface scale, the display modes that reshape the whole shell (Simple
 * UI, compact navbar, simple command palette, art backdrop) and the overview
 * detail sections.
 *
 * Everything the preview *can* edit — navbar items, per-page widgets, sidebar
 * side and sections, card badges, hero and detail tabs — lives there now, so
 * each setting has exactly one home.
 */
export default function InterfaceDefaults() {
  const { t } = useLanguage();
  const {
    uiScale,
    setUiScale,
    uiDensityMode,
    setUiDensityMode,
    navbarMode,
    setNavbarMode,
    commandPaletteMode,
    setCommandPaletteMode,
    cpDefaultScope,
    setCpDefaultScope,
    cpPreviewDefault,
    setCpPreviewDefault,
    cpStoreSearchEnabled,
    setCpStoreSearchEnabled,
    cpRememberLast,
    setCpRememberLast,
    cpEnterOpensPage,
    setCpEnterOpensPage,
    showGameArtBackdrop,
    setShowGameArtBackdrop,
    showHeroTilt,
    setShowHeroTilt,
    showHeroBackdropControls,
    setShowHeroBackdropControls,
    showHeroInteractiveControls,
    setShowHeroInteractiveControls,
    showDeckVerified,
  } = useSettings();
  const { detailSectionVisible, setDetailSectionVisible } = useLayoutSettings();
  const { enabled: shelvesEnabled, setEnabled: setShelvesEnabled } = useShelves();

  const detailSections = useMemo(
    () =>
      buildDetailSectionItems(showDeckVerified).filter(
        (item) => !TAB_DETAIL_KEYS.has(item.key),
      ),
    [showDeckVerified],
  );

  return (
    <>
      {/* ── Global appearance ───────────────────────────────────── */}
      <SettingsSection
        id="interface-defaults-layout"
        helpArticle="interface"
        icon={<SlidersHorizontal size={18} />}
        title={t("settings.interface.globalAppearance")}
        desc={t("settings.interface.globalAppearanceDesc")}
      >
        <div className="interface-defaults-layout">
          <div
            className="settings-control interface-defaults-control"
            id="setting-ui-scale"
          >
            <label className="settings-label" htmlFor="interface-ui-scale">
              {t("settings.appearance.uiScaleTitle")}
            </label>
            <p className="settings-helper-lead">
              {t("settings.appearance.uiScaleDesc")}
            </p>
            <select
              id="interface-ui-scale"
              className="settings-select"
              value={uiScale}
              onChange={(e) => setUiScale(e.target.value as UiScale)}
            >
              {UI_SCALE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </option>
              ))}
            </select>
          </div>

          <div className="interface-defaults-grid">
            <div id="setting-simple-ui">
              <SettingsToggleCard
                title={t("settings.appearance.simpleUiTitle")}
                desc={t("settings.appearance.simpleUiDesc")}
                checked={uiDensityMode === "simple"}
                onChange={(checked) => setUiDensityMode(checked ? "simple" : "complete")}
              />
            </div>
            <SettingsToggleCard
              title={t("settings.appearance.navbarCompactTitle")}
              desc={t("settings.appearance.navbarCompactDesc")}
              checked={navbarMode === "compact"}
              onChange={(checked) => setNavbarMode(checked ? "compact" : "full")}
            />
            <SettingsToggleCard
              title={t("settings.appearance.cmdPaletteSimpleTitle")}
              desc={t("settings.appearance.cmdPaletteSimpleDesc")}
              checked={commandPaletteMode === "simple"}
              onChange={(checked) =>
                setCommandPaletteMode(checked ? "simple" : "full")
              }
            />
            <SettingsToggleCard
              id="setting-cp-remember-last"
              title={t("settings.appearance.cpRememberTitle")}
              desc={t("settings.appearance.cpRememberDesc")}
              checked={cpRememberLast}
              onChange={setCpRememberLast}
            />
            <SettingsToggleCard
              id="setting-cp-enter-opens"
              title={t("settings.appearance.cpEnterTitle")}
              desc={t("settings.appearance.cpEnterDesc")}
              checked={cpEnterOpensPage}
              onChange={setCpEnterOpensPage}
            />
            <SettingsToggleCard
              id="setting-cp-store-search"
              title={t("settings.appearance.cpStoreTitle")}
              desc={t("settings.appearance.cpStoreDesc")}
              checked={cpStoreSearchEnabled}
              onChange={setCpStoreSearchEnabled}
            />
            <SettingsToggleCard
              id="setting-cp-preview-default"
              title={t("settings.appearance.cpPreviewTitle")}
              desc={t("settings.appearance.cpPreviewDesc")}
              checked={cpPreviewDefault}
              onChange={setCpPreviewDefault}
            />
            <div
              className="settings-control interface-defaults-control"
              id="setting-cp-default-scope"
            >
              <label className="settings-label" htmlFor="interface-cp-default-scope">
                {t("settings.appearance.cpDefaultScopeTitle")}
              </label>
              <select
                id="interface-cp-default-scope"
                className="settings-select"
                value={cpDefaultScope}
                onChange={(e) => setCpDefaultScope(e.target.value)}
              >
                {PALETTE_SCOPES.map((scope) => (
                  <option key={scope.id} value={scope.id}>
                    {t(scope.labelKey)}
                  </option>
                ))}
              </select>
            </div>
            <SettingsToggleCard
              id="setting-art-backdrop"
              title={t("settings.appearance.artBackdropTitle")}
              desc={t("settings.appearance.artBackdropDesc")}
              checked={showGameArtBackdrop}
              onChange={setShowGameArtBackdrop}
            />
            <SettingsToggleCard
              title={t("settings.appearance.heroTiltTitle")}
              desc={t("settings.appearance.heroTiltDesc")}
              checked={showHeroTilt}
              onChange={setShowHeroTilt}
            />
            <SettingsToggleCard
              title={t("settings.appearance.heroBackdropControlsTitle")}
              desc={t("settings.appearance.heroBackdropControlsDesc")}
              checked={showHeroBackdropControls}
              onChange={setShowHeroBackdropControls}
            />
            <SettingsToggleCard
              title={t("settings.appearance.heroInteractiveControlsTitle")}
              desc={t("settings.appearance.heroInteractiveControlsDesc")}
              checked={showHeroInteractiveControls}
              onChange={setShowHeroInteractiveControls}
            />
            <SettingsToggleCard
              title={t("settings.interface.smartShelvesTitle")}
              desc={t("settings.interface.smartShelvesDesc")}
              checked={shelvesEnabled}
              onChange={setShelvesEnabled}
            />
          </div>
        </div>
      </SettingsSection>

      {/* ── Game & store detail sections (overview only) ───────── */}
      <SettingsSection
        id="interface-defaults-detail-sections"
        helpArticle="gamedetails"
        advanced
        icon={<List size={18} />}
        title={t("settings.detailSections.title")}
        desc={t("settings.detailSections.desc")}
      >
        <p className="settings-helper-text">
          {t("settings.interface.detailSectionsStudioNote")}
        </p>
        <div className="interface-defaults-grid">
          {detailSections.map((item) => (
            <SettingsToggleCard
              key={item.key}
              title={t(item.titleKey)}
              desc={t(item.descKey)}
              checked={detailSectionVisible[item.key]}
              onChange={(checked) => setDetailSectionVisible(item.key, checked)}
            />
          ))}
        </div>
      </SettingsSection>
    </>
  );
}
