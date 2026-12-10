/**
 * Whole-app backup/restore archives and the portable-update download.
 *
 * Workstream: `backup`. Ported from `src-tauri/src/backup.rs`,
 * `backup_raw.rs` and `updater.rs` (portable download half).
 *
 * Archives are managed by `features/backup/archive.ts`; this module is the thin
 * command layer that maps renderer argument names and emits the
 * `backup-progress` event the Settings → Backup modal listens for.
 */
import { emit, registerCommands, type CommandArgs, type CommandContext, type CommandHandler } from "../ipc";
import {
  optionalString as asOptionalString,
  readStringArray as asStringArray,
  requireString as requirePath,
} from "../lib/args";
import {
  BackupProgressReporter,
  createArchive,
  deleteArchive,
  detectCloudPaths,
  diffArchive,
  exportArchive,
  getStatus,
  inspectArchive,
  listArchives,
  pruneDir,
  quickBackupPath,
  normalizeSettingsSnapshot,
  readRendererSettingsSnapshot,
  restoreArchive,
  storeRendererSettingsSnapshot,
  verifyArchive,
} from "../features/backup/archive";
import { getConfig, saveConfig } from "../features/backup/config";
import { flushAllSqliteStores } from "../state/sqliteStore";
import {
  cancelPortableUpdate,
  downloadPortableUpdate,
} from "../features/backup/portableUpdate";

/** Validate+persist an optional renderer settings snapshot before archiving. */
function persistSettingsSnapshot(args: CommandArgs) {
  const raw = args.settingsSnapshot;
  if (raw === undefined || raw === null) return null;
  const snapshot = normalizeSettingsSnapshot(raw);
  if (!snapshot) {
    throw new Error(
      "settingsSnapshot must be { snapshotAt: number, values: Record<string,string> }",
    );
  }
  return storeRendererSettingsSnapshot(snapshot);
}

/** Run an archive operation with `backup-progress` frames and a clean error. */
async function withProgress<T>(
  reporter: BackupProgressReporter,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    reporter.fail(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

export const backupCommands: Record<string, CommandHandler> = {
  /** Overview: last backup header + live size/record counts per domain. */
  backup_get_status: () => getStatus(getConfig()),

  /** Read backup configuration and preferences. */
  backup_get_config: () => getConfig(),

  /** Persist backup preferences, creating the destination folder. */
  backup_save_config: (args: CommandArgs) => saveConfig(args.config),

  /** Peek inside a `.gibak` without restoring anything. */
  backup_inspect: (args: CommandArgs) =>
    inspectArchive(requirePath(args.sourcePath ?? args.filePath, "archive path")),

  /** Stored renderer settings snapshot (`{ snapshotAt, values }` or null). */
  get_renderer_settings_snapshot: () => readRendererSettingsSnapshot(),

  /**
   * Store a renderer settings snapshot (Settings → Privacy import path).
   * Accepts `{ snapshotAt, values }` (stored as the backup snapshot) or a
   * flat launcher-settings object (patched into app settings instead).
   */
  set_renderer_settings_snapshot: async (args: CommandArgs) => {
    const raw = args.snapshot;
    const snapshot = normalizeSettingsSnapshot(raw);
    if (snapshot) return storeRendererSettingsSnapshot(snapshot);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const { patchAppSettings } = await import("../state/appSettings");
      patchAppSettings(raw as Parameters<typeof patchAppSettings>[0]);
      return true;
    }
    throw new Error("snapshot must be a settings object");
  },

  /** Snapshot the selected domains into a `.gibak` archive. */
  backup_create: async (args: CommandArgs) => {
    const targetPath = requirePath(args.targetPath ?? args.filePath, "target path");
    // Stored BEFORE archiving; createArchive exports this kv snapshot as the
    // `settings` domain's content.
    const settingsSnapshot = persistSettingsSnapshot(args);
    // Flush coalesced store writes so the archive sees the latest rows.
    flushAllSqliteStores();
    const reporter = new BackupProgressReporter((payload) => {
      emit("backup-progress", payload);
    });
    return withProgress(reporter, () =>
      createArchive({
        targetPath,
        domains: asStringArray(args.domains),
        note: asOptionalString(args.note),
        settingsSnapshot,
        config: getConfig(),
        onProgress: (payload) => emit("backup-progress", payload),
      }),
    );
  },

  /** One-click backup into the configured folder, then retention pruning. */
  backup_quick_create: async (args: CommandArgs) => {
    const config = getConfig();
    const reporter = new BackupProgressReporter((payload) => {
      emit("backup-progress", payload);
    });
    const note = asOptionalString(args.note);
    const settingsSnapshot = persistSettingsSnapshot(args);
    flushAllSqliteStores();
    const targetPath = quickBackupPath(config.backupDir, note);
    return withProgress(reporter, async () => {
      const outcome = await createArchive({
        targetPath,
        config,
        note,
        settingsSnapshot,
        onProgress: (payload) => emit("backup-progress", payload),
      });
      pruneDir(config.backupDir, config.retentionCount);
      return outcome;
    });
  },

  /** Restore selected domains, optionally writing a pre-restore safety copy. */
  backup_restore: async (args: CommandArgs) => {
    const config = getConfig();
    const reporter = new BackupProgressReporter((payload) => {
      emit("backup-progress", payload);
    });
    const sourcePath = requirePath(args.sourcePath ?? args.filePath, "archive path");
    const createSafety =
      typeof args.createSafetySnapshot === "boolean"
        ? args.createSafetySnapshot
        : config.safetyBackupBeforeRestore;
    return withProgress(reporter, () =>
      restoreArchive({
        sourcePath,
        domains: asStringArray(args.domains),
        mode: asOptionalString(args.mode),
        createSafetySnapshot: createSafety,
        config,
        onProgress: (payload) => emit("backup-progress", payload),
      }),
    );
  },

  /** Every discovered `.gibak`/`.zip` archive in a folder. */
  backup_list_archives: (args: CommandArgs) => {
    const custom = asOptionalString(args.customDir ?? args.custom_dir);
    return listArchives(custom ?? getConfig().backupDir);
  },

  /** Delete one archive file (refuses anything but `.gibak`/`.zip`). */
  backup_delete_archive: (args: CommandArgs) =>
    deleteArchive(requirePath(args.filePath ?? args.sourcePath, "archive path")),

  /** Test zip validity, manifest, and each domain payload. */
  backup_verify_archive: (args: CommandArgs) =>
    verifyArchive(requirePath(args.filePath ?? args.sourcePath, "archive path")),

  /** Compare an archive's record counts against the live data. */
  backup_diff_archive: (args: CommandArgs) =>
    diffArchive(requirePath(args.filePath ?? args.sourcePath, "archive path")),

  /** Copy an archive into another folder (e.g. a cloud-sync directory). */
  backup_export_archive: (args: CommandArgs) =>
    exportArchive(
      requirePath(args.sourcePath ?? args.filePath, "archive path"),
      requirePath(args.targetDir, "destination folder"),
    ),

  /** OneDrive / Dropbox / Drive / Nextcloud folders that exist on this host. */
  backup_detect_cloud_paths: () => detectCloudPaths(),

  /**
   * Stream a portable update artifact to staging with progress.
   *
   * Resumable: an interrupted transfer keeps `<file>.part` and the next call
   * continues from that offset with a `Range` request. Cancellable through
   * `portable_update_cancel`.
   */
  portable_update_download: (args: CommandArgs, context: CommandContext) =>
    downloadPortableUpdate(args, context),

  /** Abort an in-flight portable download (overrides the old no-op). */
  portable_update_cancel: () => {
    cancelPortableUpdate();
    return null;
  },
};

export function registerBackupCommands(): void {
  registerCommands(backupCommands, { override: true });
}
