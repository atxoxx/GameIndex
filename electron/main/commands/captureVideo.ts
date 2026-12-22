/**
 * Chunk sink for the Chromium MediaRecorder video backend.
 *
 * The hidden `?window=video-capture` page records the screen with
 * `MediaRecorder` and pushes each WebM chunk here as base64 (the bridge is
 * JSON, so binary is encoded). `features/capture/mediaRecorder.ts` owns the
 * take, the file/ring buffer and the sequence checks; this module only
 * validates the wire shape. Registered by the main command index alongside
 * `capture.ts`.
 */
import type { CommandHandler } from "../ipc";
import {
  appendMediaRecorderChunk,
  markMediaRecorderComplete,
} from "../features/capture/mediaRecorder";

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** `seq` arrives as a number over IPC; tolerate a numeric string only. */
function asSequence(value: unknown): number {
  const seq = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(seq) || seq < 0) {
    throw new Error(`capture_video_push: invalid chunk sequence ${String(value)}`);
  }
  return seq;
}

export const captureVideoCommands: Record<string, CommandHandler> = {
  /** Append one base64 chunk to the active take's file or replay ring buffer. */
  capture_video_push: (args) => {
    const takeId = asString(args.takeId);
    if (!takeId) throw new Error("capture_video_push: takeId is required");
    const data = asString(args.data);
    if (!data) throw new Error("capture_video_push: data is required");
    const chunk = Buffer.from(data, "base64");
    if (chunk.byteLength === 0) return null;
    appendMediaRecorderChunk(takeId, asSequence(args.seq), chunk);
    return null;
  },

  /** Mark the take complete; the page sends this after its final chunk. */
  capture_video_end: (args) => {
    const takeId = asString(args.takeId);
    if (!takeId) throw new Error("capture_video_end: takeId is required");
    const endedAt =
      typeof args.endedAt === "number" && Number.isFinite(args.endedAt)
        ? args.endedAt
        : Date.now();
    markMediaRecorderComplete(takeId, endedAt);
    return null;
  },
};
