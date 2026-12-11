/**
 * Compatibility/Wine data shapes.
 *
 * `CompatibilitySettings` mirrors the renderer's `CompatibilitySettings`
 * (`src/pages/settings/CompatibilityTab.tsx`) and the retired Rust struct
 * (`src-tauri/src/compatibility/types.rs`), including the legacy aliases the
 * Rust reader accepted.
 */

export interface CompatibilitySettings {
  defaultRunnerPath: string | null;
  defaultPrefixBaseDir: string | null;
  defaultPrefix: string | null;
  enableDxvk: boolean;
  enableVkd3d: boolean;
  enableVkd3dDescriptorHeap: boolean;
  enableEsync: boolean;
  enableFsync: boolean;
  enableDxvkNvapi: boolean;
  enableMangoHud: boolean;
  enableGameMode: boolean;
  enableGamescope: boolean;
  gamescopeArgs: string | null;
  primeRenderOffload: boolean;
  useSpecificGpu: boolean;
  specificGpuId: string | null;
  customEnvironmentVariables: Record<string, string>;
  customDllOverrides: Record<string, string>;
  winetricksPath: string | null;
  enableNtsync: boolean;
  enableDxvkAsync: boolean;
  /** Opt-in: briefly launch a newly installed Windows game through its runner so DXVK shaders compile at install time. Default off. */
  precompileShadersAfterInstall: boolean;
  /** Share one DXVK/VKD3D state-cache directory between games (DXVK_STATE_CACHE_PATH / VKD3D_SHADER_CACHE_PATH at launch). Default off = per-executable caches, unchanged behavior. */
  enableSharedShaderCache: boolean;
  /** Shared shader-cache root; its `dxvk/` and `vkd3d/` subdirectories are used. Null = `<userData>/shadercache`. */
  sharedShaderCacheDir: string | null;
  enableWayland: boolean;
  enableWow64: boolean;
  enableLargeAddressAware: boolean;
  wineDebug: string | null;
  audioDriver: string | null;
  virtualDesktop: boolean;
  virtualDesktopRes: string | null;
  enableUmuLauncher: boolean;
  mangohudHidden: boolean;
  enableControllerSupport: boolean;
  enableAnticheatSupport: boolean;
  gamescopeMode: string | null;
  gamescopeGameWidth: number | null;
  gamescopeGameHeight: number | null;
  gamescopeWindowWidth: number | null;
  gamescopeWindowHeight: number | null;
  gamescopeFilter: string | null;
  gamescopeFsrSharpness: number | null;
  gamescopeFpsLimit: number | null;
  gamescopeRefreshRate: number | null;
  gamescopeAdaptiveSync: boolean;
  gamescopeHdr: boolean;
  gamescopeStretch: boolean;
  gamescopeForceWindowsFullscreen: boolean;
  /** Auto-update installed Proton runners (GE-Proton et al.) on app start. */
  autoUpdateProtonRunners: boolean;
}

export interface CompatibilityRunner {
  id: string;
  name: string;
  path: string;
  kind: string;
  version: string | null;
  isProton: boolean;
  sizeBytes?: number | null;
  isDeletable?: boolean;
  installDir?: string | null;
}

/** One downloadable release from a runner source (GitHub). */
export interface RemoteRunnerRelease {
  id: string;
  source: string;
  tag: string;
  name: string;
  releaseDate: string;
  publishedAt?: string;
  downloadUrl: string;
  filename: string;
  sizeBytes: number | null;
  targetType: "proton" | "wine";
  isInstalled: boolean;
  body: string | null;
  htmlUrl?: string;
}

/** Per-source outcome of a Proton auto-update check. */
export interface ProtonRunnerUpdateResult {
  source: string;
  status: "updated" | "up-to-date" | "no-installed-runner" | "skipped" | "failed";
  tag: string | null;
  name: string | null;
  error: string | null;
}

/** Result returned by the `check_proton_runner_updates` command. */
export interface ProtonRunnerUpdateCheckResult {
  enabled: boolean;
  results: ProtonRunnerUpdateResult[];
}

/** Progress payload emitted as `runner-install-progress`. */
export interface RunnerInstallProgress {
  runnerName: string;
  status: "downloading" | "extracting" | "completed" | "failed" | "cancelled";
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number;
  speedBytesPerSec: number;
  error: string | null;
}

export interface WinePrefixInfo {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  isValid: boolean;
  isProton: boolean;
  arch: string;
  winVersion?: string | null;
  wineVersion?: string | null;
  associatedGames: Array<{ id: string; title: string }>;
  lastModified?: number | null;
  isDefaultBase: boolean;
  isCustom: boolean;
}

export interface LinuxSystemStatus {
  osName: string;
  kernelVersion: string;
  displayServer: string;
  vulkanSupport: boolean;
  gamemodeAvailable: boolean;
  mangohudAvailable: boolean;
  gamescopeAvailable: boolean;
  winetricksAvailable: boolean;
  umuAvailable: boolean;
  eacRuntimeAvailable: boolean;
  battleyeRuntimeAvailable: boolean;
}

/** Anti-cheat systems the local compatibility check can evidence. */
export type AnticheatKind = "eac" | "battleye" | "other";

/** Why a detected/known anti-cheat is expected to trouble a Linux launch. */
export type AnticheatProblemReason =
  | "runtime_missing"
  | "anticheat_support_disabled"
  | "non_proton_runner"
  | "known_blocked_title";

export interface AnticheatProblem {
  kind: AnticheatKind;
  /** Human-readable system name ("Easy Anti-Cheat", "BattlEye", …). */
  system: string;
  reason: AnticheatProblemReason;
  /** English fallback detail; the renderer localises by `reason` + `kind`. */
  detail: string;
}

/** Inputs for the per-game anti-cheat compatibility check. */
export interface AnticheatCheckInput {
  exePath?: string | null;
  title?: string | null;
  steamAppId?: number | null;
  runnerType?: "default" | "proton" | "wine" | "custom" | string | null;
  customRunnerPath?: string | null;
  /** Globally configured runner, consulted for default/custom-less setups. */
  defaultRunnerPath?: string | null;
  /** Effective (per-game ?? global) anti-cheat support toggle, when known. */
  enableAnticheatSupport?: boolean | null;
}

/**
 * Result of the per-game anti-cheat check. `warning` is advisory only —
 * callers must never use it to block a launch.
 */
export interface AnticheatCheckResult {
  /** True on Linux when an anti-cheat was evidenced at all. */
  applicable: boolean;
  warning: boolean;
  /** Anti-cheat marker files/folders were found next to the executable. */
  detected: boolean;
  systems: AnticheatKind[];
  markers: string[];
  knownBlocked: boolean;
  knownBlockedSystem: string | null;
  eacRuntimeAvailable: boolean;
  battleyeRuntimeAvailable: boolean;
  anticheatSupportEnabled: boolean | null;
  /** null when the assigned runner cannot be classified from the inputs. */
  runnerIsProton: boolean | null;
  problems: AnticheatProblem[];
}

export interface WineLogResult {
  gameId: string;
  logContent: string;
  exists: boolean;
  lastModified: number | null;
  sizeBytes: number;
  logPath: string;
}
