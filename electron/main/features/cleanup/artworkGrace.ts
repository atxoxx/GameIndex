/**
 * Grace-period bookkeeping for orphaned artwork.
 *
 * A file becoming unreferenced is not the same as its mtime turning old: a
 * game removed yesterday can still own a poster downloaded two years ago, and
 * user-picked artwork cannot be re-downloaded. The first sweep that sees an
 * orphan only records when it was first seen; deletion happens after the
 * retention window has elapsed since that observation.
 *
 * The pending map lives in the kv `documents` table (tiny: one path → ms).
 */
import { readDocumentJson, writeDocumentJson } from "../../state/db/documents";

const DOCUMENT = "cleanup-artwork-pending";

export interface ArtworkGracePlan {
  /** Orphans observed at least `retentionMs` ago; safe to delete now. */
  eligible: string[];
  /** Newly seen, or still inside the grace window. */
  deferred: string[];
}

function readPending(): Record<string, number> {
  const raw = readDocumentJson<unknown>("kv", DOCUMENT);
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [path, value] of Object.entries(raw as Record<string, unknown>)) {
    const at = Number(value);
    if (path && Number.isFinite(at) && at > 0) out[path] = Math.trunc(at);
  }
  return out;
}

function writePending(pending: Record<string, number>): void {
  writeDocumentJson("kv", DOCUMENT, pending);
}

/** Read-only: split current orphans into deletable and still-in-grace. */
export function planArtworkGrace(
  orphanPaths: readonly string[],
  retentionMs: number,
  now = Date.now(),
): ArtworkGracePlan {
  const pending = readPending();
  const eligible: string[] = [];
  const deferred: string[] = [];
  for (const path of new Set(orphanPaths)) {
    const firstSeen = pending[path];
    if (firstSeen !== undefined && now - firstSeen >= retentionMs) eligible.push(path);
    else deferred.push(path);
  }
  return { eligible, deferred };
}

/**
 * Reconcile the pending map with the current orphan set. Paths that are no
 * longer orphaned (reference restored, file deleted) leave the map; newly seen
 * paths start their grace window now. Call after a sweep, not during preview.
 */
export function updateArtworkGrace(
  orphanPaths: readonly string[],
  now = Date.now(),
): void {
  const pending = readPending();
  const next: Record<string, number> = {};
  for (const path of new Set(orphanPaths)) {
    next[path] = pending[path] ?? now;
  }
  if (Object.keys(next).length === 0 && Object.keys(pending).length === 0) return;
  try {
    writePending(next);
  } catch (error) {
    // Grace bookkeeping is an optimisation, never a reason to fail a sweep.
    console.warn("[cleanup] could not persist artwork grace state:", error);
  }
}
