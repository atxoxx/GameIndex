import { useState } from "react";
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
import { LogsPanel } from "./subtabs/LogsPanel";
import { LaunchPreviewPanel } from "./subtabs/LaunchPreviewPanel";
import { SystemCheckPanel } from "./subtabs/SystemCheckPanel";

/**
 * The root tab is intentionally thin: it owns the pill navigation and chooses
 * which subtab to render. All state lives in `CompatibilityProvider`.
 */
export function CompatibilityTabContent() {
  const { t } = useLanguage();
  const { activeSubtab, setActiveSubtab } = useCompatibility();
  // Additive local override: the system-ready checklist is an extra panel
  // pill, kept out of the persisted subtab type so existing deep links and
  // saved subtab values keep working unchanged.
  const [showSystemCheck, setShowSystemCheck] = useState(false);

  return (
    <div className="compat-tab-shell">
      {/* ── Subtab Pill Navigation ────────────────────────────────────────── */}
      <nav className="compat-subtab-bar" aria-label={t("compatibility.categoryNav")}>
        {COMPAT_SUBTABS.map((sub) => {
          const isActive = !showSystemCheck && activeSubtab === sub.key;
          return (
            <button
              key={sub.key}
              type="button"
              className={`compat-subtab-btn ${isActive ? "active" : ""}`}
              onClick={() => {
                setShowSystemCheck(false);
                setActiveSubtab(sub.key);
              }}
              aria-pressed={isActive}
            >
              {t(sub.labelKey)}
            </button>
          );
        })}
        <button
          type="button"
          className={`compat-subtab-btn ${showSystemCheck ? "active" : ""}`}
          onClick={() => setShowSystemCheck(true)}
          aria-pressed={showSystemCheck}
        >
          System Check
        </button>
      </nav>

      {showSystemCheck ? (
        <SystemCheckPanel />
      ) : (
        <>
          {activeSubtab === "runners" && <RunnersSubtab />}
          {activeSubtab === "prefixes" && <PrefixesSubtab />}
          {activeSubtab === "graphics" && <GraphicsSubtab />}
          {activeSubtab === "sync_engine" && <SyncEngineSubtab />}
          {activeSubtab === "gamescope" && <GamescopeSubtab />}
          {activeSubtab === "tools" && <ToolsSubtab />}
          {activeSubtab === "env_dll" && <EnvDllSubtab />}
          {activeSubtab === "maintenance" && <MaintenanceSubtab />}
          <LogsPanel />
          <LaunchPreviewPanel />
        </>
      )}
    </div>
  );
}
