import { useLanguage } from "../../../../context/LanguageContext";
import { Button, Card } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";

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
  } = useCompatibility();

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
        <Card className="settings-behavior-card">
          <div className="settings-control">
            <label className="settings-label">{t("compatibility.environmentVariables")}</label>
            <p className="settings-helper-lead">{t("compatibility.environmentVariablesDesc")}</p>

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

            <div style={{ display: "flex", gap: "var(--space-md)", marginTop: "var(--space-md)" }}>
              <input
                type="text"
                className="settings-input"
                style={{ flex: 1 }}
                placeholder={t("edit.placeholder.envKey")}
                value={newEnvKey}
                onChange={(e) => setNewEnvKey(e.target.value)}
              />
              <input
                type="text"
                className="settings-input"
                style={{ flex: 1 }}
                placeholder={t("edit.placeholder.envValue")}
                value={newEnvVal}
                onChange={(e) => setNewEnvVal(e.target.value)}
              />
              <Button variant="secondary" size="sm" onClick={handleAddEnvVar}>
                {t("common.add")}
              </Button>
            </div>
          </div>
        </Card>

        {/* DLL Overrides */}
        <Card className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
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

            <div style={{ display: "flex", gap: "var(--space-md)", marginTop: "var(--space-md)" }}>
              <input
                type="text"
                className="settings-input"
                style={{ flex: 1 }}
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
        </Card>
      </SettingsSection>
    </div>
  );
}
