/**
 * Diagnostics commands: the rolling log, breadcrumbs and crash reports that
 * the Settings → Diagnostics tab renders.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Notification, app } from "electron";
import { getStubbedCommandNames, type CommandHandler } from "../ipc";
import { getRecentSlowCommands } from "../lib/perf";
import { isWatcherRunning } from "../features/launch/watcher";
import { peekDownloadManager } from "../features/downloads/manager";
import { getPluginErrorCount } from "../features/plugins/runtime";
import {
  DB_FILES,
  databasePath,
  ensureStorage,
  getDatabaseRecoveries,
  getDbHealth,
  listQuarantinedDatabaseFiles,
  prepare,
} from "../state/db";
import { readDocumentJson } from "../state/db/documents";
import { getAllAppSettings } from "../state/appSettings";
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

function diagnosticsSnapshot() {
  // Key names only — setting values never leave the main process here.
  let appSettingsKeys: string[];
  try {
    ensureStorage("kv");
    const raw = readDocumentJson<Record<string, unknown>>("kv", "app-settings");
    appSettingsKeys = Object.keys(
      raw && typeof raw === "object" && !Array.isArray(raw) ? raw : getAllAppSettings(),
    ).sort();
  } catch {
    appSettingsKeys = Object.keys(getAllAppSettings()).sort();
  }

  const domains = (Object.keys(DB_FILES) as Array<keyof typeof DB_FILES>).map((domain) => {
    let bytes = 0;
    try {
      bytes = fs.statSync(databasePath(domain)).size;
    } catch {
      bytes = 0;
    }
    let documents = 0;
    try {
      ensureStorage(domain);
      const row = prepare(domain, "SELECT count(*) AS n FROM documents").get() as
        | { n?: number | bigint }
        | undefined;
      documents = Number(row?.n ?? 0);
    } catch {
      documents = 0; // core domains have no generic documents table
    }
    return { domain, documents, bytes };
  });

  // Per-domain DB health: integrity verdict cached at open + file sizes.
  // File names only (basenames) — never full user paths.
  const healthByDomain = new Map(getDbHealth().map((entry) => [entry.domain, entry]));
  const dbHealth = (Object.keys(DB_FILES) as Array<keyof typeof DB_FILES>).map((domain) => {
    const health = healthByDomain.get(domain);
    const file = databasePath(domain);
    const sizeOrZero = (target: string): number => {
      try {
        return fs.statSync(target).size;
      } catch {
        return 0;
      }
    };
    return {
      domain,
      integrity: health?.integrity ?? "unknown",
      openedAt: health?.openedAt ?? null,
      bytes: sizeOrZero(file),
      walBytes: sizeOrZero(`${file}-wal`),
    };
  });

  let downloads: { active: number; total: number } | null = null;
  try {
    const manager = peekDownloadManager();
    if (manager) {
      const snapshot = manager.diagnostics();
      downloads = { active: snapshot.active, total: snapshot.total };
    }
  } catch {
    downloads = null;
  }

  return {
    generatedAt: Date.now(),
    appSettingsKeys,
    domains,
    dbBytes: domains.reduce((sum, entry) => sum + entry.bytes, 0),
    // ── Additive fields (task: diagnostics expansion) ──────────────────
    versions: {
      app: safeVersion(() => app.getVersion()),
      electron: safeVersion(() => process.versions.electron ?? null),
      node: safeVersion(() => process.versions.node ?? null),
      chrome: safeVersion(() => process.versions.chrome ?? null),
      os: safeVersion(() => `${os.platform()} ${os.release()} ${os.arch()}`),
    },
    process: {
      uptimeSeconds: Math.round(process.uptime()),
      memory: (() => {
        const memory = process.memoryUsage();
        return {
          rssBytes: memory.rss,
          heapUsedBytes: memory.heapUsed,
          heapTotalBytes: memory.heapTotal,
        };
      })(),
    },
    dbHealth,
    quarantinedFiles: listQuarantinedDatabaseFiles().map((name) => path.basename(name)),
    databaseRecoveries: getDatabaseRecoveries().map((recovery) => ({
      domain: recovery.domain,
      quarantinedTo: path.basename(recovery.quarantinedTo),
      integrityCheck: recovery.integrityCheck,
      at: recovery.at,
    })),
    stubbedCommands: getStubbedCommandNames(),
    slowCommands: getRecentSlowCommands(),
    watcher: { running: isWatcherRunning() },
    downloads,
    pluginErrors: { recorded: getPluginErrorCount() },
  };
}

function safeVersion(read: () => string | null | undefined): string | null {
  try {
    const value = read();
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

export const diagnosticsCommands: Record<string, CommandHandler> = {
  get_diagnostics_snapshot: () => diagnosticsSnapshot(),

  show_test_notification: (args) => {
    try {
      if (typeof Notification?.isSupported !== "function" || !Notification.isSupported()) {
        return false;
      }
      const title =
        typeof args.title === "string" && args.title.trim() ? args.title.trim() : "GameIndex";
      const body =
        typeof args.body === "string" && args.body.trim()
          ? args.body.trim()
          : "Test notification";
      new Notification({ title, body }).show();
      return true;
    } catch {
      return false;
    }
  },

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
