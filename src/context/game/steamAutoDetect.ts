/**
 * localStorage key for Settings → "Detect new Steam installs automatically".
 * Shared with the test so the persisted value and the reader can't drift.
 */
export const STEAM_AUTO_DETECT_STORAGE_KEY = "gamelib.steam_auto_detect_enabled";

/**
 * Whether Steam install/uninstall detection is enabled.
 *
 * Only an explicit `"false"` disables it: an absent key (a user who never
 * touched the toggle) keeps the historical always-on behaviour. Storage
 * failures return `false` rather than throwing, matching the defensive
 * reads SettingsContext does for its other localStorage-backed settings.
 */
export function isSteamAutoDetectEnabled(): boolean {
  try {
    return localStorage.getItem(STEAM_AUTO_DETECT_STORAGE_KEY) !== "false";
  } catch {
    // Storage can be unavailable (blocked/private contexts); treat that as
    // "not enabled" so a broken store never triggers library mutations.
    return false;
  }
}
