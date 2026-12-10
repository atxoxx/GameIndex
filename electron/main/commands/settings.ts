/**
 * Settings / preference commands persisted by the main process.
 *
 * Values live in `app-settings.json` (see `state/appSettings.ts`). The boot
 * toggles (theme, accent, language, close-to-tray, splash, autostart) are
 * already wired in `commands/index.ts`; this module fills the read side the
 * Settings page needs on mount plus a couple of small kv-backed documents.
 */
import { app } from "electron";
import type { CommandHandler } from "../ipc";
import { linuxAutostartEnabled } from "../lib/autostart";
import { getAppSetting, resetAppSettings, setAppSetting } from "../state/appSettings";
import { DB_FILES, ensureStorage, kvDelete, type DbDomain } from "../state/db";
import { deleteDocument } from "../state/db/documents";
import { invalidateAllSqliteStores } from "../state/sqliteStore";

const MAX_BIGSCREEN_PREFS_BYTES = 8 * 1024;

export const settingsCommands: Record<string, CommandHandler> = {
  /**
   * Hydrated by `SettingsContext` on mount. The Rust struct used camelCase
   * fields; keep the same shape and map from the snake_case app-settings keys.
   */
  get_launcher_settings: () => ({
    closeToTrayEnabled: Boolean(getAppSetting("close_to_tray")),
    minimizeOnLaunchEnabled: Boolean(getAppSetting("minimize_on_launch")),
    restoreOnExitEnabled: Boolean(getAppSetting("restore_on_exit")),
    disableElevationPrompts: Boolean(getAppSetting("disable_elevation_prompts")),
    startupSplashEnabled: Boolean(getAppSetting("startup_splash")),
  }),

  /** Actual OS login-item state, not just the persisted preference. */
  is_autostart_enabled: () => {
    try {
      // Electron's login-item API is only meaningful on Windows/macOS; Linux
      // uses a freedesktop autostart entry (lib/autostart.ts) so the real file
      // is the source of truth.
      if (process.platform === "linux") return linuxAutostartEnabled();
      return Boolean(app.getLoginItemSettings().openAtLogin);
    } catch (error) {
      console.warn("[settings] could not read autostart state:", error);
      return Boolean(getAppSetting("autostart"));
    }
  },

  /**
   * Telemetry configuration. The game watcher is not part of this pass, but
   * persisting the object keeps the Hardware tab's controls meaningful and
   * ready for the watcher port.
   */
  set_metrics_config: (args) => {
    const config = args.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("set_metrics_config expects a `config` object");
    }
    setAppSetting("metrics_config", config);
    return null;
  },

  /** Big Screen layout preferences: opaque JSON, stored verbatim. */
  bigscreen_prefs_get: () => {
    const stored = getAppSetting("bigscreen_prefs");
    return typeof stored === "string" ? stored : null;
  },

  bigscreen_prefs_set: (args) => {
    const json = args.json;
    if (typeof json !== "string") throw new Error("bigscreen_prefs_set expects a JSON string");
    if (json.length > MAX_BIGSCREEN_PREFS_BYTES) {
      throw new Error(
        `bigscreen prefs payload too large (${json.length} > ${MAX_BIGSCREEN_PREFS_BYTES} bytes)`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new Error("bigscreen_prefs_set expects valid JSON (object or array)");
    }
    if (!parsed || typeof parsed !== "object") {
      throw new Error("bigscreen_prefs_set expects a JSON object or array");
    }
    setAppSetting("bigscreen_prefs", json);
    return null;
  },

  /** Drop the stored preferences (the renderer falls back to defaults). */
  bigscreen_prefs_clear: () => {
    setAppSetting("bigscreen_prefs", null);
    return null;
  },

  /**
   * Source links are a first-run-empty list: no source backend is ported yet.
   * Returning `[]` is the normal "nothing configured" state, not fake data, so
   * the Settings page renders its empty state instead of an error toast.
   */
  sources_list: () => [],

  /** Download history: the torrent engine is not ported, so no rows exist. */
  download_history_get: () => [],

  /**
   * Reset the app-settings document to defaults (any profiles/extras kept in
   * that open-ended document go with it) and return the defaults. The
   * renderer-settings snapshot used by backup/restore is intentionally kept.
   */
  reset_app_settings: () => resetAppSettings(),

  /** Delete one stored document row (and its kv_store mirror for `kv`). */
  reset_kv_document: (args) => {
    const domain = typeof args.domain === "string" ? args.domain.trim() : "";
    const document = typeof args.document === "string" ? args.document.trim() : "";
    if (!domain || !(domain in DB_FILES)) {
      throw new Error(`reset_kv_document received an unknown domain: ${domain || "(empty)"}`);
    }
    if (!document) throw new Error("reset_kv_document expects a `document` name");
    ensureStorage(domain as DbDomain);
    deleteDocument(domain as DbDomain, document);
    if (domain === "kv") kvDelete(document);
    invalidateAllSqliteStores();
    return null;
  },
};
