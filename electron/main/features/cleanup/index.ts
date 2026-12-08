/**
 * Cache housekeeping: preview and reclaim regenerable app data.
 *
 * Everything here is deliberately conservative:
 *  • caches are only expired data (metadata per-key files, store catalogue,
 *    old news payloads, achievement rows for games that no longer exist);
 *  • artwork is only deleted when no library row references it and it has been
 *    unreferenced for the retention window (the reference set is re-derived
 *    at delete time and `artworkGrace.ts` tracks first-seen timestamps);
 *  • databases are compacted only after a user-confirmed manual cleanup;
 *    background sweeps must not block Electron's main process in VACUUM.
 */
import { listGameIds } from "../../state/db";
import { vacuumAchievements } from "../../state/db/achievements";
import { vacuumNews } from "../../state/db/news";
import { vacuumStoreCache } from "../../state/db/storeCache";
import { ensureLibrary } from "../../state/libraryStore";
import { previewOrphanedAchievementCache, pruneOrphanedAchievementCache } from "../achievements/store";
import {
  previewMetadataCacheOlderThan,
  pruneMetadataCacheOlderThan,
} from "../metadata/cache";
import { previewNewsCacheOlderThan, pruneNewsCacheOlderThan } from "../metadata/newsStore";
import { deleteOrphanedArtwork, scanOrphanedArtwork } from "../media/artworkScan";
import { previewStoreCacheOlderThan, pruneStoreCacheOlderThan } from "../stores/storeCache";
import { planArtworkGrace, updateArtworkGrace } from "./artworkGrace";
import {
  CLEANUP_CATEGORIES,
  cleanupCutoffMs,
  clampRetentionDays,
  readCleanupSettings,
  recordCleanupRun,
  type CleanupCategory,
  type CleanupCategoryResult,
  type CleanupRunSummary,
} from "./settings";

export * from "./settings";

export interface CleanupPreview {
  retentionDays: number;
  /** Unix milliseconds. */
  cutoff: number;
  categories: Record<CleanupCategory, CleanupCategoryResult>;
  totalBytes: number;
  totalCount: number;
}

export interface CleanupRunResult extends CleanupPreview {
  trigger: "auto" | "manual";
  /** Categories that failed and were skipped; the rest still completed. */
  errors: string[];
}

function emptyCategories(): Record<CleanupCategory, CleanupCategoryResult> {
  return {
    metadata: { count: 0, bytes: 0 },
    storeCache: { count: 0, bytes: 0 },
    news: { count: 0, bytes: 0 },
    achievements: { count: 0, bytes: 0 },
    artwork: { count: 0, bytes: 0 },
  };
}

/**
 * Ids currently in the library, after making sure the one-time legacy import
 * had its chance to run. Without this, a sweep scheduled before the import
 * finished would see an empty library and treat every achievement payload as
 * orphaned.
 */
function libraryGameIds(): Set<string> {
  ensureLibrary();
  return listGameIds();
}

function totalOf(categories: Record<CleanupCategory, CleanupCategoryResult>): {
  bytes: number;
  count: number;
} {
  let bytes = 0;
  let count = 0;
  for (const category of CLEANUP_CATEGORIES) {
    bytes += categories[category].bytes;
    count += categories[category].count;
  }
  return { bytes, count };
}

function artworkBytes(
  orphans: Awaited<ReturnType<typeof scanOrphanedArtwork>>,
  paths: readonly string[],
): number {
  const wanted = new Set(paths);
  let bytes = 0;
  for (const orphan of orphans) {
    if (wanted.has(orphan.relativePath)) bytes += orphan.sizeBytes;
  }
  return bytes;
}

/** Preview orphans that have been unreferenced for the whole window. */
async function previewArtwork(cutoffMs: number): Promise<CleanupCategoryResult> {
  const now = Date.now();
  const orphans = await scanOrphanedArtwork();
  const paths = orphans.map((orphan) => orphan.relativePath);
  const plan = planArtworkGrace(paths, Math.max(0, now - cutoffMs), now);
  // First sighting starts the grace clock; this is bookkeeping, not deletion.
  updateArtworkGrace(paths, now);
  return {
    count: plan.eligible.length,
    bytes: artworkBytes(orphans, plan.eligible),
    deferredCount: plan.deferred.length,
  };
}

/** Delete orphans that stayed unreferenced for the whole window. */
async function pruneArtwork(cutoffMs: number): Promise<CleanupCategoryResult> {
  const now = Date.now();
  const orphans = await scanOrphanedArtwork();
  const paths = orphans.map((orphan) => orphan.relativePath);
  const plan = planArtworkGrace(paths, Math.max(0, now - cutoffMs), now);
  if (plan.eligible.length === 0) {
    updateArtworkGrace(paths, now);
    return { count: 0, bytes: 0, deferredCount: plan.deferred.length };
  }

  const eligibleSet = new Set(plan.eligible);
  const bytes = await deleteOrphanedArtwork(plan.eligible);
  const remaining = paths.filter((path) => !eligibleSet.has(path));
  updateArtworkGrace(remaining, now);
  return {
    count: plan.eligible.length,
    bytes,
    deferredCount: remaining.length,
  };
}

/**
 * `scan_app_cleanup` — dry run: counts and sizes only, never deletes. It does
 * record the first time newly-orphaned artwork is seen so a later sweep can
 * honour the grace window.
 */
export async function previewCleanup(retentionDays?: number): Promise<CleanupPreview> {
  const settings = readCleanupSettings();
  const days =
    typeof retentionDays === "number" && Number.isFinite(retentionDays)
      ? clampRetentionDays(retentionDays)
      : settings.retentionDays;
  const cutoff = cleanupCutoffMs({ ...settings, retentionDays: days });
  const categories = emptyCategories();

  const [metadata, artwork] = await Promise.all([
    previewMetadataCacheOlderThan(cutoff).catch((error) => {
      console.warn("[cleanup] metadata preview failed:", error);
      return { count: 0, bytes: 0 };
    }),
    previewArtwork(cutoff).catch((error) => {
      console.warn("[cleanup] artwork preview failed:", error);
      return { count: 0, bytes: 0 };
    }),
  ]);
  categories.metadata = metadata;
  categories.artwork = artwork;

  try {
    categories.storeCache = previewStoreCacheOlderThan(cutoff);
  } catch (error) {
    console.warn("[cleanup] store cache preview failed:", error);
  }
  try {
    categories.news = previewNewsCacheOlderThan(cutoff);
  } catch (error) {
    console.warn("[cleanup] news preview failed:", error);
  }
  try {
    categories.achievements = previewOrphanedAchievementCache(libraryGameIds());
  } catch (error) {
    console.warn("[cleanup] achievement preview failed:", error);
  }

  const totals = totalOf(categories);
  return {
    retentionDays: days,
    cutoff,
    categories,
    totalBytes: totals.bytes,
    totalCount: totals.count,
  };
}

function selected(categories: readonly CleanupCategory[]): CleanupCategory[] {
  const wanted = new Set(categories);
  return CLEANUP_CATEGORIES.filter((category) => wanted.has(category));
}

/**
 * Delete the selected categories. Each category is re-scanned immediately
 * before deleting, so a preview that sat open for minutes cannot make us drop
 * newly-fetched cache rows.
 */
export async function runCleanup(
  categories: readonly CleanupCategory[],
  trigger: "auto" | "manual" = "manual",
  retentionDays?: number,
): Promise<CleanupRunResult> {
  const settings = readCleanupSettings();
  const days = clampRetentionDays(retentionDays ?? settings.retentionDays);
  const cutoff = cleanupCutoffMs({ ...settings, retentionDays: days });
  const results = emptyCategories();
  const errors: string[] = [];
  const wanted = selected(categories);

  for (const category of wanted) {
    try {
      switch (category) {
        case "metadata":
          results.metadata = await pruneMetadataCacheOlderThan(cutoff);
          break;
        case "storeCache":
          results.storeCache = pruneStoreCacheOlderThan(cutoff);
          if (trigger === "manual" && results.storeCache.count > 0) {
            vacuumStoreCache();
          }
          break;
        case "news":
          results.news = pruneNewsCacheOlderThan(cutoff);
          if (trigger === "manual" && results.news.count > 0) {
            vacuumNews();
          }
          break;
        case "achievements":
          results.achievements = pruneOrphanedAchievementCache(libraryGameIds());
          if (trigger === "manual" && results.achievements.count > 0) {
            vacuumAchievements();
          }
          break;
        case "artwork":
          results.artwork = await pruneArtwork(cutoff);
          break;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[cleanup] ${category} failed:`, error);
      errors.push(`${category}: ${message}`);
    }
  }

  const totals = totalOf(results);
  const summary: CleanupRunSummary = {
    at: Date.now(),
    retentionDays: days,
    trigger,
    totalBytes: totals.bytes,
    totalCount: totals.count,
    categories: results,
  };
  try {
    recordCleanupRun(summary);
  } catch (error) {
    console.warn("[cleanup] could not persist the last-run summary:", error);
  }

  return {
    retentionDays: days,
    cutoff,
    categories: results,
    totalBytes: totals.bytes,
    totalCount: totals.count,
    trigger,
    errors,
  };
}

/** Every category the automatic sweep may touch. */
export function autoCleanupCategories(): CleanupCategory[] {
  return [...CLEANUP_CATEGORIES];
}
