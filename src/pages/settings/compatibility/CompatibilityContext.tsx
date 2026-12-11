import { createContext, useCallback, useContext, useEffect, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { usePersistedState } from "../../../hooks/usePersistedState";

import type { CompatSettingsSubtab } from "./types";
import { useCompatibilityCore, type CompatibilityCore } from "./useCompatibilityCore";
import { useRunnerManager, type RunnerManager } from "./useRunnerManager";
import { usePrefixManager, type PrefixManager } from "./usePrefixManager";

export type CompatibilityController = CompatibilityCore &
  RunnerManager &
  PrefixManager & {
    activeSubtab: CompatSettingsSubtab;
    setActiveSubtab: (next: CompatSettingsSubtab) => void;
  };

const CompatibilityContext = createContext<CompatibilityController | null>(null);

const SUBTAB_KEYS: CompatSettingsSubtab[] = [
  "runners",
  "prefixes",
  "graphics",
  "sync_engine",
  "gamescope",
  "tools",
  "env_dll",
  "maintenance",
];

/**
 * Owns all compatibility-tab state and hands a single controller object to
 * the pill navigation and to each subtab. Keeping the state here lets the
 * subtabs stay presentational — none of them create state of their own.
 */
export function CompatibilityProvider({ children }: { children: ReactNode }) {
  const [searchParams] = useSearchParams();
  const sectionParam = searchParams.get("section");
  const location = useLocation();

  const [activeSubtab, setPersistedSubtab] = usePersistedState<CompatSettingsSubtab>(
    "gamelib.settings.compatibility.subtab_v1",
    "runners",
    SUBTAB_KEYS,
  );

  // Sync active subtab when deep-linked or searched from the command palette.
  // Keyed on the navigation key as well so searching for the same section
  // twice re-forces its subtab after a manual switch away.
  useEffect(() => {
    if (sectionParam === "compat-runners") setPersistedSubtab("runners");
    else if (sectionParam === "compat-prefixes") setPersistedSubtab("prefixes");
    else if (sectionParam === "compat-graphics") setPersistedSubtab("graphics");
    else if (sectionParam === "compat-sync-engine") setPersistedSubtab("sync_engine");
    else if (sectionParam === "compat-gamescope") setPersistedSubtab("gamescope");
    else if (sectionParam === "compat-tools") setPersistedSubtab("tools");
    else if (sectionParam === "compat-env") setPersistedSubtab("env_dll");
    else if (sectionParam === "compat-system") setPersistedSubtab("maintenance");
  }, [sectionParam, location.key, setPersistedSubtab]);

  const setActiveSubtab = useCallback(
    (next: CompatSettingsSubtab) => setPersistedSubtab(next),
    [setPersistedSubtab],
  );

  const core = useCompatibilityCore();
  const runners = useRunnerManager(core, activeSubtab);
  const prefixes = usePrefixManager(core, activeSubtab, runners.runnerViewMode);

  const controller: CompatibilityController = {
    ...core,
    ...runners,
    ...prefixes,
    activeSubtab,
    setActiveSubtab,
  };

  return (
    <CompatibilityContext.Provider value={controller}>{children}</CompatibilityContext.Provider>
  );
}

export function useCompatibility(): CompatibilityController {
  const ctx = useContext(CompatibilityContext);
  if (!ctx) {
    throw new Error("useCompatibility must be used inside a CompatibilityProvider");
  }
  return ctx;
}
