/**
 * Video capture through Chromium's `MediaRecorder` (hidden renderer window).
 *
 * There are two backends:
 *   • `electron` — `getDisplayMedia` + `MediaRecorder`, no ffmpeg dependency.
 *   • `wgc`      — the same Electron path; on supported Windows builds Chromium
 *                  selects its Windows Graphics Capture screen capturer for
 *                  desktop capture. Non-Windows reports unsupported with a
 *                  clear reason. No global Chromium feature flag is required.
 *
 * A take owns a hidden `BrowserWindow` that loads the app bundle at
 * `?window=video-capture`. The page records the chosen screen (plus optional
 * Windows loopback game audio and/or microphone mixed through an
 * `AudioContext`) as WebM and pushes base64 chunks back over the command
 * bridge. In `record` mode those chunks are appended synchronously to a hidden
 * `.recording-<stamp>-<pid>.webm` file next to the final clip so a `before-quit`
 * handler can promote it without async work. In `replay` mode chunks stay in an
 * in-memory ring buffer; `saveReplay` writes the WebM header plus the requested
 * trailing window synchronously to the destination.
 *
 * Lifecycle rules (mirrors `systemAudio.ts`):
 *   • one take at a time;
 *   • the display-media handler is session-wide, installed only for the take
 *     and cleared before the window is destroyed;
 *   • a renderer crash/close resolves `exited` with a non-zero code and keeps a
 *     partial recording on disk so the controller can recover it;
 *   • `before-quit` tears the take down without leaving the window or handler.
 */
import {
  BrowserWindow,
  app,
  desktopCapturer,
  session,
  type DesktopCapturerSource,
} from "electron";
import fs from "node:fs";
import path from "node:path";
import { loadRenderer, preloadPath } from "../../surfaces/renderer";

export type MediaRecorderMode = "electron" | "wgc";

export interface MediaRecorderStartOptions {
  mode: MediaRecorderMode;
  kind: "record" | "replay";
  outputPath: string;
  fps: number;
  bitrateKbps: number;
  outputWidth: number;
  outputHeight: number;
  showCursor: boolean;
  maxClipSeconds: number;
  replaySeconds: number;
  includeGameAudio: boolean;
  includeMicrophone: boolean;
  gameAudioDevice: string | null;
  micDevice: string | null;
  /** Electron display id (`Display.id` as a string); falls back to the first screen. */
  displayId?: string | null;
}

export interface MediaRecorderHandle {
  backend: "media-recorder";
  kind: "record" | "replay";
  startedAt: number;
  outputPath: string;
  exited: Promise<number | null>;
  /** Last capture error text, surfaced in actionable errors. */
  readonly stderrTail: string;
  stop(): Promise<void>;
  finalize(): Promise<{ filePath: string; sizeBytes: number }>;
  saveReplay(
    destinationPath: string,
    replaySeconds: number,
  ): Promise<{ filePath: string; estimatedSeconds: number }>;
  clearReplay(): void;
  finalizeSync(): string | null;
  discard(): void;
}

/** How long the hidden page gets to load and install its controller. */
const WINDOW_READY_TIMEOUT_MS = 15_000;
const WINDOW_READY_POLL_MS = 50;
/** `getDisplayMedia` is auto-approved, but the GPU path can still be slow. */
const START_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 10_000;
/** Replay chunks older than the wanted window + slack are dropped. */
const REPLAY_SLACK_SECONDS = 10;
/** In-memory replay buffer cap (~512 MB). */
const MAX_REPLAY_BYTES = 512 * 1024 * 1024;
/** Safety cap while waiting for the first WebM Cluster ID. */
const MAX_HEADER_BYTES = 16 * 1024 * 1024;
/** WebM Cluster element ID (`1F 43 B6 75`). */
const CLUSTER_ID = Buffer.from([0x1f, 0x43, 0xb6, 0x75]);

/**
 * Signal used to abandon a pending `executeJavaScript` when the hidden window
 * dies. The rejection is always caught once at creation so a take that dies
 * while simply recording does not surface as an unhandled rejection.
 */
interface TakeAbort {
  promise: Promise<never>;
  reject: (error: Error) => void;
}

interface ReplayChunk {
  seq: number;
  data: Buffer;
  at: number;
}

interface ActiveTake {
  takeId: string;
  mode: MediaRecorderMode;
  kind: "record" | "replay";
  window: BrowserWindow;
  startedAt: number;
  endedAt: number | null;
  bytes: number;
  nextSeq: number;
  abort: TakeAbort;
  released: boolean;
  stopping: boolean;
  stderrTail: string;
  outputPath: string;
  tempPath: string;
  fd: number | null;
  replaySeconds: number;
  /** Bytes before the first WebM Cluster ID (`null` until it is found). */
  headerPrefix: Buffer | null;
  /** Accumulates early chunks while the first Cluster ID has not appeared. */
  headerAccum: Buffer;
  chunks: ReplayChunk[];
  replayBytes: number;
  maxClipTimer: NodeJS.Timeout | null;
  exited: Promise<number | null>;
  exitedResolve: (code: number | null) => void;
  exitedSettled: boolean;
  stopPromise: Promise<void> | null;
}

let activeTake: ActiveTake | null = null;
let starting = false;
/** Take that installed the session-wide display-media handler, if any. */
let displayHandlerTakeId: string | null = null;

// ── Small helpers ───────────────────────────────────────────────────
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function finiteTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function fileSizeOf(filePath: string): number | null {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
}

function removeFileQuietly(filePath: string): void {
  if (!filePath) return;
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    /* held open, or already gone */
  }
}

function lastLines(text: string, count: number): string {
  return text.trim().split(/\r?\n/).filter(Boolean).slice(-count).join(" ");
}

function noteError(take: ActiveTake, message: string): void {
  take.stderrTail = `${take.stderrTail}\n${message}`.slice(-8_000);
}

// ── Take lifecycle ──────────────────────────────────────────────────
function createTakeAbort(): TakeAbort {
  let reject!: (error: Error) => void;
  const promise = new Promise<never>((_resolve, rejectPromise) => {
    reject = rejectPromise;
  });
  promise.catch(() => {
    /* the race may not be attached when the window dies */
  });
  return { promise, reject };
}

/** Race a media operation against the take dying and an explicit timeout. */
async function awaitTake<T>(
  take: ActiveTake,
  work: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs} ms`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([work, take.abort.promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function raceTake<T>(take: ActiveTake, work: Promise<T>): Promise<T> {
  return Promise.race([work, take.abort.promise]);
}

function closeTakeFile(take: ActiveTake): void {
  if (take.fd === null) return;
  try {
    fs.closeSync(take.fd);
  } catch {
    /* already closed */
  }
  take.fd = null;
}

function clearMaxClipTimer(take: ActiveTake): void {
  if (!take.maxClipTimer) return;
  clearTimeout(take.maxClipTimer);
  take.maxClipTimer = null;
}

function settleExited(take: ActiveTake, code: number | null): void {
  if (take.exitedSettled) return;
  take.exitedSettled = true;
  take.exitedResolve(code);
}

function dropReplayData(take: ActiveTake): void {
  take.headerPrefix = null;
  take.headerAccum = Buffer.alloc(0);
  take.chunks.length = 0;
  take.replayBytes = 0;
}

function releaseTake(take: ActiveTake, removeTemp: boolean): void {
  if (take.released) return;
  take.released = true;
  if (activeTake === take) activeTake = null;
  clearMaxClipTimer(take);
  closeTakeFile(take);
  clearDisplayMediaHandler(take.takeId);
  if (!take.window.isDestroyed()) {
    try {
      take.window.destroy();
    } catch {
      /* already destroyed */
    }
  }
  if (removeTemp && take.tempPath) removeFileQuietly(take.tempPath);
  if (take.kind === "replay") dropReplayData(take);
}

/**
 * The renderer vanished mid-take: resolve `exited` with a non-zero code (unless
 * an intentional stop was already underway) and release the window while
 * keeping a partial recording for the controller to recover.
 */
function failTake(take: ActiveTake, reason: string): void {
  if (take.released) return;
  take.abort.reject(new Error(`[video-capture] ${reason}`));
  noteError(take, reason);
  if (take.endedAt === null) take.endedAt = Date.now();
  closeTakeFile(take);
  settleExited(take, take.stopping ? 0 : 1);
  releaseTake(take, false);
}

function watchTakeWindow(take: ActiveTake): void {
  const onGone = (): void => {
    if (take.released) return;
    console.warn("[video-capture] the capture window went away; ending the take");
    failTake(take, "the capture window went away");
  };
  take.window.on("closed", onGone);
  take.window.webContents.on("render-process-gone", onGone);
}

// ── Display-media handler ───────────────────────────────────────────
/**
 * Answer the capture page's `getDisplayMedia` with the chosen screen (and the
 * Windows loopback mix when game audio is enabled). The handler is global to
 * the session, so it only exists while a take does; every other request is
 * denied outright.
 */
function installDisplayMediaHandler(
  take: ActiveTake,
  source: DesktopCapturerSource,
  loopback: boolean,
): void {
  displayHandlerTakeId = take.takeId;
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (take.released || take.window.isDestroyed()) {
      // Always answer, otherwise Chromium leaves the page's request hanging.
      callback({});
      return;
    }
    if (loopback && request.audioRequested) {
      callback({ video: source, audio: "loopback" });
    } else {
      callback({ video: source });
    }
  });
}

function clearDisplayMediaHandler(takeId?: string): void {
  if (takeId !== undefined) {
    if (displayHandlerTakeId !== takeId) return;
  } else if (displayHandlerTakeId === null) {
    return;
  }
  displayHandlerTakeId = null;
  try {
    session.defaultSession.setDisplayMediaRequestHandler(null);
  } catch (error) {
    console.warn("[video-capture] could not clear the display-media handler:", error);
  }
}

// ── Window / source ─────────────────────────────────────────────────
function createCaptureWindow(): BrowserWindow {
  return new BrowserWindow({
    show: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // A hidden window is throttled by default, which starves the recorder's
      // timers and MediaRecorder stops emitting chunks. The whole take runs
      // hidden, so this has to stay off.
      backgroundThrottling: false,
    },
  });
}

/** Wait for the page to mount `window.__giVideoCapture`. */
async function waitForCapturePage(take: ActiveTake): Promise<void> {
  const deadline = Date.now() + WINDOW_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (take.released || take.window.isDestroyed()) {
      throw new Error("the video capture window closed before it was ready");
    }
    const ready = await take.window.webContents.executeJavaScript(
      'window.__giVideoCaptureReady === true && typeof window.__giVideoCapture === "object"',
      true,
    );
    if (ready === true) return;
    await delay(WINDOW_READY_POLL_MS);
  }
  throw new Error("the video capture window did not become ready");
}

async function pickScreenSource(
  displayId: string | null | undefined,
): Promise<DesktopCapturerSource | null> {
  try {
    // Thumbnails are unused and each one is a full-screen grab; 0×0 skips them.
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 0, height: 0 },
    });
    if (sources.length === 0) return null;
    if (displayId) {
      const wanted = String(displayId);
      const match = sources.find((source) => String(source.display_id ?? "") === wanted);
      if (match) return match;
    }
    return sources[0] ?? null;
  } catch (error) {
    console.warn("[video-capture] could not enumerate screen sources:", error);
    return null;
  }
}

// ── Replay ring buffer ──────────────────────────────────────────────
function startsWithCluster(data: Buffer): boolean {
  return (
    data.length >= 4 &&
    data[0] === CLUSTER_ID[0] &&
    data[1] === CLUSTER_ID[1] &&
    data[2] === CLUSTER_ID[2] &&
    data[3] === CLUSTER_ID[3]
  );
}

function pruneReplayChunks(take: ActiveTake, now: number): void {
  const cutoff = now - (take.replaySeconds + REPLAY_SLACK_SECONDS) * 1_000;
  while (
    take.chunks.length > 1 &&
    (take.chunks[0].at < cutoff || take.replayBytes > MAX_REPLAY_BYTES)
  ) {
    const dropped = take.chunks.shift();
    if (!dropped) break;
    take.replayBytes -= dropped.data.length;
  }
}

function pushReplayChunk(take: ActiveTake, seq: number, data: Buffer, at: number): void {
  if (data.length === 0) return;
  take.chunks.push({ seq, data, at });
  take.replayBytes += data.length;
  pruneReplayChunks(take, at);
}

/**
 * Split the first chunk(s) into the WebM header prefix and the first Cluster.
 * The header prefix (EBML + Segment info) is prepended to every saved replay.
 */
function ingestReplayChunk(take: ActiveTake, seq: number, chunk: Buffer, at: number): void {
  if (take.headerPrefix === null) {
    take.headerAccum =
      take.headerAccum.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([take.headerAccum, chunk]);
    const clusterIndex = take.headerAccum.indexOf(CLUSTER_ID);
    if (clusterIndex < 0) {
      if (take.headerAccum.length > MAX_HEADER_BYTES) {
        throw new Error("[video-capture] invalid WebM stream — no cluster header found");
      }
      return;
    }
    take.headerPrefix = Buffer.from(take.headerAccum.subarray(0, clusterIndex));
    const clusterData = Buffer.from(take.headerAccum.subarray(clusterIndex));
    take.headerAccum = Buffer.alloc(0);
    pushReplayChunk(take, seq, clusterData, at);
    return;
  }
  pushReplayChunk(take, seq, Buffer.from(chunk), at);
}

function saveReplayTake(
  take: ActiveTake,
  destinationPath: string,
  replaySeconds: number,
): { filePath: string; estimatedSeconds: number } {
  if (take.headerPrefix === null || take.chunks.length === 0) {
    throw new Error(
      "the replay buffer has no video data yet — wait a few seconds and try again",
    );
  }
  const wantedSeconds = Math.max(1, Number(replaySeconds) || take.replaySeconds || 1);
  const cutoff = Date.now() - wantedSeconds * 1_000;
  let startIndex = take.chunks.findIndex((chunk) => chunk.at >= cutoff);
  if (startIndex < 0) startIndex = take.chunks.length - 1;
  // Prefer a chunk that starts at a WebM Cluster boundary so the saved clip is
  // decodable from its first frame.
  while (startIndex > 0 && !startsWithCluster(take.chunks[startIndex].data)) {
    startIndex -= 1;
  }
  const kept = take.chunks.slice(startIndex);
  const header = take.headerPrefix;
  const totalBytes =
    header.length + kept.reduce((sum, chunk) => sum + chunk.data.length, 0);
  if (totalBytes <= 0) {
    throw new Error("the replay buffer has no video data yet — wait a few seconds and try again");
  }

  try {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  } catch {
    /* folder may already exist */
  }
  try {
    const fd = fs.openSync(destinationPath, "w");
    try {
      if (header.length > 0) fs.writeSync(fd, header);
      for (const chunk of kept) fs.writeSync(fd, chunk.data);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    removeFileQuietly(destinationPath);
    throw new Error(`the replay clip could not be written — ${messageOf(error)}`);
  }
  const size = fileSizeOf(destinationPath);
  if (size === null || size <= 0) {
    removeFileQuietly(destinationPath);
    throw new Error("the replay clip could not be written — the buffer produced no video data");
  }

  const newest = kept[kept.length - 1];
  const oldest = kept[0];
  const spanSeconds = Math.max(0, (newest.at - oldest.at) / 1_000);
  const estimatedSeconds = Math.min(wantedSeconds, Math.max(spanSeconds, 1));
  return { filePath: destinationPath, estimatedSeconds };
}

// ── Record finalization ─────────────────────────────────────────────
async function finalizeRecord(
  take: ActiveTake,
): Promise<{ filePath: string; sizeBytes: number }> {
  await stopTake(take);
  const size = fileSizeOf(take.tempPath);
  if (size === null || size < 1_024) {
    removeFileQuietly(take.tempPath);
    const detail = lastLines(take.stderrTail, 2);
    throw new Error(
      `the recorder produced no video data${
        detail ? ` — ${detail}` : " — the capture ended before writing any frames"
      }`,
    );
  }
  try {
    fs.mkdirSync(path.dirname(take.outputPath), { recursive: true });
  } catch {
    /* folder may already exist */
  }
  try {
    fs.rmSync(take.outputPath, { force: true });
  } catch {
    /* best effort */
  }
  try {
    fs.renameSync(take.tempPath, take.outputPath);
  } catch {
    fs.copyFileSync(take.tempPath, take.outputPath);
    removeFileQuietly(take.tempPath);
  }
  const finalSize = fileSizeOf(take.outputPath) ?? size;
  return { filePath: take.outputPath, sizeBytes: finalSize };
}

function finalizeRecordSync(take: ActiveTake): string | null {
  clearMaxClipTimer(take);
  closeTakeFile(take);
  settleExited(take, 0);
  releaseTake(take, false);
  const tempSize = fileSizeOf(take.tempPath);
  if (tempSize === null || tempSize <= 0) {
    if (take.tempPath) removeFileQuietly(take.tempPath);
    return null;
  }
  try {
    fs.mkdirSync(path.dirname(take.outputPath), { recursive: true });
  } catch {
    /* folder may already exist */
  }
  try {
    fs.rmSync(take.outputPath, { force: true });
  } catch {
    /* best effort */
  }
  try {
    fs.renameSync(take.tempPath, take.outputPath);
  } catch {
    try {
      fs.copyFileSync(take.tempPath, take.outputPath);
      removeFileQuietly(take.tempPath);
    } catch (error) {
      console.warn("[video-capture] could not promote the recording on quit:", error);
      return null;
    }
  }
  return take.outputPath;
}

// ── Stop / discard ──────────────────────────────────────────────────
/** Stop the renderer and release the window; never rejects. */
function stopTake(take: ActiveTake): Promise<void> {
  if (take.stopPromise) return take.stopPromise;
  if (take.released) return Promise.resolve();
  take.stopping = true;
  const pending = (async () => {
    try {
      if (!take.released && !take.window.isDestroyed()) {
        try {
          await awaitTake(
            take,
            take.window.webContents.executeJavaScript(
              "window.__giVideoCapture.stop()",
              true,
            ),
            STOP_TIMEOUT_MS,
            "video capture stop",
          );
        } catch (error) {
          // Keep what reached the file: a truncated WebM still carries usable
          // video chunks.
          console.warn("[video-capture] the capture page did not stop cleanly:", error);
          noteError(take, messageOf(error));
        }
      }
    } finally {
      if (take.endedAt === null) take.endedAt = Date.now();
      closeTakeFile(take);
      clearMaxClipTimer(take);
      settleExited(take, 0);
      releaseTake(take, false);
    }
  })();
  take.stopPromise = pending;
  return pending;
}

function clearReplayTake(take: ActiveTake): void {
  dropReplayData(take);
  if (take.released) return;
  settleExited(take, 0);
  releaseTake(take, false);
}

function discardTake(take: ActiveTake): void {
  clearMaxClipTimer(take);
  settleExited(take, 1);
  dropReplayData(take);
  releaseTake(take, true);
  if (take.tempPath) removeFileQuietly(take.tempPath);
}

// ── Public API ──────────────────────────────────────────────────────
/** Whether a backend is available on this platform. */
export function mediaRecorderSupported(
  mode: MediaRecorderMode,
): { supported: boolean; reason: string | null } {
  if (mode === "wgc") {
    if (process.platform !== "win32") {
      return {
        supported: false,
        reason: "Windows Graphics Capture is only available on Windows",
      };
    }
    return { supported: true, reason: null };
  }
  return { supported: true, reason: null };
}

/**
 * Start one MediaRecorder take (recording or replay buffer). Throws a clear
 * error when the platform/mode is unsupported or the hidden page cannot start.
 */
export async function startMediaRecorderCapture(
  options: MediaRecorderStartOptions,
): Promise<MediaRecorderHandle> {
  const support = mediaRecorderSupported(options.mode);
  if (!support.supported) {
    throw new Error(support.reason ?? "video capture is not supported on this platform");
  }
  if (activeTake || starting) {
    throw new Error("[video-capture] a video capture take is already running");
  }

  starting = true;
  let take: ActiveTake | null = null;
  try {
    const source = await pickScreenSource(options.displayId);
    if (!source) throw new Error("no screen capture source is available");

    const takeId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const recordMode = options.kind === "record";
    const tempPath = recordMode
      ? path.join(
          path.dirname(options.outputPath),
          `.recording-${Date.now()}-${process.pid}.webm`,
        )
      : "";
    const win = createCaptureWindow();

    let resolveExit!: (code: number | null) => void;
    const exited = new Promise<number | null>((resolve) => {
      resolveExit = resolve;
    });

    take = {
      takeId,
      mode: options.mode,
      kind: options.kind,
      window: win,
      startedAt: 0,
      endedAt: null,
      bytes: 0,
      nextSeq: 0,
      abort: createTakeAbort(),
      released: false,
      stopping: false,
      stderrTail: "",
      outputPath: options.outputPath,
      tempPath,
      fd: null,
      replaySeconds: Math.max(1, options.replaySeconds || 0),
      headerPrefix: null,
      headerAccum: Buffer.alloc(0),
      chunks: [],
      replayBytes: 0,
      maxClipTimer: null,
      exited,
      exitedResolve: resolveExit,
      exitedSettled: false,
      stopPromise: null,
    };
    const activeTakeRef: ActiveTake = take;
    activeTake = activeTakeRef;
    watchTakeWindow(activeTakeRef);

    // Must exist before the page asks, and must not outlive the take.
    const loopback = options.includeGameAudio && process.platform === "win32";
    installDisplayMediaHandler(activeTakeRef, source, loopback);

    await awaitTake(
      activeTakeRef,
      loadRenderer(win, { window: "video-capture" }),
      WINDOW_READY_TIMEOUT_MS,
      "video capture window load",
    );
    await raceTake(activeTakeRef, waitForCapturePage(activeTakeRef));

    if (recordMode) {
      try {
        fs.mkdirSync(path.dirname(tempPath), { recursive: true });
      } catch {
        /* folder may already exist */
      }
      activeTakeRef.fd = fs.openSync(tempPath, "w");
    }

    const payload = JSON.stringify({
      takeId,
      fps: options.fps,
      bitrateKbps: options.bitrateKbps,
      width: options.outputWidth,
      height: options.outputHeight,
      showCursor: options.showCursor,
      includeGameAudio: options.includeGameAudio,
      includeMicrophone: options.includeMicrophone,
      micDevice: options.micDevice,
      container: "webm",
    });
    const started = (await awaitTake(
      activeTakeRef,
      win.webContents.executeJavaScript(
        `window.__giVideoCapture.start(${JSON.stringify(payload)})`,
        true,
      ),
      START_TIMEOUT_MS,
      "video capture start",
    )) as { startedAt?: unknown; mimeType?: unknown } | null;

    const startedAt = Number(started?.startedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0) {
      throw new Error("the capture page returned no start time");
    }
    activeTakeRef.startedAt = startedAt;

    if (recordMode && options.maxClipSeconds > 0) {
      const timer = setTimeout(() => {
        if (activeTakeRef.released || activeTakeRef.stopping) return;
        // Stop the recorder; resolving `exited` lets the controller recover and
        // finalize the clip like any other take ending on its own.
        void stopTake(activeTakeRef);
      }, options.maxClipSeconds * 1_000);
      timer.unref?.();
      activeTakeRef.maxClipTimer = timer;
    }

    const handle: MediaRecorderHandle = {
      backend: "media-recorder",
      kind: activeTakeRef.kind,
      startedAt: activeTakeRef.startedAt,
      outputPath: activeTakeRef.outputPath,
      exited: activeTakeRef.exited,
      get stderrTail(): string {
        return activeTakeRef.stderrTail;
      },
      stop: () => stopTake(activeTakeRef),
      finalize: async () => {
        if (activeTakeRef.kind !== "record") {
          throw new Error("[video-capture] replay buffers are saved with saveReplay, not finalized");
        }
        return finalizeRecord(activeTakeRef);
      },
      saveReplay: async (destinationPath, replaySeconds) => {
        if (activeTakeRef.kind !== "replay") {
          throw new Error("[video-capture] only a replay buffer can be saved");
        }
        return saveReplayTake(activeTakeRef, destinationPath, replaySeconds);
      },
      clearReplay: () => clearReplayTake(activeTakeRef),
      finalizeSync: () =>
        activeTakeRef.kind === "record" ? finalizeRecordSync(activeTakeRef) : null,
      discard: () => discardTake(activeTakeRef),
    };
    return handle;
  } catch (error) {
    if (take) {
      const failedTake = take;
      failedTake.abort.reject(new Error(`[video-capture] ${messageOf(error)}`));
      if (failedTake.endedAt === null) failedTake.endedAt = Date.now();
      settleExited(failedTake, 1);
      releaseTake(failedTake, true);
      if (failedTake.tempPath) removeFileQuietly(failedTake.tempPath);
    }
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    starting = false;
  }
}

/** Append one base64-decoded recorder chunk; rejects unknown/out-of-order ids. */
export function appendMediaRecorderChunk(
  takeId: string,
  seq: number,
  chunk: Uint8Array,
): void {
  const take = activeTake;
  if (!take || take.takeId !== takeId) {
    throw new Error(`[video-capture] unknown take: ${takeId}`);
  }
  if (take.endedAt !== null) {
    throw new Error(`[video-capture] take ${takeId} is already finished`);
  }
  if (take.kind === "record" && take.fd === null) {
    throw new Error(`[video-capture] take ${takeId} is already finished`);
  }
  if (seq !== take.nextSeq) {
    throw new Error(
      `[video-capture] out-of-order chunk ${seq} for ${takeId} (expected ${take.nextSeq})`,
    );
  }
  if (take.kind === "record") {
    if (take.fd === null) throw new Error(`[video-capture] take ${takeId} has no output file`);
    fs.writeSync(take.fd, chunk);
  } else {
    ingestReplayChunk(take, seq, Buffer.from(chunk), Date.now());
  }
  take.bytes += chunk.byteLength;
  take.nextSeq += 1;
}

/**
 * Mark the take complete (the page reports `endedAt` after its final chunk).
 * Unknown ids are ignored: the take may already have been cleaned up.
 */
export function markMediaRecorderComplete(takeId: string, endedAt: number): void {
  const take = activeTake;
  if (!take || take.takeId !== takeId) return;
  if (take.endedAt === null) take.endedAt = finiteTimestamp(endedAt) ?? Date.now();
  closeTakeFile(take);
  // A natural end (OS/user stopped the screen capture or the max-clip timer
  // stopped the page) resolves `exited` so the controller finalizes the clip.
  settleExited(take, 0);
}

// ── Startup / shutdown ──────────────────────────────────────────────
// A take that outlives the app must not keep the hidden window (or the
// session-wide display-media handler) alive during shutdown. Any leftover
// `.recording-*.webm` staging file is swept by the controller's existing
// `.recording-` cleanup.
app.on("before-quit", () => {
  const take = activeTake;
  if (take) {
    clearMaxClipTimer(take);
    closeTakeFile(take);
    settleExited(take, 1);
    releaseTake(take, false);
  } else {
    clearDisplayMediaHandler();
  }
});
