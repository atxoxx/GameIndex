/**
 * Filesystem / storage helpers.
 *
 * These are direct Node ports of the dependency-free parts of
 * `src-tauri/src/size.rs`, `storage_scan.rs`, `storage_history.rs` and
 * `game_versions.rs`. Everything that needs WMI, Steam manifests or the store
 * integrations stays stubbed (see PORTING.md).
 */
import { app } from "electron";
import fs from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";
import type { CommandHandler } from "../ipc";
import { mapWithConcurrency } from "../lib/concurrency";
import { createSqliteStore } from "../state/sqliteStore";
import { detectInstalledVersion, readExeVersion } from "../features/games/versionDetect";

// ── Small argument helpers ────────────────────────────────────────────
function stringArg(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function numberArg(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

// ── Size measurement ─────────────────────────────────────────────────
interface SizeDetectionResult {
  rootPath: string;
  sizeBytes: number;
}

async function sumFolder(root: string): Promise<SizeDetectionResult> {
  let stats: fs.Stats;
  try {
    stats = await fs.promises.stat(root);
  } catch {
    throw new Error(`Folder does not exist: ${root}`);
  }
  if (!stats.isDirectory()) throw new Error(`Not a directory: ${root}`);

  let total = 0;
  const stack: string[] = [root];
  const visited = new Set<string>();

  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let real: string;
    try {
      real = await fs.promises.realpath(dir);
    } catch {
      continue;
    }
    if (visited.has(real)) continue;
    visited.add(real);

    let entries: Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const filesHere: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(child);
        continue;
      }
      if (!entry.isFile()) continue;
      filesHere.push(child);
    }
    // A byte total is order-insensitive, so lstat this directory's files
    // concurrently instead of one round-trip per file (a game tree can hold
    // tens of thousands). Unreadable files contribute 0, keeping the Rust
    // walker's partial-sum behavior.
    const sizes = await mapWithConcurrency(filesHere, 16, async (child) => {
      try {
        return (await fs.promises.lstat(child)).size;
      } catch {
        return 0;
      }
    });
    for (const size of sizes) total += size;
  }

  return { rootPath: root, sizeBytes: total };
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Climb up to 8 parents looking for a folder named after the game. */
function walkUpFindRoot(exePath: string, gameName: string): string | null {
  const target = normalizeName(gameName);
  if (!target) return null;
  let current = path.dirname(exePath);
  for (let hop = 0; hop <= 8; hop += 1) {
    const name = path.basename(current);
    if (normalizeName(name) === target) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

// ── Disk usage ───────────────────────────────────────────────────────
async function usageFor(target: string): Promise<{ total: number; free: number; available: number }> {
  const stats = await fs.promises.statfs(target);
  const blockSize = Number(stats.bsize);
  return {
    total: blockSize * Number(stats.blocks),
    free: blockSize * Number(stats.bfree),
    available: blockSize * Number(stats.bavail),
  };
}

// ── Leftover-folder scan ─────────────────────────────────────────────
const RESERVED_FOLDER_NAMES = new Set([
  "$recycle.bin",
  "system volume information",
  "$windows.~bt",
  "$windows.~ws",
  "config.msi",
  "recovery",
  "windows",
  "steamapps",
  "steam library",
  ".temp_downloads",
]);

const MAX_MEASURED_LEFTOVERS = 60;

function normalizePathForCompare(value: string): string {
  let out = value.replace(/\\/g, "/");
  while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
  // Case folds only on win32 (case-insensitive filesystem); POSIX compares
  // case-sensitively.
  return process.platform === "win32" ? out.toLowerCase() : out;
}

function isClaimed(candidate: string, known: string[]): boolean {
  const normalizedCandidate = normalizePathForCompare(candidate);
  return known.some((entry) => {
    if (!entry || !normalizedCandidate) return false;
    if (entry === normalizedCandidate) return true;
    const nested = (outer: string, inner: string): boolean =>
      inner.startsWith(outer) && inner.charAt(outer.length) === "/";
    return (
      nested(normalizedCandidate, entry) || nested(entry, normalizedCandidate)
    );
  });
}

function isReservedFolder(name: string): boolean {
  return name.startsWith(".") || RESERVED_FOLDER_NAMES.has(name.toLowerCase());
}

// ── Installed-version detection ──────────────────────────────────
// Version detection (PE resources, store/folder manifests, plist, ELF)
// lives in features/games/versionDetect.ts; the command handlers below
// are thin delegates to it.
async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

// ── Storage history (kv document) ─────────────────────────────────────
interface ReclaimEvent {
  id: string;
  at: string;
  kind: string;
  bytes: number;
  count: number;
  label?: string | null;
}

interface SizeSnapshot {
  at: string;
  bytes: number;
  games: number;
}

interface StorageHistory {
  events: ReclaimEvent[];
  snapshots: SizeSnapshot[];
}

const storageHistoryStore = createSqliteStore<StorageHistory>({
  domain: "kv",
  document: "storage-history",
  createDefault: () => ({
    events: [],
    snapshots: [],
  }),
  normalize: (doc) => {
    if (!Array.isArray(doc.events)) doc.events = [];
    if (!Array.isArray(doc.snapshots)) doc.snapshots = [];
    return doc;
  },
});

function trimStart<T>(items: T[], limit: number): T[] {
  return items.length > limit ? items.slice(items.length - limit) : items;
}

function dayOf(value: string): string {
  return value.slice(0, 10);
}

function normalizeReclaimEvent(raw: unknown): ReclaimEvent {
  if (!raw || typeof raw !== "object") throw new Error("storage_history_record expects an `event`");
  const input = raw as Partial<ReclaimEvent>;
  return {
    id: typeof input.id === "string" && input.id ? input.id : `${Date.now()}-${Math.random()}`,
    at: typeof input.at === "string" ? input.at : new Date().toISOString(),
    kind: typeof input.kind === "string" ? input.kind : "uninstall",
    bytes: Math.max(0, Math.round(numberArg(input.bytes, 0))),
    count: Math.max(1, Math.round(numberArg(input.count, 1))),
    label: typeof input.label === "string" ? input.label : null,
  };
}

function normalizeSnapshot(raw: unknown): SizeSnapshot {
  if (!raw || typeof raw !== "object") {
    throw new Error("storage_history_snapshot expects a `snapshot`");
  }
  const input = raw as Partial<SizeSnapshot>;
  return {
    at: typeof input.at === "string" ? input.at : new Date().toISOString(),
    bytes: Math.max(0, Math.round(numberArg(input.bytes, 0))),
    games: Math.max(0, Math.round(numberArg(input.games, 0))),
  };
}

// ── Command table ────────────────────────────────────────────────────
export const fileCommands: Record<string, CommandHandler> = {
  /**
   * Parallel staleness probe: `true` means the path still exists.
   *
   * Bounded concurrency: the renderer calls this with every library row's
   * install path at once. An unbounded `Promise.all` created hundreds of
   * simultaneous `fs.access` calls on the one main thread (and on a network
   * share, hundreds of SMB round-trips); eight at a time keeps large libraries
   * fast without the burst.
   */
  check_paths_exist: async (args) => {
    const paths = stringArray(args.paths);
    return mapWithConcurrency(paths, 8, (target) =>
      fs.promises.access(target).then(
        () => true,
        () => false,
      ),
    );
  },

  disk_usage: async (args) => {
    const target = stringArg(args, "path") || app.getPath("userData");
    return usageFor(target);
  },

  resolve_mounts: async (args) => {
    const paths = stringArray(args.paths).filter((value) => value.trim() !== "");
    type MountRow = {
      path: string;
      mountPoint: string;
      device: string;
      fileSystem: string;
      total: number;
      free: number;
      available: number;
    };

    // Many game paths share one drive: statfs each distinct mount once and
    // probe distinct mounts concurrently (row order is preserved).
    const usageByMount = new Map<string, Promise<Awaited<ReturnType<typeof usageFor>>>>();
    const usageForMount = (mountPoint: string) => {
      let pending = usageByMount.get(mountPoint);
      if (!pending) {
        pending = usageFor(mountPoint);
        usageByMount.set(mountPoint, pending);
        // A failed probe must not poison this mount for the rest of the
        // call: drop the rejected promise so the next path on the same
        // mount retries (concurrent awaiters of this attempt still fail
        // together, as they did when each path probed independently).
        void pending.catch(() => {
          if (usageByMount.get(mountPoint) === pending) usageByMount.delete(mountPoint);
        });
      }
      return pending;
    };

    const rows = await mapWithConcurrency(paths, 8, async (target): Promise<MountRow | null> => {
      const resolved = path.resolve(target);
      const mountPoint = path.parse(resolved).root || resolved;
      try {
        const usage = await usageForMount(mountPoint);
        return {
          path: target,
          mountPoint,
          device: "",
          fileSystem: "",
          ...usage,
        };
      } catch {
        // Unreadable volume: omit it, mirroring the Rust `filter_map`.
        return null;
      }
    });
    return rows.filter((row): row is MountRow => row !== null);
  },

  measure_path_size: async (args) => {
    const target = stringArg(args, "path");
    if (!target.trim()) throw new Error("measure_path_size: empty path");

    let stats: fs.Stats;
    try {
      stats = await fs.promises.stat(target);
    } catch {
      throw new Error(`Path does not exist: ${target}`);
    }
    if (stats.isFile()) return { rootPath: target, sizeBytes: stats.size } satisfies SizeDetectionResult;
    return sumFolder(target);
  },

  detect_game_size: async (args) => {
    const rootOverride = stringArg(args, "rootOverride", "root_override");
    if (rootOverride) {
      if (!rootOverride.trim()) throw new Error("rootOverride was empty");
      return sumFolder(rootOverride);
    }

    const exePath = stringArg(args, "exePath", "exe_path", "path");
    const gameName = stringArg(args, "gameName", "game_name");
    if (!exePath) throw new Error("detect_game_size expects an `exePath`");

    const root =
      walkUpFindRoot(exePath, gameName) ?? path.dirname(exePath) ?? ".";
    return sumFolder(root);
  },

  scan_leftover_folders: async (args) => {
    const roots = stringArray(args.roots);
    const knownPaths = stringArray(args.knownPaths ?? args.known_paths).map(
      normalizePathForCompare,
    );

    const uniqueRoots = new Map<string, string>();
    for (const root of roots) {
      const key = normalizePathForCompare(root);
      if (key && !uniqueRoots.has(key)) uniqueRoots.set(key, root);
    }

    const found: Array<{
      path: string;
      name: string;
      bytes: number;
      modifiedAt: string | null;
    }> = [];
    let measured = 0;

    for (const root of uniqueRoots.values()) {
      if (!(await isDirectory(root))) continue;
      let entries: Dirent[];
      try {
        entries = await fs.promises.readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (!entry.isDirectory() || isReservedFolder(entry.name)) continue;
        const child = path.join(root, entry.name);
        if (isClaimed(child, knownPaths)) continue;

        let bytes = 0;
        if (measured < MAX_MEASURED_LEFTOVERS) {
          measured += 1;
          try {
            bytes = (await sumFolder(child)).sizeBytes;
          } catch {
            bytes = 0;
          }
        }

        let modifiedAt: string | null = null;
        try {
          modifiedAt = (await fs.promises.stat(child)).mtime.toISOString();
        } catch {
          modifiedAt = null;
        }

        found.push({ path: child, name: entry.name, bytes, modifiedAt });
      }
    }

    found.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    return found.slice(0, 100);
  },

  get_exe_file_version: async (args) => {
    const target = stringArg(args, "path", "exePath", "exe_path");
    return target ? readExeVersion(target) : null;
  },

  detect_game_version: async (args) => {
    const query =
      args.query && typeof args.query === "object"
        ? (args.query as Record<string, unknown>)
        : args;
    return detectInstalledVersion(query);
  },

  // ── Storage maintenance history ─────────────────────────────────
  storage_history_load: () => storageHistoryStore.read(),

  storage_history_record: (args) => {
    const event = normalizeReclaimEvent(args.event);
    return storageHistoryStore.update((doc) => {
      doc.events = doc.events.filter((existing) => existing.id !== event.id);
      doc.events.push(event);
      doc.events = trimStart(doc.events, 500);
      return doc;
    });
  },

  storage_history_snapshot: (args) => {
    const snapshot = normalizeSnapshot(args.snapshot);
    return storageHistoryStore.update((doc) => {
      const day = dayOf(snapshot.at);
      doc.snapshots = doc.snapshots.filter((existing) => dayOf(existing.at) !== day);
      doc.snapshots.push(snapshot);
      doc.snapshots = trimStart(doc.snapshots, 260);
      return doc;
    });
  },

  storage_history_clear: () =>
    storageHistoryStore.write({ events: [], snapshots: [] }),
};
