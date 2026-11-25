/**
 * Disk-space guard for video capture.
 *
 * A 12 Mbps 1080p take is ~90 MB per minute and the replay buffer keeps
 * recording in the background, so a nearly full drive is a realistic way to
 * lose a session or corrupt the encoder's staging file. Refuse to start below
 * a hard floor, and stop gracefully (the take is still finalized) when the
 * free space keeps dropping.
 */
import fs from "node:fs";

/** Refuse to start a take below this much free space. */
export const MIN_FREE_BYTES = 512 * 1024 * 1024;
/** Stop a running take/buffer below this much free space. */
export const LOW_FREE_BYTES = 128 * 1024 * 1024;

/** Free bytes on the volume that holds `dir` (null when it cannot be read). */
export function freeBytesAt(dir: string): number | null {
  try {
    const stats = fs.statfsSync(dir);
    const available = Number(stats.bavail);
    const blockSize = Number(stats.bsize);
    if (!Number.isFinite(available) || !Number.isFinite(blockSize)) return null;
    return available * blockSize;
  } catch {
    return null;
  }
}

/** Whether a take may start in `dir`; unreadable volumes are not blocked. */
export function hasRoomForRecording(dir: string): { ok: boolean; free: number | null } {
  const free = freeBytesAt(dir);
  return { ok: free === null || free >= MIN_FREE_BYTES, free };
}

/** True when an active take should stop to leave room for the finalize. */
export function isLowOnDisk(free: number | null): boolean {
  return free !== null && free < LOW_FREE_BYTES;
}

/** Human-readable megabyte figure for error copy. */
export function describeFreeSpace(bytes: number | null): string {
  if (bytes === null) return "unknown";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${Math.round(mb)} MB`;
}
