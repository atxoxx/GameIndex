/**
 * Compatibility layer commands (Proton/Wine runners, prefixes, logs).
 *
 * Workstream: `compat`. Windows-first rule: on Windows these return honest
 * "not supported here" states instead of rejecting; on Linux they read real
 * runner/prefix data. Runner installation is still a gap in this build on both
 * platforms and says so.
 *
 * Reference: `git show HEAD:src-tauri/src/compatibility/`.
 */
import { shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerCommands, type CommandArgs, type CommandHandler } from "../ipc";
import { requireBool } from "../lib/args";
import {
  IS_LINUX,
  clearPrefix,
  commandAvailable,
  clonePrefix,
  createPrefix,
  defaultPrefixBase,
  deleteOrphanPrefix,
  deletePrefix,
  duplicatePrefix,
  linuxOnlyError,
  listOrphanPrefixes,
  listPrefixes,
  listRunners,
  runWineTool,
  systemReadyCheck,
  systemStatus,
} from "../features/compatibility/platform";
import {
  clearGameWineLogs,
  getGameWineLogs,
  listAllWineLogs,
  readWineLog,
} from "../features/compatibility/logs";
import { detectOnlineFix, readOnlineFixAppId } from "../features/compatibility/onlineFix";
import {
  gameCompatibilityProfile,
  previewCompatibilityLaunch,
  shouldUseCompatibility,
} from "../features/compatibility/launch";
import { deriveSteamAppId } from "../features/compatibility/steamConfig";
import {
  backupPrefix,
  inspectPrefixBackup,
  restorePrefix,
} from "../features/compatibility/prefixBackup";
import { detectAnticheatProblem } from "../features/compatibility/anticheat";
import { getGame } from "../state/libraryStore";
import {
  checkPrefixHealth,
  repairPrefix,
} from "../features/compatibility/prefixHealth";
import {
  cancelRunnerInstall,
  checkAndUpdateProtonRunners,
  deleteRunner,
  fetchAvailableRunners,
  installCompatibilityRunner,
  installRunnerFromArchive,
  scanInstalledRunners,
  scheduleProtonRunnerAutoUpdate,
  testRunner,
} from "../features/compatibility/runners";
import {
  recommendRunner,
  type RecommendedRunnerGameTraits,
} from "../features/compatibility/recommend";
import {
  exportCompatibilityProfile,
  getCompatibilitySettings,
  importCompatibilityProfile,
  normalizeCompatibilitySettings,
  registerCustomPrefix,
  setCompatibilitySettings,
  unregisterCustomPrefix,
  type CompatibilityProfileImportMode,
} from "../features/compatibility/settings";
import {
  clearShaderCache,
  getShaderCacheUsage,
} from "../features/compatibility/shaderCache";
import { checkSteamLaunchOptionsMismatch } from "../features/compatibility/steamLaunchOptions";
import {
  cancelShaderPrecompile,
  compileGameShadersNow,
} from "../features/compatibility/shaderPrecompile";
import {
  cancelWinetricksRun,
  getWinetricksStatus,
  startWinetricksRun,
} from "../features/compatibility/winetricks";
import type { CompatibilityRunner } from "../features/compatibility/types";

function text(args: CommandArgs, key: string, fallback = ""): string {
  const value = args[key];
  return typeof value === "string" ? value : fallback;
}

function optionalText(args: CommandArgs, key: string): string | null {
  const value = args[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function textList(args: CommandArgs, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function requireLinux(action: string): void {
  if (!IS_LINUX) throw linuxOnlyError(action);
}

/** Prefixes this build refuses to delete wholesale (too destructive). */
function isSafePrefixTarget(prefixPath: string): boolean {
  const target = path.resolve(prefixPath).toLowerCase();
  const forbidden = new Set([
    path.resolve("/").toLowerCase(),
    path.resolve(os.homedir()).toLowerCase(),
    path.resolve(defaultPrefixBase()).toLowerCase(),
    ...(IS_LINUX ? [] : [path.resolve(process.env.USERPROFILE ?? os.homedir()).toLowerCase()]),
  ]);
  const settings = getCompatibilitySettings();
  if (settings.defaultPrefixBaseDir) {
    forbidden.add(path.resolve(settings.defaultPrefixBaseDir).toLowerCase());
  }
  return !forbidden.has(target);
}

function prefixSubdir(prefixPath: string, subdir: string): string {
  const normalized = subdir.trim().toLowerCase();
  if (!normalized || normalized === "root") return prefixPath;
  if (normalized === "drive_c" || normalized === "c") {
    const proton = path.join(prefixPath, "pfx", "drive_c");
    return fs.existsSync(proton) ? proton : path.join(prefixPath, "drive_c");
  }
  const protonChild = path.join(prefixPath, "pfx", subdir);
  if (fs.existsSync(protonChild)) return protonChild;
  return path.join(prefixPath, subdir);
}

/**
 * Anti-cheat filename hints next to a game executable (its folder and one
 * parent, mirroring `onlineFix`'s candidate dirs). Exact names only — a hit
 * asserts anti-cheat, a miss asserts nothing.
 */
const ANTI_CHEAT_MARKER_FILES = new Set([
  "easyanticheat",
  "battleye",
  "beservice.exe",
  "beservice_x64.exe",
  "easyanticheat_eos_setup.exe",
  "start_be_eos.exe",
]);

function detectAntiCheatMarkers(exePath: string): string[] {
  const trimmed = exePath.trim();
  if (!trimmed) return [];
  const markers: string[] = [];
  const dirs = [path.dirname(trimmed)];
  const parent = path.dirname(dirs[0]);
  if (parent !== dirs[0]) dirs.push(parent);
  for (const dir of dirs) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (ANTI_CHEAT_MARKER_FILES.has(entry.name.toLowerCase())) {
        markers.push(entry.name);
      }
    }
    if (markers.length > 0) break;
  }
  return markers;
}

function boolArg(args: CommandArgs, key: string): boolean | null {
  return typeof args[key] === "boolean" ? (args[key] as boolean) : null;
}

/** Sanitize a caller-supplied runner list (the UI already scanned them, so
 *  re-scanning on disk — which measures every folder — is avoided). */
function runnerListArg(args: CommandArgs): CompatibilityRunner[] | null {
  if (!Array.isArray(args.runners)) return null;
  const runners: CompatibilityRunner[] = [];
  for (const entry of args.runners) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const runnerPath = typeof row.path === "string" ? row.path.trim() : "";
    if (!runnerPath) continue;
    const name = typeof row.name === "string" && row.name.trim() ? row.name : path.basename(runnerPath);
    const kind = typeof row.kind === "string" ? row.kind : "";
    runners.push({
      id: typeof row.id === "string" && row.id ? row.id : runnerPath,
      name,
      path: runnerPath,
      kind,
      version: typeof row.version === "string" ? row.version : null,
      isProton:
        row.isProton === true ||
        kind.toLowerCase().includes("proton") ||
        /proton/i.test(name),
      sizeBytes: typeof row.sizeBytes === "number" ? row.sizeBytes : null,
      isDeletable: typeof row.isDeletable === "boolean" ? row.isDeletable : undefined,
      installDir: typeof row.installDir === "string" ? row.installDir : null,
    });
  }
  return runners;
}

export const compatibilityCommands: Record<string, CommandHandler> = {
  get_compatibility_settings: () => getCompatibilitySettings(),

  set_compatibility_settings: (args) => {
    const raw = args.settings;
    if (!raw || typeof raw !== "object") {
      throw new Error("set_compatibility_settings needs a settings object");
    }
    setCompatibilitySettings(
      normalizeCompatibilitySettings(raw as Record<string, unknown>),
    );
    return null;
  },

  // ── Profile transfer ──────────────────────────────────────────────
  // The renderer picks the file (save/open dialogs) and moves the bytes with
  // `save_text_file` / `read_text_file`, like the emulator-config transfer;
  // these commands only serialize/deserialize. Import validates the whole
  // document before writing anything, and defaults to merge.
  export_compatibility_profile: () => exportCompatibilityProfile(),

  import_compatibility_profile: (args) => {
    const modeRaw = text(args, "mode") || "merge";
    if (modeRaw !== "merge" && modeRaw !== "replace") {
      throw new Error('import_compatibility_profile mode must be "merge" or "replace"');
    }
    const json = text(args, "json");
    if (!json) throw new Error("import_compatibility_profile needs the profile JSON");
    return importCompatibilityProfile(json, modeRaw as CompatibilityProfileImportMode);
  },

  get_compatibility_system_status: () => systemStatus(),

  // Read-only: compares Steam's stored launch options / forced compat tool
  // for one Steam game against GameIndex's effective compat settings.
  // Never writes to Steam's config; empty warnings = no conflict.
  check_steam_launch_options_mismatch: (args) => {
    const gameId = text(args, "gameId");
    if (!gameId) throw new Error("A game id is required to check its Steam launch options");
    const rawAppId = args.steamAppId;
    const steamAppId =
      typeof rawAppId === "number" && Number.isFinite(rawAppId) && rawAppId > 0
        ? Math.trunc(rawAppId)
        : null;
    return checkSteamLaunchOptionsMismatch(gameId, steamAppId);
  },

  get_compatibility_system_check: () => systemReadyCheck(),

  list_compatibility_runners: () => listRunners(),

  // Additive deep scan: listRunners() first (unchanged), then every other
  // well-known Proton/Wine install root, deduped by path. Returns [] on
  // non-Linux hosts via listRunners(), same as the command above.
  scan_installed_runners: () => scanInstalledRunners(),

  /**
   * Pure suggestion only: never writes any game/profile setting. Applying a
   * suggestion reuses the existing per-game mechanism — the renderer sets
   * the draft runner to `custom` + the suggested path and saves as usual
   * (`patch_game` deliberately ignores `compatibility`, so there is no
   * direct backend write path for it, by design).
   *
   * Args: `gameId` (traits read from the stored row), or explicit traits
   * (`exePath`, `isWindowsBinary`, `hasAntiCheat`, `antiCheatMarkers`,
   * `enableAnticheatSupport`, `currentRunnerPath`), plus optional `runners`
   * (already scanned by the caller; otherwise `listRunners()` is used).
   * Explicit args win over traits derived from `gameId`.
   */
  get_recommended_runner: async (args) => {
    const gameId = text(args, "gameId");
    const stored = gameId ? getGame(gameId) : null;
    const profile = (stored?.compatibility ?? null) as
      | (RecommendedRunnerGameTraits & { customRunnerPath?: string | null })
      | null;
    const exePath =
      text(args, "exePath") || (typeof stored?.path === "string" ? stored.path : "");
    const markers =
      textList(args, "antiCheatMarkers").length > 0
        ? textList(args, "antiCheatMarkers")
        : boolArg(args, "hasAntiCheat") === null && exePath
          ? detectAntiCheatMarkers(exePath)
          : [];
    const traits: RecommendedRunnerGameTraits = {
      exePath: exePath || null,
      isWindowsBinary: boolArg(args, "isWindowsBinary"),
      hasAntiCheat: boolArg(args, "hasAntiCheat"),
      antiCheatMarkers: markers.length > 0 ? markers : null,
      enableAnticheatSupport:
        boolArg(args, "enableAnticheatSupport") ??
        (typeof profile?.enableAnticheatSupport === "boolean"
          ? profile.enableAnticheatSupport
          : null),
      currentRunnerPath:
        optionalText(args, "currentRunnerPath") ??
        (typeof profile?.customRunnerPath === "string" ? profile.customRunnerPath : null),
    };
    const runners = runnerListArg(args) ?? (await listRunners());
    return recommendRunner(runners, traits);
  },

  detect_online_fix: (args) => {
    const exePath = text(args, "exePath");
    if (!exePath) throw new Error("A game executable path is required");
    return detectOnlineFix(exePath);
  },

  // Advisory only: flags a likely-silent Linux anti-cheat failure so the UI
  // can warn. Never throws for missing input and never gates a launch.
  detect_anticheat_problem: (args) => {
    const settings = getCompatibilitySettings();
    const gameId = optionalText(args, "gameId");
    const game = gameId ? getGame(gameId) : null;

    const exePath = text(args, "exePath") || game?.path || "";
    const title = text(args, "title") || game?.name || "";
    const appIdArg = args.steamAppId;
    const steamAppId =
      typeof appIdArg === "number" && Number.isFinite(appIdArg)
        ? Math.trunc(appIdArg)
        : typeof appIdArg === "string" && /^\d+$/.test(appIdArg.trim())
          ? Number.parseInt(appIdArg.trim(), 10)
          : (game?.steamAppId ?? null);

    const runnerType =
      text(args, "runnerType") ||
      game?.compatibility?.runnerType ||
      "default";
    const customRunnerPath =
      optionalText(args, "customRunnerPath") ||
      game?.compatibility?.customRunnerPath ||
      null;
    const defaultRunnerPath =
      optionalText(args, "defaultRunnerPath") ?? settings.defaultRunnerPath ?? null;

    const supportArg = args.enableAnticheatSupport;
    const gameSupport = game?.compatibility?.enableAnticheatSupport;
    const enableAnticheatSupport =
      typeof supportArg === "boolean"
        ? supportArg
        : typeof gameSupport === "boolean"
          ? gameSupport
          : settings.enableAnticheatSupport;

    return detectAnticheatProblem({
      exePath: exePath || null,
      title: title || null,
      steamAppId,
      runnerType,
      customRunnerPath,
      defaultRunnerPath,
      enableAnticheatSupport,
    });
  },

  list_wine_prefixes: () => listPrefixes(),

  // ── DXVK/VKD3D shader cache ───────────────────────────────────────
  // No path args: the backend re-resolves the shared dir + per-prefix
  // cache dirs from settings, so the renderer can never point these at
  // arbitrary folders.
  get_shader_cache_usage: () => getShaderCacheUsage(),

  clear_shader_cache: () => {
    requireLinux("Clearing the shader cache");
    return clearShaderCache();
  },

  list_orphan_wine_prefixes: () => listOrphanPrefixes(),

  get_game_wine_logs: (args) => {
    const gameId = text(args, "gameId");
    if (!gameId) throw new Error("A game id is required to read its Wine log");
    return getGameWineLogs(gameId);
  },

  clear_game_wine_logs: (args) => {
    const gameId = text(args, "gameId");
    if (!gameId) throw new Error("A game id is required to clear its Wine log");
    clearGameWineLogs(gameId);
    return null;
  },

  // "What will actually launch" preview: the exact plan the compatibility
  // launcher builds for this game (runner + prefix + wrappers + env), from
  // the same backend builder a real launch uses. The stored game row supplies
  // the executable, launch arguments and per-game profile — the same inputs
  // `launch_game` derives for the direct compatibility path.
  preview_compatibility_launch: async (args) => {
    const gameId = text(args, "gameId");
    if (!gameId) throw new Error("A game id is required to preview its launch command");
    const game = getGame(gameId);
    if (!game) throw new Error(`Game not found: ${gameId}`);
    const exePath = (game.path ?? "").trim();
    if (!exePath) throw new Error("This game has no executable path to preview");
    const profile = gameCompatibilityProfile(gameId);
    let steamAppId =
      typeof game.steamAppId === "number" && game.steamAppId > 0
        ? game.steamAppId
        : deriveSteamAppId(gameId, exePath);
    const onlineFix = profile?.onlineFix === true;
    if (onlineFix && !steamAppId) steamAppId = readOnlineFixAppId(exePath);
    const preview = await previewCompatibilityLaunch({
      gameId,
      gameName: game.name,
      exePath,
      workingDir: path.dirname(exePath),
      launchArguments: game.launchArguments?.trim() ? game.launchArguments : null,
      profile,
      steamAppId,
      onlineFix,
    });
    return {
      ...preview,
      gameId,
      gameName: game.name,
      platform: game.platform ?? "",
      usesCompatibility: shouldUseCompatibility(exePath, profile),
    };
  },

  // Cross-game launch-log browser (Settings → Compatibility). Read-only and
  // capped server-side: list is newest-first/metadata-only, preview reads are
  // size-capped and confined to the Wine logs folder.
  list_wine_logs: (args) => {
    const limit =
      typeof args.limit === "number" && Number.isFinite(args.limit) ? args.limit : undefined;
    return listAllWineLogs(limit);
  },

  read_wine_log: (args) => {
    const logPath = text(args, "logPath");
    if (!logPath) throw new Error("A log path is required to read a Wine log");
    return readWineLog(logPath);
  },

  // ── Runner installation ───────────────────────────────────────────
  fetch_available_runners: (args) => {
    const source = text(args, "source");
    const refreshArg = args.forceRefresh ?? args.force_refresh;
    const forceRefresh = refreshArg === undefined ? false : requireBool(refreshArg, "forceRefresh");
    if (!source) throw new Error("A runner source is required");
    return fetchAvailableRunners(source, forceRefresh);
  },

  install_compatibility_runner: (args) => {
    requireLinux("Installing a compatibility runner");
    return installCompatibilityRunner({
      downloadUrl: text(args, "downloadUrl"),
      filename: text(args, "filename"),
      runnerName: text(args, "runnerName"),
      targetType: text(args, "targetType") || "proton",
    });
  },

  // Opt-in Proton auto-update: installs nothing while the
  // `autoUpdateProtonRunners` setting is off (see runners.ts).
  check_proton_runner_updates: (args) => {
    requireLinux("Checking Proton runner updates");
    const refreshArg = args.forceRefresh ?? args.force_refresh;
    const forceRefresh = refreshArg === undefined ? false : requireBool(refreshArg, "forceRefresh");
    return checkAndUpdateProtonRunners(forceRefresh);
  },

  cancel_runner_install: (args) => {
    requireLinux("Cancelling a runner install");
    return cancelRunnerInstall(text(args, "runnerName"));
  },

  install_runner_from_archive: (args) => {
    requireLinux("Installing a runner from an archive");
    return installRunnerFromArchive(
      text(args, "archivePath"),
      text(args, "targetType") || "proton",
    );
  },

  test_compatibility_runner: (args) => {
    requireLinux("Testing a compatibility runner");
    const runnerPath = text(args, "runnerPath") || text(args, "path");
    if (!runnerPath.trim()) throw new Error("A runner path is required to test it");
    return testRunner(runnerPath, {
      isProton: typeof args.isProton === "boolean" ? args.isProton : undefined,
      kind: optionalText(args, "kind") ?? undefined,
    });
  },

  // Guards (system/default/in-use/outside-root) live in `deleteRunner`;
  // it refuses rather than deleting, and never clears the default runner.
  delete_compatibility_runner: (args) => {
    requireLinux("Deleting a compatibility runner");
    return deleteRunner({
      runnerId: text(args, "runnerId") || undefined,
      path: optionalText(args, "path") ?? undefined,
    });
  },

  // ── Prefixes ──────────────────────────────────────────────────────
  create_wine_prefix: (args) => {
    requireLinux("Creating a Wine prefix");
    return createPrefix(
      text(args, "name"),
      optionalText(args, "customPath"),
      optionalText(args, "arch") ?? "win64",
    );
  },

  delete_wine_prefix: async (args) => {
    requireLinux("Deleting a Wine prefix");
    const target = text(args, "path");
    if (!isSafePrefixTarget(target)) {
      throw new Error(`Refusing to delete "${target}" — that is a shared system folder`);
    }
    await deletePrefix(target);
    unregisterCustomPrefix(target);
    return null;
  },

  // Re-verifies zero game associations (and default-base/default-prefix
  // exclusions) in the backend immediately before removal.
  delete_orphan_wine_prefix: async (args) => {
    requireLinux("Deleting an orphan Wine prefix");
    const target = text(args, "path");
    if (!isSafePrefixTarget(target)) {
      throw new Error(`Refusing to delete "${target}" — that is a shared system folder`);
    }
    await deleteOrphanPrefix(target);
    unregisterCustomPrefix(target);
    return null;
  },

  clear_wine_prefix: async (args) => {
    requireLinux("Clearing a Wine prefix");
    await clearPrefix(text(args, "path"));
    return null;
  },

  duplicate_wine_prefix: async (args) => {
    requireLinux("Duplicating a Wine prefix");
    return duplicatePrefix(
      text(args, "sourcePath"),
      text(args, "newName"),
      optionalText(args, "targetPath"),
    );
  },

  // Clone spelling of the duplicate handler above (same arguments/result):
  // an independent copy of the source prefix, registered like any prefix.
  clone_wine_prefix: async (args) => {
    requireLinux("Cloning a Wine prefix");
    return clonePrefix(
      text(args, "sourcePath"),
      text(args, "newName"),
      optionalText(args, "targetPath"),
    );
  },

  register_custom_prefix: (args) => {
    const prefixPath = text(args, "path").trim();
    if (!prefixPath) throw new Error("A prefix path is required");
    if (!fs.existsSync(prefixPath) || !fs.statSync(prefixPath).isDirectory()) {
      throw new Error(`"${prefixPath}" is not a folder`);
    }
    registerCustomPrefix(prefixPath);
    return null;
  },

  unregister_custom_prefix: (args) => {
    unregisterCustomPrefix(text(args, "path"));
    return null;
  },

  // ── Prefix backup / restore ───────────────────────────────────────
  backup_wine_prefix: (args) => {
    requireLinux("Backing up a Wine prefix");
    return backupPrefix({
      prefixPath: text(args, "prefixPath"),
      targetPath: optionalText(args, "targetPath"),
      // The native save dialog is the overwrite confirmation.
      overwrite: args.overwrite === true,
    });
  },

  inspect_prefix_backup: (args) => {
    requireLinux("Inspecting a prefix backup");
    return inspectPrefixBackup({
      archivePath: text(args, "archivePath"),
      targetPath: optionalText(args, "targetPath"),
    });
  },

  restore_wine_prefix: (args) => {
    requireLinux("Restoring a Wine prefix");
    const targetPath = text(args, "targetPath");
    if (targetPath && !isSafePrefixTarget(targetPath)) {
      throw new Error(`Refusing to restore a prefix over "${targetPath}" — that is a shared system folder`);
    }
    return restorePrefix({
      archivePath: text(args, "archivePath"),
      targetPath,
      // Only the UI's explicit confirm dialog may set this.
      confirmOverwrite: args.confirmOverwrite === true,
    });
  },

  // Read-only health check: registry presence, drive_c layout and
  // architecture-vs-runner. Safe on any platform (filesystem reads only);
  // the Windows prefix list is simply empty.
  check_wine_prefix_health: (args) => {
    const prefixPath = text(args, "path") || text(args, "prefixPath");
    if (!prefixPath.trim()) throw new Error("A prefix path is required");
    return checkPrefixHealth(prefixPath, optionalText(args, "runnerPath"));
  },

  // Repair re-runs the runner's `wineboot --update` headless with captured
  // output and a timeout. It only ever runs from an explicit UI confirm and
  // never deletes prefix contents (wineboot --update is non-destructive).
  repair_wine_prefix: (args) => {
    requireLinux("Repairing a Wine prefix");
    const prefixPath = text(args, "path") || text(args, "prefixPath");
    if (!prefixPath.trim()) throw new Error("A prefix path is required");
    const timeoutRaw = args.timeoutMs;
    const timeoutMs =
      typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) ? timeoutRaw : undefined;
    return repairPrefix(prefixPath, optionalText(args, "runnerPath"), timeoutMs);
  },

  open_prefix_directory: async (args) => {
    const prefixPath = text(args, "prefixPath");
    const subdir = optionalText(args, "targetSubdir") ?? "";
    const target = prefixSubdir(prefixPath, subdir);
    if (!fs.existsSync(target)) {
      throw new Error(`Folder not found: ${target}`);
    }
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
    return null;
  },

  // ── Tools ─────────────────────────────────────────────────────────
  run_wine_tool: (args) => {
    requireLinux("Running a Wine tool");
    runWineTool(
      optionalText(args, "prefixPath"),
      optionalText(args, "runnerPath"),
      text(args, "tool"),
      Array.isArray(args.args) ? textList(args, "args") : null,
      optionalText(args, "gameId"),
    );
    return null;
  },

  install_winetricks_verb: (args) => {
    requireLinux("Installing a winetricks verb");
    if (!commandAvailable("winetricks")) {
      throw new Error(
        "winetricks was not found on PATH — install winetricks or set its path in Settings → Compatibility.",
      );
    }
    const prefixPath = text(args, "prefixPath").trim();
    const verb = text(args, "verb").trim();
    if (!verb) throw new Error("A winetricks verb is required");
    const settings = getCompatibilitySettings();
    const winetricks = settings.winetricksPath?.trim() || "winetricks";
    const child = spawn(winetricks, ["-q", verb], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, WINEPREFIX: prefixPath },
    });
    child.unref();
    return null;
  },

  // ── Winetricks checklist (Tools tab) ──────────────────────────────
  // Starts in the background and streams `winetricks-progress` snapshots;
  // the invoke itself returns the initial snapshot right away.
  run_winetricks_verbs: (args) => {
    requireLinux("Running winetricks");
    return startWinetricksRun({
      prefixPath: text(args, "prefixPath"),
      verbs: textList(args, "verbs"),
    });
  },

  cancel_winetricks_verbs: (args) => {
    requireLinux("Cancelling a winetricks run");
    return { cancelled: cancelWinetricksRun(optionalText(args, "runId")) };
  },

  get_winetricks_status: (args) => getWinetricksStatus(optionalText(args, "runId")),

  // ── Shader pre-compilation ──────────────────────────────────────
  // Manual "compile now" for one game (bypasses the post-install toggle;
  // the pass itself is still bounded and failure-silent) and its cancel.
  // The post-install automatic pass needs no command: the downloads
  // manager calls the same helpers directly.
  precompile_game_shaders: async (args) => {
    requireLinux("Pre-compiling shaders");
    const gameId = text(args, "gameId");
    if (!gameId) throw new Error("A game id is required to pre-compile its shaders");
    return compileGameShadersNow({
      gameId,
      exePath: optionalText(args, "exePath") ?? undefined,
      timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
    });
  },

  cancel_shader_precompile: (args) => {
    return { cancelled: cancelShaderPrecompile(optionalText(args, "gameId")) };
  },

  install_anticheat_runtimes: () => {
    requireLinux("Installing anti-cheat runtimes");
    throw new Error(
      "Anti-cheat runtime installation is not available in the Electron build yet — Steam installs the EAC/BattlEye runtimes on demand.",
    );
  },
};

export function registerCompatibilityCommands(): void {
  registerCommands(compatibilityCommands, { override: true });
  // Opt-in startup check for newer Proton runners (15s after boot,
  // fire-and-forget; a no-op while the setting is off).
  scheduleProtonRunnerAutoUpdate();
}
