import "./CompatibilityTab.css";

import { CompatibilityProvider } from "./compatibility/CompatibilityContext";
import { CompatibilityTabContent } from "./compatibility/CompatibilityTabContent";

// Kept as a re-export so existing importers of the type keep working while the
// canonical definition now lives in the neutral `compatibility/types` module.
export type { CompatibilitySettings } from "./compatibility/types";

/**
 * Compatibility settings tab.
 *
 * The 3,000-line monolith has been split into:
 *  - `compatibility/types` — interfaces, defaults and constants
 *  - `compatibility/useCompatibilitySettings` — the shared settings store
 *  - `compatibility/useCompatibilityCore` — runners, system status, shared actions
 *  - `compatibility/useRunnerManager` — runner detection / install / progress
 *  - `compatibility/usePrefixManager` — Wine prefix CRUD
 *  - `compatibility/CompatibilityContext` — composes the hooks into one controller
 *  - `compatibility/CompatibilityTabContent` — pill nav + subtab switch
 *  - `compatibility/subtabs/*` — the eight presentational subtabs
 */
export default function CompatibilityTab() {
  return (
    <CompatibilityProvider>
      <CompatibilityTabContent />
    </CompatibilityProvider>
  );
}
