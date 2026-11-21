import { useLanguage } from "../../../context/LanguageContext";
import { COMPAT_SUBTABS } from "./types";
import { useCompatibility } from "./CompatibilityContext";
import { RunnersSubtab } from "./subtabs/RunnersSubtab";
import { PrefixesSubtab } from "./subtabs/PrefixesSubtab";
import { GraphicsSubtab } from "./subtabs/GraphicsSubtab";
import { SyncEngineSubtab } from "./subtabs/SyncEngineSubtab";
import { GamescopeSubtab } from "./subtabs/GamescopeSubtab";
import { ToolsSubtab } from "./subtabs/ToolsSubtab";
import { EnvDllSubtab } from "./subtabs/EnvDllSubtab";
import { MaintenanceSubtab } from "./subtabs/MaintenanceSubtab";

/**
 * The root tab is intentionally thin: it owns the pill navigation and chooses
 * which subtab to render. All state lives in `CompatibilityProvider`.
 */
export function CompatibilityTabContent() {
  const { t } = useLanguage();
  const { activeSubtab, setActiveSubtab } = useCompatibility();

  return (
    <div className="compat-tab-shell">
      {/* ── Subtab Pill Navigation ────────────────────────────────────────── */}
      <nav className="compat-subtab-bar" aria-label={t("compatibility.categoryNav")}>
        {COMPAT_SUBTABS.map((sub) => {
          const isActive = activeSubtab === sub.key;
          return (
            <button
              key={sub.key}
              type="button"
              className={`compat-subtab-btn ${isActive ? "active" : ""}`}
              onClick={() => setActiveSubtab(sub.key)}
              aria-selected={isActive}
              role="tab"
            >
              {t(sub.labelKey)}
            </button>
          );
        })}
      </nav>

      {activeSubtab === "runners" && <RunnersSubtab />}
      {activeSubtab === "prefixes" && <PrefixesSubtab />}
      {activeSubtab === "graphics" && <GraphicsSubtab />}
      {activeSubtab === "sync_engine" && <SyncEngineSubtab />}
      {activeSubtab === "gamescope" && <GamescopeSubtab />}
      {activeSubtab === "tools" && <ToolsSubtab />}
      {activeSubtab === "env_dll" && <EnvDllSubtab />}
      {activeSubtab === "maintenance" && <MaintenanceSubtab />}
    </div>
  );
}
