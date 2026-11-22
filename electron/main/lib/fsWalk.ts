/**
 * One configurable directory walker for the Electron main process.
 *
 * The codebase used to carry ~10 hand-rolled `readdir` recursions with
 * divergent depth caps, symlink handling and sort order. This module owns that
 * policy once. `walk` is the async form (yields to the event loop between
 * directories and after an 8 ms budget inside a large listing); `walkSync` has
 * identical traversal semantics for the small synchronous call sites that
 * cannot become async without rippling through a command handler.
 *
 * Semantics (shared by both forms):
 *  - `maxDepth` counts directory levels below `root`; the root's direct
 *    children are at depth 1. A directory is only descended into while its
 *    own depth is strictly less than `maxDepth`.
 *  - Symbolic links are skipped unless `followSymlinks` is set; when following,
 *    real paths are de-duplicated so a junction cannot make the walk loop.
 *  - Unreadable directories are skipped: one bad folder must not abort a scan.
 *  - `filter` removes an entry (and prunes a directory) before `onEntry`.
 *  - `onEntry` may return `"skip"` to prune a directory or `"stop"` to end the
 *    whole walk (the early-exit used by "find the first match" callers).
 *  - `sort` sorts each directory by name for deterministic traversals.
 *  - `signal` is polled between entries and directories.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export interface WalkEntry {
  /** Absolute-ish path built from `root` and the entry name. */
  path: string;
  name: string;
  /** Directory levels below the walk root; the root's children are 1. */
  depth: number;
  isDirectory: boolean;
  isFile: boolean;
  isSymbolicLink: boolean;
}

/** Control value returned from `onEntry`. */
export type WalkDecision = "continue" | "skip" | "stop";

export type WalkCallback = (
  entry: WalkEntry,
) => WalkDecision | void | Promise<WalkDecision | void>;

export interface WalkOptions {
  /** Maximum visited depth below `root` (root's children are 1). */
  maxDepth?: number;
  /** Follow symlinks/junctions, de-duplicating by real path. Default false. */
  followSymlinks?: boolean;
  /** Sort each directory by name. Default false. */
  sort?: boolean;
  /** Return false to skip an entry entirely (pruning directories). */
  filter?: (entry: WalkEntry) => boolean;
  /** Called for every entry that passed `filter`. */
  onEntry?: WalkCallback;
  /** Polled between entries; aborting stops the walk. */
  signal?: AbortSignal;
}

interface ResolvedOptions {
  maxDepth: number;
  followSymlinks: boolean;
  sort: boolean;
  filter?: (entry: WalkEntry) => boolean;
  onEntry?: WalkCallback;
  signal?: AbortSignal;
}

function resolveOptions(options: WalkOptions): ResolvedOptions {
  const maxDepth = options.maxDepth ?? Number.POSITIVE_INFINITY;
  return {
    maxDepth: maxDepth < 0 ? 0 : maxDepth,
    followSymlinks: options.followSymlinks ?? false,
    sort: options.sort ?? false,
    filter: options.filter,
    onEntry: options.onEntry,
    signal: options.signal,
  };
}

function makeEntry(
  dirent: fs.Dirent,
  dir: string,
  depth: number,
  isDirectory: boolean,
  isFile: boolean,
): WalkEntry {
  return {
    path: path.join(dir, dirent.name),
    name: dirent.name,
    depth,
    isDirectory,
    isFile,
    isSymbolicLink: dirent.isSymbolicLink(),
  };
}

function sortEntries(entries: fs.Dirent[], sort: boolean): fs.Dirent[] {
  return sort ? [...entries].sort((a, b) => a.name.localeCompare(b.name)) : entries;
}

/** Synchronous form. Identical traversal policy to `walk`. */
export function walkSync(root: string, options: WalkOptions = {}): void {
  const cfg = resolveOptions(options);
  const visited = new Set<string>();
  let stopped = cfg.signal?.aborted ?? false;

  const visit = (dir: string, depth: number): void => {
    if (stopped || depth > cfg.maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = sortEntries(fs.readdirSync(dir, { withFileTypes: true }), cfg.sort);
    } catch {
      return;
    }
    for (const dirent of entries) {
      if (stopped || cfg.signal?.aborted) {
        stopped = true;
        return;
      }
      let isDirectory = dirent.isDirectory();
      let isFile = dirent.isFile();
      if (dirent.isSymbolicLink()) {
        if (!cfg.followSymlinks) continue;
        const full = path.join(dir, dirent.name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        isDirectory = stat.isDirectory();
        isFile = stat.isFile();
      }
      if (!isDirectory && !isFile) continue;

      const entry = makeEntry(dirent, dir, depth + 1, isDirectory, isFile);
      if (cfg.filter && !cfg.filter(entry)) continue;
      const decision = cfg.onEntry?.(entry);
      if (decision === "stop" || cfg.signal?.aborted) {
        stopped = true;
        return;
      }
      if (!isDirectory || decision === "skip" || entry.depth >= cfg.maxDepth) continue;

      if (cfg.followSymlinks) {
        let real: string;
        try {
          real = fs.realpathSync(entry.path);
        } catch {
          continue;
        }
        if (visited.has(real)) continue;
        visited.add(real);
      }
      visit(entry.path, entry.depth);
    }
  };

  visit(root, 0);
}

/** Async form. Yields between directories so IPC and timers keep running. */
export async function walk(root: string, options: WalkOptions = {}): Promise<void> {
  const cfg = resolveOptions(options);
  const visited = new Set<string>();
  let stopped = cfg.signal?.aborted ?? false;
  // A directory can hold tens of thousands of entries (a mods folder, a flat
  // asset dump); awaiting a synchronous callback does not yield the thread, so
  // the per-directory yield at the bottom never runs until the whole listing is
  // processed. Track a wall-clock budget inside the loop as well.
  let sinceYieldCheck = 0;
  let batchStartedAt = Date.now();

  const visit = async (dir: string, depth: number): Promise<void> => {
    if (stopped || depth > cfg.maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = sortEntries(await fsp.readdir(dir, { withFileTypes: true }), cfg.sort);
    } catch {
      return;
    }
    for (const dirent of entries) {
      if (stopped || cfg.signal?.aborted) {
        stopped = true;
        return;
      }
      sinceYieldCheck += 1;
      if (sinceYieldCheck >= 32) {
        sinceYieldCheck = 0;
        if (Date.now() - batchStartedAt >= 8) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          batchStartedAt = Date.now();
        }
      }
      let isDirectory = dirent.isDirectory();
      let isFile = dirent.isFile();
      if (dirent.isSymbolicLink()) {
        if (!cfg.followSymlinks) continue;
        const full = path.join(dir, dirent.name);
        let stat: fs.Stats;
        try {
          stat = await fsp.stat(full);
        } catch {
          continue;
        }
        isDirectory = stat.isDirectory();
        isFile = stat.isFile();
      }
      if (!isDirectory && !isFile) continue;

      const entry = makeEntry(dirent, dir, depth + 1, isDirectory, isFile);
      if (cfg.filter && !cfg.filter(entry)) continue;
      const decision = await cfg.onEntry?.(entry);
      if (decision === "stop" || cfg.signal?.aborted) {
        stopped = true;
        return;
      }
      if (!isDirectory || decision === "skip" || entry.depth >= cfg.maxDepth) continue;

      if (cfg.followSymlinks) {
        let real: string;
        try {
          real = await fsp.realpath(entry.path);
        } catch {
          continue;
        }
        if (visited.has(real)) continue;
        visited.add(real);
      }
      await visit(entry.path, entry.depth);
    }
    // Keep the main thread responsive even on a large tree.
    await new Promise<void>((resolve) => setImmediate(resolve));
    batchStartedAt = Date.now();
  };

  await visit(root, 0);
}
