/**
 * Chunk sink for Chromium loopback system audio.
 *
 * The hidden `?window=audio-capture` page records the loopback track with
 * `MediaRecorder` and pushes each WebM/Opus chunk here as base64 (the bridge is
 * JSON, so binary is encoded). `features/capture/systemAudio.ts` owns the take,
 * the file handle and the sequence checks; this module only validates the wire
 * shape. Registered by the main command index alongside `capture.ts`.
 */
import type { CommandHandler } from "../ipc";
import {
  appendSystemAudioChunk,
  markSystemAudioComplete,
} from "../features/capture/systemAudio";

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** `seq` arrives as a number over IPC; tolerate a numeric string only. */
function asSequence(value: unknown): number {
  const seq = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(seq) || seq < 0) {
    throw new Error(`capture_audio_push: invalid chunk sequence ${String(value)}`);
  }
  return seq;
}

export const captureAudioCommands: Record<string, CommandHandler> = {
  /** Append one base64 chunk to the active take's file. */
  capture_audio_push: (args) => {
    const takeId = asString(args.takeId);
    if (!takeId) throw new Error("capture_audio_push: takeId is required");
    const data = asString(args.data);
    if (!data) throw new Error("capture_audio_push: data is required");
    const chunk = Buffer.from(data, "base64");
    if (chunk.byteLength === 0) return null;
    appendSystemAudioChunk(takeId, asSequence(args.seq), chunk);
    return null;
  },

  /** Mark the take complete; the page sends this after its final chunk. */
  capture_audio_end: (args) => {
    const takeId = asString(args.takeId);
    if (!takeId) throw new Error("capture_audio_end: takeId is required");
    const endedAt =
      typeof args.endedAt === "number" && Number.isFinite(args.endedAt)
        ? args.endedAt
        : Date.now();
    markSystemAudioComplete(takeId, endedAt);
    return null;
  },
};
