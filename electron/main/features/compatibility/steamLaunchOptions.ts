/**
 * Steam-owned launches: persist Wine/Proton flags as per-app Steam launch
 * options so `steam://run/<appid>` applies them.
 *
 * Steam launches the game itself, so GameIndex's process environment is not
 * inherited. The only supported hand-off is the app's `LaunchOptions` string in
 * `localconfig.vdf`: Steam splices it around `%command%`. This module builds
 * that string from the global/per-game compatibility settings and edits only
 * the one value, preserving the rest of the file byte-for-byte.
 */
import fs from "node:fs";
import path from "node:path";
import { getAppSetting } from "../../state/appSettings";
import {
  deleteDocument,
  readDocumentText,
  writeDocumentText,
} from "../../state/db/documents";
import { mangohudLogDir } from "../../lib/mangohud";
import { splitLaunchArgs } from "../../lib/launchArgs";
import { warnOnce } from "../../lib/warnOnce";
import { commandAvailable, steamRoots } from "./platform";
import { getCompatibilitySettings } from "./settings";
import {
  gameCompatibilityProfile,
  gamescopeTokens,
  protonFolderForRunner,
  type CompatProfile,
} from "./launch";
import { getGame } from "../../state/libraryStore";
import { specificGpuEnv, specificGpuSelection, type GpuSelection } from "./gpuSelection";
import {
  deriveSteamAppId,
  mergeSteamLaunchOptions,
  quoteLaunchEnvValue,
  readSteamLaunchOptions,
  setSteamLaunchOptions,
} from "./steamConfig";
import type { CompatibilitySettings } from "./types";

function pick<T>(value: T | null | undefined, fallback: T): T {
  return typeof value === "boolean" ? (value as T) : fallback;
}

/** True unless hardware monitoring or FPS capture is explicitly disabled. */
function fpsCaptureEnabled(): boolean {
  const raw = getAppSetting("metrics_config");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return true;
  const config = raw as Record<string, unknown>;
  return config.enabled !== false && config.captureFps !== false;
}

function dllOverrideString(map: Record<string, string>): string {
  return Object.keys(map)
    .sort()
    .map((key) => `${key}=${map[key]}`)
    .join(";");
}

/**
 * Environment assignments + wrapper commands for a Steam launch.
 *
 * Deliberately excludes `WINEPREFIX`, `PROTONPATH` and `STEAM_COMPAT_DATA_PATH`:
 * Steam owns those. Everything else follows the direct launcher.
 */
export function buildSteamLaunchPrefix(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
  options: { gameId: string; protonLogDir?: string | null },
): string {
  const env: Record<string, string> = {};

  if (profile?.arch) env.WINEARCH = profile.arch;
  env.WINEESYNC = pick(profile?.enableEsync, settings.enableEsync) ? "1" : "0";
  env.WINEFSYNC = pick(profile?.enableFsync, settings.enableFsync) ? "1" : "0";
  if (pick(profile?.enableNtsync, settings.enableNtsync)) {
    env.WINESYNC = "1";
    env.WINENTSYNC = "1";
  }
  if (pick(profile?.enableDxvkNvapi, settings.enableDxvkNvapi)) env.DXVK_ENABLE_NVAPI = "1";
  if (pick(profile?.enableDxvkAsync, settings.enableDxvkAsync)) env.DXVK_ASYNC = "1";
  if (pick(profile?.enableWayland, settings.enableWayland)) {
    env.WINE_ENABLE_WAYLAND = "1";
    env.PROTON_ENABLE_WAYLAND = "1";
  }
  if (pick(profile?.enableWow64, settings.enableWow64)) {
    env.WINE_NEW_WOW64 = "1";
    env.PROTON_USE_WOW64 = "1";
  }
  if (pick(profile?.enableLargeAddressAware, settings.enableLargeAddressAware)) {
    env.WINE_LARGE_ADDRESS_AWARE = "1";
  }
  if (pick(profile?.enableControllerSupport, settings.enableControllerSupport)) {
    env.PROTON_PREFER_SDL = "1";
  }
  if (pick(profile?.enableAnticheatSupport, settings.enableAnticheatSupport)) {
    const root = path.join(
      process.env.XDG_CONFIG_HOME?.trim() ||
        path.join(process.env.HOME || "", ".config"),
      "GameIndex",
      "anticheat",
    );
    if (fs.existsSync(path.join(root, "easyanticheat"))) {
      env.PROTON_EAC_RUNTIME = path.join(root, "easyanticheat");
    }
    if (fs.existsSync(path.join(root, "battleye"))) {
      env.PROTON_BATTLEYE_RUNTIME = path.join(root, "battleye");
    }
  }

  const wineDebug = profile?.wineDebug ?? settings.wineDebug;
  if (wineDebug) env.WINEDEBUG = wineDebug;
  const audioDriver = profile?.audioDriver ?? settings.audioDriver;
  if (audioDriver && audioDriver !== "auto") env.WINEAUDIODRIVER = audioDriver;
  if (profile?.dxvkHud?.trim()) env.DXVK_HUD = profile.dxvkHud.trim();

  const enableDxvk = pick(profile?.enableDxvk, settings.enableDxvk);
  const enableVkd3d = pick(profile?.enableVkd3d, settings.enableVkd3d);
  const enableVkd3dHeap = pick(
    profile?.enableVkd3dDescriptorHeap,
    settings.enableVkd3dDescriptorHeap,
  );
  const excludedDlls = new Set(profile?.excludedGlobalDlls ?? []);
  const dllMap: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings.customDllOverrides ?? {})) {
    if (!excludedDlls.has(key)) dllMap[key] = value;
  }
  for (const [key, value] of Object.entries(profile?.dllOverrides ?? {})) {
    if (typeof value === "string") dllMap[key] = value;
  }
  if (enableDxvk) {
    for (const dll of ["d3d11", "dxgi", "d3d10core", "d3d9"]) {
      if (!(dll in dllMap)) dllMap[dll] = "n,b";
    }
  }
  if (enableVkd3d && !("d3d12" in dllMap)) dllMap.d3d12 = "n,b";
  if (enableVkd3d && enableVkd3dHeap) {
    env.PROTON_VKD3D_HEAP = "1";
    env.VKD3D_CONFIG = "descriptor_heap";
  }
  if (Object.keys(dllMap).length > 0) env.WINEDLLOVERRIDES = dllOverrideString(dllMap);

  if (pick(profile?.primeRenderOffload, settings.primeRenderOffload)) {
    env.DRI_PRIME = "1";
    env.__NV_PRIME_RENDER_OFFLOAD = "1";
    env.__GLX_VENDOR_LIBRARY_NAME = "nvidia";
    env.__VK_LAYER_NV_optimus = "NVIDIA_only";
  }

  const gpu: GpuSelection | null = specificGpuSelection(
    settings,
    profile,
    null,
  );
  if (gpu) {
    for (const [key, value] of specificGpuEnv(gpu)) env[key] = value;
  }

  const excludedEnv = new Set(profile?.excludedGlobalEnv ?? []);
  for (const key of Object.keys(settings.customEnvironmentVariables ?? {}).sort()) {
    if (!excludedEnv.has(key)) env[key] = settings.customEnvironmentVariables[key];
  }
  for (const [key, value] of Object.entries(profile?.environmentVariables ?? {})) {
    if (typeof value === "string") env[key] = value;
  }

  const mangoWanted = pick(profile?.enableMangoHud, settings.enableMangoHud);
  const useMango = commandAvailable("mangohud") && (mangoWanted || fpsCaptureEnabled());
  if (useMango) {
    const logDir = mangohudLogDir(options.gameId);
    try {
      fs.mkdirSync(logDir, { recursive: true });
    } catch (error) {
      warnOnce("steam", "could not create the MangoHud log folder", error);
    }
    env.MANGOHUD = "1";
    const pieces = [
      "read_cfg",
      "log_interval=1000",
      `output_folder=${logDir}`,
      "autostart_log=1",
    ];
    if (env.MANGOHUD_CONFIG?.trim()) pieces.push(env.MANGOHUD_CONFIG.trim());
    if (!mangoWanted || pick(profile?.mangohudHidden, settings.mangohudHidden)) {
      pieces.push("no_display");
    }
    env.MANGOHUD_CONFIG = pieces.join(",");
  }

  if (options.protonLogDir) {
    env.PROTON_LOG = "1";
    env.PROTON_LOG_DIR = options.protonLogDir;
  }

  const parts: string[] = [];
  for (const key of Object.keys(env).sort()) {
    parts.push(`${key}=${quoteLaunchEnvValue(env[key])}`);
  }

  const wrappers: string[] = [];
  wrappers.push(...gamescopeTokens(settings, profile));
  if (pick(profile?.enableGameMode, settings.enableGameMode) && commandAvailable("gamemoderun")) {
    wrappers.push("gamemoderun");
  }
  if (profile?.preLaunchWrapper?.trim()) {
    wrappers.unshift(...splitLaunchArgs(profile.preLaunchWrapper));
  }
  return [...parts, ...wrappers].join(" ").trim();
}

/** Most recently written account localconfig, across every Steam root. */
export function activeLocalconfigPath(): string | null {
  let best: { file: string; mtime: number } | null = null;
  for (const root of steamRoots()) {
    const userdata = path.join(root, "userdata");
    let accounts: fs.Dirent[] = [];
    try {
      accounts = fs.readdirSync(userdata, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const account of accounts) {
      if (!account.isDirectory() || !/^\d+$/.test(account.name)) continue;
      const file = path.join(userdata, account.name, "config", "localconfig.vdf");
      try {
        const stat = fs.statSync(file);
        if (stat.isFile() && (!best || stat.mtimeMs > best.mtime)) {
          best = { file, mtime: stat.mtimeMs };
        }
      } catch {
        /* no config for this account */
      }
    }
  }
  return best?.file ?? null;
}

function backupOnce(file: string): void {
  const backup = `${file}.gameindex.bak`;
  if (fs.existsSync(backup)) return;
  try {
    fs.copyFileSync(file, backup);
  } catch {
    /* backup is best effort; the atomic write still protects the original */
  }
}

function writeFileAtomic(file: string, content: string): void {
  const temp = `${file}.gameindex.tmp`;
  fs.writeFileSync(temp, content, "utf8");
  try {
    fs.chmodSync(temp, fs.statSync(file).mode);
  } catch {
    /* keep default mode */
  }
  fs.renameSync(temp, file);
}

function markerKey(appId: number | string): string {
  return `steam.launch-options.${appId}`;
}

/**
 * Apply (or clear) the managed launch options for one Steam app.
 * Returns false when there is no writable Steam config or nothing changed.
 */
export function applySteamLaunchOptions(appId: number | string, prefix: string): boolean {
  const file = activeLocalconfigPath();
  if (!file) return false;
  const previous = readDocumentText("kv", markerKey(appId), "");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const existing = readSteamLaunchOptions(text, appId);
  const merged = mergeSteamLaunchOptions(existing, previous, prefix);
  if (merged === existing) {
    if (!prefix) deleteDocument("kv", markerKey(appId));
    return false;
  }
  const updated = setSteamLaunchOptions(text, appId, merged);
  if (updated === null) return false;
  try {
    backupOnce(file);
    writeFileAtomic(file, updated);
  } catch (error) {
    console.warn("[steam] could not write launch options:", error);
    return false;
  }
  if (prefix) writeDocumentText("kv", markerKey(appId), prefix);
  else deleteDocument("kv", markerKey(appId));
  return true;
}

/** Current settings and per-game profile, plus the Steam prefix to persist. */
export function steamLaunchPrefixForGame(
  gameId: string,
  profile: CompatProfile | null,
  protonLogDir: string | null,
): string {
  return buildSteamLaunchPrefix(getCompatibilitySettings(), profile, {
    gameId,
    protonLogDir,
  });
}

/**
 * ── Steam launch-options mismatch analysis (read-only) ──────────────────
 *
 * Compares the launch options a user has written in Steam for a game
 * against GameIndex's effective compatibility settings for that game
 * (global settings with the per-game profile applied field by field).
 * This never writes to Steam's config: the GameIndex-managed prefix that
 * `applySteamLaunchOptions` recorded on the last launch is stripped
 * before comparing, so only the user's own Steam text can conflict.
 * Empty (or already-consistent) Steam options produce no warnings.
 */

export interface SteamLaunchOptionsWarning {
  /** Stable machine-readable rule id, e.g. `dxvk-disabled-in-steam`. */
  code: string;
  /** Environment variable involved, when the warning is about one. */
  variable: string | null;
  /** Compatibility setting/profile field GameIndex resolves it from. */
  setting: string | null;
  steamValue: string | null;
  gameIndexValue: string | null;
  /** Plain-language explanation safe to show in the UI as-is. */
  message: string;
}

export interface SteamLaunchOptionsComparisonInput {
  settings: CompatibilitySettings;
  profile: CompatProfile | null;
  /** Raw `LaunchOptions` string currently stored in Steam for the game. */
  launchOptions: string;
  /** Steam's per-game forced compat tool (`CompatToolMapping`), if any. */
  forcedCompatTool?: string | null;
  /** Prefix GameIndex itself wrote on the previous launch, if recorded. */
  previousManagedPrefix?: string | null;
}

export interface SteamLaunchOptionsMismatchResult {
  gameId: string;
  steamAppId: number | null;
  hasSteamLaunchOptions: boolean;
  steamLaunchOptions: string;
  forcedCompatTool: string | null;
  gameIndexRunner: string | null;
  warnings: SteamLaunchOptionsWarning[];
}

const DXVK_DLLS = ["d3d11", "dxgi", "d3d10core", "d3d9"];

function parseBoolEnv(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off", ""].includes(normalized)) return false;
  return null;
}

/** Remove the prefix GameIndex recorded on the last launch from raw text. */
function stripManagedPrefix(launchOptions: string, managed: string | null | undefined): string {
  const previous = managed?.trim();
  if (!previous) return launchOptions;
  if (launchOptions.startsWith(previous)) return launchOptions.slice(previous.length);
  const at = launchOptions.indexOf(previous);
  return at >= 0
    ? `${launchOptions.slice(0, at)}${launchOptions.slice(at + previous.length)}`
    : launchOptions;
}

/**
 * Env assignments and wrapper tokens from the pre-`%command%` segment —
 * the only part of a launch-options string that sets up the launch.
 * Assignments after `%command%` are game arguments, not environment.
 * When a variable is assigned twice the last one wins, as in a shell.
 */
function parseSteamPrefix(launchOptions: string): {
  env: Map<string, string>;
  tokens: string[];
} {
  const tokens = splitLaunchArgs(launchOptions);
  const marker = tokens.indexOf("%command%");
  const prefix = marker >= 0 ? tokens.slice(0, marker) : tokens;
  const env = new Map<string, string>();
  for (const token of prefix) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(token);
    if (match) env.set(match[1], match[2]);
  }
  return { env, tokens: prefix };
}

interface EffectiveCompat {
  env: Record<string, string>;
  dllOverrides: Record<string, string>;
  enableDxvk: boolean;
  enableVkd3d: boolean;
}

/**
 * The environment GameIndex would build for this game, mirroring
 * `buildSteamLaunchPrefix` — minus wrappers that need a live probe
 * (MangoHud/GameMode/Gamescope availability) or a log directory.
 * Keep the two in sync when adding settings fields to the prefix.
 */
function effectiveCompatEnv(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
): EffectiveCompat {
  const env: Record<string, string> = {};
  if (profile?.arch) env.WINEARCH = profile.arch;
  env.WINEESYNC = pick(profile?.enableEsync, settings.enableEsync) ? "1" : "0";
  env.WINEFSYNC = pick(profile?.enableFsync, settings.enableFsync) ? "1" : "0";
  if (pick(profile?.enableNtsync, settings.enableNtsync)) {
    env.WINESYNC = "1";
    env.WINENTSYNC = "1";
  }
  if (pick(profile?.enableDxvkNvapi, settings.enableDxvkNvapi)) env.DXVK_ENABLE_NVAPI = "1";
  if (pick(profile?.enableDxvkAsync, settings.enableDxvkAsync)) env.DXVK_ASYNC = "1";
  if (pick(profile?.enableWayland, settings.enableWayland)) {
    env.WINE_ENABLE_WAYLAND = "1";
    env.PROTON_ENABLE_WAYLAND = "1";
  }
  if (pick(profile?.enableWow64, settings.enableWow64)) {
    env.WINE_NEW_WOW64 = "1";
    env.PROTON_USE_WOW64 = "1";
  }
  if (pick(profile?.enableLargeAddressAware, settings.enableLargeAddressAware)) {
    env.WINE_LARGE_ADDRESS_AWARE = "1";
  }
  if (pick(profile?.enableControllerSupport, settings.enableControllerSupport)) {
    env.PROTON_PREFER_SDL = "1";
  }
  const wineDebug = profile?.wineDebug ?? settings.wineDebug;
  if (wineDebug) env.WINEDEBUG = wineDebug;
  const audioDriver = profile?.audioDriver ?? settings.audioDriver;
  if (audioDriver && audioDriver !== "auto") env.WINEAUDIODRIVER = audioDriver;
  if (profile?.dxvkHud?.trim()) env.DXVK_HUD = profile.dxvkHud.trim();

  const enableDxvk = pick(profile?.enableDxvk, settings.enableDxvk);
  const enableVkd3d = pick(profile?.enableVkd3d, settings.enableVkd3d);
  const enableVkd3dHeap = pick(
    profile?.enableVkd3dDescriptorHeap,
    settings.enableVkd3dDescriptorHeap,
  );
  const excludedDlls = new Set(profile?.excludedGlobalDlls ?? []);
  const dllOverrides: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings.customDllOverrides ?? {})) {
    if (!excludedDlls.has(key)) dllOverrides[key] = value;
  }
  for (const [key, value] of Object.entries(profile?.dllOverrides ?? {})) {
    if (typeof value === "string") dllOverrides[key] = value;
  }
  if (enableDxvk) {
    for (const dll of DXVK_DLLS) {
      if (!(dll in dllOverrides)) dllOverrides[dll] = "n,b";
    }
  }
  if (enableVkd3d && !("d3d12" in dllOverrides)) dllOverrides.d3d12 = "n,b";
  if (enableVkd3d && enableVkd3dHeap) {
    env.PROTON_VKD3D_HEAP = "1";
    env.VKD3D_CONFIG = "descriptor_heap";
  }
  if (Object.keys(dllOverrides).length > 0) {
    env.WINEDLLOVERRIDES = dllOverrideString(dllOverrides);
  }

  if (pick(profile?.primeRenderOffload, settings.primeRenderOffload)) {
    env.DRI_PRIME = "1";
    env.__NV_PRIME_RENDER_OFFLOAD = "1";
    env.__GLX_VENDOR_LIBRARY_NAME = "nvidia";
    env.__VK_LAYER_NV_optimus = "NVIDIA_only";
  }
  const gpu = specificGpuSelection(settings, profile, null);
  if (gpu) {
    for (const [key, value] of specificGpuEnv(gpu)) env[key] = value;
  }

  const excludedEnv = new Set(profile?.excludedGlobalEnv ?? []);
  for (const key of Object.keys(settings.customEnvironmentVariables ?? {}).sort()) {
    if (!excludedEnv.has(key)) env[key] = settings.customEnvironmentVariables[key];
  }
  for (const [key, value] of Object.entries(profile?.environmentVariables ?? {})) {
    if (typeof value === "string") env[key] = value;
  }
  return { env, dllOverrides, enableDxvk, enableVkd3d };
}

function parseDllOverrides(value: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of value.split(";")) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    out[entry.slice(0, eq).trim().toLowerCase()] = entry.slice(eq + 1).trim().toLowerCase();
  }
  return out;
}

/** Whether a WINEDLLOVERRIDES value loads the native/builtin DLL (`n` token). */
function overrideLoadsNative(value: string | undefined): boolean | null {
  if (value === undefined) return null;
  return value.split(",").map((part) => part.trim()).includes("n");
}

function toolKindOf(value: string): "proton" | "wine" | null {
  const lower = value.toLowerCase();
  if (/wine-ge|(^|[-_/])wine[-_]?ge/.test(lower)) return "wine";
  if (lower.includes("proton")) return "proton";
  if (lower.includes("wine")) return "wine";
  return null;
}

function toolLabelFromPath(runnerPath: string): string {
  const trimmed = runnerPath.trim().replace(/[\\/]+$/, "");
  const folder = protonFolderForRunner(trimmed);
  if (folder) return path.basename(folder);
  const base = path.basename(trimmed);
  if (/^(proton|wine64?|umu-run)(\.(exe|sh))?$/i.test(base)) {
    const parent = path.basename(path.dirname(trimmed));
    return parent && !["bin", "."].includes(parent.toLowerCase()) ? parent : base;
  }
  return base || trimmed;
}

interface RunnerIdentity {
  label: string | null;
  kind: "proton" | "wine" | null;
  specific: boolean;
  setting: string;
}

/** GameIndex's effective runner for a game, without launching anything. */
function effectiveRunnerIdentity(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
): RunnerIdentity {
  const custom = profile?.customRunnerPath?.trim();
  if (custom) {
    return {
      label: toolLabelFromPath(custom),
      kind: toolKindOf(custom) ?? (protonFolderForRunner(custom) ? "proton" : null),
      specific: true,
      setting: "customRunnerPath",
    };
  }
  if (profile?.runnerType === "wine") {
    return { label: "system Wine", kind: "wine", specific: false, setting: "runnerType" };
  }
  if (profile?.runnerType === "proton") {
    return { label: "auto-detected Proton", kind: "proton", specific: false, setting: "runnerType" };
  }
  const configured = settings.defaultRunnerPath?.trim();
  if (configured) {
    return {
      label: toolLabelFromPath(configured),
      kind: toolKindOf(configured) ?? (protonFolderForRunner(configured) ? "proton" : null),
      specific: true,
      setting: "defaultRunnerPath",
    };
  }
  return { label: null, kind: null, specific: false, setting: "defaultRunnerPath" };
}

function normalizeToolName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function sameTool(a: string, b: string): boolean {
  const left = normalizeToolName(a);
  const right = normalizeToolName(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.length >= 4 && longer.includes(shorter);
}

/**
 * Compare Steam's launch options for one game against GameIndex's
 * effective settings. Pure and read-only; returns [] when Steam's
 * options are empty, already consistent, or the per-game compatibility
 * layer is explicitly disabled (GameIndex adds nothing on Steam launch).
 */
export function compareSteamLaunchOptions(
  input: SteamLaunchOptionsComparisonInput,
): SteamLaunchOptionsWarning[] {
  const { settings, profile } = input;
  if (profile?.enabled === false) return [];
  const warnings: SteamLaunchOptionsWarning[] = [];
  const userText = stripManagedPrefix(
    input.launchOptions ?? "",
    input.previousManagedPrefix,
  );
  const { env: steamEnv, tokens } = parseSteamPrefix(userText);
  const effective = effectiveCompatEnv(settings, profile);

  const handled = new Set<string>(["WINEDLLOVERRIDES"]);
  const seenSemantic = new Set<string>();

  // ── Semantic toggles: Steam asserts a feature on/off, GameIndex resolved
  //    the opposite. `invert` covers Proton's PROTON_NO_* switches. ──
  const semantic: Array<{
    variable: string;
    setting: string;
    feature: boolean;
    invert?: boolean;
    label: string;
    offCode?: string;
    onCode?: string;
  }> = [
    {
      variable: "PROTON_NO_DXVK", setting: "enableDxvk",
      feature: effective.enableDxvk, invert: true, label: "DXVK",
      offCode: "dxvk-disabled-in-steam", onCode: "dxvk-enabled-in-steam",
    },
    {
      variable: "PROTON_NO_ESYNC", setting: "enableEsync",
      feature: pick(profile?.enableEsync, settings.enableEsync),
      invert: true, label: "Esync (a Proton sync optimization)",
    },
    {
      variable: "PROTON_NO_FSYNC", setting: "enableFsync",
      feature: pick(profile?.enableFsync, settings.enableFsync),
      invert: true, label: "Fsync (a Proton sync optimization)",
    },
    {
      variable: "PROTON_NO_NTSYNC", setting: "enableNtsync",
      feature: pick(profile?.enableNtsync, settings.enableNtsync),
      invert: true, label: "Ntsync (a Proton sync optimization)",
    },
    {
      variable: "WINESYNC", setting: "enableNtsync",
      feature: pick(profile?.enableNtsync, settings.enableNtsync),
      label: "Ntsync (a Proton sync optimization)",
    },
    {
      variable: "WINENTSYNC", setting: "enableNtsync",
      feature: pick(profile?.enableNtsync, settings.enableNtsync),
      label: "Ntsync (a Proton sync optimization)",
    },
    {
      variable: "DXVK_ENABLE_NVAPI", setting: "enableDxvkNvapi",
      feature: pick(profile?.enableDxvkNvapi, settings.enableDxvkNvapi),
      label: "DXVK-NVAPI / DLSS support",
    },
    {
      variable: "DXVK_ASYNC", setting: "enableDxvkAsync",
      feature: pick(profile?.enableDxvkAsync, settings.enableDxvkAsync),
      label: "async DXVK shader compilation",
    },
    {
      variable: "PROTON_ENABLE_WAYLAND", setting: "enableWayland",
      feature: pick(profile?.enableWayland, settings.enableWayland),
      label: "the Proton Wayland driver",
    },
    {
      variable: "WINE_ENABLE_WAYLAND", setting: "enableWayland",
      feature: pick(profile?.enableWayland, settings.enableWayland),
      label: "the Wine Wayland driver",
    },
    {
      variable: "PROTON_USE_WOW64", setting: "enableWow64",
      feature: pick(profile?.enableWow64, settings.enableWow64),
      label: "the WoW64 build",
    },
    {
      variable: "WINE_NEW_WOW64", setting: "enableWow64",
      feature: pick(profile?.enableWow64, settings.enableWow64),
      label: "the WoW64 build",
    },
    {
      variable: "WINE_LARGE_ADDRESS_AWARE", setting: "enableLargeAddressAware",
      feature: pick(profile?.enableLargeAddressAware, settings.enableLargeAddressAware),
      label: "large-address-aware mode",
    },
    {
      variable: "PROTON_PREFER_SDL", setting: "enableControllerSupport",
      feature: pick(profile?.enableControllerSupport, settings.enableControllerSupport),
      label: "Proton's SDL controller backend",
    },
    {
      variable: "PROTON_VKD3D_HEAP", setting: "enableVkd3dDescriptorHeap",
      feature:
        effective.enableVkd3d &&
        pick(profile?.enableVkd3dDescriptorHeap, settings.enableVkd3dDescriptorHeap),
      label: "the VKD3D descriptor heap",
    },
    {
      variable: "DRI_PRIME", setting: "primeRenderOffload",
      feature: pick(profile?.primeRenderOffload, settings.primeRenderOffload),
      label: "PRIME discrete-GPU offload",
    },
  ];
  for (const rule of semantic) {
    handled.add(rule.variable);
    const raw = steamEnv.get(rule.variable);
    if (raw === undefined) continue;
    const parsed = parseBoolEnv(raw);
    if (parsed === null) continue;
    const steamFeature = rule.invert ? !parsed : parsed;
    if (steamFeature === rule.feature) continue;
    const code = steamFeature
      ? (rule.onCode ?? "setting-mismatch")
      : (rule.offCode ?? "setting-mismatch");
    if (rule.offCode || rule.onCode) seenSemantic.add(code);
    warnings.push({
      code,
      variable: rule.variable,
      setting: rule.setting,
      steamValue: raw,
      gameIndexValue: rule.feature ? "on" : "off",
      message:
        `${rule.variable}=${raw} in Steam ${rule.invert ? "turns" : "sets"} ${rule.label} ` +
        `${steamFeature ? "on" : "off"}, but GameIndex has it ${rule.feature ? "on" : "off"} ` +
        `for this game. Remove the Steam setting (or change it here) so only one takes effect.`,
    });
  }

  // Anti-cheat runtimes: only flag a Steam-side runtime path while
  // GameIndex's anti-cheat support is off (its own effective paths are
  // only known when the runtimes are installed).
  const anticheatOn = pick(
    profile?.enableAnticheatSupport,
    settings.enableAnticheatSupport,
  );
  for (const variable of ["PROTON_EAC_RUNTIME", "PROTON_BATTLEYE_RUNTIME"]) {
    handled.add(variable);
    const raw = steamEnv.get(variable);
    if (!raw?.trim() || anticheatOn) continue;
    warnings.push({
      code: "setting-mismatch",
      variable,
      setting: "enableAnticheatSupport",
      steamValue: raw,
      gameIndexValue: "off",
      message:
        `Steam sets ${variable}, but GameIndex has anti-cheat support off for this game. ` +
        `Enable it in Settings → Compatibility, or remove the Steam variable, so the game does not get two different anti-cheat setups.`,
    });
  }

  // ── DXVK / VKD3D via WINEDLLOVERRIDES (per-DLL, one warning per feature).
  //    Only an explicit Steam override is evidence; absence means Steam
  //    did not assert anything about that DLL. ──
  const steamDlls = parseDllOverrides(steamEnv.get("WINEDLLOVERRIDES") ?? "");
  const dxvkSteamValues = DXVK_DLLS
    .filter((dll) => dll in steamDlls)
    .map((dll) => overrideLoadsNative(steamDlls[dll]));
  if (dxvkSteamValues.length > 0 && dxvkSteamValues.some((loads) => loads === false)) {
    if (effective.enableDxvk && !seenSemantic.has("dxvk-disabled-in-steam")) {
      warnings.push({
        code: "dxvk-disabled-in-steam",
        variable: "WINEDLLOVERRIDES",
        setting: "enableDxvk",
        steamValue: steamEnv.get("WINEDLLOVERRIDES") ?? null,
        gameIndexValue: "on",
        message:
          "Steam's launch options disable DXVK (the Direct3D-to-Vulkan translation layer), " +
          "but GameIndex has DXVK on for this game. The game may fall back to slow built-in " +
          "Direct3D or fail to start — remove the DXVK override in Steam, or turn DXVK off here.",
      });
    }
  } else if (
    dxvkSteamValues.length > 0 &&
    dxvkSteamValues.every((loads) => loads === true) &&
    !effective.enableDxvk &&
    !seenSemantic.has("dxvk-enabled-in-steam")
  ) {
    warnings.push({
      code: "dxvk-enabled-in-steam",
      variable: "WINEDLLOVERRIDES",
      setting: "enableDxvk",
      steamValue: steamEnv.get("WINEDLLOVERRIDES") ?? null,
      gameIndexValue: "off",
      message:
        "Steam's launch options turn DXVK on, but GameIndex has DXVK off for this game. " +
        "Remove the DXVK override in Steam, or turn DXVK on here, so only one setting applies.",
    });
  }

  const d3d12Steam = overrideLoadsNative(steamDlls.d3d12);
  if (d3d12Steam === false && effective.enableVkd3d) {
    warnings.push({
      code: "vkd3d-disabled-in-steam",
      variable: "WINEDLLOVERRIDES",
      setting: "enableVkd3d",
      steamValue: steamEnv.get("WINEDLLOVERRIDES") ?? null,
      gameIndexValue: "on",
      message:
        "Steam's launch options disable VKD3D-Proton (Direct3D 12 on Vulkan), but GameIndex " +
        "has it on for this game. Direct3D 12 games may fail to start — remove the d3d12 " +
        "override in Steam, or turn VKD3D off here.",
    });
  } else if (d3d12Steam === true && !effective.enableVkd3d) {
    warnings.push({
      code: "vkd3d-enabled-in-steam",
      variable: "WINEDLLOVERRIDES",
      setting: "enableVkd3d",
      steamValue: steamEnv.get("WINEDLLOVERRIDES") ?? null,
      gameIndexValue: "off",
      message:
        "Steam's launch options turn VKD3D-Proton on, but GameIndex has it off for this game. " +
        "Remove the d3d12 override in Steam, or turn VKD3D on here, so only one setting applies.",
    });
  }

  // Other DLLs both sides override differently.
  for (const [dll, steamValue] of Object.entries(steamDlls)) {
    if (DXVK_DLLS.includes(dll) || dll === "d3d12") continue;
    const gameIndexValue = Object.entries(effective.dllOverrides).find(
      ([key]) => key.toLowerCase() === dll,
    )?.[1];
    if (gameIndexValue === undefined) continue;
    if (gameIndexValue.toLowerCase() === steamValue) continue;
    warnings.push({
      code: "dll-override-mismatch",
      variable: "WINEDLLOVERRIDES",
      setting: "customDllOverrides",
      steamValue: `${dll}=${steamValue}`,
      gameIndexValue: `${dll}=${gameIndexValue}`,
      message:
        `Both Steam and GameIndex override the ${dll} DLL differently ` +
        `(Steam: ${steamValue}, GameIndex: ${gameIndexValue}). Keep only one of them so the game's DLL loading is predictable.`,
    });
  }

  // ── Wrapper commands Steam asserts but GameIndex resolved off. ──
  const hasWrapper = (name: string): boolean =>
    tokens.some((token) => token === name || token.endsWith(`/${name}`));
  if (
    hasWrapper("gamescope") &&
    !pick(profile?.enableGamescope, settings.enableGamescope)
  ) {
    warnings.push({
      code: "wrapper-mismatch",
      variable: "gamescope",
      setting: "enableGamescope",
      steamValue: "gamescope",
      gameIndexValue: "off",
      message:
        "Steam's launch options run the game through Gamescope, but GameIndex has Gamescope " +
        "off for this game. Remove `gamescope` in Steam, or turn Gamescope on here, to avoid nested-compositor surprises.",
    });
  }
  if (
    hasWrapper("gamemoderun") &&
    !pick(profile?.enableGameMode, settings.enableGameMode)
  ) {
    warnings.push({
      code: "wrapper-mismatch",
      variable: "gamemoderun",
      setting: "enableGameMode",
      steamValue: "gamemoderun",
      gameIndexValue: "off",
      message:
        "Steam's launch options run the game through GameMode, but GameIndex has GameMode " +
        "off for this game. Remove `gamemoderun` in Steam, or turn GameMode on here.",
    });
  }

  // ── Generic overlap: same variable set on both sides, different values.
  //    Keys handled above (semantic toggles, DLL overrides, anti-cheat
  //    paths) are skipped so each conflict is reported once. ──
  for (const [variable, steamValue] of steamEnv) {
    if (handled.has(variable)) continue;
    const gameIndexValue = effective.env[variable];
    if (gameIndexValue === undefined || gameIndexValue === steamValue) continue;
    warnings.push({
      code: "env-value-mismatch",
      variable,
      setting: null,
      steamValue,
      gameIndexValue,
      message:
        `Both Steam and GameIndex set ${variable} (Steam: ${steamValue}, GameIndex: ` +
        `${gameIndexValue}). Remove it from one place so the value that actually runs is the one you expect.`,
    });
  }

  // ── Forced compat tool: Steam's CompatToolMapping vs GameIndex's runner.
  //    Compared even when launch options are empty — it is a separate
  //    Steam setting, not part of the launch-options string. ──
  const forced = input.forcedCompatTool?.trim();
  if (forced) {
    const runner = effectiveRunnerIdentity(settings, profile);
    const steamKind = toolKindOf(forced);
    const specificMismatch =
      runner.specific && runner.label !== null && !sameTool(forced, runner.label);
    const kindMismatch =
      !runner.specific &&
      runner.kind !== null &&
      steamKind !== null &&
      runner.kind !== steamKind;
    if ((specificMismatch || kindMismatch) && runner.label !== null) {
      warnings.push({
        code: "compat-tool-mismatch",
        variable: null,
        setting: runner.setting,
        steamValue: forced,
        gameIndexValue: runner.label,
        message:
          `Steam is set to use "${forced}" for this game, but GameIndex is set to use ` +
          `"${runner.label}". When the game is launched through Steam, Steam's tool is the ` +
          `one that runs — change the tool in Steam's game Properties, or pick the same runner here.`,
      });
    }
  }

  return warnings;
}

/**
 * Read Steam's per-game forced compat tool from `config.vdf`
 * (`CompatToolMapping` → `<appid>` → `name`). Read-only; returns null
 * when no Steam config or mapping exists for the app.
 */
function readVdfBlock(text: string, key: string, from: number): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`"${escaped}"\\s*\\{`).exec(text.slice(from));
  if (!match) return null;
  const contentStart = from + match.index + match[0].length;
  let depth = 1;
  let inString = false;
  for (let i = contentStart; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return text.slice(contentStart, i);
  }
  return null;
}

function forcedCompatToolFromConfigText(text: string, appId: number): string | null {
  const mapping = readVdfBlock(text, "CompatToolMapping", 0);
  if (!mapping) return null;
  const entry = readVdfBlock(mapping, String(appId), 0);
  if (!entry) return null;
  const name = /"name"\s*"((?:[^"\\]|\\.)*)"/.exec(entry);
  const value = name?.[1]?.replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim();
  return value ? value : null;
}

function readSteamForcedCompatTool(appId: number): string | null {
  for (const root of steamRoots()) {
    try {
      const text = fs.readFileSync(path.join(root, "config", "config.vdf"), "utf8");
      const tool = forcedCompatToolFromConfigText(text, appId);
      if (tool) return tool;
    } catch {
      /* no config at this root */
    }
  }
  const localconfig = activeLocalconfigPath();
  if (localconfig) {
    try {
      return forcedCompatToolFromConfigText(fs.readFileSync(localconfig, "utf8"), appId);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Full read-only check for one library game: resolves its Steam AppID,
 * reads Steam's current launch options and forced compat tool, and
 * compares them with GameIndex's effective settings. Never writes.
 */
export function checkSteamLaunchOptionsMismatch(
  gameId: string,
  steamAppIdOverride?: number | null,
): SteamLaunchOptionsMismatchResult {
  const game = getGame(gameId);
  const gamePath = typeof game?.path === "string" ? game.path : "";
  const appId =
    steamAppIdOverride ??
    (typeof game?.steamAppId === "number" && game.steamAppId > 0
      ? game.steamAppId
      : deriveSteamAppId(gameId, gamePath));
  const settings = getCompatibilitySettings();
  const profile = gameCompatibilityProfile(gameId);

  let launchOptions = "";
  let managed: string | null = null;
  let forcedCompatTool: string | null = null;
  if (appId) {
    const file = activeLocalconfigPath();
    if (file) {
      try {
        launchOptions = readSteamLaunchOptions(fs.readFileSync(file, "utf8"), appId);
      } catch {
        launchOptions = "";
      }
    }
    managed = readDocumentText("kv", markerKey(appId), "") || null;
    forcedCompatTool = readSteamForcedCompatTool(appId);
  }

  const warnings = compareSteamLaunchOptions({
    settings,
    profile,
    launchOptions,
    forcedCompatTool,
    previousManagedPrefix: managed,
  });

  return {
    gameId,
    steamAppId: appId,
    hasSteamLaunchOptions: launchOptions.trim().length > 0,
    steamLaunchOptions: launchOptions,
    forcedCompatTool,
    gameIndexRunner: effectiveRunnerIdentity(settings, profile).label,
    warnings,
  };
}

/** True when Steam's client process is running (Linux). */
export function steamClientRunning(): boolean {
  if (process.platform !== "linux") return false;
  let entries: string[] = [];
  try {
    entries = fs.readdirSync("/proc");
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const comm = fs.readFileSync(`/proc/${entry}/comm`, "utf8").trim().toLowerCase();
      if (comm === "steam" || comm === "steamwebhelper") return true;
    } catch {
      /* gone */
    }
  }
  return false;
}
