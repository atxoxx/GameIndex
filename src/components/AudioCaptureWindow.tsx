/**
 * Hidden system-audio capture surface (`?window=audio-capture`).
 *
 * The main process opens this window for one recording take and drives it with
 * `executeJavaScript` from a user gesture. Chromium answers the page's
 * `getDisplayMedia` request with the primary screen plus Windows' loopback mix
 * (the handler lives in `electron/main/features/capture/systemAudio.ts`); only
 * the audio track is kept. `MediaRecorder` encodes it as WebM/Opus and every
 * `dataavailable` chunk is pushed to the main process as base64, which appends
 * it to the take file the recorder muxes later.
 *
 * Nothing is rendered: the page exists for its media APIs, so no providers or
 * stylesheets are mounted here.
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** The controller the main process reaches through `executeJavaScript`. */
interface SystemAudioCapture {
  start(takeId: string): Promise<{ startedAt: number }>;
  stop(): Promise<{ endedAt: number; bytes: number }>;
}

declare global {
  interface Window {
    /** Set once the controller below is installed; the main process polls it. */
    __giAudioCaptureReady?: boolean;
    __giAudioCapture?: SystemAudioCapture;
  }
}

const MIME_TYPE = "audio/webm;codecs=opus";
/** One chunk per second: enough resolution for alignment, little IPC churn. */
const CHUNK_MS = 1_000;

// Module-level state: the window is created for a single take, and a stable
// controller survives React's StrictMode remount in development.
let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let takeId: string | null = null;
let bytes = 0;
let nextSeq = 0;
/**
 * Chunk work is chained so conversion + upload keep the recorder's order; the
 * main process rejects out-of-order sequences.
 */
let chain: Promise<void> = Promise.resolve();
/** Uploads only fail when something is broken; log the first one, not each. */
let pushFailures = 0;

/** Base64 without a data URL: the bridge carries JSON, not binary. */
async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  // Chunked to stay under the argument limit of `String.fromCharCode`.
  for (let offset = 0; offset < buffer.length; offset += 0x8000) {
    binary += String.fromCharCode(...buffer.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function start(nextTakeId: string): Promise<{ startedAt: number }> {
  if (!nextTakeId) throw new Error("[audio-capture] a take id is required");
  if (recorder || stream) {
    throw new Error("[audio-capture] system audio capture is already running");
  }

  // Video is a required part of a display-media request, not something we
  // record: the audio track is the loopback mix, the video track is dropped.
  const media = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: true,
  });
  const audioTracks = media.getAudioTracks();
  if (audioTracks.length === 0) {
    media.getTracks().forEach((track) => track.stop());
    throw new Error("[audio-capture] Chromium returned no system audio track");
  }
  media.getVideoTracks().forEach((track) => track.stop());

  const audioOnly = new MediaStream(audioTracks);
  let rec: MediaRecorder;
  try {
    rec = new MediaRecorder(audioOnly, { mimeType: MIME_TYPE });
  } catch (error) {
    audioOnly.getTracks().forEach((track) => track.stop());
    throw error;
  }

  takeId = nextTakeId;
  stream = audioOnly;
  recorder = rec;
  bytes = 0;
  nextSeq = 0;
  chain = Promise.resolve();
  pushFailures = 0;

  rec.ondataavailable = (event: BlobEvent) => {
    const blob = event.data;
    if (!blob || blob.size === 0) return;
    const seq = nextSeq;
    nextSeq += 1;
    chain = chain
      .then(async () => {
        const data = await blobToBase64(blob);
        await invoke("capture_audio_push", { takeId: nextTakeId, seq, data });
        bytes += blob.size;
      })
      .catch((error: unknown) => {
        pushFailures += 1;
        if (pushFailures === 1) {
          console.warn("[audio-capture] could not upload an audio chunk:", error);
        }
      });
  };

  try {
    rec.start(CHUNK_MS);
  } catch (error) {
    audioOnly.getTracks().forEach((track) => track.stop());
    recorder = null;
    stream = null;
    takeId = null;
    throw error;
  }

  // Wall clock taken immediately after the recorder starts: this is the anchor
  // the recorder uses to align the audio file with the video take.
  return { startedAt: Date.now() };
}

async function stop(): Promise<{ endedAt: number; bytes: number }> {
  const rec = recorder;
  const activeTakeId = takeId;
  if (!rec || !activeTakeId) {
    throw new Error("[audio-capture] no system audio capture is running");
  }

  try {
    // `stop()` flushes the final chunk before the `stop` event fires.
    if (rec.state !== "inactive") {
      await new Promise<void>((resolve) => {
        rec.addEventListener("stop", () => resolve(), { once: true });
        try {
          rec.stop();
        } catch {
          // Already stopped by the platform; the chunks that exist are enough.
          resolve();
        }
      });
    }
    // The audio ends when the recorder stops, not when the last chunk lands.
    const endedAt = Date.now();

    // Every chunk (including the final one) must reach the main process before
    // the take is marked complete, so the file is whole when the recorder muxes.
    await chain;
    const total = bytes;
    await invoke("capture_audio_end", { takeId: activeTakeId, endedAt });
    return { endedAt, bytes: total };
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
    recorder = null;
    stream = null;
    takeId = null;
    bytes = 0;
  }
}

const controller: SystemAudioCapture = { start, stop };

export default function AudioCaptureWindow() {
  useEffect(() => {
    window.__giAudioCapture = controller;
    window.__giAudioCaptureReady = true;
    return () => {
      // The window is destroyed after the take; only the globals are dropped so
      // a stale page (dev reload, StrictMode remount) cannot be driven twice.
      if (window.__giAudioCapture === controller) {
        delete window.__giAudioCapture;
      }
      delete window.__giAudioCaptureReady;
    };
  }, []);

  return null;
}
