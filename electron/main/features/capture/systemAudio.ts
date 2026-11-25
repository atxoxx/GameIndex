/**
 * Windows system audio ("game audio") through Chromium's loopback capture.
 *
 * ffmpeg's dshow path only records game audio when the machine exposes a
 * loopback endpoint (Stereo Mix, a virtual cable, …) — most machines expose
 * none. Chromium can ask Windows' own audio stack for the default render
 * endpoint instead: `getDisplayMedia({ audio: true })` answered by
 * `setDisplayMediaRequestHandler` with `audio: "loopback"` returns the system
 * mix as a single "System audio" track.
 *
 * The media APIs live in a renderer, so a take owns a hidden `BrowserWindow`
 * that loads the app bundle at `?window=audio-capture`. The page encodes the
 * audio track with `MediaRecorder` (WebM/Opus) and pushes base64 chunks back
 * over the command bridge; this module appends them to
 * `userData/capture/audio/audio-<takeId>.webm`. The recorder later muxes that
 * file with the video take, aligning it with the renderer's `startedAt` anchor.
 *
 * Lifecycle rules:
 *   • one take at a time; a second start while one is active returns null;
 *   • the display-media handler is session-wide, so it is installed only for
 *     the take's lifetime and cleared before the window is destroyed — an idle
 *     app never answers a display-capture request;
 *   • a renderer crash/close drops the take (file included) and unblocks any
 *     pending start/stop instead of leaving the handler installed;
 *   • stale files from a crashed session are swept at app start.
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

const AUDIO_FILE_PREFIX = "audio-";
const AUDIO_FILE_EXTENSION = ".webm";
/** Abandoned take files older than this are deleted at app start. */
export const SYSTEM_AUDIO_STALE_MS = 24 * 60 * 60 * 1_000;

/** How long the hidden page gets to load and install its controller. */
const WINDOW_READY_TIMEOUT_MS = 15_000;
const WINDOW_READY_POLL_MS = 50;
/** `getDisplayMedia` is auto-approved, but the GPU path can still be slow. */
const START_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 10_000;

/** File name for one take. Ids are generated here, but stay path-safe. */
export function systemAudioFileName(takeId: string): string {
  const safe = takeId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  return `${AUDIO_FILE_PREFIX}${safe || "take"}${AUDIO_FILE_EXTENSION}`;
}

/** True when a take file is old enough to be treated as abandoned. */
export function isStaleSystemAudioFile(
  modifiedAtMs: number,
  nowMs: number,
  maxAgeMs: number = SYSTEM_AUDIO_STALE_MS,
): boolean {
  return nowMs - modifiedAtMs > maxAgeMs;
}

/**
 * Signal used to abandon a pending `executeJavaScript` when the hidden window
 * dies. The rejection is always caught once at creation so a take that dies
 * while simply recording does not surface as an unhandled rejection.
 */
interface TakeAbort {
  promise: Promise<never>;
  reject: (error: Error) => void;
}

interface ActiveTake {
  takeId: string;
  /** Absolute path of the WebM/Opus file the chunks are appended to. */
  path: string;
  window: BrowserWindow;
  /** Wall clock from the renderer, taken right after `recorder.start()`. */
  startedAt: number;
  endedAt: number | null;
  bytes: number;
  /** Next chunk sequence number expected from the renderer. */
  nextSeq: number;
  /** Open append handle; `null` once the take is finalized. */
  fd: number | null;
  abort: TakeAbort;
  /** Set once the window/handler/file have been released. */
  released: boolean;
}

let activeTake: ActiveTake | null = null;
let starting = false;
let stopping = false;
let displayHandlerInstalled = false;
/** Last screen-source probe; `null` until the first probe answers. */
let screenSourcesAvailable: boolean | null = null;

// ── Files ───────────────────────────────────────────────────────────
function audioRoot(): string {
  return path.join(app.getPath("userData"), "capture", "audio");
}

function ensureAudioRoot(): string {
  const root = audioRoot();
  fs.mkdirSync(root, { recursive: true });
  return root;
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

function removeFileQuietly(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    /* held open, or already gone */
  }
}

function fileSize(filePath: string): number | null {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function releaseTake(take: ActiveTake, removeFile: boolean): void {
  if (take.released) return;
  take.released = true;
  if (activeTake === take) activeTake = null;
  closeTakeFile(take);
  clearDisplayMediaHandler();
  if (!take.window.isDestroyed()) take.window.destroy();
  if (removeFile) removeFileQuietly(take.path);
}

/** The renderer vanished mid-take: drop the audio, unblock any waiters. */
function failTake(take: ActiveTake, reason: string): void {
  if (take.released) return;
  take.abort.reject(new Error(`[system-audio] ${reason}`));
  releaseTake(take, true);
}

function watchTakeWindow(take: ActiveTake): void {
  const onGone = (): void => {
    if (take.released) return;
    console.warn("[system-audio] the capture window went away; dropping the audio take");
    failTake(take, "the capture window went away");
  };
  take.window.on("closed", onGone);
  take.window.webContents.on("render-process-gone", onGone);
}

// ── Display-media handler ───────────────────────────────────────────
/**
 * Answer the capture page's `getDisplayMedia` with the primary screen plus
 * Windows' loopback mix. The handler is global to the session, so it only
 * exists while a take does; every other request is denied outright.
 */
function installDisplayMediaHandler(
  take: ActiveTake,
  source: DesktopCapturerSource,
): void {
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    if (take.released || take.window.isDestroyed()) {
      // Always answer, otherwise Chromium leaves the page's request hanging.
      callback({});
      return;
    }
    callback({ video: source, audio: "loopback" });
  });
  displayHandlerInstalled = true;
}

function clearDisplayMediaHandler(): void {
  if (!displayHandlerInstalled) return;
  displayHandlerInstalled = false;
  try {
    session.defaultSession.setDisplayMediaRequestHandler(null);
  } catch (error) {
    console.warn("[system-audio] could not clear the display-media handler:", error);
  }
}

// ── Window ──────────────────────────────────────────────────────────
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

/** Wait for the page to mount `window.__giAudioCapture`. */
async function waitForCapturePage(take: ActiveTake): Promise<void> {
  const deadline = Date.now() + WINDOW_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (take.released || take.window.isDestroyed()) {
      throw new Error("the system audio window closed before it was ready");
    }
    const ready = await take.window.webContents.executeJavaScript(
      'window.__giAudioCaptureReady === true && typeof window.__giAudioCapture === "object"',
      true,
    );
    if (ready === true) return;
    await delay(WINDOW_READY_POLL_MS);
  }
  throw new Error("the system audio window did not become ready");
}

async function pickPrimaryScreenSource(): Promise<DesktopCapturerSource | null> {
  try {
    // Thumbnails are unused and each one is a full-screen grab; 0×0 skips them.
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 0, height: 0 },
    });
    screenSourcesAvailable = sources.length > 0;
    return sources[0] ?? null;
  } catch (error) {
    console.warn("[system-audio] could not enumerate screen sources:", error);
    return null;
  }
}

// ── Public API ──────────────────────────────────────────────────────
/**
 * Windows only, and only when the last probe found a screen source. The probe
 * is deliberately NOT warmed at boot (it blocks the browser process on Windows);
 * {@link startSystemAudioCapture} performs the probe on the first take, where
 * the delay is hidden by the recording start.
 */
export function systemAudioSupported(): boolean {
  if (process.platform !== "win32") return false;
  return screenSourcesAvailable !== false;
}

/**
 * Start one loopback take. Returns the renderer's `startedAt` anchor and the
 * file the chunks are being written to, or null when Chromium loopback capture
 * is unavailable (the caller then records video without game audio).
 */
export async function startSystemAudioCapture(): Promise<{
  takeId: string;
  startedAt: number;
  path: string;
} | null> {
  if (process.platform !== "win32") return null;
  if (activeTake || starting || stopping) return null;

  starting = true;
  let take: ActiveTake | null = null;
  try {
    const source = await pickPrimaryScreenSource();
    if (!source) return null;

    const takeId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const filePath = path.join(ensureAudioRoot(), systemAudioFileName(takeId));
    const win = createCaptureWindow();

    take = {
      takeId,
      path: filePath,
      window: win,
      startedAt: 0,
      endedAt: null,
      bytes: 0,
      nextSeq: 0,
      fd: null,
      abort: createTakeAbort(),
      released: false,
    };
    activeTake = take;
    watchTakeWindow(take);
    // Must exist before the page asks, and must not outlive the take.
    installDisplayMediaHandler(take, source);

    await awaitTake(
      take,
      loadRenderer(win, { window: "audio-capture" }),
      WINDOW_READY_TIMEOUT_MS,
      "system audio window load",
    );
    await raceTake(take, waitForCapturePage(take));

    take.fd = fs.openSync(filePath, "w");
    const started = (await awaitTake(
      take,
      win.webContents.executeJavaScript(
        'window.__giAudioCapture.start("' + takeId + '")',
        true,
      ),
      START_TIMEOUT_MS,
      "system audio start",
    )) as { startedAt?: unknown } | null;

    const startedAt = Number(started?.startedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0) {
      throw new Error("the capture page returned no start time");
    }
    take.startedAt = startedAt;
    return { takeId, startedAt, path: filePath };
  } catch (error) {
    console.warn(
      "[system-audio] Chromium loopback capture is unavailable for this take:",
      error,
    );
    if (take) releaseTake(take, true);
    return null;
  } finally {
    starting = false;
  }
}

/**
 * Finish a take: stop the recorder in the page, wait for its last chunk, then
 * tear the window down. Returns null when the take is unknown, already gone, or
 * produced no bytes (a zero-length WebM cannot be muxed).
 */
export async function stopSystemAudioCapture(takeId: string): Promise<{
  path: string;
  startedAt: number;
  endedAt: number;
  bytes: number;
} | null> {
  const take = activeTake;
  if (!take || take.takeId !== takeId || stopping) return null;

  stopping = true;
  try {
    let reported: { endedAt?: unknown } | null = null;
    try {
      reported = (await awaitTake(
        take,
        take.window.webContents.executeJavaScript(
          "window.__giAudioCapture.stop()",
          true,
        ),
        STOP_TIMEOUT_MS,
        "system audio stop",
      )) as { endedAt?: unknown } | null;
    } catch (error) {
      // Keep what reached the disk: a truncated WebM still carries usable
      // audio chunks, and the recorder prefers partial audio over silence.
      console.warn("[system-audio] the capture page did not stop cleanly:", error);
    }

    const endedAt =
      finiteTimestamp(reported?.endedAt) ?? take.endedAt ?? Date.now();
    take.endedAt = endedAt;
    closeTakeFile(take);

    const size = fileSize(take.path);
    const bytes = take.bytes;
    releaseTake(take, false);
    if (size === null || size <= 0) {
      removeFileQuietly(take.path);
      return null;
    }
    return { path: take.path, startedAt: take.startedAt, endedAt, bytes };
  } catch (error) {
    console.warn("[system-audio] could not finish the audio take:", error);
    releaseTake(take, true);
    return null;
  } finally {
    stopping = false;
  }
}

/**
 * Drop a take (and its file) without waiting for the page. Safe to call after
 * {@link stopSystemAudioCapture}: the file for that id is removed either way.
 */
export function discardSystemAudioCapture(takeId: string): void {
  const take = activeTake;
  if (take && take.takeId === takeId) {
    releaseTake(take, true);
    return;
  }
  // A finished take keeps its file until the recorder muxes or drops it.
  removeFileQuietly(path.join(audioRoot(), systemAudioFileName(takeId)));
}

/** Append one base64-decoded recorder chunk; rejects unknown/out-of-order ids. */
export function appendSystemAudioChunk(
  takeId: string,
  seq: number,
  chunk: Uint8Array,
): void {
  const take = activeTake;
  if (!take || take.takeId !== takeId) {
    throw new Error(`[system-audio] unknown take: ${takeId}`);
  }
  if (take.endedAt !== null || take.fd === null) {
    throw new Error(`[system-audio] take ${takeId} is already finished`);
  }
  if (seq !== take.nextSeq) {
    throw new Error(
      `[system-audio] out-of-order chunk ${seq} for ${takeId} (expected ${take.nextSeq})`,
    );
  }
  fs.writeSync(take.fd, chunk);
  take.bytes += chunk.byteLength;
  take.nextSeq += 1;
}

/**
 * Mark the take complete (the page reports `endedAt` after its final chunk).
 * Unknown ids are ignored: the take may already have been cleaned up.
 */
export function markSystemAudioComplete(takeId: string, endedAt: number): void {
  const take = activeTake;
  if (!take || take.takeId !== takeId) return;
  take.endedAt = finiteTimestamp(endedAt) ?? Date.now();
  closeTakeFile(take);
}

function finiteTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/** Remove take files left behind by a crash or a killed session. */
export function cleanStaleSystemAudio(): void {
  try {
    const root = audioRoot();
    if (!fs.existsSync(root)) return;
    const now = Date.now();
    for (const name of fs.readdirSync(root)) {
      if (!name.startsWith(AUDIO_FILE_PREFIX)) continue;
      if (!name.endsWith(AUDIO_FILE_EXTENSION)) continue;
      const filePath = path.join(root, name);
      if (activeTake && activeTake.path === filePath) continue;
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
        if (isStaleSystemAudioFile(stat.mtimeMs, now)) removeFileQuietly(filePath);
      } catch {
        /* vanished, or still being written */
      }
    }
  } catch (error) {
    console.warn("[system-audio] could not clean stale audio files:", error);
  }
}

// ── Startup / shutdown ──────────────────────────────────────────────
void app.whenReady().then(() => {
  // NEVER enumerate screen sources during boot: on Windows
  // `desktopCapturer.getSources()` blocks the browser process for ~0.8 s while
  // it spins up the capture service, which froze the window right as it
  // appeared. `systemAudioSupported()` treats "not probed" as supported, and
  // the real probe happens on the first take (inside startSystemAudioCapture),
  // where the delay is hidden by the recording start.
  //
  // The stale-file sweep is cheap but still deferred so it never competes with
  // the first paint.
  const timer = setTimeout(() => {
    cleanStaleSystemAudio();
  }, 5_000);
  timer.unref?.();
});

// A take that outlives the app must not keep the hidden window (or the
// session-wide display-media handler) alive during shutdown.
app.on("before-quit", () => {
  const take = activeTake;
  if (take) releaseTake(take, true);
  else clearDisplayMediaHandler();
});
