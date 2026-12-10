/**
 * Small, synchronous app-level settings store.
 *
 * The renderer keeps most UI preferences in `localStorage`, but a handful are
 * consumed by the main process *before* a window exists (boot splash, close to
 * tray, autostart, accent/theme for the splash page). Those live in `kv.db`
 * (`documents` row `app-settings`), matching every other domain now that the
 * JSON store is gone.
 *
 * The one-time migration reads the retired `app-settings.json` so an existing
 * profile keeps its theme, accent, language and toggles, then renames the file
 * to `*.migrated`. Values are kept in the same snake_case shape the Rust
 * backend used so the renderer commands stay drop-in replacements.
 *
 * Normalization (read and write) validates the known fields — booleans, the
 * clamped retention window, non-empty trimmed strings — while preserving
 * unknown keys (the store is open-ended). Documents are stamped `version: 1`
 * on write; a stored version > 1 is still normalized on read (forward-compat)
 * and unknown keys are never wiped.
 */
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { emit } from "../ipc";
import { readDocumentJson } from "./db/documents";
import { createSqliteStore } from "./sqliteStore";

export interface AppSettings {
  version: number;
  theme: string;
  accent_color: string;
  adaptive_palette: unknown;
  language: string;
  startup_splash: boolean;
  close_to_tray: boolean;
  minimize_on_launch: boolean;
  restore_on_exit: boolean;
  disable_elevation_prompts: boolean;
  discord_presence: boolean;
  local_achievements: boolean;
  /** Cache housekeeping: days of history to keep before a sweep may delete. */
  cleanup_retention_days: number;
  /** Run housekeeping automatically after boot and then once per day. */
  cleanup_auto: boolean;
  /** Last completed sweep summary (parsed by `features/cleanup/settings.ts`). */
  cleanup_last_run: unknown;
  [key: string]: unknown;
}

const DEFAULTS: AppSettings = {
  version: 1,
  theme: "dark",
  accent_color: "",
  adaptive_palette: null,
  language: "en",
  startup_splash: true,
  close_to_tray: false,
  minimize_on_launch: false,
  restore_on_exit: true,
  disable_elevation_prompts: false,
  discord_presence: false,
  local_achievements: true,
  cleanup_retention_days: 7,
  cleanup_auto: true,
  cleanup_last_run: null,
};

/** Known boolean keys present in DEFAULTS (validated on read and write). */
const BOOLEAN_KEYS = [
  "startup_splash",
  "close_to_tray",
  "minimize_on_launch",
  "restore_on_exit",
  "disable_elevation_prompts",
  "discord_presence",
  "local_achievements",
  "cleanup_auto",
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Validate known fields, fall back to DEFAULTS for invalid/missing ones, and
 * preserve every unknown key. A stored `version > 1` is preserved on read
 * (forward-compat); explicit writes stamp `version: 1` via `stampForWrite`.
 */
export function normalizeAppSettings(value: unknown): AppSettings {
  const raw: Record<string, unknown> = isPlainObject(value) ? value : {};
  const out: Record<string, unknown> = { ...raw };

  for (const key of BOOLEAN_KEYS) {
    out[key] = typeof raw[key] === "boolean" ? raw[key] : DEFAULTS[key];
  }
  // `autostart` is an open-ended key (not in DEFAULTS): validate only when present.
  if ("autostart" in raw) {
    out.autostart = typeof raw.autostart === "boolean" ? raw.autostart : false;
  }

  out.theme =
    typeof raw.theme === "string" && raw.theme.trim() ? raw.theme.trim() : DEFAULTS.theme;
  out.language =
    typeof raw.language === "string" && raw.language.trim()
      ? raw.language.trim()
      : DEFAULTS.language;
  out.accent_color =
    typeof raw.accent_color === "string" ? raw.accent_color.trim() : DEFAULTS.accent_color;

  const retention = raw.cleanup_retention_days;
  out.cleanup_retention_days =
    typeof retention === "number" && Number.isFinite(retention)
      ? Math.min(90, Math.max(1, Math.trunc(retention)))
      : DEFAULTS.cleanup_retention_days;

  if (!("adaptive_palette" in raw)) out.adaptive_palette = DEFAULTS.adaptive_palette;
  // `cleanup_last_run` passes through only as a plain object or null.
  out.cleanup_last_run =
    raw.cleanup_last_run === null || isPlainObject(raw.cleanup_last_run)
      ? raw.cleanup_last_run
      : DEFAULTS.cleanup_last_run;

  const version = raw.version;
  out.version =
    typeof version === "number" && Number.isFinite(version) && version > 1
      ? Math.trunc(version)
      : 1;

  return out as AppSettings;
}

/** Normalize a value about to be written and stamp the current schema version. */
function stampForWrite(value: unknown): AppSettings {
  const normalized = normalizeAppSettings(value);
  normalized.version = 1;
  return normalized;
}

function emitSettingsChanged(keys: string[]): void {
  try {
    emit("settings:changed", { keys });
  } catch {
    /* best effort: no window may exist yet */
  }
}

const store = createSqliteStore<AppSettings>({
  domain: "kv",
  document: "app-settings",
  fileName: "app-settings.json",
  createDefault: () => ({ ...DEFAULTS }),
  normalize: (value) => normalizeAppSettings(value),
});

let migrationChecked = false;

/** Import the retired JSON document once, then park it. */
function ensureLegacyImported(): void {
  if (migrationChecked) return;
  migrationChecked = true;
  try {
    // A document already in SQLite is authoritative (possible mid-migration
    // crash before the rename below).
    if (readDocumentJson("kv", "app-settings") !== null) return;
    const legacy = path.join(app.getPath("userData"), "app-settings.json");
    if (!fs.existsSync(legacy)) return;
    const parsed = JSON.parse(fs.readFileSync(legacy, "utf8")) as Partial<AppSettings>;
    store.write(stampForWrite({ ...DEFAULTS, ...parsed }));
    fs.renameSync(legacy, `${legacy}.migrated`);
  } catch (error) {
    console.error("[app-settings] legacy import failed:", error);
  }
}

export function loadAppSettings(): AppSettings {
  ensureLegacyImported();
  return store.read();
}

export function getAppSetting<K extends keyof AppSettings>(key: K): AppSettings[K] {
  return loadAppSettings()[key];
}

export function getAllAppSettings(): AppSettings {
  return { ...loadAppSettings() };
}

/** Keys actually present in the stored document (names only, sorted). */
export function getStoredAppSettingKeys(): string[] {
  try {
    const raw = readDocumentJson<unknown>("kv", "app-settings");
    return isPlainObject(raw) ? Object.keys(raw).sort() : [];
  } catch {
    return [];
  }
}

export function saveAppSettings(): void {
  // SQLite writes are synchronous and durable; keep the export for callers that
  // still ask for an explicit flush.
  ensureLegacyImported();
  store.write(stampForWrite(store.read()));
}

export function setAppSetting<K extends keyof AppSettings>(
  key: K,
  value: AppSettings[K],
): void {
  ensureLegacyImported();
  store.update((settings) => {
    const next: Record<string, unknown> = { ...settings };
    next[key] = value;
    return stampForWrite(next);
  });
  emitSettingsChanged([String(key)]);
}

export function patchAppSettings(patch: Partial<AppSettings>): void {
  ensureLegacyImported();
  store.update((settings) => stampForWrite({ ...settings, ...patch }));
  emitSettingsChanged(Object.keys(patch));
}

/** Reset the document to DEFAULTS (used by `reset_app_settings`). */
export function resetAppSettings(): AppSettings {
  ensureLegacyImported();
  const next = stampForWrite({ ...DEFAULTS });
  store.write(next);
  emitSettingsChanged(Object.keys(DEFAULTS));
  return { ...next };
}
