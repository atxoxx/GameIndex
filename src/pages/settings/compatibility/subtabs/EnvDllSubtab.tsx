import { useLanguage } from "../../../../context/LanguageContext";
import { Button } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";
import {
  ENV_PRESETS,
  formatEnvPresetVars,
  isEnvPresetActive,
  withEnvPreset,
  withoutEnvPreset,
  type EnvPreset,
} from "./envPresets";

export function EnvDllSubtab() {
  const { t } = useLanguage();
  const {
    settings,
    newEnvKey,
    newEnvVal,
    newDllName,
    newDllMode,
    setNewEnvKey,
    setNewEnvVal,
    setNewDllName,
    setNewDllMode,
    handleAddEnvVar,
    handleRemoveEnvVar,
    handleAddDllOverride,
    handleRemoveDllOverride,
    updateSettings,
  } = useCompatibility();

  // Preset chips toggle only their own variables inside
  // customEnvironmentVariables (or the mirrored mangohudHidden boolean);
  // every other user variable is left exactly as it was.
  const handleTogglePreset = (preset: EnvPreset) => {
    if (preset.kind === "setting") {
      updateSettings((prev) => ({ ...prev, [preset.setting]: !prev[preset.setting] }));
      return;
    }
    const active = isEnvPresetActive(preset.vars, settings.customEnvironmentVariables);
    updateSettings((prev) => ({
      ...prev,
      customEnvironmentVariables: active
        ? withoutEnvPreset(preset.vars, prev.customEnvironmentVariables)
        : withEnvPreset(preset.vars, prev.customEnvironmentVariables),
    }));
  };

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-env"
        helpArticle="compatibility"
        icon={<CompatibilityIcon />}
        title={t("settings.compatibility.sectionEnv")}
        desc={t("settings.compatibility.sectionEnvDesc")}
      >
        {/* Environment Variables */}
        <div className="settings-behavior-card">
          <div className="settings-control">
            <label className="settings-label">{t("compatibility.environmentVariables")}</label>
            <p className="settings-helper-lead">{t("compatibility.environmentVariablesDesc")}</p>

            {/* Environment presets: one click toggles a whole variable group. */}
            <div style={{ marginTop: "var(--space-sm)" }}>
              <div className="settings-label">Presets</div>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "var(--space-sm)",
                  marginTop: "var(--space-xs)",
                }}
              >
                {ENV_PRESETS.map((preset) => {
                  if (preset.kind === "setting") {
                    const active = settings[preset.setting];
                    return (
                      <Button
                        key={preset.id}
                        variant="secondary"
                        size="sm"
                        active={active}
                        aria-pressed={active}
                        title={t(preset.descKey)}
                        onClick={() => handleTogglePreset(preset)}
                      >
                        {t(preset.labelKey)}
                      </Button>
                    );
                  }
                  const active = isEnvPresetActive(
                    preset.vars,
                    settings.customEnvironmentVariables,
                  );
                  return (
                    <Button
                      key={preset.id}
                      variant="secondary"
                      size="sm"
                      active={active}
                      aria-pressed={active}
                      title={formatEnvPresetVars(preset.vars)}
                      onClick={() => handleTogglePreset(preset)}
                    >
                      {preset.label} <code style={{ overflowWrap: "anywhere" }}>{formatEnvPresetVars(preset.vars)}</code>
                    </Button>
                  );
                })}
              </div>
            </div>

            <div className="compat-item-list">
              {Object.entries(settings.customEnvironmentVariables).map(([k, v]) => (
                <div key={k} className="compat-item-row">
                  <div>
                    <code className="compat-item-code">{k}</code> = <code>{v}</code>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => handleRemoveEnvVar(k)}>
                    {t("common.delete")}
                  </Button>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-md)", marginTop: "var(--space-md)" }}>
              <input
                type="text"
                className="settings-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder={t("edit.placeholder.envKey")}
                value={newEnvKey}
                onChange={(e) => setNewEnvKey(e.target.value)}
              />
              <input
                type="text"
                className="settings-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder={t("edit.placeholder.envValue")}
                value={newEnvVal}
                onChange={(e) => setNewEnvVal(e.target.value)}
              />
              <Button variant="secondary" size="sm" onClick={handleAddEnvVar}>
                {t("common.add")}
              </Button>
            </div>
          </div>
        </div>

        {/* DLL Overrides */}
        <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
          <div className="settings-control">
            <label className="settings-label">{t("compatibility.dllOverrides")}</label>
            <p className="settings-helper-lead">{t("compatibility.dllOverridesDesc")}</p>

            <div className="compat-item-list">
              {Object.entries(settings.customDllOverrides).map(([name, mode]) => (
                <div key={name} className="compat-item-row">
                  <div>
                    <code className="compat-item-code">{name}.dll</code> ({mode})
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => handleRemoveDllOverride(name)}>
                    {t("common.delete")}
                  </Button>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-md)", marginTop: "var(--space-md)" }}>
              <input
                type="text"
                className="settings-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder={t("edit.placeholder.dll")}
                value={newDllName}
                onChange={(e) => setNewDllName(e.target.value)}
              />
              <select
                className="settings-select"
                style={{ width: "160px" }}
                value={newDllMode}
                onChange={(e) => setNewDllMode(e.target.value)}
              >
                <option value="n,b">{t("edit.dllMode.nativeBuiltin")}</option>
                <option value="b,n">{t("edit.dllMode.builtinNative")}</option>
                <option value="n">{t("edit.dllMode.native")}</option>
                <option value="b">{t("edit.dllMode.builtin")}</option>
                <option value="d">{t("edit.dllMode.disabled")}</option>
              </select>
              <Button variant="secondary" size="sm" onClick={handleAddDllOverride}>
                {t("common.add")}
              </Button>
            </div>
          </div>
        </div>
      </SettingsSection>
    </div>
  );
}
