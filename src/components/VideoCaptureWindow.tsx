/**
 * Hidden video capture surface (`?window=video-capture`).
 *
 * The main process opens this window for one recording or replay-buffer take
 * and drives it with `executeJavaScript`. Chromium answers the page's
 * `getDisplayMedia` request with the chosen screen (plus Windows' loopback mix
 * when game audio was requested); this page records that track with
 * `MediaRecorder` as WebM, mixes an optional microphone through an
 * `AudioContext`, and pushes every `dataavailable` chunk to the main process as
 * base64. No ffmpeg is involved: the main process appends the chunks straight
 * to the output file or keeps a replay ring buffer in memory.
 *
 * Nothing is rendered: the page exists for its media APIs, so no providers or
 * stylesheets are mounted here.
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Options the main process passes to `start` (JSON string or object). */
export interface VideoCaptureStartOptions {
  takeId: string;
  fps: number;
  bitrateKbps: number;
  width: number;
  height: number;
  showCursor: boolean;
  includeGameAudio: boolean;
  includeMicrophone: boolean;
  micDevice: string | null;
  container: "webm";
}

/** The controller the main process reaches through `executeJavaScript`. */
interface VideoCaptureController {
  start(
    options: string | VideoCaptureStartOptions,
  ): Promise<{ startedAt: number; mimeType: string }>;
  stop(): Promise<{ endedAt: number; bytes: number }>;
}

declare global {
  interface Window {
    /** Set once the controller below is installed; the main process polls it. */
    __giVideoCaptureReady?: boolean;
    __giVideoCapture?: VideoCaptureController;
  }
}

/** Preferred MediaRecorder codec strings, best first. */
const MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];
/** One chunk per second: plenty of resolution for the replay ring buffer. */
const CHUNK_MS = 1_000;
const AUDIO_BITS_PER_SECOND = 160_000;

// Module-level state: the window is created for a single take, and a stable
// controller survives React's StrictMode remount in development.
let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let audioContext: AudioContext | null = null;
let takeId: string | null = null;
let bytes = 0;
let nextSeq = 0;
let endSent = false;
/** Tracks that are not necessarily in `stream` (e.g. the raw mic/game audio). */
let sourceTracks: MediaStreamTrack[] = [];
let videoTrack: MediaStreamTrack | null = null;
let videoEndedHandler: (() => void) | null = null;
/**
 * Chunk work is chained so conversion + upload keep the recorder's order; the
 * main process rejects out-of-order sequences.
 */
let chain: Promise<void> = Promise.resolve();
/** Uploads only fail when something is broken; log the first one, not each. */
let pushFailures = 0;
/** In-flight stop (also driven by the video track ending). */
let finishPromise: Promise<{ endedAt: number; bytes: number }> | null = null;
/** Last completed result so an idempotent stop after a natural end works. */
let finishedResult: { endedAt: number; bytes: number } | null = null;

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

function parseNumber(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function parseStartOptions(raw: string | VideoCaptureStartOptions): VideoCaptureStartOptions {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      throw new Error("[video-capture] invalid start options JSON");
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("[video-capture] invalid start options");
  }
  const record = value as Record<string, unknown>;
  const nextTakeId = typeof record.takeId === "string" ? record.takeId : "";
  if (!nextTakeId) throw new Error("[video-capture] a take id is required");
  const micDevice =
    typeof record.micDevice === "string" && record.micDevice.trim()
      ? record.micDevice.trim()
      : null;
  return {
    takeId: nextTakeId,
    fps: Math.max(1, Math.round(parseNumber(record.fps, 60))),
    bitrateKbps: Math.max(100, Math.round(parseNumber(record.bitrateKbps, 12_000))),
    width: Math.max(2, Math.round(parseNumber(record.width, 1920))),
    height: Math.max(2, Math.round(parseNumber(record.height, 1080))),
    showCursor: record.showCursor === true,
    includeGameAudio: record.includeGameAudio === true,
    includeMicrophone: record.includeMicrophone === true,
    micDevice,
    container: "webm",
  };
}

function pickMimeType(): string {
  if (typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function") {
    for (const mime of MIME_CANDIDATES) {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    }
  }
  return "video/webm";
}

/** Match a stored device name/id against Chromium's audio input list. */
async function acquireMicrophone(storedName: string | null): Promise<MediaStream> {
  const audio: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (storedName) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((device) => device.kind === "audioinput");
      const match =
        inputs.find((device) => device.deviceId === storedName) ??
        inputs.find((device) => device.label.includes(storedName));
      if (match?.deviceId) {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...audio, deviceId: { exact: match.deviceId } },
        });
      }
    } catch (error) {
      console.warn("[video-capture] could not select the stored microphone — using default:", error);
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio });
}

/** Stop every track and reset module state after a take ends. */
function resetTake(): void {
  if (recorder) {
    recorder.ondataavailable = null;
  }
  recorder = null;
  if (videoTrack && videoEndedHandler) {
    try {
      videoTrack.removeEventListener("ended", videoEndedHandler);
    } catch {
      /* track already gone */
    }
  }
  videoTrack = null;
  videoEndedHandler = null;
  if (stream) {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        /* already stopped */
      }
    }
    stream = null;
  }
  for (const track of sourceTracks) {
    try {
      track.stop();
    } catch {
      /* already stopped */
    }
  }
  sourceTracks = [];
  if (audioContext) {
    const ctx = audioContext;
    audioContext = null;
    void ctx.close().catch(() => undefined);
  }
  takeId = null;
  bytes = 0;
  nextSeq = 0;
  chain = Promise.resolve();
  pushFailures = 0;
  endSent = false;
}

async function finishTake(): Promise<{ endedAt: number; bytes: number }> {
  if (finishPromise) return finishPromise;
  const rec = recorder;
  const activeTakeId = takeId;
  if (!rec || !activeTakeId) {
    if (finishedResult) return finishedResult;
    throw new Error("[video-capture] no video capture is running");
  }

  const pending = (async () => {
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
      const endedAt = Date.now();
      await chain;
      const total = bytes;
      if (!endSent) {
        endSent = true;
        try {
          await invoke("capture_video_end", { takeId: activeTakeId, endedAt });
        } catch (error) {
          console.warn("[video-capture] could not report the end of the take:", error);
        }
      }
      const result = { endedAt, bytes: total };
      finishedResult = result;
      resetTake();
      return result;
    } catch (error) {
      resetTake();
      throw error;
    }
  })();

  finishPromise = pending;
  pending.then(
    () => {
      if (finishPromise === pending) finishPromise = null;
    },
    () => {
      if (finishPromise === pending) finishPromise = null;
    },
  );
  return pending;
}

async function start(
  rawOptions: string | VideoCaptureStartOptions,
): Promise<{ startedAt: number; mimeType: string }> {
  const options = parseStartOptions(rawOptions);
  if (recorder || stream || takeId) {
    throw new Error("[video-capture] video capture is already running");
  }
  finishedResult = null;
  finishPromise = null;

  const videoConstraints = {
    frameRate: { ideal: options.fps },
    width: { ideal: options.width },
    height: { ideal: options.height },
    cursor: options.showCursor ? "always" : "never",
    displaySurface: "monitor",
  } as MediaTrackConstraints;

  let displayStream: MediaStream | null = null;
  let micStream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  const collected: MediaStreamTrack[] = [];

  try {
    // Video is always requested; audio is only requested when game audio is on.
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: options.includeGameAudio,
      });
    } catch (error) {
      if (!options.includeGameAudio) throw error;
      // Loopback rejection (or an unsupported platform) must not kill the
      // take: retry for video only and continue without game audio.
      console.warn(
        "[video-capture] display capture with game audio failed — retrying without it:",
        error,
      );
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: false,
      });
    }

    const video = displayStream.getVideoTracks()[0] ?? null;
    if (!video) throw new Error("[video-capture] Chromium returned no video track");
    if (video.readyState === "ended") {
      throw new Error("[video-capture] the screen capture track ended before recording started");
    }
    for (const extra of displayStream.getVideoTracks().slice(1)) {
      try {
        extra.stop();
      } catch {
        /* already stopped */
      }
    }

    const gameAudio = options.includeGameAudio
      ? displayStream.getAudioTracks()[0] ?? null
      : null;
    if (options.includeGameAudio && !gameAudio) {
      console.warn("[video-capture] Chromium returned no game audio track — continuing without it");
    }
    for (const extra of displayStream.getAudioTracks()) {
      if (extra === gameAudio) continue;
      try {
        extra.stop();
      } catch {
        /* already stopped */
      }
    }
    collected.push(video);
    if (gameAudio) collected.push(gameAudio);

    let micAudio: MediaStreamTrack | null = null;
    if (options.includeMicrophone) {
      micStream = await acquireMicrophone(options.micDevice);
      micAudio = micStream.getAudioTracks()[0] ?? null;
      for (const extra of micStream.getAudioTracks().slice(1)) {
        try {
          extra.stop();
        } catch {
          /* already stopped */
        }
      }
      if (!micAudio) {
        console.warn("[video-capture] no microphone track — continuing without it");
      } else {
        collected.push(micAudio);
      }
    }

    // Mix game audio + mic into one track; otherwise use whichever exists.
    let audioTracks: MediaStreamTrack[] = [];
    if (gameAudio && micAudio) {
      ctx = new AudioContext();
      try {
        await ctx.resume();
      } catch {
        /* suspended contexts still route once a gesture resumes them */
      }
      const destination = ctx.createMediaStreamDestination();
      const gameSource = ctx.createMediaStreamSource(new MediaStream([gameAudio]));
      const micSource = ctx.createMediaStreamSource(new MediaStream([micAudio]));
      gameSource.connect(destination);
      micSource.connect(destination);
      const mixed = destination.stream.getAudioTracks()[0] ?? null;
      if (mixed) {
        audioTracks = [mixed];
        collected.push(mixed);
      } else {
        audioTracks = [gameAudio];
      }
    } else if (gameAudio) {
      audioTracks = [gameAudio];
    } else if (micAudio) {
      audioTracks = [micAudio];
    }

    const outputStream = new MediaStream([video, ...audioTracks]);
    const hasAudio = outputStream.getAudioTracks().length > 0;
    const mimeType = pickMimeType();
    const recorderOptions: MediaRecorderOptions = {
      mimeType,
      videoBitsPerSecond: Math.max(1_000, Math.round(options.bitrateKbps * 1_000)),
    };
    if (hasAudio) recorderOptions.audioBitsPerSecond = AUDIO_BITS_PER_SECOND;
    const rec = new MediaRecorder(outputStream, recorderOptions);

    takeId = options.takeId;
    stream = outputStream;
    sourceTracks = collected;
    audioContext = ctx;
    recorder = rec;
    bytes = 0;
    nextSeq = 0;
    chain = Promise.resolve();
    pushFailures = 0;
    endSent = false;
    videoTrack = video;
    videoEndedHandler = () => {
      // The user/OS stopped the screen capture: float the final chunks and end
      // the take so the main process can finalize what was recorded.
      void finishTake().catch((error: unknown) => {
        console.warn("[video-capture] could not end the take after the video track ended:", error);
      });
    };
    video.addEventListener("ended", videoEndedHandler);

    rec.ondataavailable = (event: BlobEvent) => {
      const blob = event.data;
      if (!blob || blob.size === 0) return;
      const seq = nextSeq;
      nextSeq += 1;
      const activeTakeId = options.takeId;
      chain = chain
        .then(async () => {
          const data = await blobToBase64(blob);
          await invoke("capture_video_push", { takeId: activeTakeId, seq, data });
          bytes += blob.size;
        })
        .catch((error: unknown) => {
          pushFailures += 1;
          if (pushFailures === 1) {
            console.warn("[video-capture] could not upload a video chunk:", error);
          }
        });
    };

    rec.start(CHUNK_MS);
    return { startedAt: Date.now(), mimeType };
  } catch (error) {
    for (const track of collected) {
      try {
        track.stop();
      } catch {
        /* already stopped */
      }
    }
    displayStream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* already stopped */
      }
    });
    micStream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* already stopped */
      }
    });
    if (ctx && audioContext !== ctx) {
      try {
        await ctx.close();
      } catch {
        /* already closed */
      }
    }
    resetTake();
    throw error;
  }
}

async function stop(): Promise<{ endedAt: number; bytes: number }> {
  if (finishPromise) return finishPromise;
  if (finishedResult) return finishedResult;
  return finishTake();
}

const controller: VideoCaptureController = { start, stop };

export default function VideoCaptureWindow() {
  useEffect(() => {
    window.__giVideoCapture = controller;
    window.__giVideoCaptureReady = true;
    return () => {
      // The window is destroyed after the take; only the globals are dropped so
      // a stale page (dev reload, StrictMode remount) cannot be driven twice.
      if (window.__giVideoCapture === controller) {
        delete window.__giVideoCapture;
      }
      delete window.__giVideoCaptureReady;
    };
  }, []);

  return null;
}
