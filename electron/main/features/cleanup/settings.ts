/**
 * Persisted cache-housekeeping preferences.
 *
 * The main process owns these because the automatic sweep runs before any
 * renderer exists (a few seconds after boot). They live in the shared
 * `app-settings` document so there is one synchronous store instead of a
 * second settings silo.
 */
import { getAppSetting, setAppSetting } from "../../state/appSettings";

/** Every bucket the cleanup preview and runner understand. */
export type CleanupCategory =
  | "metadata"
  | "storeCache"
  | "news"
  | "achievements"
  | "artwork";

export const CLEANUP_CATEGORIES: readonly CleanupCategory[] = [
  "metadata",
  "storeCache",
  "news",
  "achievements",
  "artwork",
];

/**
 * Artwork is the only category that removes user-visible content (files), so
 * it is never preselected in the manual preview and automatic sweeps require
 * the unreferenced grace period recorded here.
 */
export const SAFE_CLEANUP_CATEGORIES: readonly CleanupCategory[] = [
  "metadata",
  "storeCache",
  "news",
  "achievements",
];

export interface CleanupCategoryResult {
  bytes: number;
  count: number;
  /** Files/rows still inside a grace period (artwork only, currently). */
  deferredCount?: number;
}

export interface CleanupRunSummary {
  /** Unix milliseconds. */
  at: number;
  retentionDays: number;
  trigger: "auto" | "manual";
  totalBytes: number;
  totalCount: number;
  categories: Partial<Record<CleanupCategory, CleanupCategoryResult>>;
}

export interface CleanupSettings {
  retentionDays: number;
  auto: boolean;
  lastRun: CleanupRunSummary | null;
}

export const DEFAULT_RETENTION_DAYS = 7;
/** Guard rails for the Settings field; also protects the scheduler. */
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 365;

export function clampRetentionDays(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_RETENTION_DAYS;
  return Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, Math.round(parsed)));
}

function parseCategory(value: unknown): CleanupCategoryResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const bytes = Number(record.bytes);
  const count = Number(record.count);
  return {
    bytes: Number.isFinite(bytes) && bytes > 0 ? Math.trunc(bytes) : 0,
    count: Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0,
  };
}

function parseLastRun(value: unknown): CleanupRunSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const at = Number(record.at);
  if (!Number.isFinite(at) || at <= 0) return null;
  const categories: Partial<Record<CleanupCategory, CleanupCategoryResult>> = {};
  const rawCategories = record.categories;
  if (rawCategories && typeof rawCategories === "object" && !Array.isArray(rawCategories)) {
    for (const key of CLEANUP_CATEGORIES) {
      const parsed = parseCategory((rawCategories as Record<string, unknown>)[key]);
      if (parsed) categories[key] = parsed;
    }
  }
  return {
    at: Math.trunc(at),
    retentionDays: clampRetentionDays(record.retentionDays),
    trigger: record.trigger === "manual" ? "manual" : "auto",
    totalBytes: Math.max(0, Math.trunc(Number(record.totalBytes) || 0)),
    totalCount: Math.max(0, Math.trunc(Number(record.totalCount) || 0)),
    categories,
  };
}

export function readCleanupSettings(): CleanupSettings {
  const lastRun = parseLastRun(getAppSetting("cleanup_last_run"));
  return {
    retentionDays: clampRetentionDays(getAppSetting("cleanup_retention_days")),
    // Default on, matching the first-run promise that the app tidies itself.
    auto: getAppSetting("cleanup_auto") !== false,
    lastRun,
  };
}

export function saveCleanupSettings(patch: {
  retentionDays?: unknown;
  auto?: unknown;
}): CleanupSettings {
  if (patch.retentionDays !== undefined) {
    setAppSetting("cleanup_retention_days", clampRetentionDays(patch.retentionDays));
  }
  if (patch.auto !== undefined) {
    setAppSetting("cleanup_auto", patch.auto !== false);
  }
  return readCleanupSettings();
}

export function recordCleanupRun(summary: CleanupRunSummary): void {
  setAppSetting("cleanup_last_run", summary);
}

/** Cutoff used by every category; exported so the preview and run agree. */
export function cleanupCutoffMs(settings: CleanupSettings, now = Date.now()): number {
  return now - settings.retentionDays * 86_400_000;
}
