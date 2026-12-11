/**
 * Wine / Proton game launching (Linux).
 *
 * Ported from `src-tauri/src/compatibility/launch.rs`. The `launch_game`
 * command spawns executables directly, which on Linux only works for native
 * ELF binaries: a `.exe` needs a runner. This module builds the command chain
 * the Rust launcher used:
 *
 *   [gamescope … --] [gamemoderun] [mangohud] [umu-run | runner [run]]
 *   [explorer.exe /desktop=…] <exe> <launch arguments>
 *
 * with the per-game `CompatibilityProfile` overriding the global
 * `CompatibilitySettings` field by field, the WINEPREFIX resolved the same way
 * (custom → default prefix → default base dir/<gameId>), and the full env
 * matrix (sync primitives, DXVK/VKD3D, NVAPI, Wayland/WoW64, DLL overrides,
 * Proton compat vars, user variables). Output is appended to
 * `<userData>/wine-logs/<gameId>.log`, which Settings → Compatibility shows.
 *
 * Everything here is Linux-only and returns a clear error on other platforms;
 * Windows launches keep spawning the game directly.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { getGame } from "../../state/libraryStore";
import { getAppSetting } from "../../state/appSettings";
import { userDataPath } from "../../lib/paths";
import { mangohudLogDir } from "../../lib/mangohud";
import { splitLaunchArgs } from "../../lib/launchArgs";
import {
  prefixCandidatesFor,
  setCompatPrefixProvider,
} from "../_shared/compatContracts";
import { wineLogPathForGame } from "./logs";
import {
  commandAvailable,
  defaultPrefixBase,
  IS_LINUX,
  listRunners,
  steamRoots,
  systemWineRunner,
  umuRunPath,
} from "./platform";
import { getCompatibilitySettings } from "./settings";
import { shaderCacheLaunchEnv } from "./shaderCache";
import { specificGpuEnv, specificGpuSelection, type GpuSelection } from "./gpuSelection";
import { ensureSteamRunning } from "./onlineFix";
import type { CompatibilitySettings } from "./types";

/**
 * The subset of the renderer's `CompatibilityProfile` (`Game.compatibility`)
 * the launcher reads. Unknown keys are ignored so older/newer renderers cannot
 * break a launch.
 */
export interface CompatProfile {
  enabled?: boolean;
  runnerType?: "default" | "proton" | "wine" | "custom";
  customRunnerPath?: string;
  customWinePrefix?: string;
  arch?: "win64" | "win32";
  workingDir?: string;
  onlineFix?: boolean;
  preLaunchWrapper?: string | null;
  useSpecificGpu?: boolean | null;
  enableDxvk?: boolean | null;
  enableVkd3d?: boolean | null;
  enableVkd3dDescriptorHeap?: boolean | null;
  enableEsync?: boolean | null;
  enableFsync?: boolean | null;
  enableNtsync?: boolean | null;
  enableDxvkNvapi?: boolean | null;
  enableDxvkAsync?: boolean | null;
  dxvkHud?: string;
  enableWayland?: boolean | null;
  enableWow64?: boolean | null;
  enableLargeAddressAware?: boolean | null;
  wineDebug?: string | null;
  audioDriver?: string | null;
  virtualDesktop?: boolean | null;
  virtualDesktopRes?: string | null;
  enableMangoHud?: boolean | null;
  mangohudHidden?: boolean | null;
  enableUmuLauncher?: boolean | null;
  enableControllerSupport?: boolean | null;
  enableAnticheatSupport?: boolean | null;
  enableGameMode?: boolean | null;
  enableGamescope?: boolean | null;
  gamescopeMode?: string | null;
  gamescopeGameWidth?: number | null;
  gamescopeGameHeight?: number | null;
  gamescopeWindowWidth?: number | null;
  gamescopeWindowHeight?: number | null;
  gamescopeFilter?: string | null;
  gamescopeFsrSharpness?: number | null;
  gamescopeFpsLimit?: number | null;
  gamescopeRefreshRate?: number | null;
  gamescopeAdaptiveSync?: boolean | null;
  gamescopeHdr?: boolean | null;
  gamescopeStretch?: boolean | null;
  gamescopeForceWindowsFullscreen?: boolean | null;
  gamescopeArgs?: string | null;
  primeRenderOffload?: boolean | null;
  environmentVariables?: Record<string, string>;
  dllOverrides?: Record<string, string>;
  excludedGlobalEnv?: string[];
  excludedGlobalDlls?: string[];
}

export interface CompatibilityLaunchInput {
  gameId: string;
  gameName: string;
  exePath: string;
  workingDir: string;
  launchArguments: string | null;
  profile: CompatProfile | null;
  steamAppId?: number | null;
  /** Online-Fix/FreeTP: require Steam, use a Steam-aware Proton launch. */
  onlineFix?: boolean;
  /** GPU chosen in Settings → Hardware (shared by every launch). */
  gpuSelection?: GpuSelection | null;
}

export interface CompatibilityLaunchResult {
  pid: number;
  command: string;
  logPath: string;
}

/**
 * The fully resolved launch plan: everything `launchWithCompatibility` will
 * spawn, computed without any launch side effects (no folder creation, no
 * session log, no Steam start, no spawn). `launchWithCompatibility` builds
 * this plan and then performs those side effects; the Settings preview
 * (`previewCompatibilityLaunch`) returns the same plan minus the full
 * inherited environment, so the two can never drift apart.
 */
export interface CompatibilityLaunchPlan {
  /** Exact argv: `[preLaunchWrapper…] [gamescope… --] [gamemoderun] [mangohud] [umu-run | runner [run]] [explorer.exe …] <exe> <args…>`. */
  argv: string[];
  program: string;
  args: string[];
  /** Full environment for the spawn (inherited env with the launcher's assignments applied). Launch-only; never sent to the renderer. */
  env: NodeJS.ProcessEnv;
  /**
   * Environment assignments the launcher changes relative to the inherited
   * (AppImage-stripped) environment, in application order. This is exactly
   * the set written to the session log header.
   */
  envAssignments: Record<string, string>;
  runner: string;
  runnerPath: string;
  isProton: boolean;
  prefix: string;
  workingDir: string;
  useUmu: boolean;
  umuRun: string | null;
  onlineFix: boolean;
  usesGamescope: boolean;
  usesGameMode: boolean;
  usesMangoHud: boolean;
  /** MangoHud CSV folder when `usesMangoHud` (the launcher creates it before spawning). */
  mangoHudLogDir: string | null;
  /** `argv` rendered as one POSIX-shell-safe line (no environment). */
  commandLine: string;
  /** Environment assignments followed by `commandLine` — copy-paste runnable in a shell. */
  shellCommand: string;
}

/** Renderer-safe projection of {@link CompatibilityLaunchPlan} (no full inherited env). */
export type CompatibilityLaunchPreview = Omit<CompatibilityLaunchPlan, "env">;

function pick<T>(value: T | null | undefined, fallback: T): T {
  return typeof value === "boolean" ? (value as T) : fallback;
}

function profileString(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Read the per-game compatibility profile stored on the library row. */
export function gameCompatibilityProfile(gameId: string): CompatProfile | null {
  try {
    const game = getGame(gameId);
    const profile = (game as { compatibility?: unknown } | null)?.compatibility;
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) return null;
    return profile as CompatProfile;
  } catch {
    return null;
  }
}

/**
 * Publish the prefix-candidate implementation to the neutral contract module.
 * Save detection reads `features/_shared/compatContracts` instead of importing
 * this launcher, which keeps the `launch <-> compatibility` edge one-way.
 */
setCompatPrefixProvider((gameId: string): string[] => {
  const settings = getCompatibilitySettings();
  const profile = gameCompatibilityProfile(gameId);
  return prefixCandidatesFor(gameId, {
    customWinePrefix: profile?.customWinePrefix,
    defaultPrefix: settings.defaultPrefix,
    defaultPrefixBaseDir: settings.defaultPrefixBaseDir,
    defaultBase: defaultPrefixBase,
  });
});

/**
 * True when a launch should go through Wine/Proton: Linux, and either the
 * executable is a Windows binary, the game names a custom runner, or the
 * profile explicitly enables the layer. An explicit `enabled: false` wins so a
 * user can opt out (for example for a native wrapper they configured).
 */
export function shouldUseCompatibility(exePath: string, profile: CompatProfile | null): boolean {
  if (!IS_LINUX) return false;
  if (profile?.enabled === false) return false;
  if (profile?.enabled === true) return true;
  if (profileString(profile?.customRunnerPath)) return true;
  return exePath.toLowerCase().endsWith(".exe");
}

/**
 * Drop AppImage mount paths from the runner environment.
 *
 * AppRun exports `PYTHONHOME`/`PYTHONPATH` pointing at the ephemeral mount and
 * prepends it to `LD_LIBRARY_PATH`; Proton's Python launcher then aborts with
 * "Failed to import encodings module". Only entries under `APPDIR` are dropped,
 * so a user's own paths survive.
 */
export function stripAppImageEnv(env: NodeJS.ProcessEnv): void {
  const appDir = process.env.APPDIR;
  if (!appDir) return;
  for (const key of ["PYTHONHOME", "PYTHONPATH", "LD_LIBRARY_PATH"]) {
    const value = env[key];
    if (!value) continue;
    const entries = value.split(":");
    if (!entries.some((entry) => entry === appDir || entry.startsWith(`${appDir}/`))) continue;
    const kept = entries.filter(
      (entry) => entry && !(entry === appDir || entry.startsWith(`${appDir}/`)),
    );
    if (kept.length > 0) env[key] = kept.join(":");
    else delete env[key];
  }
}

/**
 * The Proton install folder for a runner path - the directory that contains
 * the `proton` script (umu's `PROTONPATH` expects the folder, not the script).
 * Returns null for plain Wine binaries.
 */
export function protonFolderForRunner(runnerPath: string): string | null {
  try {
    if (fs.statSync(runnerPath).isDirectory()) {
      return fs.existsSync(path.join(runnerPath, "proton")) ? runnerPath : null;
    }
  } catch {
    /* missing path - fall through to the heuristic */
  }
  const parent = path.dirname(runnerPath);
  return fs.existsSync(path.join(parent, "proton")) ? parent : null;
}

function isProtonRunner(runnerPath: string): boolean {
  if (protonFolderForRunner(runnerPath)) return true;
  const lower = runnerPath.toLowerCase();
  return lower.includes("proton") && !lower.endsWith("wine");
}

/** `<dir>/proton` for a compat-tool folder, otherwise the path as given. */
function runnerExecutable(runnerPath: string): string {
  try {
    if (fs.statSync(runnerPath).isDirectory()) {
      // Proton keeps its script at the root; some packaged builds nest it
      // under `files/bin`, and Wine trees put the binary in `bin/`.
      const candidates = [
        path.join(runnerPath, "proton"),
        path.join(runnerPath, "files", "bin", "proton"),
        path.join(runnerPath, "bin", "wine"),
        path.join(runnerPath, "bin", "wine64"),
        path.join(runnerPath, "files", "bin", "wine"),
        path.join(runnerPath, "files", "bin", "wine64"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
      return runnerPath;
    }
  } catch {
    /* not a directory */
  }
  return runnerPath;
}

function resolvePrefix(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
  gameId: string,
): string {
  const custom = profileString(profile?.customWinePrefix);
  if (custom) return custom;
  const configured = profileString(settings.defaultPrefix);
  if (configured) return configured;
  const base = profileString(settings.defaultPrefixBaseDir) ?? defaultPrefixBase();
  return path.join(base, gameId);
}

/** True unless hardware monitoring or FPS capture is explicitly disabled. */
function fpsCaptureEnabled(): boolean {
  const raw = getAppSetting("metrics_config");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return true;
  const config = raw as Record<string, unknown>;
  return config.enabled !== false && config.captureFps !== false;
}

async function resolveRunner(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
): Promise<string> {
  const custom = profileString(profile?.customRunnerPath);
  if (custom) return custom;

  // The per-game Runner selector (Default / Proton / Wine / Custom) is an
  // explicit override and must win over the global default runner.
  if (profile?.runnerType === "wine") {
    return (await systemWineRunner())?.path ?? "wine";
  }
  if (profile?.runnerType === "proton") {
    try {
      const runners = await listRunners();
      const proton = runners.find((runner) => runner.isProton);
      if (proton) return proton.path;
    } catch {
      /* fall through to the global default */
    }
  }

  const configured = profileString(settings.defaultRunnerPath);
  if (configured) return configured;
  try {
    const runners = await listRunners();
    const preferred = runners.find((runner) => runner.isProton) ?? runners[0];
    if (preferred) return preferred.path;
  } catch {
    /* detection failed - fall back to PATH */
  }
  return "wine";
}

export function gamescopeTokens(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
): string[] {
  const enabled = pick(profile?.enableGamescope, settings.enableGamescope);
  if (!enabled || !commandAvailable("gamescope")) return [];

  const mode = profile?.gamescopeMode ?? settings.gamescopeMode;
  const gameWidth = profile?.gamescopeGameWidth ?? settings.gamescopeGameWidth;
  const gameHeight = profile?.gamescopeGameHeight ?? settings.gamescopeGameHeight;
  const windowWidth = profile?.gamescopeWindowWidth ?? settings.gamescopeWindowWidth;
  const windowHeight = profile?.gamescopeWindowHeight ?? settings.gamescopeWindowHeight;
  const filter = profile?.gamescopeFilter ?? settings.gamescopeFilter;
  const sharpness = profile?.gamescopeFsrSharpness ?? settings.gamescopeFsrSharpness;
  const fpsLimit = profile?.gamescopeFpsLimit ?? settings.gamescopeFpsLimit;
  const refresh = profile?.gamescopeRefreshRate ?? settings.gamescopeRefreshRate;
  const adaptiveSync = pick(profile?.gamescopeAdaptiveSync, settings.gamescopeAdaptiveSync);
  const hdr = pick(profile?.gamescopeHdr, settings.gamescopeHdr);
  const stretch = pick(profile?.gamescopeStretch, settings.gamescopeStretch);
  const forceWindowsFullscreen = pick(profile?.gamescopeForceWindowsFullscreen,
    settings.gamescopeForceWindowsFullscreen,
  );
  const extra = profile?.gamescopeArgs ?? settings.gamescopeArgs;

  const tokens: string[] = ["gamescope"];
  if (mode === "fullscreen") tokens.push("-f");
  else if (mode === "borderless") tokens.push("-b");
  if (gameWidth && gameHeight) tokens.push("-w", String(gameWidth), "-h", String(gameHeight));
  if (windowWidth && windowHeight) tokens.push("-W", String(windowWidth), "-H", String(windowHeight));
  if (filter) {
    if (filter === "integer") tokens.push("-i");
    else tokens.push("-F", filter);
  }
  if (sharpness != null) tokens.push("--fsr-sharpness", String(sharpness));
  if (fpsLimit != null) tokens.push("-r", String(fpsLimit));
  if (refresh != null) tokens.push("-o", String(refresh));
  if (adaptiveSync) tokens.push("--adaptive-sync");
  if (hdr) tokens.push("--hdr-enabled");
  if (stretch) tokens.push("-s");
  if (forceWindowsFullscreen) tokens.push("--force-windows-fullscreen");
  if (extra?.trim()) tokens.push(...splitLaunchArgs(extra));
  tokens.push("--");
  return tokens;
}

/** Column-before-row order so the resulting string is deterministic. */
export function dllOverrideString(map: Record<string, string>): string {
  return Object.keys(map)
    .sort()
    .map((key) => `${key}=${map[key]}`)
    .join(";");
}

/** Quote one argv/environment token for a POSIX shell (single-quote style). */
function shellQuote(value: string): string {
  if (value === "") return "''";
  // Characters that are literal in a shell word; anything else (spaces, `;`,
  // `$`, quotes, …) goes through single quotes so the previewed command is
  // copy-paste runnable exactly as written.
  if (/^[A-Za-z0-9_\-./:+@%,=]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function shellCommandFor(
  argv: string[],
  envAssignments: Record<string, string>,
): { commandLine: string; shellCommand: string } {
  const commandLine = argv.map(shellQuote).join(" ");
  const envParts = Object.entries(envAssignments).map(
    ([key, value]) => `${key}=${shellQuote(value)}`,
  );
  return {
    commandLine,
    shellCommand: envParts.length > 0 ? `${envParts.join(" ")} ${commandLine}` : commandLine,
  };
}

/**
 * Build the exact launch plan for a compatibility launch: runner resolution,
 * prefix, wrapper chain and the full environment, with the per-game profile
 * overriding the global settings field by field.
 *
 * This is the single builder behind both `launchWithCompatibility` (which
 * adds the launch side effects: starting Steam for Online-Fix, creating the
 * prefix and MangoHud log folders, writing the session log and spawning) and
 * `previewCompatibilityLaunch`. It performs no mutations itself — the only
 * filesystem access is read-only probes (runner folders, PATH lookups,
 * anti-cheat runtime folders) shared with the real launch.
 *
 * Throws the same errors a real launch throws before spawning (no runner,
 * Online-Fix without Proton, Wine not installed).
 */
export async function buildCompatibilityLaunchPlan(
  input: CompatibilityLaunchInput,
): Promise<CompatibilityLaunchPlan> {
  if (!IS_LINUX) {
    throw new Error("Wine/Proton launching is only available on Linux");
  }

  const settings = getCompatibilitySettings();
  const profile = input.profile;
  const onlineFix = Boolean(input.onlineFix || profile?.onlineFix);

  let runnerPath = await resolveRunner(settings, profile);
  if (!runnerPath) throw new Error("No Wine/Proton runner configured");
  if (onlineFix) {
    // SOFL-style online-fix launching requires Proton (STEAM_COMPAT_*).
    const currentRunner = runnerExecutable(runnerPath);
    if (!isProtonRunner(currentRunner)) {
      try {
        const proton = (await listRunners()).find((entry) => entry.isProton);
        if (proton) runnerPath = proton.path;
      } catch {
        /* keep the configured runner */
      }
    }
  }
  const runner = runnerExecutable(runnerPath);
  const isProton = isProtonRunner(runner);
  if (onlineFix && !isProton) {
    throw new Error(
      "Online-Fix/FreeTP mode needs a Proton runner. Install Proton or select one in Settings → Compatibility.",
    );
  }
  // `wine` is the PATH fallback from resolveRunner; make it actionable when the
  // binary is not actually installed instead of failing after the log header.
  if (runner === "wine" && !commandAvailable("wine")) {
    throw new Error(
      "Wine is not installed. Install it with your package manager, or pick a Proton runner in Settings → Compatibility.",
    );
  }

  const umuRun = !onlineFix && pick(profile?.enableUmuLauncher, settings.enableUmuLauncher)
    ? umuRunPath()
    : null;
  const protonFolder = protonFolderForRunner(runner);
  const useUmu = Boolean(umuRun && isProton && protonFolder);

  const prefix = resolvePrefix(settings, profile, input.gameId);
  // No prefix folder is created here: `launchWithCompatibility` creates it
  // (with the same error wrapping) before spawning.


  const env: NodeJS.ProcessEnv = { ...process.env };
  stripAppImageEnv(env);
  // Snapshot of the inherited environment: the session log only needs the
  // variables this launcher sets, not the whole (possibly secret-bearing) env.
  const baseEnv: NodeJS.ProcessEnv = { ...env };
  env.WINEPREFIX = prefix;

  if (profile?.arch) env.WINEARCH = profile.arch;
  env.WINEESYNC = pick(profile?.enableEsync, settings.enableEsync) ? "1" : "0";
  env.WINEFSYNC = pick(profile?.enableFsync, settings.enableFsync) ? "1" : "0";
  if (pick(profile?.enableNtsync, settings.enableNtsync)) {
    env.WINESYNC = "1";
    env.WINENTSYNC = "1";
  }
  if (pick(profile?.enableDxvkNvapi, settings.enableDxvkNvapi)) {
    env.DXVK_ENABLE_NVAPI = "1";
  }
  if (pick(profile?.enableDxvkAsync, settings.enableDxvkAsync)) {
    env.DXVK_ASYNC = "1";
  }
  // Shared shader cache (Settings → Compatibility → Graphics): when enabled,
  // DXVK/VKD3D state caches go to <shared>/dxvk and <shared>/vkd3d instead of
  // next to each game executable. The helper returns {} when the toggle is
  // off, so default launches are unchanged. Set before the custom-env loops
  // below so an explicit user DXVK_STATE_CACHE_PATH / VKD3D_SHADER_CACHE_PATH
  // still wins.
  for (const [key, value] of Object.entries(shaderCacheLaunchEnv(settings))) {
    env[key] = value;
  }
  if (pick(profile?.enableWayland, settings.enableWayland)) {
    // Proton maps its own toggle, while plain Wine reads WINE_ENABLE_WAYLAND.
    env.WINE_ENABLE_WAYLAND = "1";
    if (isProton) env.PROTON_ENABLE_WAYLAND = "1";
  }
  if (pick(profile?.enableWow64, settings.enableWow64)) {
    env.WINE_NEW_WOW64 = "1";
    // Proton only enables its WoW64 build through PROTON_USE_WOW64.
    if (isProton) env.PROTON_USE_WOW64 = "1";
  }
  if (pick(profile?.enableLargeAddressAware, settings.enableLargeAddressAware)) {
    env.WINE_LARGE_ADDRESS_AWARE = "1";
  }
  if (pick(profile?.enableControllerSupport, settings.enableControllerSupport)) {
    env.PROTON_PREFER_SDL = "1";
  }
  if (pick(profile?.enableAnticheatSupport, settings.enableAnticheatSupport)) {
    // Runtimes live under <userData>/anticheat when the user installed them;
    // Proton only reads the variables when the folder exists.
    const root = userDataPath("anticheat");
    const eac = path.join(root, "easyanticheat");
    const battleye = path.join(root, "battleye");
    if (fs.existsSync(eac)) env.PROTON_EAC_RUNTIME = eac;
    if (fs.existsSync(battleye)) env.PROTON_BATTLEYE_RUNTIME = battleye;
  }

  const wineDebug = profile?.wineDebug ?? settings.wineDebug;
  if (wineDebug) env.WINEDEBUG = wineDebug;
  const audioDriver = profile?.audioDriver ?? settings.audioDriver;
  if (audioDriver && audioDriver !== "auto") env.WINEAUDIODRIVER = audioDriver;
  if (profile?.dxvkHud?.trim()) env.DXVK_HUD = profile.dxvkHud.trim();

  const enableDxvk = pick(profile?.enableDxvk, settings.enableDxvk);
  const enableVkd3d = pick(profile?.enableVkd3d, settings.enableVkd3d);
  const enableVkd3dHeap = pick(profile?.enableVkd3dDescriptorHeap,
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
    // `PROTON_VKD3D_HEAP` is a legacy hint; modern Proton/vkd3d-proton read
    // the feature through VKD3D_CONFIG, so set both.
    if (isProton) env.PROTON_VKD3D_HEAP = "1";
    const existing = (env.VKD3D_CONFIG ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    if (!existing.includes("descriptor_heap")) existing.push("descriptor_heap");
    env.VKD3D_CONFIG = existing.join(",");
  }
  if (Object.keys(dllMap).length > 0) env.WINEDLLOVERRIDES = dllOverrideString(dllMap);

  if (pick(profile?.primeRenderOffload, settings.primeRenderOffload)) {
    env.DRI_PRIME = "1";
    env.__NV_PRIME_RENDER_OFFLOAD = "1";
    env.__GLX_VENDOR_LIBRARY_NAME = "nvidia";
    env.__VK_LAYER_NV_optimus = "NVIDIA_only";
  }

  // Explicit GPU pinning wins over the generic PRIME toggle above.
  const gpuSelection = specificGpuSelection(settings, profile, input.gpuSelection);
  if (gpuSelection) {
    for (const [key, value] of specificGpuEnv(gpuSelection)) env[key] = value;
  }

  const steamRoot = steamRoots()[0];
  if (isProton && !useUmu) {
    env.STEAM_COMPAT_DATA_PATH = prefix;
    if (steamRoot) env.STEAM_COMPAT_CLIENT_INSTALL_PATH = steamRoot;
  }
  if (useUmu) {
    env.GAMEID = `umu-${input.gameId}`;
    env.STORE = "none";
    if (protonFolder) env.PROTONPATH = protonFolder;
  }
  if (input.steamAppId) {
    env.SteamAppId = String(input.steamAppId);
    env.SteamGameId = String(input.steamAppId);
    if (steamRoot) env.SteamPath = steamRoot;
  }

  const excludedEnv = new Set(profile?.excludedGlobalEnv ?? []);
  for (const key of Object.keys(settings.customEnvironmentVariables ?? {}).sort()) {
    if (!excludedEnv.has(key)) env[key] = settings.customEnvironmentVariables[key];
  }
  for (const [key, value] of Object.entries(profile?.environmentVariables ?? {})) {
    if (typeof value === "string") env[key] = value;
  }

  const tokens: string[] = [];
  const wrapper = profileString(profile?.preLaunchWrapper);
  if (wrapper) tokens.push(...splitLaunchArgs(wrapper));
  const gamescope = gamescopeTokens(settings, profile);
  const usesGamescope = gamescope.length > 0;
  tokens.push(...gamescope);
  const usesGameMode =
    pick(profile?.enableGameMode, settings.enableGameMode) && commandAvailable("gamemoderun");
  if (usesGameMode) {
    tokens.push("gamemoderun");
  }
  // MangoHud doubles as the Linux FPS sampler: its CSV log is the only
  // reliable per-process FPS source here. Run it hidden for telemetry even
  // when the user did not enable the on-screen HUD.
  const mangoWanted = pick(profile?.enableMangoHud, settings.enableMangoHud);
  const useMango =
    IS_LINUX && commandAvailable("mangohud") && (mangoWanted || fpsCaptureEnabled());
  let mangoHudLogDir: string | null = null;
  if (useMango) {
    // Folder creation stays with the launcher; only the path is planned here.
    const logDir = mangohudLogDir(input.gameId);
    mangoHudLogDir = logDir;
    // `read_cfg` first so the user's own MangoHud.conf still applies.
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
    tokens.push("mangohud");
  }
  if (useUmu && umuRun) {
    tokens.push(umuRun);
  } else {
    tokens.push(runner);
    if (isProton) tokens.push("run");
  }

  if (pick(profile?.virtualDesktop, settings.virtualDesktop)) {
    tokens.push("explorer.exe");
    tokens.push(
      `/desktop=GameIndex,${profile?.virtualDesktopRes ?? settings.virtualDesktopRes ?? "1920x1080"}`,
    );
  }

  tokens.push(input.exePath);
  if (input.launchArguments?.trim()) {
    tokens.push(...splitLaunchArgs(input.launchArguments));
  }

  const [program, ...args] = tokens;
  const workingDir = profileString(profile?.workingDir) ?? input.workingDir;

  const envAssignments: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string" && baseEnv[key] !== value) envAssignments[key] = value;
  }
  const { commandLine, shellCommand } = shellCommandFor(tokens, envAssignments);

  return {
    argv: tokens,
    program,
    args,
    env,
    envAssignments,
    runner,
    runnerPath,
    isProton,
    prefix,
    workingDir,
    useUmu,
    umuRun,
    onlineFix,
    usesGamescope,
    usesGameMode,
    usesMangoHud: useMango,
    mangoHudLogDir,
    commandLine,
    shellCommand,
  };
}

/**
 * Preview the exact launch a real launch would run, without launching:
 * same builder, same per-game profile overrides, no folders created, no
 * Steam started, no process spawned. The full inherited environment is
 * dropped — only the assignments the launcher itself makes are returned.
 */
export async function previewCompatibilityLaunch(
  input: CompatibilityLaunchInput,
): Promise<CompatibilityLaunchPreview> {
  const plan = await buildCompatibilityLaunchPlan(input);
  return {
    argv: plan.argv,
    program: plan.program,
    args: plan.args,
    envAssignments: plan.envAssignments,
    runner: plan.runner,
    runnerPath: plan.runnerPath,
    isProton: plan.isProton,
    prefix: plan.prefix,
    workingDir: plan.workingDir,
    useUmu: plan.useUmu,
    umuRun: plan.umuRun,
    onlineFix: plan.onlineFix,
    usesGamescope: plan.usesGamescope,
    usesGameMode: plan.usesGameMode,
    usesMangoHud: plan.usesMangoHud,
    mangoHudLogDir: plan.mangoHudLogDir,
    commandLine: plan.commandLine,
    shellCommand: plan.shellCommand,
  };
}

/**
 * Launch a Windows executable through the configured runner.
 *
 * Builds the plan with `buildCompatibilityLaunchPlan` (the same builder the
 * Settings preview uses), then performs the launch side effects in the same
 * order as before: start Steam for Online-Fix, create the prefix and the
 * MangoHud log folder, write the session log header, and spawn.
 *
 * Throws when no runner can be resolved or the spawn fails; the caller shows
 * that message in the launch splash.
 */
export async function launchWithCompatibility(
  input: CompatibilityLaunchInput,
): Promise<CompatibilityLaunchResult> {
  if (!IS_LINUX) {
    throw new Error("Wine/Proton launching is only available on Linux");
  }

  const onlineFix = Boolean(input.onlineFix || input.profile?.onlineFix);
  if (onlineFix) {
    // The fix talks to the local Steam client; start it and wait for it.
    await ensureSteamRunning();
  }

  const plan = await buildCompatibilityLaunchPlan(input);
  const { program, args, env, prefix, runner, isProton, useUmu, workingDir } = plan;

  try {
    fs.mkdirSync(prefix, { recursive: true });
  } catch (error) {
    throw new Error(
      `Could not create the Wine prefix at ${prefix}: ${error instanceof Error ? error.message : error}`,
    );
  }
  if (plan.usesMangoHud && plan.mangoHudLogDir) {
    try {
      fs.mkdirSync(plan.mangoHudLogDir, { recursive: true });
    } catch (error) {
      console.warn("[compatibility] could not create the MangoHud log folder:", error);
    }
  }

  const logPath = wineLogPathForGame(input.gameId);

  // Header first, then the process output is appended as it runs.
  const envLine = Object.entries(plan.envAssignments)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(
      logPath,
      [
        "==================================================",
        "GameIndex Compatibility Session Log",
        `Game: ${input.gameName} (${input.gameId})`,
        `Timestamp: ${new Date().toISOString()}`,
        `Executable: ${input.exePath}`,
        `Runner: ${runner}${isProton ? " (Proton)" : " (Wine)"}`,
        `Prefix: ${prefix}`,
        `UMU: ${useUmu}, GameMode: ${plan.argv.includes("gamemoderun")}, MangoHud: ${plan.argv.includes("mangohud")}, Online-Fix: ${plan.onlineFix}`,
        "--- environment ---",
        envLine,
        "--- command ---",
        [program, ...args].map((part) => (part.includes(" ") ? `"${part}"` : part)).join(" "),
        "==================================================",
        "",
      ].join("\n"),
      "utf8",
    );
  } catch (error) {
    console.warn("[compatibility] could not write the session log:", error);
  }

  let logFd: number | null = null;
  try {
    logFd = fs.openSync(logPath, "a");
    const child = spawn(program, args, {
      cwd: workingDir,
      env,
      stdio: ["ignore", logFd, logFd],
      windowsHide: false,
      detached: false,
    });

    // `spawn` reports a missing runner asynchronously; wait for the event so a
    // failed launch surfaces in the splash instead of silently reporting
    // success with pid 0.
    const pid = await new Promise<number>((resolve, reject) => {
      const onSpawn = (): void => {
        child.off("error", onError);
        resolve(child.pid ?? 0);
      };
      const onError = (error: Error): void => {
        child.off("spawn", onSpawn);
        try {
          fs.appendFileSync(logPath, `\n[launcher] ${error.message}\n`);
        } catch {
          /* log already gone */
        }
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          reject(
            new Error(
              `Wine/Proton runner not found: ${program}. Install Wine or pick a Proton build in Settings → Compatibility.`,
            ),
          );
          return;
        }
        reject(error);
      };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });

    // The once-error handler above only covers the spawn moment; log any
    // later runtime spawn error instead of leaving it unhandled.
    child.on("error", (error) => {
      console.error(`[compatibility] ${program} error:`, error);
    });

    return {
      pid,
      command: [program, ...args].join(" "),
      logPath,
    };
  } finally {
    if (logFd !== null) {
      // The child has its own duplicate of the descriptor.
      try {
        fs.closeSync(logFd);
      } catch {
        /* ignore */
      }
    }
  }
}
