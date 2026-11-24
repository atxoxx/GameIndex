/**
 * One bounded queue for every synchronous `nativeImage` decode on the main
 * process (artwork thumbnails and capture-tile derivatives).
 *
 * `nativeImage.createFromPath` / `resize` / `toPNG` block the thread for the
 * duration of the image. Separate queues per cache let two pipelines decode at
 * once and doubled the peak stall; one FIFO keeps the peaks flat. Producers
 * await one item at a time, so a long artwork backfill cannot starve a capture
 * tile: after the current decode finishes, the waiting capture job runs before
 * the backfill enqueues its next file.
 *
 * Animation policy is intentionally per-pipeline:
 *  - Artwork derivatives preserve GIF/WebP/APNG bytes because the original is
 *    user-chosen artwork and cards animate it today.
 *  - Capture tiles always derive a still PNG: a Gallery wall must not decode an
 *    arbitrary-length GIF/video, and a failed derivative falls back to the
 *    original capture anyway.
 */
import { createBoundedQueue } from "../../lib/concurrency";

const imageDecodeQueue = createBoundedQueue(1);

export function runImageDecode<T>(task: () => Promise<T> | T): Promise<T> {
  return imageDecodeQueue.run(task);
}

/** Jobs waiting for the shared decode slot (used to cap thumbnail requests). */
export function imageDecodePending(): number {
  return imageDecodeQueue.pending;
}
