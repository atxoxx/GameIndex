/**
 * Wine prefix backup & restore: archive one prefix folder to a `.zip` and
 * extract it back later (e.g. after a reinstall), so working setups survive.
 *
 * Archive layout (plain Deflated zip via `adm-zip`, the codebase's zip
 * helper — same mechanism as `features/backup/archive.ts`):
 *
 * ```text
 * gameindex-prefix-backup.json   # manifest: format/version/createdAt/prefixName
 * drive_c/…                      # prefix files at the archive root, relative
 * system.reg                     # paths with forward slashes
 * ```
 *
 * Restore is deliberately staging-based: every entry is validated first,
 * extracted to a temporary sibling folder, and only then swapped into place.
 * An existing non-empty target is never touched unless the caller passes
 * `confirmOverwrite: true` (the UI sets it only after its confirm dialog),
 * and a failed extraction leaves any existing prefix byte-for-byte intact.
 *
 * Plain zips the user made themselves are accepted too: when there is no
 * manifest at the root but every entry sits under one shared top folder
 * (the result of zipping a folder in a file manager), that folder is
 * stripped so the prefix contents land at the target root.
 *
 * Known limits of the shared `adm-zip` helper: the whole archive is held in
 * memory while reading/writing, symlinks are not preserved (the shared
 * walker skips them, matching `features/backup`), and file timestamps are
 * not restored. Wine recreates its `dosdevices` links on next boot.
 */
import type AdmZip from "adm-zip";
import type { Stats } from "node:fs";
import { app } from "electron";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathInsideRoot } from "../../lib/args";
import { yieldToEventLoop } from "../../lib/concurrency";
import { walk } from "../../lib/fsWalk";
import { emit } from "../../ipc";
import { createZip } from "../../lib/lazyDeps";
import { resolveBackupDir } from "../backup/config";
import { isSafeArchiveEntry } from "../emulators/naming";

export const PREFIX_BACKUP_MANIFEST = "gameindex-prefix-backup.json";
export const PREFIX_BACKUP_FORMAT = "gameindex-wine-prefix-backup";
const PREFIX_BACKUP_VERSION = 1;

/** Event the renderer subscribes to for backup/restore progress. */
export const PREFIX_BACKUP_PROGRESS_EVENT = "prefix-backup-progress";

export interface PrefixBackupProgress {
  phase: "scanning" | "archiving" | "extracting" | "complete" | "error";
  percent: number;
  filesDone: number;
  totalFiles: number;
  bytesDone: number;
  totalBytes: number;
  message: string;
}

export interface PrefixBackupOutcome {
  prefixPath: string;
  prefixName: string;
  filePath: string;
  sizeBytes: number;
  fileCount: number;
  totalBytes: number;
  skippedFiles: number;
  createdAt: number;
}

export interface PrefixBackupInspect {
  archivePath: string;
  fileName: string;
  /** Regular files in the archive (manifest and folder entries excluded). */
  fileCount: number;
  /** Sum of uncompressed entry sizes. */
  totalBytes: number;
  prefixName: string | null;
  /** Manifest creation time (unix seconds), or null for plain zips. */
  createdAt: number | null;
  /** Folder name worth suggesting as the restore target. */
  suggestedPrefixName: string;
  hasManifest: boolean;
  /** Echoes the inspected target, or null when none was given. */
  targetPath: string | null;
  targetExists: boolean;
  /**
   * True when restoring would replace something: the target exists as a
   * file, or as a folder with entries. Empty folders restore without an
   * overwrite confirmation.
   */
  targetNonEmpty: boolean;
}

export interface PrefixRestoreOutcome {
  archivePath: string;
  targetPath: string;
  prefixName: string | null;
  restoredFiles: number;
  restoredBytes: number;
}

interface PrefixBackupManifest {
  format: string;
  version: number;
  appVersion: string;
  createdAt: number;
  prefixName: string;
  fileCount: number;
  totalBytes: number;
}

interface CollectedFile {
  absPath: string;
  /** Forward-slash path relative to the prefix root. */
  relPath: string;
  size: number;
  stat: Stats;
}

interface RestorePlanEntry {
  entry: AdmZip.IZipEntry;
  isDirectory: boolean;
  /** Path segments below the (stripped) archive root. */
  segments: string[];
  size: number;
}

// ── Small helpers ─────────────────────────────────────────────────────────

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Filesystem-safe folder name derived from an arbitrary label. */
function sanitizeFolderName(value: string): string {
  const cleaned = value
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || "prefix";
}

/** `my-prefix-20260101-120000.zip` — same stamp shape as app backups. */
function timestampedBackupName(prefixName: string): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${sanitizeFolderName(prefixName)}-${stamp}.zip`;
}

/** Force a `.zip` suffix (the save dialog already enforces it in the UI). */
function ensureZipPath(target: string): string {
  return /\.zip$/i.test(target) ? target : `${target}.zip`;
}

/** Archive stem cleaned up into a suggested restore folder name. */
function suggestedNameFromArchive(archivePath: string, manifestName: string | null): string {
  if (manifestName?.trim()) return sanitizeFolderName(manifestName);
  const stem = path
    .basename(archivePath)
    .replace(/\.zip$/i, "")
    .replace(/-?\d{8}-\d{6}$/, "")
    .replace(/[-_ ]backup$/i, "");
  return sanitizeFolderName(stem);
}

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await fsp.stat(target);
  } catch {
    return null;
  }
}

/** True when `target` would need overwrite confirmation (see inspect type). */
async function targetNeedsOverwrite(target: string): Promise<boolean> {
  const stat = await statOrNull(target);
  if (!stat) return false;
  if (!stat.isDirectory()) return true;
  try {
    return (await fsp.readdir(target)).length > 0;
  } catch {
    return true;
  }
}

function openZipArchive(archivePath: string): AdmZip {
  try {
    return createZip(archivePath);
  } catch (error) {
    throw new Error(
      `Could not read archive "${path.basename(archivePath)}": ${errorText(error)}`,
    );
  }
}

/** Throttled `prefix-backup-progress` emitter (100 ms, like app backups). */
class PrefixBackupReporter {
  private lastAt = 0;
  private filesDone = 0;
  private bytesDone = 0;
  private totalFiles = 0;
  private totalBytes = 0;

  /** Totals are known only after the scan; percent math guards div-by-zero. */
  setTotals(totalFiles: number, totalBytes: number): void {
    this.totalFiles = totalFiles;
    this.totalBytes = totalBytes;
  }

  private send(phase: PrefixBackupProgress["phase"], percent: number, message: string, force = false): void {
    const now = Date.now();
    if (!force && now - this.lastAt < 100) return;
    this.lastAt = now;
    emit(PREFIX_BACKUP_PROGRESS_EVENT, {
      phase,
      percent: Math.min(100, Math.max(0, percent)),
      filesDone: this.filesDone,
      totalFiles: this.totalFiles,
      bytesDone: this.bytesDone,
      totalBytes: this.totalBytes,
      message,
    } satisfies PrefixBackupProgress);
  }

  scanning(message: string): void {
    this.send("scanning", 2, message, true);
  }

  archiving(message: string, bytesDone: number, filesDone: number): void {
    this.bytesDone = bytesDone;
    this.filesDone = filesDone;
    const ratio = this.totalBytes > 0 ? bytesDone / this.totalBytes : 0;
    this.send("archiving", 5 + Math.round(ratio * 85), message);
  }

  extracting(message: string, bytesDone: number, filesDone: number): void {
    this.bytesDone = bytesDone;
    this.filesDone = filesDone;
    const ratio = this.totalBytes > 0 ? bytesDone / this.totalBytes : 0;
    this.send("extracting", 10 + Math.round(ratio * 85), message);
  }

  complete(message: string): void {
    this.filesDone = this.totalFiles;
    this.bytesDone = this.totalBytes;
    this.send("complete", 100, message, true);
  }

  fail(message: string): void {
    this.send("error", 0, message, true);
  }
}

// ── Archive layout ────────────────────────────────────────────────────────

function normalizeEntryName(name: string): string {
  return name.replace(/\\/g, "/").replace(/^\.\//, "");
}

function parseManifest(raw: string | null, entryName: string): PrefixBackupManifest | null {
  if (raw === null) return null;
  let parsed: PrefixBackupManifest;
  try {
    parsed = JSON.parse(raw) as PrefixBackupManifest;
  } catch (error) {
    throw new Error(`Invalid prefix backup manifest (${entryName}): ${errorText(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || parsed.format !== PREFIX_BACKUP_FORMAT) {
    throw new Error(`Invalid prefix backup manifest (${entryName})`);
  }
  if (Number(parsed.version) !== PREFIX_BACKUP_VERSION) {
    throw new Error(`Unsupported prefix backup version: ${parsed.version}`);
  }
  return parsed;
}

interface ArchiveLayout {
  /** Prefix sliced off every entry name before it maps below the target. */
  strip: string;
  manifest: PrefixBackupManifest | null;
  /** Entry names (normalized) of the regular files, manifest excluded. */
  fileEntries: AdmZip.IZipEntry[];
}

/**
 * Decide how archive entries map onto the prefix root: our own archives keep
 * the manifest at the root; a hand-made zip of a folder keeps everything
 * under that one folder, which is stripped.
 */
function detectLayout(zip: AdmZip): ArchiveLayout {
  const fileEntries = zip.getEntries().filter((entry) => !entry.isDirectory);
  const names = fileEntries.map((entry) => normalizeEntryName(entry.entryName));

  const manifestAt = (candidate: string): PrefixBackupManifest | null => {
    const entry = fileEntries.find(
      (candidateEntry) => normalizeEntryName(candidateEntry.entryName) === candidate,
    );
    return entry ? parseManifest(entry.getData().toString("utf8"), candidate) : null;
  };

  const rootManifest = manifestAt(PREFIX_BACKUP_MANIFEST);
  if (rootManifest) {
    return {
      strip: "",
      manifest: rootManifest,
      fileEntries: fileEntries.filter(
        (entry) => normalizeEntryName(entry.entryName) !== PREFIX_BACKUP_MANIFEST,
      ),
    };
  }

  const firstSegments = new Set(names.map((name) => name.split("/")[0]));
  if (firstSegments.size === 1 && names.some((name) => name.includes("/"))) {
    const top = [...firstSegments][0];
    const strip = `${top}/`;
    const nested = manifestAt(`${strip}${PREFIX_BACKUP_MANIFEST}`);
    return {
      strip,
      manifest: nested,
      fileEntries: fileEntries.filter(
        (entry) => normalizeEntryName(entry.entryName) !== `${strip}${PREFIX_BACKUP_MANIFEST}`,
      ),
    };
  }

  return { strip: "", manifest: null, fileEntries };
}

/**
 * Validate every entry up front (zip-slip guard) and build the extraction
 * plan. Throws before anything is written when an entry is unsafe.
 */
function buildRestorePlan(zip: AdmZip, layout: ArchiveLayout): RestorePlanEntry[] {
  const plan: RestorePlanEntry[] = [];
  for (const entry of zip.getEntries()) {
    const normalized = normalizeEntryName(entry.entryName);
    if (!isSafeArchiveEntry(normalized.replace(/\/+$/, ""))) {
      throw new Error(
        "Unsafe archive: an entry uses a path outside the restore folder (path traversal).",
      );
    }
    if (entry.isDirectory) {
      if (!normalized.startsWith(layout.strip)) continue;
      const rel = normalized.slice(layout.strip.length).replace(/\/+$/, "");
      if (!rel) continue;
      const segments = rel.split("/").filter((segment) => segment && segment !== ".");
      if (segments.length === 0) continue;
      plan.push({ entry, isDirectory: true, segments, size: 0 });
      continue;
    }
    if (!normalized.startsWith(layout.strip)) continue;
    const rel = normalized.slice(layout.strip.length);
    if (!rel || rel === PREFIX_BACKUP_MANIFEST) continue;
    const segments = rel.split("/").filter((segment) => segment && segment !== ".");
    if (segments.length === 0) continue;
    plan.push({ entry, isDirectory: false, segments, size: entry.header.size });
  }
  return plan;
}

/** Refuse restore targets that would take out the system or the archive. */
function assertSafeRestoreTarget(target: string, archivePath: string): void {
  const resolved = path.resolve(target);
  const forbidden = new Set([
    path.resolve("/").toLowerCase(),
    path.resolve(os.homedir()).toLowerCase(),
  ]);
  if (forbidden.has(resolved.toLowerCase())) {
    throw new Error(`Refusing to restore a prefix over "${resolved}" — that is a shared system folder`);
  }
  if (pathInsideRoot(resolved, path.resolve(archivePath))) {
    throw new Error(
      "Refusing to restore into the folder that contains the backup archive — move the archive elsewhere first",
    );
  }
}

// ── Inspect ───────────────────────────────────────────────────────────────

/** Summarize a prefix backup archive (and optionally a restore target). */
export async function inspectPrefixBackup(options: {
  archivePath: string;
  targetPath?: string | null;
}): Promise<PrefixBackupInspect> {
  const archivePath = path.resolve(options.archivePath.trim());
  if (!options.archivePath.trim()) throw new Error("An archive path is required");
  const stat = await statOrNull(archivePath);
  if (!stat?.isFile()) throw new Error(`Backup archive not found: ${archivePath}`);

  const zip = openZipArchive(archivePath);
  const layout = detectLayout(zip);
  const totalBytes = layout.fileEntries.reduce((sum, entry) => sum + entry.header.size, 0);

  let targetPath: string | null = null;
  let targetExists = false;
  let targetNonEmpty = false;
  if (options.targetPath?.trim()) {
    targetPath = path.resolve(options.targetPath.trim());
    targetExists = (await statOrNull(targetPath)) !== null;
    targetNonEmpty = targetExists ? await targetNeedsOverwrite(targetPath) : false;
  }

  return {
    archivePath,
    fileName: path.basename(archivePath),
    fileCount: layout.fileEntries.length,
    totalBytes,
    prefixName: layout.manifest?.prefixName ?? null,
    createdAt: layout.manifest ? Number(layout.manifest.createdAt ?? 0) || null : null,
    suggestedPrefixName: suggestedNameFromArchive(archivePath, layout.manifest?.prefixName ?? null),
    hasManifest: layout.manifest !== null,
    targetPath,
    targetExists,
    targetNonEmpty,
  };
}

// ── Backup ────────────────────────────────────────────────────────────────

interface BackupPrefixOptions {
  prefixPath: string;
  /** Defaults to `<app backup dir>/prefixes/<name>-<timestamp>.zip`. */
  targetPath?: string | null;
  /** Replace an existing archive at `targetPath` (the save dialog confirms). */
  overwrite?: boolean;
}

/** Archive a prefix folder to a `.zip`; resolves with the archive outcome. */
export async function backupPrefix(options: BackupPrefixOptions): Promise<PrefixBackupOutcome> {
  const prefixRoot = path.resolve(options.prefixPath.trim());
  if (!options.prefixPath.trim()) throw new Error("A prefix path is required");
  const rootStat = await statOrNull(prefixRoot);
  if (!rootStat?.isDirectory()) throw new Error(`Prefix folder not found: ${prefixRoot}`);

  const prefixName = path.basename(prefixRoot);
  const target = options.targetPath?.trim()
    ? ensureZipPath(path.resolve(options.targetPath.trim()))
    : path.join(resolveBackupDir(), "prefixes", timestampedBackupName(prefixName));

  if ((await statOrNull(target)) && options.overwrite !== true) {
    throw new Error(`Backup already exists at "${target}" — confirm the overwrite to replace it`);
  }
  await fsp.mkdir(path.dirname(target), { recursive: true });

  const reporter = new PrefixBackupReporter();
  reporter.scanning(`Scanning prefix "${prefixName}"…`);

  // Async walk (yields between directories); symlinks are skipped by the
  // shared walker, matching the app-backup engine.
  const files: CollectedFile[] = [];
  const dirs: string[] = [];
  let skippedFiles = 0;
  await walk(prefixRoot, {
    onEntry: async (entry): Promise<void> => {
      const relPath = path.relative(prefixRoot, entry.path).split(path.sep).join("/");
      if (entry.isDirectory) {
        dirs.push(`${relPath}/`);
        return;
      }
      if (!entry.isFile || entry.isSymbolicLink) return;
      // The archive's own manifest name is reserved at the root.
      if (relPath === PREFIX_BACKUP_MANIFEST) {
        skippedFiles += 1;
        return;
      }
      try {
        const stat = await fsp.stat(entry.path);
        files.push({ absPath: entry.path, relPath, size: stat.size, stat });
      } catch {
        skippedFiles += 1;
      }
    },
  });

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  reporter.setTotals(files.length, totalBytes);
  reporter.scanning(`Archiving ${files.length} file(s) from "${prefixName}"…`);

  const createdAt = Math.floor(Date.now() / 1000);
  const manifest: PrefixBackupManifest = {
    format: PREFIX_BACKUP_FORMAT,
    version: PREFIX_BACKUP_VERSION,
    appVersion: app.getVersion(),
    createdAt,
    prefixName,
    fileCount: files.length,
    totalBytes,
  };

  const zip = createZip();
  zip.addFile(PREFIX_BACKUP_MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
  for (const dir of dirs) {
    zip.addFile(dir, Buffer.alloc(0));
  }

  let bytesDone = 0;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    let data: Buffer;
    try {
      data = await fsp.readFile(file.absPath);
    } catch {
      // Vanished or unreadable mid-walk: count it and keep going.
      skippedFiles += 1;
      continue;
    }
    zip.addFile(file.relPath, data, "", file.stat);
    bytesDone += data.length;
    reporter.archiving(`Archiving ${file.relPath}`, bytesDone, index + 1);
    if (index % 50 === 49) await yieldToEventLoop();
  }

  // Sibling temp file + rename: a failed run never leaves a truncated
  // archive where the UI expects a valid backup.
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
  try {
    await zip.writeZipPromise(temp);
    await fsp.rename(temp, target);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
    reporter.fail(`Backup failed: ${errorText(error)}`);
    throw error;
  }

  const sizeBytes = (await statOrNull(target))?.size ?? 0;
  reporter.complete(`Backup complete — ${files.length} file(s), ${sizeBytes} bytes`);
  return {
    prefixPath: prefixRoot,
    prefixName,
    filePath: target,
    sizeBytes,
    fileCount: files.length,
    totalBytes,
    skippedFiles,
    createdAt,
  };
}

// ── Restore ───────────────────────────────────────────────────────────────

interface RestorePrefixOptions {
  archivePath: string;
  targetPath: string;
  /**
   * Explicit user confirmation to replace a non-empty target folder. The
   * backend refuses to touch an existing prefix without it.
   */
  confirmOverwrite?: boolean;
}

/** Extract a prefix backup archive into `targetPath` (see module header). */
export async function restorePrefix(options: RestorePrefixOptions): Promise<PrefixRestoreOutcome> {
  const archivePath = path.resolve(options.archivePath.trim());
  if (!options.archivePath.trim()) throw new Error("An archive path is required");
  const target = path.resolve(options.targetPath.trim());
  if (!options.targetPath.trim()) throw new Error("A target folder is required");

  const archiveStat = await statOrNull(archivePath);
  if (!archiveStat?.isFile()) throw new Error(`Backup archive not found: ${archivePath}`);
  assertSafeRestoreTarget(target, archivePath);

  const zip = openZipArchive(archivePath);
  const layout = detectLayout(zip);
  // Validate everything before touching the target.
  const plan = buildRestorePlan(zip, layout);
  const filePlan = plan.filter((entry) => !entry.isDirectory);
  if (filePlan.length === 0) throw new Error("Backup archive contains no files to restore");

  const existing = await statOrNull(target);
  if (existing && (await targetNeedsOverwrite(target)) && options.confirmOverwrite !== true) {
    throw new Error(
      `Target prefix already exists and is not empty: "${target}" — confirm the overwrite to replace it`,
    );
  }

  const totalBytes = filePlan.reduce((sum, entry) => sum + entry.size, 0);
  const reporter = new PrefixBackupReporter();
  reporter.setTotals(filePlan.length, totalBytes);
  reporter.extracting(`Restoring ${path.basename(target)}…`, 0, 0);

  const parent = path.dirname(target);
  await fsp.mkdir(parent, { recursive: true });
  const staging = path.join(
    parent,
    `.${path.basename(target)}.restore-staging-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
  );

  let restoredFiles = 0;
  let restoredBytes = 0;
  try {
    await fsp.mkdir(staging, { recursive: true });
    for (let index = 0; index < plan.length; index += 1) {
      const planned = plan[index];
      const destination = path.resolve(staging, ...planned.segments);
      if (!pathInsideRoot(staging, destination)) {
        throw new Error("Unsafe archive entry escapes the restore folder");
      }
      if (planned.isDirectory) {
        await fsp.mkdir(destination, { recursive: true });
        continue;
      }
      await fsp.mkdir(path.dirname(destination), { recursive: true });
      const data = planned.entry.getData();
      await fsp.writeFile(destination, data);
      // Best effort: restore unix permission bits when the archive has them.
      if (process.platform !== "win32") {
        const mode = planned.entry.header.fileAttr & 0o777;
        if (mode > 0) await fsp.chmod(destination, mode).catch(() => undefined);
      }
      restoredFiles += 1;
      restoredBytes += data.length;
      reporter.extracting(
        `Restoring ${planned.segments.join("/")}`,
        restoredBytes,
        restoredFiles,
      );
      // Decompression is synchronous per file; breathe between batches.
      if (index % 100 === 99) await yieldToEventLoop();
    }

    // Swap: only now may an existing (confirmed) target be replaced.
    if (existing) {
      await fsp.rm(target, { recursive: true, force: true });
    }
    await fsp.rename(staging, target);
  } catch (error) {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    reporter.fail(`Restore failed: ${errorText(error)}`);
    throw error;
  }

  reporter.complete(`Restore complete — ${restoredFiles} file(s) written`);
  return {
    archivePath,
    targetPath: target,
    prefixName: layout.manifest?.prefixName ?? null,
    restoredFiles,
    restoredBytes,
  };
}
