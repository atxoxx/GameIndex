/**
 * DXVK / VKD3D-Proton shader-cache management (Linux).
 *
 * Two places hold state/pipeline caches GameIndex is responsible for:
 *
 *  1. Per-prefix caches — dedicated subdirectories inside each Wine prefix
 *     (`<prefix>/shadercache/{dxvk,vkd3d}`, the Proton layout, plus the
 *     legacy `<prefix>/dxvk-cache` / `<prefix>/vkd3d-cache` folders some
 *     launchers create). For Proton-layout prefixes (a `pfx/` folder) the
 *     same candidates are checked under `pfx/` as well.
 *  2. One optional shared cache directory (`sharedShaderCacheDir`, default
 *     `<userData>/shadercache`) with `dxvk/` and `vkd3d/` subdirectories.
 *     When `enableSharedShaderCache` is on, `launch.ts` points
 *     `DXVK_STATE_CACHE_PATH` / `VKD3D_SHADER_CACHE_PATH` at those
 *     subdirectories so every game reuses the same compiled pipelines.
 *
 * Safety contract:
 *  - Measurement and clearing only ever look inside those resolved cache
 *    directories. Renderer input is never accepted as a path here: every
 *    directory is re-resolved from settings + the known prefix list.
 *  - Clearing deletes the *contents* of a cache directory, never the
 *    directory itself and never anything outside it. `.dxvk-cache` /
 *    `.vkd3d-cache` files that DXVK/VKD3D drop next to a game executable
 *    (the default when the env vars are unset) live in game folders and
 *    are deliberately neither measured nor deleted.
 *  - Symlinks are unlinked, never followed, and a per-prefix cache dir
 *    whose real path escapes its prefix (e.g. `shadercache` replaced by a
 *    symlink to a game folder) is refused.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { userDataPath } from "../../lib/paths";
import { listGamesSummary } from "../../state/libraryStore";
import { dirStats } from "../mods/util";
import { defaultPrefixBase } from "./platform";
import { customPrefixes, getCompatibilitySettings } from "./settings";
import type { CompatibilitySettings } from "./types";

export type ShaderCacheKind = "dxvk" | "vkd3d" | "mixed";
export type ShaderCacheScope = "shared" | "prefix";

export interface ShaderCacheDirInfo {
  path: string;
  kind: ShaderCacheKind;
  scope: ShaderCacheScope;
  /** Owning prefix for `scope: "prefix"` entries, otherwise null. */
  prefixPath: string | null;
  exists: boolean;
  sizeBytes: number;
  fileCount: number;
}

export interface ShaderCacheUsage {
  totalBytes: number;
  totalFiles: number;
  /** Bytes inside the shared cache directory entries. */
  sharedBytes: number;
  /** Bytes inside per-prefix cache directories. */
  prefixBytes: number;
  /** Resolved shared cache root (configured dir or the default). */
  sharedDir: string;
  /** True when the user picked a directory instead of the default. */
  sharedDirConfigured: boolean;
  /** Existing prefix folders scanned for per-prefix caches. */
  prefixesScanned: number;
  cacheDirs: ShaderCacheDirInfo[];
}

export interface ClearedShaderCacheDir extends ShaderCacheDirInfo {
  bytesFreed: number;
  filesRemoved: number;
}

export interface ClearShaderCacheResult {
  clearedDirs: ClearedShaderCacheDir[];
  /** Existing cache dirs that were refused/failed, with the reason. */
  skippedDirs: Array<{ path: string; reason: string }>;
  totalBytesFreed: number;
  totalFilesRemoved: number;
}

interface CacheDirCandidate {
  path: string;
  kind: ShaderCacheKind;
  scope: ShaderCacheScope;
  prefixPath: string | null;
}

/** Expand a leading `~` / `~/` to the home directory. */
export function expandHome(candidate: string): string {
  const trimmed = candidate.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function isDir(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function pathKey(candidate: string): string {
  const resolved = path.resolve(candidate);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * The shared cache root: the configured `sharedShaderCacheDir`, or
 * `<userData>/shadercache` when unset. Pure path computation (no mkdir) —
 * DXVK/VKD3D create the directories themselves on first launch.
 */
export function resolveSharedShaderCacheDir(
  settings: Pick<CompatibilitySettings, "sharedShaderCacheDir">,
): string {
  const configured = settings.sharedShaderCacheDir?.trim();
  if (configured) return path.resolve(expandHome(configured));
  try {
    return path.resolve(userDataPath("shadercache"));
  } catch {
    /* app paths unavailable (unit context) — fall back to the XDG layout */
    return path.join(os.homedir(), ".local", "share", "GameIndex", "shadercache");
  }
}

/**
 * Launch environment for the shared-cache toggle.
 *
 * Returns `{}` when the toggle is off so a default install sees exactly the
 * env it saw before this feature existed. When on, both variables point at
 * dedicated subdirectories of the shared root so DXVK and VKD3D files never
 * mix. Applied in `launch.ts` *before* user custom env vars, so an explicit
 * `DXVK_STATE_CACHE_PATH` in Settings → Environment still wins.
 */
export function shaderCacheLaunchEnv(
  settings: Pick<CompatibilitySettings, "enableSharedShaderCache" | "sharedShaderCacheDir">,
): Record<string, string> {
  if (!settings.enableSharedShaderCache) return {};
  const root = resolveSharedShaderCacheDir(settings);
  return {
    DXVK_STATE_CACHE_PATH: path.join(root, "dxvk"),
    VKD3D_SHADER_CACHE_PATH: path.join(root, "vkd3d"),
  };
}

function listSubDirs(root: string): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, entry.name));
  } catch {
    return [];
  }
}

/**
 * Every existing prefix folder that may hold a per-prefix cache: children of
 * the configured/default prefix base, the shared default prefix, prefixes
 * registered as custom, and per-game `customWinePrefix` values. Mirrors the
 * candidate set `listPrefixes` uses, without measuring whole prefixes.
 */
export function shaderCachePrefixRoots(): string[] {
  const settings = getCompatibilitySettings();
  const candidates = new Set<string>();
  const add = (candidate: string | null | undefined): void => {
    const trimmed = candidate?.trim();
    if (trimmed) candidates.add(path.resolve(expandHome(trimmed)));
  };

  const base =
    expandHome(settings.defaultPrefixBaseDir ?? "") || defaultPrefixBase();
  for (const dir of listSubDirs(base)) candidates.add(path.resolve(dir));
  add(settings.defaultPrefix);
  for (const custom of customPrefixes()) add(custom);
  try {
    for (const game of listGamesSummary()) {
      add(game.compatibility?.customWinePrefix);
    }
  } catch {
    /* library unavailable — the folder-derived candidates above still apply */
  }

  return [...candidates].filter((candidate) => isDir(candidate));
}

/** Existing cache directories inside one prefix (both layouts). */
function prefixCacheCandidates(prefixPath: string): CacheDirCandidate[] {
  const out: CacheDirCandidate[] = [];
  // Plain Wine prefixes hold caches at their root; Proton-layout prefixes
  // (Steam compatdata) nest the Wine prefix under `pfx/`.
  for (const base of [prefixPath, path.join(prefixPath, "pfx")]) {
    const shadercache = path.join(base, "shadercache");
    const dxvk = path.join(shadercache, "dxvk");
    const vkd3d = path.join(shadercache, "vkd3d");
    const hasDxvk = isDir(dxvk);
    const hasVkd3d = isDir(vkd3d);
    if (hasDxvk) out.push({ path: dxvk, kind: "dxvk", scope: "prefix", prefixPath });
    if (hasVkd3d) out.push({ path: vkd3d, kind: "vkd3d", scope: "prefix", prefixPath });
    // Flat legacy layout: cache files directly inside `shadercache/`.
    if (!hasDxvk && !hasVkd3d && isDir(shadercache)) {
      out.push({ path: shadercache, kind: "mixed", scope: "prefix", prefixPath });
    }
    const legacyDxvk = path.join(base, "dxvk-cache");
    if (isDir(legacyDxvk)) {
      out.push({ path: legacyDxvk, kind: "dxvk", scope: "prefix", prefixPath });
    }
    const legacyVkd3d = path.join(base, "vkd3d-cache");
    if (isDir(legacyVkd3d)) {
      out.push({ path: legacyVkd3d, kind: "vkd3d", scope: "prefix", prefixPath });
    }
  }
  return out;
}

/**
 * Shared-cache entries. The dxvk/vkd3d subdirectories are always listed
 * (with `exists: false` when absent) so the UI can show where the toggle
 * will write; a flat root with files but no subdirectories is reported as
 * one `mixed` entry instead of double-counting it.
 */
function sharedCacheCandidates(
  settings: Pick<CompatibilitySettings, "sharedShaderCacheDir">,
): CacheDirCandidate[] {
  const root = resolveSharedShaderCacheDir(settings);
  const dxvk = path.join(root, "dxvk");
  const vkd3d = path.join(root, "vkd3d");
  if (!isDir(dxvk) && !isDir(vkd3d) && isDir(root)) {
    return [{ path: root, kind: "mixed", scope: "shared", prefixPath: null }];
  }
  return [
    { path: dxvk, kind: "dxvk", scope: "shared", prefixPath: null },
    { path: vkd3d, kind: "vkd3d", scope: "shared", prefixPath: null },
  ];
}

/** All resolved cache directories, shared first, de-duplicated by path. */
function resolveCacheDirs(prefixRoots: string[]): CacheDirCandidate[] {
  const settings = getCompatibilitySettings();
  const seen = new Set<string>();
  const out: CacheDirCandidate[] = [];
  const push = (candidate: CacheDirCandidate): void => {
    const key = pathKey(candidate.path);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(candidate);
  };
  for (const candidate of sharedCacheCandidates(settings)) push(candidate);
  for (const prefixPath of prefixRoots) {
    for (const candidate of prefixCacheCandidates(prefixPath)) push(candidate);
  }
  return out;
}

async function measureCandidate(candidate: CacheDirCandidate): Promise<ShaderCacheDirInfo> {
  const exists = isDir(candidate.path);
  let sizeBytes = 0;
  let fileCount = 0;
  if (exists) {
    try {
      const stats = await dirStats(candidate.path, 100_000);
      sizeBytes = stats.bytes;
      fileCount = stats.files;
    } catch {
      /* unreadable cache dir — reported as empty rather than failing the scan */
    }
  }
  return {
    path: candidate.path,
    kind: candidate.kind,
    scope: candidate.scope,
    prefixPath: candidate.prefixPath,
    exists,
    sizeBytes,
    fileCount,
  };
}

/** Total DXVK/VKD3D cache size: shared directory + per-prefix caches. */
export async function getShaderCacheUsage(): Promise<ShaderCacheUsage> {
  const settings = getCompatibilitySettings();
  const prefixRoots = shaderCachePrefixRoots();
  const candidates = resolveCacheDirs(prefixRoots);
  const cacheDirs = await Promise.all(candidates.map(measureCandidate));

  let sharedBytes = 0;
  let prefixBytes = 0;
  let totalBytes = 0;
  let totalFiles = 0;
  for (const dir of cacheDirs) {
    if (!dir.exists) continue;
    totalBytes += dir.sizeBytes;
    totalFiles += dir.fileCount;
    if (dir.scope === "shared") sharedBytes += dir.sizeBytes;
    else prefixBytes += dir.sizeBytes;
  }

  return {
    totalBytes,
    totalFiles,
    sharedBytes,
    prefixBytes,
    sharedDir: resolveSharedShaderCacheDir(settings),
    sharedDirConfigured: Boolean(settings.sharedShaderCacheDir?.trim()),
    prefixesScanned: prefixRoots.length,
    // Non-existent shared subdirs stay in the list (they show the target
    // paths); prefix entries only exist when measured above.
    cacheDirs,
  };
}

function realpathOrResolved(candidate: string): string {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return path.resolve(candidate);
  }
}

/**
 * Refusal reason for a cache dir that must not be emptied, or null when it
 * is safe. Guards against a misconfigured shared dir (filesystem root, the
 * home folder, a prefix folder itself) and against a per-prefix
 * `shadercache` symlink that escapes its prefix.
 */
function unsafeCacheDirReason(
  candidate: CacheDirCandidate,
  prefixRoots: string[],
): string | null {
  const resolved = path.resolve(candidate.path);
  const real = realpathOrResolved(resolved);
  const realKey = pathKey(real);

  if (real === path.parse(real).root) return "refusing to clear a filesystem root";
  if (realKey === pathKey(os.homedir())) return "refusing to clear the home folder";

  for (const prefix of prefixRoots) {
    const prefixReal = realpathOrResolved(prefix);
    if (realKey === pathKey(prefixReal)) {
      return "refusing to clear a Wine prefix folder itself";
    }
    if (candidate.scope === "prefix" && candidate.prefixPath === prefix) {
      const prefixKey = pathKey(prefixReal);
      if (realKey !== prefixKey && !realKey.startsWith(`${prefixKey}${path.sep}`)) {
        return "cache folder points outside its prefix";
      }
    }
  }
  return null;
}

/** Delete the contents of one cache directory (symlinks unlinked, not followed). */
async function clearCacheDirContents(dir: string): Promise<void> {
  const entries = await fsp.readdir(dir);
  for (const name of entries) {
    const target = path.join(dir, name);
    const stat = await fsp.lstat(target).catch(() => null);
    if (!stat) continue;
    // Unlink symlinks outright; `rm` on a real directory never follows
    // symlinked children either (it removes the links themselves).
    if (stat.isSymbolicLink()) {
      await fsp.unlink(target).catch(() => {});
    } else {
      await fsp.rm(target, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Clear every resolved shader-cache directory (shared + per-prefix).
 * Only contents inside those directories are deleted — game folders and
 * prefix files are never touched. Directories that fail a safety guard are
 * reported in `skippedDirs` instead of aborting the whole clear.
 */
export async function clearShaderCache(): Promise<ClearShaderCacheResult> {
  const prefixRoots = shaderCachePrefixRoots();
  const candidates = resolveCacheDirs(prefixRoots).filter((candidate) =>
    isDir(candidate.path),
  );

  const clearedDirs: ClearedShaderCacheDir[] = [];
  const skippedDirs: ClearShaderCacheResult["skippedDirs"] = [];

  for (const candidate of candidates) {
    const reason = unsafeCacheDirReason(candidate, prefixRoots);
    if (reason) {
      skippedDirs.push({ path: candidate.path, reason });
      continue;
    }
    const before = await measureCandidate(candidate);
    try {
      await clearCacheDirContents(candidate.path);
    } catch (error) {
      skippedDirs.push({
        path: candidate.path,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    const after = await measureCandidate(candidate);
    clearedDirs.push({
      ...before,
      bytesFreed: Math.max(0, before.sizeBytes - after.sizeBytes),
      filesRemoved: Math.max(0, before.fileCount - after.fileCount),
    });
  }

  return {
    clearedDirs,
    skippedDirs,
    totalBytesFreed: clearedDirs.reduce((sum, dir) => sum + dir.bytesFreed, 0),
    totalFilesRemoved: clearedDirs.reduce((sum, dir) => sum + dir.filesRemoved, 0),
  };
}
