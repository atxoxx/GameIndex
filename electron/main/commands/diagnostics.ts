/**
 * Diagnostics commands: the rolling log, breadcrumbs and crash reports that
 * the Settings → Diagnostics tab renders.
 */
import type { CommandHandler } from "../ipc";
import {
  clearCrashLog,
  crashLogStatus,
  deleteCrashReport,
  readCrashLog,
  recordBreadcrumb,
  recordCrash,
  type CrashRecordInput,
} from "../features/diagnostics/crashLog";
import {
  CLEANUP_CATEGORIES,
  previewCleanup,
  readCleanupSettings,
  runCleanup,
  saveCleanupSettings,
  type CleanupCategory,
} from "../features/cleanup";

function cleanupCategories(value: unknown): CleanupCategory[] {
  if (!Array.isArray(value)) {
    throw new Error("run_app_cleanup expects a `categories` array");
  }
  const known = new Set<string>(CLEANUP_CATEGORIES);
  const out: CleanupCategory[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !known.has(entry)) {
      throw new Error(`run_app_cleanup received an unknown category: ${String(entry)}`);
    }
    if (!out.includes(entry as CleanupCategory)) out.push(entry as CleanupCategory);
  }
  if (out.length === 0) {
    throw new Error("run_app_cleanup needs at least one category");
  }
  return out;
}

export const diagnosticsCommands: Record<string, CommandHandler> = {
  crashlog_status: () => crashLogStatus(),

  crashlog_read: (args) => readCrashLog(args.name),

  crashlog_clear: () => {
    clearCrashLog();
    return null;
  },

  crashlog_delete_report: (args) => deleteCrashReport(args.name),

  crashlog_breadcrumb: (args) => {
    recordBreadcrumb(args.area, args.message);
    return null;
  },

  crashlog_record: (args) => {
    const input: CrashRecordInput = {
      ...args,
      message: String(args.message ?? "Unknown frontend crash"),
    };
    return recordCrash(input);
  },

  /** Cache-housekeeping preferences (persisted in the app-settings document). */
  get_cleanup_settings: () => readCleanupSettings(),

  save_cleanup_settings: (args) =>
    saveCleanupSettings({ retentionDays: args.retentionDays, auto: args.auto }),

  /** Dry run: category counts/bytes that a sweep would reclaim right now. */
  scan_app_cleanup: (args) =>
    previewCleanup(
      typeof args.retentionDays === "number" ? args.retentionDays : undefined,
    ),

  /** Delete the selected category buckets and record the last-run summary. */
  run_app_cleanup: async (args) =>
    runCleanup(
      cleanupCategories(args.categories),
      "manual",
      typeof args.retentionDays === "number" ? args.retentionDays : undefined,
    ),
};
