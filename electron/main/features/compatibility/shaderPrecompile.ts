/**
 * Opt-in post-install shader pre-compilation.
 *
 * When `precompileShadersAfterInstall` is enabled, the downloads manager
 * calls {@link precompileShadersAfterInstall} after a download completes
 * (and after any auto-extract). That runs the game's executable briefly
 * through its assigned Wine/Proton runner and prefix with `DXVK_ASYNC=1`,
 * so DXVK shader compilation stutter moves from first play to install
 * time. The pass is deliberately a plain, unwrapped launch (no gamescope,
 * gamemode, MangoHud, virtual desktop, pre-launch wrapper or umu-run):
 * it only needs the environment the real launcher would set.
 *
 * Contract: this module never throws and never blocks its caller. Every
 * gate (not Linux, toggle off, DXVK off, no executable, already running)
 * resolves as `skipped`, spawn/IO failures as `failed`, and the runner
 * process group is hard-killed after a short timeout. Callers may cancel
 * a running pass through the request's `AbortSignal` or
 * {@link cancelShaderPrecompile}.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { userDataPath } from "../../lib/paths";
import { getGame } from "../../state/libraryStore";
import { prefixCandidatesFor } from "../_shared/compatContracts";
import { specificGpuEnv, specificGpuSelection } from "./gpuSelection";
import {
  dllOverrideString,
  gameCompatibilityProfile,
  protonFolderForRunner,
  shouldUseCompatibility,
  stripAppImageEnv,
  type CompatProfile,
} from "./launch";
import {
  IS_LINUX,
  commandAvailable,
  defaultPrefixBase,
  listRunners,
  resolveRunnerToolPath,
  steamRoots,
  systemWineRunner,
} from "./platform";
import { getCompatibilitySettings } from "./settings";
import type { CompatibilitySettings } from "./types";

/** Hard cap for one compile pass; the process group is killed past this. */
export const SHADER_PRECOMPILE_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;
/** SIGTERM → SIGKILL grace once a pass is stopped (timeout or cancel). */
const KILL_GRACE_MS = 5_000;

/** Executables that are installers/updaters, never the game itself. Only
 *  applied to executables inferred from a download, never to the library's
 *  recorded game path. */
const INSTALLER_LIKE_EXE =
  /^(setup|install|installer|uninstall|unins\d*|crashpad.*|updater|update|launcher|redist|dxsetup|vcredist|vc_redist\w*|dotnet\w*)$/i;

export type ShaderPrecompileStatus =
  | "completed"
  | "timed-out"
  | "cancelled"
  | "skipped"
  | "failed";

export interface ShaderPrecompileResult {
  status: ShaderPrecompileStatus;
  /** Human-readable detail for logs; never shown as a download error. */
  reason: string;
  durationMs: number;
  gameId: string | null;
  exePath: string | null;
}

export interface ShaderPrecompileRequest {
  gameId?: string | null;
  /** Explicit executable (manual trigger); otherwise resolved from the
   *  library row, then the download's files/savePath. */
  exePath?: string;
  /** Download destination: a file (direct) or a folder (torrent/debrid). */
  savePath?: string;
  kind?: string;
  files?: ReadonlyArray<{ name: string; selected?: boolean }>;
  /** Manual "compile now": bypass the settings toggle. Linux/DXVK/profile
   *  gates still apply. */
  force?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function pick<T>(value: T | null | undefined, fallback: T): T {
  return typeof value === "boolean" ? (value as T) : fallback;
}

function profileString(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isFile(candidate: string | null | undefined): candidate is string {
  if (!candidate) return false;
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Strict descendant check (mirrors the downloads manager's). */
function isPathInside(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function isInstallerLikeExe(exePath: string): boolean {
  return INSTALLER_LIKE_EXE.test(path.basename(exePath).replace(/\.[^.]+$/, ""));
}

/**
 * Resolve the executable to compile with, most authoritative first:
 * explicit request path, the library's recorded game path, the download
 * itself (direct file, or its selected `.exe` files), then a shallow scan
 * of the download folder. Download-inferred candidates skip
 * installer-like binaries so a `setup.exe` is never launched for this.
 */
function resolveExePath(request: ShaderPrecompileRequest, gameId: string | null): string | null {
  const accepted = (candidate: string | null | undefined, trusted: boolean): string | null => {
    if (!candidate?.trim()) return null;
    const resolved = path.resolve(candidate.trim());
    if (!isFile(resolved)) return null;
    if (!resolved.toLowerCase().endsWith(".exe")) return null;
    if (!trusted && isInstallerLikeExe(resolved)) return null;
    return resolved;
  };

  const fromRequest = accepted(request.exePath, true);
  if (fromRequest) return fromRequest;

  if (gameId) {
    try {
      const fromLibrary = accepted(getGame(gameId)?.path, true);
      if (fromLibrary) return fromLibrary;
    } catch {
      /* unreadable library row - fall through to the download */
    }
  }

  const savePath = request.savePath?.trim();
  if (!savePath) return null;
  if (request.kind === "direct") return accepted(savePath, false);

  const root = path.resolve(savePath);
  for (const file of request.files ?? []) {
    if (file.selected === false) continue;
    if (!file.name.toLowerCase().endsWith(".exe")) continue;
    const candidate = path.resolve(root, file.name);
    if (!isPathInside(root, candidate)) continue;
    const acceptedFile = accepted(candidate, false);
    if (acceptedFile) return acceptedFile;
  }

  // Shallow fallback: largest non-installer `.exe` directly in the folder.
  try {
    if (!fs.statSync(root).isDirectory()) return null;
    const entries = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".exe"));
    const sized = entries
      .map((entry) => ({ candidate: accepted(path.join(root, entry.name), false), size: 0 }))
      .filter((entry): entry is { candidate: string; size: number } => entry.candidate !== null)
      .map((entry) => {
        try {
          entry.size = fs.statSync(entry.candidate).size;
        } catch {
          entry.size = 0;
        }
        return entry;
      })
      .sort((a, b) => b.size - a.size);
    return sized[0]?.candidate ?? null;
  } catch {
    return null;
  }
}

/** Same resolution order as the launcher's (unexported) runner resolver. */
async function resolveRunnerPath(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
): Promise<string> {
  const custom = profileString(profile?.customRunnerPath);
  if (custom) return custom;
  if (profile?.runnerType === "wine") {
    return (await systemWineRunner())?.path ?? "wine";
  }
  if (profile?.runnerType === "proton") {
    try {
      const proton = (await listRunners()).find((runner) => runner.isProton);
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

/** Same prefix order as the launcher: per-game custom, global default, then generated. */
function resolvePrefixPath(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
  gameId: string | null,
): string {
  if (gameId) {
    return prefixCandidatesFor(gameId, {
      customWinePrefix: profile?.customWinePrefix,
      defaultPrefix: settings.defaultPrefix,
      defaultPrefixBaseDir: settings.defaultPrefixBaseDir,
      defaultBase: defaultPrefixBase,
    })[0];
  }
  const custom = profileString(profile?.customWinePrefix);
  if (custom) return custom;
  const configured = profileString(settings.defaultPrefix);
  if (configured) return configured;
  const base = profileString(settings.defaultPrefixBaseDir) ?? defaultPrefixBase();
  return path.join(base, "default");
}

/**
 * Launch environment for the compile pass: the launcher's env matrix
 * (rebuilt from its exported helpers) with `DXVK_ASYNC=1` forced on, and
 * without display-oriented extras (HUD, overlays, wrappers).
 */
function buildPrecompileEnv(
  settings: CompatibilitySettings,
  profile: CompatProfile | null,
  prefix: string,
  isProton: boolean,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  stripAppImageEnv(env);
  env.WINEPREFIX = prefix;
  if (profile?.arch) env.WINEARCH = profile.arch;
  env.WINEESYNC = pick(profile?.enableEsync, settings.enableEsync) ? "1" : "0";
  env.WINEFSYNC = pick(profile?.enableFsync, settings.enableFsync) ? "1" : "0";
  if (pick(profile?.enableNtsync, settings.enableNtsync)) {
    env.WINESYNC = "1";
    env.WINENTSYNC = "1";
  }
  if (pick(profile?.enableDxvkNvapi, settings.enableDxvkNvapi)) env.DXVK_ENABLE_NVAPI = "1";
  // The point of the pass: compile asynchronously even when the user has
  // not enabled DXVK async for normal launches.
  env.DXVK_ASYNC = "1";
  if (pick(profile?.enableWayland, settings.enableWayland)) {
    env.WINE_ENABLE_WAYLAND = "1";
    if (isProton) env.PROTON_ENABLE_WAYLAND = "1";
  }
  if (pick(profile?.enableWow64, settings.enableWow64)) {
    env.WINE_NEW_WOW64 = "1";
    if (isProton) env.PROTON_USE_WOW64 = "1";
  }
  if (pick(profile?.enableLargeAddressAware, settings.enableLargeAddressAware)) {
    env.WINE_LARGE_ADDRESS_AWARE = "1";
  }
  if (pick(profile?.enableControllerSupport, settings.enableControllerSupport)) {
    env.PROTON_PREFER_SDL = "1";
  }
  if (pick(profile?.enableAnticheatSupport, settings.enableAnticheatSupport)) {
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

  const dllMap: Record<string, string> = {};
  const excludedDlls = new Set(profile?.excludedGlobalDlls ?? []);
  for (const [key, value] of Object.entries(settings.customDllOverrides ?? {})) {
    if (!excludedDlls.has(key)) dllMap[key] = value;
  }
  for (const [key, value] of Object.entries(profile?.dllOverrides ?? {})) {
    if (typeof value === "string") dllMap[key] = value;
  }
  if (pick(profile?.enableDxvk, settings.enableDxvk)) {
    for (const dll of ["d3d11", "dxgi", "d3d10core", "d3d9"]) {
      if (!(dll in dllMap)) dllMap[dll] = "n,b";
    }
  }
  if (pick(profile?.enableVkd3d, settings.enableVkd3d) && !("d3d12" in dllMap)) {
    dllMap.d3d12 = "n,b";
  }
  if (
    pick(profile?.enableVkd3d, settings.enableVkd3d) &&
    pick(profile?.enableVkd3dDescriptorHeap, settings.enableVkd3dDescriptorHeap)
  ) {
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
  const gpuSelection = specificGpuSelection(settings, profile, null);
  if (gpuSelection) {
    for (const [key, value] of specificGpuEnv(gpuSelection)) env[key] = value;
  }

  if (isProton) {
    env.STEAM_COMPAT_DATA_PATH = prefix;
    const steamRoot = steamRoots()[0];
    if (steamRoot) env.STEAM_COMPAT_CLIENT_INSTALL_PATH = steamRoot;
  }

  const excludedEnv = new Set(profile?.excludedGlobalEnv ?? []);
  for (const key of Object.keys(settings.customEnvironmentVariables ?? {}).sort()) {
    if (!excludedEnv.has(key)) env[key] = settings.customEnvironmentVariables[key];
  }
  for (const [key, value] of Object.entries(profile?.environmentVariables ?? {})) {
    if (typeof value === "string") env[key] = value;
  }
  // Forced last so a stray custom variable cannot undo the async compile.
  env.DXVK_ASYNC = "1";
  return env;
}

function clampTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return SHADER_PRECOMPILE_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(value)));
}

/** Running passes by key (gameId, else exe path); one per key at a time. */
const inFlight = new Map<string, AbortController>();

export function isShaderPrecompileRunning(key: string): boolean {
  return inFlight.has(key);
}

/** Cancel the running pass for `gameId` (or every pass when omitted). */
export function cancelShaderPrecompile(gameId?: string | null): boolean {
  if (gameId) {
    const controller = inFlight.get(gameId);
    if (!controller) return false;
    controller.abort();
    return true;
  }
  if (inFlight.size === 0) return false;
  for (const controller of inFlight.values()) controller.abort();
  return true;
}

function runCompilePass(
  child: ChildProcess,
  timeoutMs: number,
  signals: AbortSignal[],
  meta: { gameId: string | null; exePath: string },
): Promise<ShaderPrecompileResult> {
  const startedAt = Date.now();
  return new Promise<ShaderPrecompileResult>((resolve) => {
    let settled = false;
    let stopReason: "timed-out" | "cancelled" | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (status: ShaderPrecompileStatus, reason: string): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      for (const signal of signals) signal.removeEventListener("abort", onAbort);
      resolve({
        status,
        reason,
        durationMs: Date.now() - startedAt,
        gameId: meta.gameId,
        exePath: meta.exePath,
      });
    };

    const signalGroup = (signal: NodeJS.Signals): void => {
      // The child runs in its own process group (detached spawn) so the
      // kill reaches Wine/Proton helpers, not just the wrapper script.
      if (child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          /* group already gone - fall through to the child handle */
        }
      }
      try {
        child.kill(signal);
      } catch {
        /* already exited */
      }
    };

    const onAbort = (): void => {
      if (stopReason) return;
      stopReason = "cancelled";
      signalGroup("SIGTERM");
      killTimer = setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
      killTimer.unref?.();
    };

    timeoutTimer = setTimeout(() => {
      if (stopReason) return;
      stopReason = "timed-out";
      signalGroup("SIGTERM");
      killTimer = setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
      killTimer.unref?.();
    }, timeoutMs);
    timeoutTimer.unref?.();

    for (const signal of signals) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    child.once("error", (error) => {
      finish(stopReason ?? "failed", error.message);
    });
    child.once("close", (code, signal) => {
      if (stopReason === "cancelled") {
        finish("cancelled", "Shader pre-compile cancelled");
      } else if (stopReason === "timed-out") {
        finish(
          "timed-out",
          `Compile pass stopped after ${Math.round(timeoutMs / 1000)}s; shaders compiled so far are cached`,
        );
      } else if (code === 0) {
        finish("completed", "Game exited during the compile pass");
      } else {
        finish(
          "completed",
          `Game exited during the compile pass (code ${code ?? signal ?? "unknown"})`,
        );
      }
    });
  });
}

/**
 * Run one compile pass. Never throws: gates resolve `skipped`, spawn
 * failures `failed`, and a pass that reaches the timeout `timed-out`.
 */
export async function precompileShadersAfterInstall(
  request: ShaderPrecompileRequest,
): Promise<ShaderPrecompileResult> {
  const startedAt = Date.now();
  const gameId = request.gameId?.trim() ? request.gameId.trim() : null;
  const skipped = (reason: string, exePath: string | null = null): ShaderPrecompileResult => ({
    status: "skipped",
    reason,
    durationMs: Date.now() - startedAt,
    gameId,
    exePath,
  });

  try {
    if (!IS_LINUX) {
      return skipped("Wine/Proton shader compilation only applies on Linux");
    }
    const settings = getCompatibilitySettings();
    if (!request.force && !settings.precompileShadersAfterInstall) {
      return skipped("Pre-compile shaders after install is disabled");
    }
    if (request.signal?.aborted) {
      return { ...skipped("Cancelled before the compile pass started"), status: "cancelled" };
    }

    const profile = gameId ? gameCompatibilityProfile(gameId) : null;
    if (profile?.enabled === false) {
      return skipped("Compatibility is disabled for this game");
    }
    if (!pick(profile?.enableDxvk, settings.enableDxvk)) {
      return skipped("DXVK is disabled, so there are no DXVK shaders to pre-compile");
    }

    const exePath = resolveExePath(request, gameId);
    if (!exePath) return skipped("No game executable found to compile shaders with");
    if (!shouldUseCompatibility(exePath, profile)) {
      return skipped("Executable does not launch through Wine/Proton");
    }

    const key = gameId ?? exePath;
    if (inFlight.has(key)) return skipped("A shader compile pass is already running", exePath);
    const controller = new AbortController();
    inFlight.set(key, controller);

    try {
      const runnerPath = resolveRunnerToolPath(await resolveRunnerPath(settings, profile));
      if (runnerPath === "wine" && !commandAvailable("wine")) {
        return skipped("Wine is not installed or no runner is configured", exePath);
      }
      const isProton =
        Boolean(protonFolderForRunner(runnerPath)) ||
        (runnerPath.toLowerCase().includes("proton") &&
          !runnerPath.toLowerCase().endsWith("wine"));

      const prefix = resolvePrefixPath(settings, profile, gameId);
      try {
        fs.mkdirSync(prefix, { recursive: true });
      } catch (error) {
        return {
          status: "failed",
          reason: `Could not create the Wine prefix at ${prefix}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          durationMs: Date.now() - startedAt,
          gameId,
          exePath,
        };
      }

      const env = buildPrecompileEnv(settings, profile, prefix, isProton);
      const args = isProton ? ["run", exePath] : [exePath];
      const cwd = profileString(profile?.workingDir) ?? path.dirname(exePath);
      const child = spawn(runnerPath, args, {
        cwd,
        env,
        stdio: "ignore",
        windowsHide: true,
        detached: true,
      });
      return await runCompilePass(child, clampTimeoutMs(request.timeoutMs), [
        controller.signal,
        ...(request.signal ? [request.signal] : []),
      ], { gameId, exePath });
    } finally {
      if (inFlight.get(key) === controller) inFlight.delete(key);
    }
  } catch (error) {
    console.warn(
      `[compatibility] shader pre-compile failed (ignored) for ${gameId ?? exePathSafe(request)}:`,
      error,
    );
    return {
      status: "failed",
      reason: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
      gameId,
      exePath: exePathSafe(request),
    };
  }
}

function exePathSafe(request: ShaderPrecompileRequest): string | null {
  return request.exePath?.trim() ? path.resolve(request.exePath.trim()) : null;
}

/** Manual "compile now" trigger: same pass, settings toggle bypassed. */
export async function compileGameShadersNow(
  request: Omit<ShaderPrecompileRequest, "force">,
): Promise<ShaderPrecompileResult> {
  return precompileShadersAfterInstall({ ...request, force: true });
}
