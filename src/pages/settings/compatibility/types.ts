/**
 * Shared types and constants for the Compatibility settings tab.
 *
 * This module is deliberately free of React / component imports so it can be
 * consumed by settings tabs, the edit-game controller and any future caller
 * without pulling the whole CompatibilityTab component into their graph.
 */

export interface PrefixAssociatedGame {
  id: string;
  title: string;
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
  associatedGames: PrefixAssociatedGame[];
  lastModified?: number | null;
  isDefaultBase: boolean;
  isCustom: boolean;
}

export const QUICK_WINETRICKS_PACKAGES = [
  { verb: "dxvk", name: "DXVK", descKey: "compatibility.verbDesc.dxvk" },
  { verb: "vkd3d", name: "VKD3D-Proton", descKey: "compatibility.verbDesc.vkd3d" },
  { verb: "vcrun2022", name: "Visual C++ 2015-2022", descKey: "compatibility.verbDesc.vcrun2022" },
  { verb: "vcrun2019", name: "Visual C++ 2019", descKey: "compatibility.verbDesc.vcrun2019" },
  { verb: "vcrun2010", name: "Visual C++ 2010", descKey: "compatibility.verbDesc.vcrun2010" },
  { verb: "dotnet48", name: ".NET Framework 4.8", descKey: "compatibility.verbDesc.dotnet48" },
  { verb: "dotnet472", name: ".NET Framework 4.7.2", descKey: "compatibility.verbDesc.dotnet472" },
  { verb: "corefonts", name: "MS Core Fonts", descKey: "compatibility.verbDesc.corefonts" },
  { verb: "allfonts", name: "All Wine Fonts", descKey: "compatibility.verbDesc.allfonts" },
  { verb: "faudio", name: "FAudio", descKey: "compatibility.verbDesc.faudio" },
  { verb: "d3dcompiler_47", name: "D3DCompiler 47", descKey: "compatibility.verbDesc.d3dcompiler47" },
  { verb: "physx", name: "NVIDIA PhysX", descKey: "compatibility.verbDesc.physx" },
];

export const PROTON_SOURCES = ["ge-proton", "cachyos", "proton-em"];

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

export interface RemoteRunnerRelease {
  id?: string;
  source: string;
  tag: string;
  name: string;
  publishedAt?: string;
  releaseDate?: string;
  downloadUrl: string;
  filename: string;
  sizeBytes: number | null;
  targetType?: "proton" | "wine" | string;
  isInstalled: boolean;
  body: string | null;
  htmlUrl?: string;
}

/** Per-source outcome of a Proton auto-update check (mirrors the main process). */
export interface ProtonRunnerUpdateResult {
  source: string;
  status: "updated" | "up-to-date" | "no-installed-runner" | "skipped" | "failed" | string;
  tag: string | null;
  name: string | null;
  error: string | null;
}

export interface ProtonRunnerUpdateCheckResult {
  enabled: boolean;
  results: ProtonRunnerUpdateResult[];
}

export interface RunnerInstallProgress {
  runnerName: string;
  phase?: "downloading" | "extracting" | "completed" | "error" | "failed" | "cancelled" | string;
  status?: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number | null;
  speedBytesPerSec: number;
  errorMessage?: string | null;
  error?: string | null;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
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

export interface CompatibilitySettings {
  defaultRunnerPath: string | null;
  defaultPrefixBaseDir: string | null;
  /** Shared WINEPREFIX every game uses unless it has its own override. */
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

  // New features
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

  // Gamescope full options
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

export const DEFAULT_SETTINGS: CompatibilitySettings = {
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

export type CompatSettingsSubtab =
  | "runners"
  | "prefixes"
  | "graphics"
  | "sync_engine"
  | "gamescope"
  | "tools"
  | "env_dll"
  | "maintenance";

export const COMPAT_SUBTABS: { key: CompatSettingsSubtab; labelKey: string }[] = [
  { key: "runners", labelKey: "settings.compatibility.sectionRunners" },
  { key: "prefixes", labelKey: "compatibility.subtabPrefixes" },
  { key: "graphics", labelKey: "settings.compatibility.sectionGraphics" },
  { key: "sync_engine", labelKey: "compatibility.subtabSyncEngine" },
  { key: "gamescope", labelKey: "compatibility.subtabGamescope" },
  { key: "tools", labelKey: "settings.compatibility.sectionTools" },
  { key: "env_dll", labelKey: "settings.compatibility.sectionEnv" },
  { key: "maintenance", labelKey: "settings.compatibility.sectionSystem" },
];
