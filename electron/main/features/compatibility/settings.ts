/**
 * Compatibility settings persistence.
 *
 * The Rust build stored one JSON blob in `compatibility.db`. This port keeps
 * the same document in `compatibility.db` (`compatibility_settings` rows) plus
 * the custom prefix list the settings tab registers.
 */
import { compatibilityCodec } from "../../state/db/codecs";
import { createSqliteStore } from "../../state/sqliteStore";
import { listGames, upsertGames } from "../../state/libraryStore";
import type { CompatibilitySettings } from "./types";

export const DEFAULT_COMPATIBILITY_SETTINGS: CompatibilitySettings = {
  defaultRunnerPath: null,
  defaultPrefixBaseDir: null,
  defaultPrefix: null,
  enableDxvk: true,
  enableVkd3d: true,
  enableVkd3dDescriptorHeap: true,
  enableEsync: true,
  enableFsync: true,
  enableDxvkNvapi: false,
  enableMangoHud: false,
  enableGameMode: false,
  enableGamescope: false,
  gamescopeArgs: "-w 1920 -h 1080 -F fsr -f",
  primeRenderOffload: false,
  useSpecificGpu: false,
  specificGpuId: null,
  customEnvironmentVariables: {},
  customDllOverrides: {},
  winetricksPath: null,
  enableNtsync: false,
  enableDxvkAsync: false,
  precompileShadersAfterInstall: false,
  enableSharedShaderCache: false,
  sharedShaderCacheDir: null,
  enableWayland: false,
  enableWow64: false,
  enableLargeAddressAware: false,
  wineDebug: "-all",
  audioDriver: null,
  virtualDesktop: false,
  virtualDesktopRes: "1920x1080",
  enableUmuLauncher: false,
  mangohudHidden: false,
  enableControllerSupport: false,
  enableAnticheatSupport: false,
  gamescopeMode: "fullscreen",
  gamescopeGameWidth: 1920,
  gamescopeGameHeight: 1080,
  gamescopeWindowWidth: null,
  gamescopeWindowHeight: null,
  gamescopeFilter: "fsr",
  gamescopeFsrSharpness: 5,
  gamescopeFpsLimit: null,
  gamescopeRefreshRate: null,
  gamescopeAdaptiveSync: false,
  gamescopeHdr: false,
  gamescopeStretch: false,
  gamescopeForceWindowsFullscreen: false,
  autoUpdateProtonRunners: false,
};

export interface CompatibilityDocument {
  settings: CompatibilitySettings;
  /** Prefix paths imported by the user (survive restarts). */
  customPrefixes: string[];
  updatedAt: number;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asStringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

/** Merge a stored/partial object over the defaults, accepting legacy keys. */
export function normalizeCompatibilitySettings(
  raw: Record<string, unknown> | null | undefined,
): CompatibilitySettings {
  const value = raw ?? {};
  const d = DEFAULT_COMPATIBILITY_SETTINGS;
  return {
    defaultRunnerPath: asString(value.defaultRunnerPath),
    defaultPrefixBaseDir: asString(value.defaultPrefixBaseDir),
    defaultPrefix: asString(value.defaultPrefix),
    enableDxvk: asBoolean(value.enableDxvk, d.enableDxvk),
    enableVkd3d: asBoolean(value.enableVkd3d, d.enableVkd3d),
    enableVkd3dDescriptorHeap: asBoolean(
      value.enableVkd3dDescriptorHeap,
      d.enableVkd3dDescriptorHeap,
    ),
    enableEsync: asBoolean(value.enableEsync, d.enableEsync),
    enableFsync: asBoolean(value.enableFsync, d.enableFsync),
    enableDxvkNvapi: asBoolean(value.enableDxvkNvapi, d.enableDxvkNvapi),
    enableMangoHud: asBoolean(value.enableMangoHud ?? value.enableMangohud, d.enableMangoHud),
    enableGameMode: asBoolean(value.enableGameMode ?? value.enableGamemode, d.enableGameMode),
    enableGamescope: asBoolean(value.enableGamescope, d.enableGamescope),
    gamescopeArgs: asString(value.gamescopeArgs) ?? d.gamescopeArgs,
    primeRenderOffload: asBoolean(value.primeRenderOffload, d.primeRenderOffload),
    useSpecificGpu: asBoolean(value.useSpecificGpu, d.useSpecificGpu),
    specificGpuId: asString(value.specificGpuId),
    customEnvironmentVariables: asStringMap(value.customEnvironmentVariables),
    customDllOverrides: asStringMap(value.customDllOverrides),
    winetricksPath: asString(value.winetricksPath),
    enableNtsync: asBoolean(value.enableNtsync, d.enableNtsync),
    enableDxvkAsync: asBoolean(value.enableDxvkAsync, d.enableDxvkAsync),
    precompileShadersAfterInstall: asBoolean(
      value.precompileShadersAfterInstall,
      d.precompileShadersAfterInstall,
    ),
    enableSharedShaderCache: asBoolean(
      value.enableSharedShaderCache,
      d.enableSharedShaderCache,
    ),
    sharedShaderCacheDir: asString(value.sharedShaderCacheDir),
    enableWayland: asBoolean(value.enableWayland, d.enableWayland),
    enableWow64: asBoolean(value.enableWow64, d.enableWow64),
    enableLargeAddressAware: asBoolean(value.enableLargeAddressAware, d.enableLargeAddressAware),
    wineDebug: asString(value.wineDebug) ?? d.wineDebug,
    audioDriver: asString(value.audioDriver),
    virtualDesktop: asBoolean(value.virtualDesktop, d.virtualDesktop),
    virtualDesktopRes: asString(value.virtualDesktopRes) ?? d.virtualDesktopRes,
    enableUmuLauncher: asBoolean(value.enableUmuLauncher, d.enableUmuLauncher),
    mangohudHidden: asBoolean(value.mangohudHidden, d.mangohudHidden),
    enableControllerSupport: asBoolean(value.enableControllerSupport, d.enableControllerSupport),
    enableAnticheatSupport: asBoolean(value.enableAnticheatSupport, d.enableAnticheatSupport),
    gamescopeMode: asString(value.gamescopeMode) ?? d.gamescopeMode,
    gamescopeGameWidth: asNumber(value.gamescopeGameWidth) ?? d.gamescopeGameWidth,
    gamescopeGameHeight: asNumber(value.gamescopeGameHeight) ?? d.gamescopeGameHeight,
    gamescopeWindowWidth: asNumber(value.gamescopeWindowWidth),
    gamescopeWindowHeight: asNumber(value.gamescopeWindowHeight),
    gamescopeFilter: asString(value.gamescopeFilter) ?? d.gamescopeFilter,
    gamescopeFsrSharpness: asNumber(value.gamescopeFsrSharpness) ?? d.gamescopeFsrSharpness,
    gamescopeFpsLimit: asNumber(value.gamescopeFpsLimit),
    gamescopeRefreshRate: asNumber(value.gamescopeRefreshRate),
    gamescopeAdaptiveSync: asBoolean(value.gamescopeAdaptiveSync, d.gamescopeAdaptiveSync),
    gamescopeHdr: asBoolean(value.gamescopeHdr, d.gamescopeHdr),
    gamescopeStretch: asBoolean(value.gamescopeStretch, d.gamescopeStretch),
    gamescopeForceWindowsFullscreen: asBoolean(
      value.gamescopeForceWindowsFullscreen,
      d.gamescopeForceWindowsFullscreen,
    ),
    autoUpdateProtonRunners: asBoolean(
      value.autoUpdateProtonRunners,
      d.autoUpdateProtonRunners,
    ),
  };
}

function emptyDocument(): CompatibilityDocument {
  return {
    settings: { ...DEFAULT_COMPATIBILITY_SETTINGS },
    customPrefixes: [],
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

function normalizeDocument(value: CompatibilityDocument): CompatibilityDocument {
  return {
    settings: normalizeCompatibilitySettings(
      (value.settings ?? {}) as unknown as Record<string, unknown>,
    ),
    customPrefixes: Array.isArray(value.customPrefixes)
      ? value.customPrefixes.filter((entry): entry is string => typeof entry === "string")
      : [],
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
  };
}

export const compatibilityStore = createSqliteStore<CompatibilityDocument>({
  domain: "compatibility",
  document: "compatibility",
  createDefault: emptyDocument,
  normalize: normalizeDocument,
  codec: compatibilityCodec,
});

export function getCompatibilitySettings(): CompatibilitySettings {
  return compatibilityStore.read().settings;
}

export function setCompatibilitySettings(settings: CompatibilitySettings): CompatibilitySettings {
  const normalized = normalizeCompatibilitySettings(
    settings as unknown as Record<string, unknown>,
  );
  compatibilityStore.update((doc) => ({
    ...doc,
    settings: normalized,
    updatedAt: Math.floor(Date.now() / 1000),
  }));
  return normalized;
}

export function customPrefixes(): string[] {
  return compatibilityStore.read().customPrefixes.slice();
}

export function registerCustomPrefix(prefixPath: string): void {
  const normalized = prefixPath.trim();
  if (!normalized) throw new Error("A prefix path is required");
  compatibilityStore.update((doc) => ({
    ...doc,
    customPrefixes: doc.customPrefixes.includes(normalized)
      ? doc.customPrefixes
      : [...doc.customPrefixes, normalized],
    updatedAt: Math.floor(Date.now() / 1000),
  }));
}

export function unregisterCustomPrefix(prefixPath: string): void {
  compatibilityStore.update((doc) => ({
    ...doc,
    customPrefixes: doc.customPrefixes.filter((entry) => entry !== prefixPath),
    updatedAt: Math.floor(Date.now() / 1000),
  }));
}

// ── Compatibility profile transfer (export / import) ────────────────────────
//
// A schema-versioned JSON document carrying everything needed to reproduce a
// working compatibility setup on another machine (or to share one): the
// global `CompatibilitySettings`, the custom-prefix list, and the per-game
// compatibility profiles stored on the library rows (`Game.compatibility`).
// Runner/prefix paths are kept verbatim — they are machine-specific, which
// the settings UI calls out; nothing here rewrites or validates them against
// the local filesystem, exactly like the emulator-config import.

export const COMPATIBILITY_PROFILE_FORMAT = "gameindex-compatibility-profile" as const;
export const COMPATIBILITY_PROFILE_SCHEMA_VERSION = 1 as const;

export type CompatibilityProfileImportMode = "merge" | "replace";

export interface CompatibilityProfileGameEntry {
  gameId: string;
  /** Library display name when the file was created; diagnostic only — import matches on `gameId`. */
  gameName?: string;
  profile: Record<string, unknown>;
}

export interface CompatibilityProfileDocument {
  format: typeof COMPATIBILITY_PROFILE_FORMAT;
  schemaVersion: typeof COMPATIBILITY_PROFILE_SCHEMA_VERSION;
  exportedAt: string;
  settings: CompatibilitySettings;
  customPrefixes: string[];
  games: CompatibilityProfileGameEntry[];
}

export interface CompatibilityProfileImportResult {
  mode: CompatibilityProfileImportMode;
  /** Resulting global settings, so the renderer can refresh its in-memory copy. */
  settings: CompatibilitySettings;
  /** Resulting custom-prefix list. */
  customPrefixes: string[];
  /** Imported entries applied to a game that exists in this library. */
  gamesApplied: number;
  /** Replace mode only: existing profiles cleared because the game had no entry in the file. */
  gamesCleared: number;
  /** Imported entries skipped because their game id is not in this library. */
  gamesSkippedMissing: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invalidProfile(message: string): never {
  throw new Error(`Invalid compatibility profile: ${message}`);
}

/** Field kinds of a per-game `CompatibilityProfile` (see `launch.ts`). */
type ProfileFieldKind =
  | "boolean"
  | "booleanOrNull"
  | "string"
  | "stringOrNull"
  | "numberOrNull"
  | "stringMap"
  | "stringList"
  | "runnerType"
  | "arch";

const PROFILE_BOOLEAN_OR_NULL_FIELDS = [
  "useSpecificGpu",
  "enableDxvk",
  "enableVkd3d",
  "enableVkd3dDescriptorHeap",
  "enableEsync",
  "enableFsync",
  "enableNtsync",
  "enableDxvkNvapi",
  "enableDxvkAsync",
  "enableWayland",
  "enableWow64",
  "enableLargeAddressAware",
  "virtualDesktop",
  "enableMangoHud",
  "mangohudHidden",
  "enableUmuLauncher",
  "enableControllerSupport",
  "enableAnticheatSupport",
  "enableGameMode",
  "enableGamescope",
  "gamescopeAdaptiveSync",
  "gamescopeHdr",
  "gamescopeStretch",
  "gamescopeForceWindowsFullscreen",
  "primeRenderOffload",
] as const;

const PROFILE_STRING_OR_NULL_FIELDS = [
  "wineDebug",
  "audioDriver",
  "virtualDesktopRes",
  "gamescopeMode",
  "gamescopeFilter",
  "gamescopeArgs",
  "preLaunchWrapper",
] as const;

const PROFILE_NUMBER_OR_NULL_FIELDS = [
  "gamescopeGameWidth",
  "gamescopeGameHeight",
  "gamescopeWindowWidth",
  "gamescopeWindowHeight",
  "gamescopeFsrSharpness",
  "gamescopeFpsLimit",
  "gamescopeRefreshRate",
] as const;

/**
 * Whitelist of per-game profile fields. Unknown keys are dropped on import
 * (forward-compatible files degrade instead of smuggling arbitrary data into
 * the library row); known keys with the wrong type make the file invalid.
 */
const PROFILE_FIELD_KINDS: Record<string, ProfileFieldKind> = {
  enabled: "boolean",
  onlineFix: "boolean",
  runnerType: "runnerType",
  arch: "arch",
  customRunnerPath: "string",
  customWinePrefix: "string",
  workingDir: "string",
  dxvkHud: "string",
  environmentVariables: "stringMap",
  dllOverrides: "stringMap",
  excludedGlobalEnv: "stringList",
  excludedGlobalDlls: "stringList",
  ...Object.fromEntries(PROFILE_BOOLEAN_OR_NULL_FIELDS.map((key) => [key, "booleanOrNull" as const])),
  ...Object.fromEntries(PROFILE_STRING_OR_NULL_FIELDS.map((key) => [key, "stringOrNull" as const])),
  ...Object.fromEntries(PROFILE_NUMBER_OR_NULL_FIELDS.map((key) => [key, "numberOrNull" as const])),
};

const PROFILE_RUNNER_TYPES = new Set(["default", "proton", "wine", "custom"]);
const PROFILE_ARCHES = new Set(["win64", "win32"]);

/**
 * Validate + copy a per-game profile against the whitelist. Strict mode
 * (import) throws on any known field with the wrong type; lenient mode
 * (export) drops such fields so one malformed stored profile cannot make
 * the whole export fail.
 */
function sanitizeGameProfile(
  raw: Record<string, unknown>,
  where: string,
  strict: boolean,
): Record<string, unknown> {
  const fail = (message: string): void => {
    if (strict) invalidProfile(`${where}: ${message}`);
  };
  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(PROFILE_FIELD_KINDS)) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const value = raw[key];
    switch (kind) {
      case "boolean":
        if (typeof value === "boolean") out[key] = value;
        else fail(`${key} must be a boolean`);
        break;
      case "booleanOrNull":
        if (typeof value === "boolean" || value === null) out[key] = value;
        else fail(`${key} must be a boolean or null`);
        break;
      case "string":
        if (typeof value === "string") out[key] = value;
        else fail(`${key} must be a string`);
        break;
      case "stringOrNull":
        if (typeof value === "string" || value === null) out[key] = value;
        else fail(`${key} must be a string or null`);
        break;
      case "numberOrNull":
        if ((typeof value === "number" && Number.isFinite(value)) || value === null) out[key] = value;
        else fail(`${key} must be a number or null`);
        break;
      case "runnerType":
        if (typeof value === "string" && PROFILE_RUNNER_TYPES.has(value)) out[key] = value;
        else fail(`${key} must be one of "default", "proton", "wine", "custom"`);
        break;
      case "arch":
        if (typeof value === "string" && PROFILE_ARCHES.has(value)) out[key] = value;
        else fail(`${key} must be "win64" or "win32"`);
        break;
      case "stringMap": {
        if (!isRecord(value)) {
          fail(`${key} must be an object of strings`);
          break;
        }
        const map: Record<string, string> = {};
        for (const [entryKey, entryValue] of Object.entries(value)) {
          if (typeof entryValue === "string") map[entryKey] = entryValue;
          else fail(`${key}.${entryKey} must be a string`);
        }
        if (!strict || Object.keys(map).length === Object.keys(value).length) out[key] = map;
        break;
      }
      case "stringList":
        if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
          out[key] = [...value];
        } else {
          fail(`${key} must be an array of strings`);
        }
        break;
    }
  }
  return out;
}

const SETTINGS_STRING_FIELDS = [
  "defaultRunnerPath",
  "defaultPrefixBaseDir",
  "defaultPrefix",
  "gamescopeArgs",
  "specificGpuId",
  "winetricksPath",
  "wineDebug",
  "audioDriver",
  "virtualDesktopRes",
  "gamescopeMode",
  "gamescopeFilter",
] as const;

const SETTINGS_NUMBER_OR_NULL_FIELDS = [
  "gamescopeGameWidth",
  "gamescopeGameHeight",
  "gamescopeWindowWidth",
  "gamescopeWindowHeight",
  "gamescopeFsrSharpness",
  "gamescopeFpsLimit",
  "gamescopeRefreshRate",
] as const;

const SETTINGS_MAP_FIELDS = ["customEnvironmentVariables", "customDllOverrides"] as const;

/** Boolean settings fields, derived from the defaults so they cannot drift. */
const SETTINGS_BOOLEAN_FIELDS = Object.entries(DEFAULT_COMPATIBILITY_SETTINGS)
  .filter(([, value]) => typeof value === "boolean")
  .map(([key]) => key);

/**
 * Type-check the settings object an import file carries. Only fields actually
 * present are checked; `normalizeCompatibilitySettings` fills the rest. This
 * keeps a malformed file from silently resetting a mistyped field to its
 * default and being applied as if it were valid.
 */
function validateSettingsShape(raw: Record<string, unknown>, where: string): void {
  for (const key of SETTINGS_BOOLEAN_FIELDS) {
    if (key in raw && typeof raw[key] !== "boolean") {
      invalidProfile(`${where}.${key} must be a boolean`);
    }
  }
  // Legacy aliases accepted by the normalizer.
  for (const key of ["enableMangohud", "enableGamemode"]) {
    if (key in raw && typeof raw[key] !== "boolean") {
      invalidProfile(`${where}.${key} must be a boolean`);
    }
  }
  for (const key of SETTINGS_STRING_FIELDS) {
    if (key in raw && raw[key] !== null && typeof raw[key] !== "string") {
      invalidProfile(`${where}.${key} must be a string or null`);
    }
  }
  for (const key of SETTINGS_NUMBER_OR_NULL_FIELDS) {
    const value = raw[key];
    if (key in raw && value !== null && !(typeof value === "number" && Number.isFinite(value))) {
      invalidProfile(`${where}.${key} must be a number or null`);
    }
  }
  for (const key of SETTINGS_MAP_FIELDS) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (!isRecord(value)) invalidProfile(`${where}.${key} must be an object of strings`);
    for (const [entryKey, entryValue] of Object.entries(value)) {
      if (typeof entryValue !== "string") {
        invalidProfile(`${where}.${key}.${entryKey} must be a string`);
      }
    }
  }
}

interface ValidatedCompatibilityProfile {
  settings: Record<string, unknown>;
  customPrefixes: string[];
  games: CompatibilityProfileGameEntry[];
}

/**
 * Parse and fully validate an import document. Throws on anything malformed;
 * callers must not write anything before this returns, which is what makes
 * "invalid file ⇒ nothing applied" hold.
 */
function parseCompatibilityProfile(json: string): ValidatedCompatibilityProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    invalidProfile(`not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!isRecord(parsed)) invalidProfile("expected a JSON object at the top level");
  if (parsed.format !== COMPATIBILITY_PROFILE_FORMAT) {
    invalidProfile(
      `unsupported format ${JSON.stringify(parsed.format ?? null)} (expected "${COMPATIBILITY_PROFILE_FORMAT}")`,
    );
  }
  if (
    typeof parsed.schemaVersion !== "number" ||
    !Number.isInteger(parsed.schemaVersion) ||
    parsed.schemaVersion !== COMPATIBILITY_PROFILE_SCHEMA_VERSION
  ) {
    invalidProfile(
      `unsupported schemaVersion ${JSON.stringify(parsed.schemaVersion ?? null)} (expected ${COMPATIBILITY_PROFILE_SCHEMA_VERSION})`,
    );
  }
  if (parsed.exportedAt !== undefined && typeof parsed.exportedAt !== "string") {
    invalidProfile("exportedAt must be a string");
  }
  if (!isRecord(parsed.settings)) invalidProfile("settings must be an object");
  validateSettingsShape(parsed.settings, "settings");

  let customPrefixes: string[] = [];
  if (parsed.customPrefixes !== undefined) {
    if (!Array.isArray(parsed.customPrefixes)) invalidProfile("customPrefixes must be an array");
    customPrefixes = [];
    for (const [index, entry] of (parsed.customPrefixes as unknown[]).entries()) {
      if (typeof entry !== "string") invalidProfile(`customPrefixes[${index}] must be a string`);
      const trimmed = entry.trim();
      if (trimmed && !customPrefixes.includes(trimmed)) customPrefixes.push(trimmed);
    }
  }

  const games: CompatibilityProfileGameEntry[] = [];
  if (parsed.games !== undefined) {
    if (!Array.isArray(parsed.games)) invalidProfile("games must be an array");
    const seen = new Set<string>();
    for (const [index, entry] of (parsed.games as unknown[]).entries()) {
      const where = `games[${index}]`;
      if (!isRecord(entry)) invalidProfile(`${where} must be an object`);
      if (typeof entry.gameId !== "string" || entry.gameId.length === 0) {
        invalidProfile(`${where}.gameId must be a non-empty string`);
      }
      if (seen.has(entry.gameId)) invalidProfile(`${where}.gameId duplicates an earlier entry`);
      seen.add(entry.gameId);
      if (entry.gameName !== undefined && typeof entry.gameName !== "string") {
        invalidProfile(`${where}.gameName must be a string`);
      }
      if (!isRecord(entry.profile)) invalidProfile(`${where}.profile must be an object`);
      games.push({
        gameId: entry.gameId,
        ...(typeof entry.gameName === "string" && entry.gameName ? { gameName: entry.gameName } : {}),
        profile: sanitizeGameProfile(entry.profile, `${where}.profile`, true),
      });
    }
  }

  return { settings: parsed.settings, customPrefixes, games };
}

/** Build the export document from the current settings + library profiles. */
export function buildCompatibilityProfileDocument(): CompatibilityProfileDocument {
  const games: CompatibilityProfileGameEntry[] = [];
  for (const game of listGames()) {
    const raw = (game as { compatibility?: unknown }).compatibility;
    if (!isRecord(raw)) continue;
    const profile = sanitizeGameProfile(raw, `game ${game.id}`, false);
    if (Object.keys(profile).length === 0) continue;
    games.push({
      gameId: game.id,
      ...(game.name ? { gameName: game.name } : {}),
      profile,
    });
  }
  return {
    format: COMPATIBILITY_PROFILE_FORMAT,
    schemaVersion: COMPATIBILITY_PROFILE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    settings: getCompatibilitySettings(),
    customPrefixes: customPrefixes(),
    games,
  };
}

/** Pretty-printed JSON for `export_compatibility_profile` (renderer saves it). */
export function exportCompatibilityProfile(): string {
  return JSON.stringify(buildCompatibilityProfileDocument(), null, 2);
}

/**
 * Import a document produced by `exportCompatibilityProfile`.
 *
 * The file is parsed and validated in full before anything is written, so an
 * invalid file changes nothing. `merge` (the default) overlays the file over
 * the current setup: present settings fields win, the two settings maps and
 * the custom-prefix list are unioned, and per-game profiles merge field by
 * field. `replace` takes the file wholesale: absent settings fields fall
 * back to defaults, and existing profiles for games not named in the file
 * are cleared. Entries whose game id is not in the library are skipped in
 * both modes (a stub game row is never created for them) and reported.
 */
export function importCompatibilityProfile(
  json: string,
  mode: CompatibilityProfileImportMode = "merge",
): CompatibilityProfileImportResult {
  if (mode !== "merge" && mode !== "replace") {
    throw new Error(`Compatibility profile import mode must be "merge" or "replace"`);
  }
  const parsed = parseCompatibilityProfile(json);

  const current = compatibilityStore.read();
  const currentSettings = normalizeCompatibilitySettings(
    current.settings as unknown as Record<string, unknown>,
  );
  const importedSettings = normalizeCompatibilitySettings(parsed.settings);

  let nextSettings: CompatibilitySettings;
  if (mode === "replace") {
    nextSettings = importedSettings;
  } else {
    nextSettings = { ...currentSettings };
    const next = nextSettings as unknown as Record<string, unknown>;
    const imported = importedSettings as unknown as Record<string, unknown>;
    for (const key of Object.keys(parsed.settings)) {
      if (key === "enableMangohud" || key === "enableGamemode") {
        // Legacy aliases: handled through their canonical field below.
        continue;
      }
      if (!(key in DEFAULT_COMPATIBILITY_SETTINGS)) continue;
      if ((SETTINGS_MAP_FIELDS as readonly string[]).includes(key)) {
        next[key] = {
          ...(currentSettings[key as keyof typeof currentSettings] as Record<string, string>),
          ...(imported[key] as Record<string, string>),
        };
      } else {
        next[key] = imported[key];
      }
    }
    if ("enableMangohud" in parsed.settings && !("enableMangoHud" in parsed.settings)) {
      nextSettings.enableMangoHud = importedSettings.enableMangoHud;
    }
    if ("enableGamemode" in parsed.settings && !("enableGameMode" in parsed.settings)) {
      nextSettings.enableGameMode = importedSettings.enableGameMode;
    }
  }

  const nextCustomPrefixes =
    mode === "replace"
      ? parsed.customPrefixes.slice()
      : [...current.customPrefixes, ...parsed.customPrefixes.filter((entry) => !current.customPrefixes.includes(entry))];

  // Plan every per-game write before touching the library.
  const library = listGames();
  const byId = new Map(library.map((game) => [game.id, game]));
  const importedIds = new Set<string>();
  const rows: Array<Record<string, unknown>> = [];
  let gamesApplied = 0;
  let gamesSkippedMissing = 0;
  for (const entry of parsed.games) {
    importedIds.add(entry.gameId);
    const game = byId.get(entry.gameId);
    if (!game) {
      gamesSkippedMissing += 1;
      continue;
    }
    const existingRaw = (game as { compatibility?: unknown }).compatibility;
    const existingProfile = isRecord(existingRaw)
      ? sanitizeGameProfile(existingRaw, `game ${game.id}`, false)
      : {};
    const profile =
      mode === "replace" ? entry.profile : { ...existingProfile, ...entry.profile };
    rows.push({ ...(game as unknown as Record<string, unknown>), compatibility: profile });
    gamesApplied += 1;
  }

  let gamesCleared = 0;
  if (mode === "replace") {
    for (const game of library) {
      if (importedIds.has(game.id)) continue;
      const existingRaw = (game as { compatibility?: unknown }).compatibility;
      if (!isRecord(existingRaw)) continue;
      if (Object.keys(sanitizeGameProfile(existingRaw, `game ${game.id}`, false)).length === 0) continue;
      // The library merge cannot delete a key, so a cleared profile is written
      // as an explicit null (which round-trips and reads back as "no profile").
      rows.push({ ...(game as unknown as Record<string, unknown>), compatibility: null });
      gamesCleared += 1;
    }
  }

  // Apply: per-game rows first (one transaction; a failure there leaves the
  // global settings untouched), then the global document through the store.
  if (rows.length > 0) upsertGames(rows);
  compatibilityStore.update((doc) => ({
    ...doc,
    settings: nextSettings,
    customPrefixes: nextCustomPrefixes,
    updatedAt: Math.floor(Date.now() / 1000),
  }));

  return {
    mode,
    settings: nextSettings,
    customPrefixes: nextCustomPrefixes.slice(),
    gamesApplied,
    gamesCleared,
    gamesSkippedMissing,
  };
}
