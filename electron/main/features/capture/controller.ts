/**
 * Capture state machine: one manual recording **or** one replay buffer at a
 * time, with the `capture:state` / `capture:clip-saved` events the overlay HUD
 * listens for.
 *
 * Ported from `src-tauri/src/capture/mod.rs`. The controller owns everything
 * the Rust `CaptureController` owned (mutual exclusion, countdown, HUD hiding,
 * clip emission, shutdown cleanup); the encoder lives in `./ffmpeg`.
 *
 * Deviations from the Rust controller, all deliberate:
 *   • recording and the replay buffer stay mutually exclusive: arming the
 *     buffer stops a running take, and starting a take stops the buffer.
 *     A completed take is always emitted as `capture:clip-saved` instead of
 *     being dropped silently (the Rust `start_replay_impl` discarded it).
 *   • the rolling buffer lives under `userData/capture/replay`, not next to the
 *     clips, so a crash cannot leave fake-looking clip files behind.
 *   • if ffmpeg exits on its own (max-clip reached, encoder error) the take is
 *     finalized and reported instead of being leaked as a temp file.
 */
import { Notification, app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { emit } from "../../ipc";
import {
  getOverlaySession,
  getOverlaySettings,
  getOverlayWindow,
  getSessionDisplay,
  overlayCaptureProtectionSupported,
  restoreOverlayPresentation,
  setOverlayCaptureProtection,
} from "../../surfaces/overlay";
import type { VideoCaptureBackend } from "../../surfaces/overlaySettings";
import { resolveCaptureDisplay } from "../../surfaces/overlayCapture";
import {
  availableEncoders,
  cachedCapabilities,
  clearReplayBuffer,
  clipFileName,
  detectCapabilities,
  ffmpegInstalling,
  ffmpegUpdateAvailable,
  fileSizeBytes,
  finalizeRecording,
  finalizeRecordingSync,
  listAudioDevices,
  muxSystemAudio,
  probeAudioDevice,
  probeDurationMs,
  probeMediaInfo,
  runFfmpegHelper,
  saveReplayBuffer,
  setFfmpegPathProvider,
  startRecordingProcess,
  startReplayProcess,
  stopProcess,
  uniqueOutputPath,
  type CaptureHandle,
} from "./ffmpeg";
import { chooseVideoEncoder, isHardwareEncoder, type VideoEncoder } from "./encoders";
import {
  discardSystemAudioCapture,
  startSystemAudioCapture,
  stopSystemAudioCapture,
  systemAudioSupported,
} from "./systemAudio";
import {
  mediaRecorderSupported,
  startMediaRecorderCapture,
  type MediaRecorderHandle,
  type MediaRecorderMode,
} from "./mediaRecorder";
import {
  describeFreeSpace,
  freeBytesAt,
  hasRoomForRecording,
  isLowOnDisk,
} from "./diskGuard";
import {
  clampTrimRange,
  clipThumbKey,
  clipThumbPath,
  thumbnailArgs,
  trimArgs,
  trimmedFileName,
} from "./media";
import { clipFolders, ensureClipFolder, registerClip } from "./library";
import {
  EVENT_CAPTURE_STATE,
  EVENT_CLIP_SAVED,
  type CaptureCapabilities,
  type CaptureConfig,
  type CaptureEngineStatus,
  type ClipInfo,
  type RecordingState,
} from "./types";

setFfmpegPathProvider(() => getOverlaySettings().videoFfmpegPath ?? null);

/** How the HUD was kept out of the footage for one capture. */
interface OverlayExclusion {
  hidden: boolean;
  protected: boolean;
}

/** A running Chromium loopback audio take (game audio without Stereo Mix). */
interface ActiveSystemAudio {
  takeId: string;
  startedAt: number;
  path: string;
}

type CaptureRuntimeHandle = CaptureHandle | MediaRecorderHandle;

function isMediaHandle(handle: CaptureRuntimeHandle): handle is MediaRecorderHandle {
  return "backend" in handle && handle.backend === "media-recorder";
}

async function stopCaptureHandle(handle: CaptureRuntimeHandle): Promise<void> {
  if (isMediaHandle(handle)) await handle.stop();
  else await stopProcess(handle);
}

async function finalizeCaptureHandle(
  handle: CaptureRuntimeHandle,
  caps: CaptureCapabilities,
): Promise<{ filePath: string; sizeBytes: number }> {
  if (isMediaHandle(handle)) return handle.finalize();
  return finalizeRecording(handle, caps);
}

function clearCaptureReplay(handle: CaptureRuntimeHandle): void {
  if (isMediaHandle(handle)) handle.clearReplay();
  else clearReplayBuffer(handle);
}

async function saveReplayFromHandle(
  handle: CaptureRuntimeHandle,
  caps: CaptureCapabilities,
  outputPath: string,
  replaySeconds: number,
): Promise<{ filePath: string; estimatedSeconds: number }> {
  if (isMediaHandle(handle)) return handle.saveReplay(outputPath, replaySeconds);
  const result = await saveReplayBuffer(handle, caps, outputPath, replaySeconds);
  return { filePath: result.filePath, estimatedSeconds: result.estimatedSeconds };
}

type ActiveRecording = {
  kind: "record";
  handle: CaptureRuntimeHandle;
  startedAt: number;
  outputWidth: number;
  outputHeight: number;
  title: string;
  container: CaptureConfig["container"];
  overlay: OverlayExclusion;
  stopping: boolean;
  /** Set when the take is stopped so audio muxing uses the real end. */
  endedAt?: number | null;
  systemAudio?: ActiveSystemAudio | null;
  /** Free-space watchdog while the take runs. */
  watchTimer?: NodeJS.Timeout | null;
  /** Folder whose volume is watched (the clip folder). */
  watchFolder: string;
};

type ActiveReplay = {
  kind: "replay";
  handle: CaptureRuntimeHandle;
  startedAt: number;
  outputWidth: number;
  outputHeight: number;
  title: string;
  replaySeconds: number;
  overlay: OverlayExclusion;
  stopping: boolean;
  /** True when armed automatically on game start (eligible for crash re-arm). */
  autoArmed?: boolean;
  /** How many crash re-arms this buffer chain has used (cap 3). */
  rearmAttempt?: number;
  systemAudio?: ActiveSystemAudio | null;
  watchTimer?: NodeJS.Timeout | null;
  watchFolder: string;
};

type ActiveCapture = ActiveRecording | ActiveReplay;

let active: ActiveCapture | null = null;
let lastError: string | null = null;
let starting = false;
/** Pending manual-record countdown (cancellable via toggleRecording). */
let pendingCountdown: {
  timer: NodeJS.Timeout;
  resolve: (completed: boolean) => void;
} | null = null;
/** Scheduled replay crash re-arm, if any. */
let replayRearmTimer: NodeJS.Timeout | null = null;
const REPLAY_REARM_BACKOFF_MS = [5_000, 15_000, 30_000];
/** Hardware encoders that failed at spawn this session (driver-less builds lie). */
const failedEncoders = new Set<VideoEncoder>();
/** One-shot warning about loopback system audio (module arrives at runtime). */
let systemAudioUnavailableLogged = false;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function evenSize(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded - (rounded % 2);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait out a record countdown; resolves false when cancelled via toggle. */
function waitCountdown(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingCountdown?.timer === timer) pendingCountdown = null;
      resolve(true);
    }, ms);
    timer.unref?.();
    pendingCountdown = { timer, resolve };
  });
}

function cancelCountdown(): boolean {
  if (!pendingCountdown) return false;
  clearTimeout(pendingCountdown.timer);
  const resolve = pendingCountdown.resolve;
  pendingCountdown = null;
  resolve(false);
  return true;
}

function clearReplayRearmTimer(): void {
  if (replayRearmTimer) {
    clearTimeout(replayRearmTimer);
    replayRearmTimer = null;
  }
}

function broadcast(state: RecordingState): void {
  emit(EVENT_CAPTURE_STATE, state);
}

function emptyState(): RecordingState {
  return { recording: false, replayBuffering: false, startedAt: null, durationMs: 0 };
}

function stateSnapshot(): RecordingState {
  if (!active) {
    const state = emptyState();
    if (lastError) state.error = lastError;
    return state;
  }
  const state: RecordingState = {
    recording: active.kind === "record",
    replayBuffering: active.kind === "replay",
    startedAt: active.startedAt,
    durationMs: Math.max(0, Date.now() - active.startedAt),
  };
  if (lastError) state.error = lastError;
  return state;
}

function selectedBackend(): VideoCaptureBackend {
  return getOverlaySettings().videoCaptureBackend ?? "ffmpeg";
}

/**
 * Capabilities for the selected capture backend. Raw ffmpeg probe fields stay
 * on the result so duration probing/thumbnails can still use ffprobe when it
 * happens to be installed; platform support for non-ffmpeg backends comes from
 * the MediaRecorder selector instead.
 */
async function engineCapabilities(): Promise<CaptureCapabilities> {
  const raw = await detectCapabilities();
  const backend = selectedBackend();
  if (backend === "electron") {
    return { ...raw, supported: true, backend: "electron", reason: null };
  }
  if (backend === "wgc") {
    const support = mediaRecorderSupported("wgc");
    return { ...raw, supported: support.supported, backend: "wgc", reason: support.reason };
  }
  return raw;
}

async function ensureSupported(): Promise<CaptureCapabilities> {
  const caps = await engineCapabilities();
  if (!caps.supported) {
    throw new Error(caps.reason ?? "video capture is not supported on this platform");
  }
  return caps;
}

function replayBufferRoot(): string {
  const root = path.join(app.getPath("userData"), "capture", "replay");
  fs.mkdirSync(root, { recursive: true });
  return root;
}

/**
 * The display a recording should capture: the monitor the HUD/game sits on,
 * falling back to the cursor (a borderless game is usually under it) and then
 * the primary display. `gdigrab` wants a physical-pixel rectangle relative to
 * the primary monitor's top-left.
 */
function captureDisplay(): Electron.Display {
  let overlayBounds: { x: number; y: number; width: number; height: number } | null = null;
  try {
    const win = getOverlayWindow();
    if (win) overlayBounds = win.getBounds();
  } catch {
    /* window may be gone */
  }
  return resolveCaptureDisplay({
    sessionDisplay: getSessionDisplay(),
    overlayBounds,
  });
}

/** Register a finished clip in the Reels registry and notify the UI. */
function emitClipSaved(clip: ClipInfo): void {
  try {
    registerClip({
      path: clip.filePath,
      title: clip.fileName,
      gameName: clip.gameTitle,
      gameId: getOverlaySession()?.gameId ?? null,
      kind: clip.kind,
      durationMs: clip.durationMs,
      sizeBytes: fileSizeBytes(clip.filePath),
      createdAt: clip.timestamp,
    });
  } catch (error) {
    console.warn("[capture] could not register the clip:", error);
  }
  emit(EVENT_CLIP_SAVED, clip);
}

// ── Disk-space watchdog ─────────────────────────────────────────────
function clearDiskWatch(capture: ActiveCapture): void {
  if (!capture.watchTimer) return;
  clearInterval(capture.watchTimer);
  capture.watchTimer = null;
}

/**
 * Stop a running take/buffer when the volume is nearly full. The take is
 * finalized (not dropped); the error state explains why it ended.
 */
async function stopForLowDisk(capture: ActiveCapture, free: number | null): Promise<void> {
  const reason = `disk almost full (${describeFreeSpace(free)} free) — capture stopped`;
  try {
    if (capture.kind === "record") await stopRecording();
    else await stopReplay();
  } catch (error) {
    console.warn("[capture] could not stop the capture on low disk:", error);
  }
  lastError = reason;
  broadcast(stateSnapshot());
}

function startDiskWatch(capture: ActiveCapture): void {
  clearDiskWatch(capture);
  capture.watchTimer = setInterval(() => {
    if (active !== capture) {
      clearDiskWatch(capture);
      return;
    }
    const free = freeBytesAt(capture.watchFolder);
    if (!isLowOnDisk(free)) return;
    clearDiskWatch(capture);
    void stopForLowDisk(capture, free);
  }, 20_000);
  capture.watchTimer.unref?.();
}

/**
 * OS-level confirmation that a capture is running when the HUD is hidden
 * (close-to-tray, idle-hidden HUD, "hide while recording"). The tray tooltip is
 * the persistent indicator; this is the moment-of-start cue.
 */
function notifyHiddenCapture(
  kind: "record" | "replay",
  phase: "started" | "stopped" | "failed" = "started",
  detail?: string | null,
): void {
  try {
    const win = getOverlayWindow();
    if (win?.isVisible()) return;
    if (!Notification.isSupported()) return;
    const settings = getOverlaySettings();
    const hotkey = kind === "record" ? settings.videoHotkey : settings.replayHotkey;
    let title: string;
    let body: string;
    if (phase === "failed") {
      title = kind === "record" ? "Recording failed" : "Replay buffer failed";
      body = detail || "See GameIndex capture state for details.";
    } else if (phase === "stopped") {
      title = "Recording saved";
      body = detail ? `Saved ${detail}.` : "Your clip was saved.";
    } else {
      title = kind === "record" ? "Recording started" : "Replay buffer armed";
      body =
        kind === "record"
          ? `Press ${hotkey || "the record hotkey"} to stop and save the clip.`
          : `Press ${hotkey || "the replay hotkey"} to save the last moments.`;
    }
    new Notification({ title, body, silent: true }).show();
  } catch (error) {
    console.warn("[capture] could not show the capture notification:", error);
  }
}

/**
 * Game audio has no explicit device by default. `videoGameAudio` used to
 * silently record nothing in that case; now the first dshow loopback endpoint
 * (Stereo Mix / virtual-audio-capturer / …) is picked automatically. Every
 * candidate is opened for a fraction of a second first: a device that hangs
 * would otherwise stall the whole take before the first frame.
 */
async function resolveGameAudioDevice(
  settings: ReturnType<typeof getOverlaySettings>,
): Promise<string | null> {
  if (!settings.videoGameAudio) return null;
  const explicit = settings.videoAudioDevice?.trim();
  if (explicit) {
    if (await probeAudioDevice(explicit)) return explicit;
    console.warn(`[capture] game-audio device "${explicit}" is unavailable — recording without it`);
    return null;
  }
  try {
    const devices = await listAudioDevices();
    const candidate = devices.output[0]?.id;
    if (!candidate) return null;
    if (await probeAudioDevice(candidate)) return candidate;
    return null;
  } catch (error) {
    console.warn("[capture] could not enumerate loopback devices:", error);
    return null;
  }
}

/** Microphone selection, defaulting to the first capture endpoint. */
async function resolveMicDevice(
  settings: ReturnType<typeof getOverlaySettings>,
): Promise<string | null> {
  if (!settings.videoMicrophone) return null;
  try {
    const explicit = settings.videoMicDevice?.trim();
    const devices = explicit ? null : await listAudioDevices();
    const candidate = explicit || devices?.input[0]?.id || null;
    if (!candidate) return null;
    if (await probeAudioDevice(candidate)) return candidate;
    console.warn(`[capture] microphone "${candidate}" is unavailable — recording without it`);
    return null;
  } catch (error) {
    console.warn("[capture] could not resolve the microphone:", error);
    return null;
  }
}

async function buildConfig(encoders?: Set<string>): Promise<CaptureConfig> {
  const settings = getOverlaySettings();
  const backend = selectedBackend();
  const display = captureDisplay();
  const scale = display.scaleFactor || 1;
  const captureWidth = evenSize(display.size.width * scale);
  const captureHeight = evenSize(display.size.height * scale);
  const resolutionScale = clamp(Number(settings.videoResolutionScale) || 1, 0.25, 1);
  const format = String(settings.videoFormat ?? "mp4").toLowerCase();
  const container = format === "webm" ? "webm" : format === "mkv" ? "mkv" : "mp4";
  const common = {
    fps: clamp(Math.round(Number(settings.videoFps) || 60), 15, 240),
    bitrateKbps: clamp(Math.round(Number(settings.videoBitrateKbps) || 12_000), 1_000, 100_000),
    resolutionScale,
    captureWidth,
    captureHeight,
    offsetX: Math.round(display.bounds.x * scale),
    offsetY: Math.round(display.bounds.y * scale),
    outputWidth: evenSize(captureWidth * resolutionScale),
    outputHeight: evenSize(captureHeight * resolutionScale),
    showCursor: Boolean(settings.videoShowCursor),
    maxClipSeconds: clamp(Math.round(Number(settings.videoMaxClipSeconds) || 0), 0, 86_400),
    replaySeconds: clamp(Math.round(Number(settings.replayBufferSeconds) || 60), 5, 600),
    folder: ensureClipFolder(getOverlaySession()?.name?.trim() || "GameIndex"),
    gameTitle: getOverlaySession()?.name?.trim() || "GameIndex",
    // Linux capture (x11grab/pulse) branches on these in `args.ts`; harmless
    // on Windows/macOS, where `platform` keeps the gdigrab/dshow path.
    platform: process.platform,
    display: process.env.DISPLAY?.trim() || undefined,
  };

  if (backend !== "ffmpeg") {
    // Chromium MediaRecorder always writes WebM; encoder selection and
    // dshow/pulse device probing are ffmpeg-only. The renderer matches the mic
    // by Chromium label and captures game audio via loopback.
    return {
      ...common,
      micDevice: settings.videoMicDevice?.trim() || null,
      gameAudioDevice: null,
      systemAudio: false,
      container: "webm",
      videoEncoder: undefined,
    };
  }

  const videoEncoder =
    encoders && settings.videoHardwareEncoder !== false
      ? chooseVideoEncoder(encoders, container)
      : undefined;
  // Game audio: an explicit dshow device wins; otherwise use Chromium loopback
  // (works without Stereo Mix), and only fall back to a dshow loopback endpoint
  // when loopback capture is unavailable.
  // Mic resolution (device list + probe spawn) is independent of the game
  // audio branch below, so start it now and let the two probes overlap
  // instead of serializing both ffmpeg opens on the recording-start path.
  const micDevicePromise = resolveMicDevice(settings);
  // If the game-audio branch throws first, the awaited return below never
  // runs; keep that early exit from surfacing as an unhandled rejection.
  void micDevicePromise.catch(() => undefined);
  let gameAudioDevice: string | null = null;
  let systemAudio = false;
  if (settings.videoGameAudio) {
    const explicit = settings.videoAudioDevice?.trim();
    if (explicit) {
      gameAudioDevice = (await probeAudioDevice(explicit)) ? explicit : null;
    } else if (systemAudioSupported()) {
      systemAudio = true;
    } else {
      gameAudioDevice = await resolveGameAudioDevice(settings);
    }
  }

  return {
    ...common,
    micDevice: await micDevicePromise,
    gameAudioDevice,
    systemAudio,
    container,
    videoEncoder,
  };
}

/**
 * Keep the HUD out of the footage. Preferred path on Windows 10 2004+ is
 * `setContentProtection` (`WDA_EXCLUDEFROMCAPTURE`): the HUD stays visible with
 * its REC chip, but GDI/DXGI/WGC captures leave it out. When the OS cannot do
 * that — or the user explicitly chose "hide" — the window hides for the take.
 */
function excludeOverlayFromCapture(
  preferProtection: boolean,
  forceHideWhenUnsupported = false,
): OverlayExclusion {
  const win = getOverlayWindow();
  if (!win || win.isDestroyed() || !win.isVisible()) {
    return { hidden: false, protected: false };
  }
  const settings = getOverlaySettings();
  if (settings.videoHideOverlay && !preferProtection) {
    win.hide();
    return { hidden: true, protected: false };
  }
  if (overlayCaptureProtectionSupported()) {
    setOverlayCaptureProtection(true);
    return { hidden: false, protected: true };
  }
  if (settings.videoHideOverlay || forceHideWhenUnsupported) {
    if (forceHideWhenUnsupported && !settings.videoHideOverlay) {
      console.warn(
        "[capture] capture exclusion unsupported — hiding the HUD for the replay buffer so it is not recorded",
      );
    }
    win.hide();
    return { hidden: true, protected: false };
  }
  // No exclusion available: the HUD will appear in the clip. Better than
  // pretending, and only reachable on old Windows builds.
  return { hidden: false, protected: false };
}

function restoreOverlayExclusion(exclusion: OverlayExclusion): void {
  if (exclusion.protected) setOverlayCaptureProtection(false);
  if (!exclusion.hidden) return;
  if (typeof restoreOverlayPresentation === "function") {
    restoreOverlayPresentation();
    return;
  }
  const win = getOverlayWindow();
  if (!win || win.isDestroyed()) return;
  win.showInactive();
  win.setAlwaysOnTop(true, "screen-saver");
}

function restoreOverlay(capture: ActiveCapture): void {
  restoreOverlayExclusion(capture.overlay);
}

function errorState(message: string): RecordingState {
  const state = emptyState();
  state.error = message;
  return state;
}

async function finishRecording(
  recording: ActiveRecording,
  caps: CaptureCapabilities,
): Promise<ClipInfo | null> {
  const endedAt = recording.endedAt ?? Date.now();
  await stopCaptureHandle(recording.handle);
  const audio = recording.systemAudio
    ? await stopSystemAudioCapture(recording.systemAudio.takeId)
    : null;
  recording.systemAudio = null;
  let result: { filePath: string; sizeBytes: number };
  try {
    result = await finalizeCaptureHandle(recording.handle, caps);
  } catch (error) {
    if (isMediaHandle(recording.handle)) recording.handle.discard();
    throw error;
  }
  let filePath = result.filePath;

  if (audio) {
    // The loopback track covers the whole take; slice it onto the video and
    // compensate for the renderer starting a little before/after ffmpeg.
    const videoDurationSec = Math.max(0, (endedAt - recording.startedAt) / 1_000);
    const offsetSec = (audio.startedAt - recording.startedAt) / 1_000;
    const ext = path.extname(filePath);
    const muxed = path.join(path.dirname(filePath), `.muxed-${Date.now()}${ext}`);
    const ok = await muxSystemAudio(caps, filePath, audio.path, muxed, {
      container: recording.container,
      delaySec: Math.max(0, offsetSec),
      trimStartSec: Math.max(0, -offsetSec),
      durationSec: videoDurationSec + 0.5,
    });
    if (ok) {
      try {
        fs.rmSync(filePath, { force: true });
        fs.renameSync(muxed, filePath);
      } catch (error) {
        console.warn("[capture] could not replace the clip with the muxed audio:", error);
        try {
          fs.rmSync(muxed, { force: true });
        } catch {
          /* best effort */
        }
      }
    } else {
      try {
        fs.rmSync(muxed, { force: true });
      } catch {
        /* best effort */
      }
    }
    try {
      fs.rmSync(audio.path, { force: true });
    } catch {
      /* best effort */
    }
  }

  const probed = await probeDurationMs(filePath, caps);
  return {
    filePath,
    fileName: path.basename(filePath),
    gameTitle: recording.title,
    timestamp: Date.now(),
    durationMs: probed ?? Math.max(0, endedAt - recording.startedAt),
    width: recording.outputWidth,
    height: recording.outputHeight,
    kind: "record",
  };
}

/** ffmpeg exited on its own: finalize the take rather than leaking the temp. */
async function recoverRecording(recording: ActiveRecording): Promise<void> {
  clearDiskWatch(recording);
  recording.endedAt = recording.endedAt ?? Date.now();
  // Finalization only needs raw ffmpeg helpers (probe/mux) when present; it
  // must not fail just because the selected backend changed mid-take.
  const caps = await detectCapabilities();
  try {
    const clip = await finishRecording(recording, caps);
    lastError = null;
    broadcast(stateSnapshot());
    if (clip) emitClipSaved(clip);
    notifyHiddenCapture("record", "stopped", clip?.fileName ?? null);
  } catch (error) {
    lastError = messageOf(error);
    broadcast(stateSnapshot());
    notifyHiddenCapture("record", "failed", lastError);
  } finally {
    restoreOverlay(recording);
  }
}

// ── Start with fallbacks ────────────────────────────────────────────
interface TakeVariant {
  encoder?: VideoEncoder;
  withAudio: boolean;
}

/**
 * Encoder/audio combinations to try, best first. Hardware encoders are listed
 * by ffmpeg even when the driver/GPU cannot open them, and a dshow endpoint can
 * fail after its probe, so both need a retry path. Audio-less is preferred to
 * a failed start; software encoding is preferred to no clip.
 */
function takeVariants(config: CaptureConfig): TakeVariant[] {
  const primary = config.videoEncoder;
  const hardware = Boolean(primary && isHardwareEncoder(primary));
  const software: VideoEncoder | undefined = config.container === "webm" ? undefined : "libx264";
  const variants: TakeVariant[] = [];
  const add = (encoder: VideoEncoder | undefined, withAudio: boolean): void => {
    if (variants.some((variant) => variant.encoder === encoder && variant.withAudio === withAudio)) {
      return;
    }
    variants.push({ encoder, withAudio });
  };
  add(primary, true);
  add(primary, false);
  if (hardware) {
    add(software, true);
    add(software, false);
  }
  return variants;
}

function variantConfig(config: CaptureConfig, variant: TakeVariant): CaptureConfig {
  return {
    ...config,
    videoEncoder: variant.encoder,
    micDevice: variant.withAudio ? config.micDevice : null,
    gameAudioDevice: variant.withAudio ? config.gameAudioDevice : null,
  };
}

async function startRecordingWithFallback(
  config: CaptureConfig,
  caps: CaptureCapabilities,
  outputPath: string,
): Promise<{ handle: CaptureHandle; warning: string | null }> {
  let warning: string | null = null;
  let lastErrorValue: unknown = null;
  for (const variant of takeVariants(config)) {
    if (variant.encoder && failedEncoders.has(variant.encoder)) continue;
    try {
      const handle = await startRecordingProcess(
        variantConfig(config, variant),
        caps,
        outputPath,
      );
      return { handle, warning };
    } catch (error) {
      const detail = messageOf(error);
      if (!warning && variant.withAudio && (config.micDevice || config.gameAudioDevice)) {
        warning = detail;
      }
      if (variant.encoder && isHardwareEncoder(variant.encoder)) {
        failedEncoders.add(variant.encoder);
        console.warn(`[capture] ${variant.encoder} failed to start; falling back:`, detail);
      }
      lastErrorValue = error;
    }
  }
  throw lastErrorValue instanceof Error
    ? lastErrorValue
    : new Error(String(lastErrorValue ?? "no usable video encoder"));
}

async function startReplayWithFallback(
  config: CaptureConfig,
  caps: CaptureCapabilities,
  bufferRoot: string,
): Promise<{ handle: CaptureHandle; warning: string | null }> {
  let warning: string | null = null;
  let lastErrorValue: unknown = null;
  for (const variant of takeVariants(config)) {
    if (variant.encoder && failedEncoders.has(variant.encoder)) continue;
    try {
      const handle = await startReplayProcess(variantConfig(config, variant), caps, bufferRoot);
      return { handle, warning };
    } catch (error) {
      const detail = messageOf(error);
      if (!warning && variant.withAudio && (config.micDevice || config.gameAudioDevice)) {
        warning = detail;
      }
      if (variant.encoder && isHardwareEncoder(variant.encoder)) {
        failedEncoders.add(variant.encoder);
        console.warn(`[capture] ${variant.encoder} failed to start the replay buffer:`, detail);
      }
      lastErrorValue = error;
    }
  }
  throw lastErrorValue instanceof Error
    ? lastErrorValue
    : new Error(String(lastErrorValue ?? "no usable video encoder"));
}

/**
 * Start a Chromium MediaRecorder take (electron / wgc). Audio capture can fail
 * after the screen stream is granted (no permission, busy endpoint), so retry
 * without the microphone, then without game audio, before giving up.
 */
async function startMediaRecorderWithFallback(
  config: CaptureConfig,
  settings: ReturnType<typeof getOverlaySettings>,
  backend: MediaRecorderMode,
  kind: "record" | "replay",
  outputPath: string,
): Promise<{ handle: MediaRecorderHandle; warning: string | null }> {
  const display = captureDisplay();
  const attempt = (
    includeGameAudio: boolean,
    includeMicrophone: boolean,
  ): Promise<MediaRecorderHandle> =>
    startMediaRecorderCapture({
      mode: backend,
      kind,
      outputPath,
      displayId: String(display.id),
      fps: config.fps,
      bitrateKbps: config.bitrateKbps,
      outputWidth: config.outputWidth,
      outputHeight: config.outputHeight,
      showCursor: config.showCursor,
      maxClipSeconds: config.maxClipSeconds,
      replaySeconds: config.replaySeconds,
      includeGameAudio,
      includeMicrophone,
      gameAudioDevice: settings.videoAudioDevice?.trim() || null,
      micDevice: settings.videoMicDevice?.trim() || null,
    });

  const wantGameAudio = Boolean(settings.videoGameAudio);
  const wantMicrophone = Boolean(settings.videoMicrophone);
  let lastError: unknown = null;
  try {
    return { handle: await attempt(wantGameAudio, wantMicrophone), warning: null };
  } catch (error) {
    const firstDetail = messageOf(error);
    lastError = error;
    if (wantMicrophone) {
      try {
        return { handle: await attempt(wantGameAudio, false), warning: firstDetail };
      } catch (retryError) {
        lastError = retryError;
      }
    }
    if (wantGameAudio) {
      try {
        return { handle: await attempt(false, false), warning: firstDetail };
      } catch (retryError) {
        lastError = retryError;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "could not start video capture"));
}

// ── Manual recording ────────────────────────────────────────────────
export async function startRecording(): Promise<RecordingState> {
  // Starting while a recording runs is a no-op that reports the live state.
  if (active?.kind === "record") return stateSnapshot();
  if (starting) return stateSnapshot();

  const caps = await ensureSupported();
  const settings = getOverlaySettings();
  if (settings.videoEnabled === false) {
    throw new Error(
      "video capture is disabled — enable it in Settings → Overlay → Video",
    );
  }

  starting = true;
  try {
    // Mutually exclusive with the replay buffer.
    if (active?.kind === "replay") await stopReplay();

    const backend = selectedBackend();
    const config = await buildConfig(backend === "ffmpeg" ? await availableEncoders(caps) : undefined);
    const room = hasRoomForRecording(config.folder);
    if (!room.ok) {
      throw new Error(
        `not enough free disk space in ${config.folder} (${describeFreeSpace(room.free)} free) — free up at least 512 MB`,
      );
    }
    const countdown = clamp(Math.round(Number(settings.videoCountdownMs) || 0), 0, 10_000);
    if (countdown > 0) {
      lastError = null;
      emit(EVENT_CAPTURE_STATE, { ...emptyState(), countdownMs: countdown });
      const completed = await waitCountdown(countdown);
      if (!completed) {
        lastError = null;
        broadcast(emptyState());
        return stateSnapshot();
      }
    }

    // Exclude/hide the HUD before spawning ffmpeg so no startup frame can
    // contain it. Restored below on spawn failure.
    const overlayExclusion = excludeOverlayFromCapture(false);
    const outputPath = uniqueOutputPath(config.folder, clipFileName("record", config.container));
    let started: { handle: CaptureRuntimeHandle; warning: string | null };
    try {
      started =
        backend === "ffmpeg"
          ? await startRecordingWithFallback(config, caps, outputPath)
          : await startMediaRecorderWithFallback(config, settings, backend, "record", outputPath);
    } catch (error) {
      restoreOverlayExclusion(overlayExclusion);
      lastError = messageOf(error);
      broadcast(stateSnapshot());
      notifyHiddenCapture("record", "failed", lastError);
      throw new Error(`could not start recording — ${lastError}`);
    }
    const { handle, warning } = started;

    const recording: ActiveRecording = {
      kind: "record",
      handle,
      startedAt: handle.startedAt,
      outputWidth: config.outputWidth,
      outputHeight: config.outputHeight,
      title: config.gameTitle,
      container: config.container,
      overlay: overlayExclusion,
      stopping: false,
      watchFolder: config.folder,
    };
    active = recording;
    lastError = warning;
    startDiskWatch(recording);

    if (config.systemAudio) {
      const take = await startSystemAudioCapture();
      if (take) recording.systemAudio = take;
      else if (!systemAudioUnavailableLogged) {
        systemAudioUnavailableLogged = true;
        console.warn("[capture] system audio could not start — recording without game audio");
      }
    }

    void handle.exited.then((code) => {
      if (recording.stopping || active !== recording) return;
      active = null;
      if (code !== 0) {
        const tail = handle.stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ");
        if (tail) lastError = tail;
      }
      void recoverRecording(recording);
    });

    const state = stateSnapshot();
    broadcast(state);
    notifyHiddenCapture("record");
    return state;
  } finally {
    starting = false;
  }
}

export async function stopRecording(): Promise<ClipInfo | null> {
  const recording = active?.kind === "record" ? active : null;
  if (!recording) return null;
  // Stop the active handle regardless of which backend is selected now;
  // raw ffmpeg capabilities only power optional probe/mux helpers.
  const caps = await detectCapabilities();

  recording.stopping = true;
  recording.endedAt = Date.now();
  active = null;
  clearDiskWatch(recording);
  try {
    const clip = await finishRecording(recording, caps);
    lastError = null;
    broadcast(stateSnapshot());
    if (clip) emitClipSaved(clip);
    notifyHiddenCapture("record", "stopped", clip?.fileName ?? null);
    return clip;
  } catch (error) {
    lastError = messageOf(error);
    broadcast(stateSnapshot());
    notifyHiddenCapture("record", "failed", lastError);
    throw new Error(`could not finalize the recording — ${lastError}`);
  } finally {
    restoreOverlay(recording);
  }
}

export async function toggleRecording(): Promise<RecordingState> {
  if (active?.kind === "record") {
    await stopRecording();
    return stateSnapshot();
  }
  // A second toggle during the pre-record countdown cancels the take and
  // broadcasts the idle state instead of starting anyway.
  if (pendingCountdown) {
    cancelCountdown();
    lastError = null;
    broadcast(emptyState());
    return emptyState();
  }
  return startRecording();
}

// ── Replay buffer ───────────────────────────────────────────────────
interface StartReplayOptions {
  /** Armed automatically on game start (eligible for crash re-arm with backoff). */
  autoArmed?: boolean;
  /** Internal: re-arm attempt index carried across crash restarts. */
  attempt?: number;
}

export async function startReplay(options?: StartReplayOptions): Promise<RecordingState> {
  if (active?.kind === "replay") return stateSnapshot();
  if (starting) return stateSnapshot();

  const caps = await ensureSupported();
  const settings = getOverlaySettings();
  if (settings.videoEnabled === false) {
    throw new Error(
      "video capture is disabled — enable it in Settings → Overlay → Video",
    );
  }

  // A manual start resets the crash re-arm chain and cancels any pending
  // re-arm; internal re-arm calls carry autoArmed + attempt through.
  if (!options?.autoArmed) clearReplayRearmTimer();
  starting = true;
  try {
    if (active?.kind === "record") await stopRecording();

    const backend = selectedBackend();
    const baseConfig = await buildConfig(
      backend === "ffmpeg" ? await availableEncoders(caps) : undefined,
    );
    const config: CaptureConfig = {
      ...baseConfig,
      container: backend === "ffmpeg" ? "mp4" : "webm",
    };
    const room = hasRoomForRecording(config.folder);
    if (!room.ok) {
      throw new Error(
        `not enough free disk space (${describeFreeSpace(room.free)} free) — free up at least 512 MB`,
      );
    }
    // Exclude/hide before spawning ffmpeg. Prefer content protection so the
    // HUD stays visible; when protection is unsupported a replay buffer
    // would otherwise record the HUD for minutes, so hide it regardless.
    const overlayExclusion = excludeOverlayFromCapture(true, true);
    let started: { handle: CaptureRuntimeHandle; warning: string | null };
    try {
      started =
        backend === "ffmpeg"
          ? await startReplayWithFallback(config, caps, replayBufferRoot())
          : await startMediaRecorderWithFallback(config, settings, backend, "replay", "");
    } catch (error) {
      restoreOverlayExclusion(overlayExclusion);
      lastError = messageOf(error);
      broadcast(errorState(lastError));
      notifyHiddenCapture("replay", "failed", lastError);
      throw new Error(`could not start the replay buffer — ${lastError}`);
    }
    const { handle, warning } = started;

    const replay: ActiveReplay = {
      kind: "replay",
      handle,
      startedAt: handle.startedAt,
      outputWidth: config.outputWidth,
      outputHeight: config.outputHeight,
      title: config.gameTitle,
      replaySeconds: config.replaySeconds,
      overlay: overlayExclusion,
      stopping: false,
      autoArmed: Boolean(options?.autoArmed),
      rearmAttempt: options?.attempt ?? 0,
      watchFolder: config.folder,
    };
    active = replay;
    lastError = warning;
    startDiskWatch(replay);

    if (config.systemAudio) {
      const take = await startSystemAudioCapture();
      if (take) replay.systemAudio = take;
      else if (!systemAudioUnavailableLogged) {
        systemAudioUnavailableLogged = true;
        console.warn("[capture] system audio could not start — buffering without game audio");
      }
    }

    void handle.exited.then(async () => {
      if (replay.stopping || active !== replay) return;
      active = null;
      clearDiskWatch(replay);
      const audio = replay.systemAudio
        ? await stopSystemAudioCapture(replay.systemAudio.takeId)
        : null;
      replay.systemAudio = null;
      if (audio) {
        try {
          fs.rmSync(audio.path, { force: true });
        } catch {
          /* best effort */
        }
      }
      clearCaptureReplay(replay.handle);
      const detail = replay.handle.stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ");
      lastError = detail || "the replay buffer stopped unexpectedly";
      notifyHiddenCapture("replay", "failed", lastError);
      restoreOverlay(replay);
      broadcast(stateSnapshot());
      // Auto-armed buffers re-arm after an encoder crash with backoff
      // (5s/15s/30s, capped at 3 attempts) instead of dying silently.
      const attempt = replay.rearmAttempt ?? 0;
      if (replay.autoArmed && attempt < REPLAY_REARM_BACKOFF_MS.length) {
        clearReplayRearmTimer();
        const backoff = REPLAY_REARM_BACKOFF_MS[attempt];
        replayRearmTimer = setTimeout(() => {
          replayRearmTimer = null;
          void startReplay({ autoArmed: true, attempt: attempt + 1 }).catch((error) => {
            lastError = messageOf(error);
            broadcast(errorState(lastError));
          });
        }, backoff);
        replayRearmTimer.unref?.();
      }
    });

    const state = stateSnapshot();
    broadcast(state);
    notifyHiddenCapture("replay");
    return state;
  } finally {
    starting = false;
  }
}

export async function stopReplay(): Promise<RecordingState> {
  clearReplayRearmTimer();
  const replay = active?.kind === "replay" ? active : null;
  if (!replay) {
    broadcast(stateSnapshot());
    return stateSnapshot();
  }

  replay.stopping = true;
  active = null;
  clearDiskWatch(replay);
  const audio = replay.systemAudio
    ? await stopSystemAudioCapture(replay.systemAudio.takeId)
    : null;
  replay.systemAudio = null;
  if (audio) {
    try {
      fs.rmSync(audio.path, { force: true });
    } catch {
      /* best effort */
    }
  }
  await stopCaptureHandle(replay.handle);
  clearCaptureReplay(replay.handle);
  restoreOverlay(replay);
  lastError = null;
  broadcast(stateSnapshot());
  return stateSnapshot();
}

export async function saveReplay(): Promise<ClipInfo | null> {
  const replay = active?.kind === "replay" ? active : null;
  if (!replay) return null;
  // Like stopRecording, saving must follow the active handle even if Settings
  // switched engines while the buffer was armed.
  const caps = await detectCapabilities();

  const mediaHandle = isMediaHandle(replay.handle);
  const saveRequestedAt = Date.now();
  const folder = ensureClipFolder(replay.title);
  const outputPath = uniqueOutputPath(
    folder,
    clipFileName("replay", mediaHandle ? "webm" : "mp4"),
  );
  let result: { filePath: string; estimatedSeconds: number };
  try {
    result = await saveReplayFromHandle(replay.handle, caps, outputPath, replay.replaySeconds);
  } catch (error) {
    lastError = messageOf(error);
    broadcast(stateSnapshot());
    notifyHiddenCapture("replay", "failed", lastError);
    throw error;
  }

  const probed = await probeDurationMs(result.filePath, caps);
  if (replay.systemAudio && !mediaHandle) {
    // The saved window ends at the moment the save was requested; slice the
    // loopback track to the same wall-clock span.
    const durationSec = (probed ?? Math.min(replay.replaySeconds, result.estimatedSeconds) * 1_000) / 1_000;
    const sliceStartSec = Math.max(
      0,
      (saveRequestedAt - durationSec * 1_000 - replay.systemAudio.startedAt) / 1_000,
    );
    const muxed = path.join(folder, `.replay-audio-${Date.now()}.mp4`);
    const ok = await muxSystemAudio(caps, result.filePath, replay.systemAudio.path, muxed, {
      container: "mp4",
      trimStartSec: sliceStartSec,
      durationSec,
    });
    if (ok) {
      try {
        fs.rmSync(result.filePath, { force: true });
        fs.renameSync(muxed, result.filePath);
      } catch (error) {
        console.warn("[capture] could not attach system audio to the replay:", error);
        try {
          fs.rmSync(muxed, { force: true });
        } catch {
          /* best effort */
        }
      }
    } else {
      try {
        fs.rmSync(muxed, { force: true });
      } catch {
        /* best effort */
      }
    }
  }

  const clip: ClipInfo = {
    filePath: result.filePath,
    fileName: path.basename(result.filePath),
    gameTitle: replay.title,
    timestamp: Date.now(),
    durationMs:
      probed ?? Math.min(replay.replaySeconds, result.estimatedSeconds) * 1_000,
    width: replay.outputWidth,
    height: replay.outputHeight,
    kind: "replay",
  };
  lastError = null;
  broadcast(stateSnapshot());
  emitClipSaved(clip);
  return clip;
}

// ── Clip library helpers (HUD thumbnails, trim, test takes) ─────────
const THUMB_MAX_WIDTH = 480;

function thumbCacheDir(): string {
  return path.join(app.getPath("userData"), "capture", "thumbs");
}

interface ClipDetails {
  path: string;
  durationMs: number;
  width: number;
  height: number;
  sizeBytes: number | null;
  createdAt: number;
}

/** Duration/size/dimensions for a saved clip (used by the trim UI). */
export async function getClipDetails(filePath: string): Promise<ClipDetails | null> {
  const input = String(filePath ?? "");
  if (!input || !fs.existsSync(input)) return null;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(input);
  } catch {
    return null;
  }
  const caps = await detectCapabilities();
  const info = await probeMediaInfo(caps, input);
  return {
    path: input,
    durationMs: info.durationMs ?? 0,
    width: info.width ?? 0,
    height: info.height ?? 0,
    sizeBytes: info.sizeBytes ?? stat.size,
    createdAt: Math.round(stat.mtimeMs),
  };
}

/**
 * One cached JPEG thumbnail per clip revision, as a data URL. The cache key
 * includes mtime+size so a trimmed/overwritten clip refreshes automatically.
 */
export async function getClipThumbnail(
  filePath: string,
): Promise<{ path: string; thumbnail: string | null; error?: string }> {
  const input = String(filePath ?? "");
  try {
    const caps = await detectCapabilities();
    if (!caps.supported) {
      return { path: input, thumbnail: null, error: caps.reason ?? "video capture is not supported" };
    }
    if (!input || !fs.existsSync(input)) return { path: input, thumbnail: null, error: "clip not found" };
    const stat = fs.statSync(input);
    const key = clipThumbKey(input, stat.mtimeMs, stat.size);
    const cachePath = clipThumbPath(thumbCacheDir(), key);
    if (!fs.existsSync(cachePath)) {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      const temp = `${cachePath}.${process.pid}.jpg`;
      const result = await runFfmpegHelper(
        caps,
        thumbnailArgs(input, temp, 1_000, THUMB_MAX_WIDTH),
        30_000,
      );
      if (!result.ok || !fs.existsSync(temp)) {
        try {
          fs.rmSync(temp, { force: true });
        } catch {
          /* best effort */
        }
        return { path: input, thumbnail: null, error: result.stderr || "thumbnail generation failed" };
      }
      try {
        fs.renameSync(temp, cachePath);
      } catch {
        // Another request won the race (or the file appeared): use the winner.
        try {
          fs.rmSync(temp, { force: true });
        } catch {
          /* best effort */
        }
      }
    }
    const bytes = fs.readFileSync(cachePath);
    return { path: input, thumbnail: `data:image/jpeg;base64,${bytes.toString("base64")}` };
  } catch (error) {
    return { path: input, thumbnail: null, error: messageOf(error) };
  }
}

interface TrimClipRequest {
  path?: string;
  startMs?: number;
  endMs?: number;
  reencode?: boolean;
}

/** Cut a saved clip into a new file, register it and report it. */
export async function trimClip(request: TrimClipRequest): Promise<ClipInfo> {
  // Trimming is always ffmpeg; it must not depend on the selected recording backend.
  const caps = await detectCapabilities();
  if (!caps.supported) {
    throw new Error(caps.reason ?? "video capture is not supported on this platform");
  }
  const input = String(request.path ?? "");
  if (!input || !fs.existsSync(input)) throw new Error("clip not found");
  const details = await getClipDetails(input);
  const durationMs = details?.durationMs ?? 0;
  if (!durationMs) throw new Error("could not read the clip duration");
  const range = clampTrimRange({ startMs: request.startMs, endMs: request.endMs }, durationMs);
  if (range.endMs - range.startMs < 250) throw new Error("select at least 0.25 s to keep");

  const ext = path.extname(input).slice(1).toLowerCase();
  const container = ext === "webm" ? "webm" : ext === "mkv" ? "mkv" : "mp4";
  const fileName = trimmedFileName(input, (name) =>
    fs.existsSync(path.join(path.dirname(input), name)),
  );
  const outputPath = path.join(path.dirname(input), fileName);

  const run = (reencode: boolean) =>
    runFfmpegHelper(caps, trimArgs(input, outputPath, range, { container, reencode }), 180_000);
  let result = await run(Boolean(request.reencode));
  if (!result.ok && !request.reencode) {
    // Copy cutting can fail at a non-keyframe boundary; a re-encode always works.
    try {
      fs.rmSync(outputPath, { force: true });
    } catch {
      /* best effort */
    }
    result = await run(true);
  }
  if (!result.ok) {
    throw new Error(`the clip could not be trimmed — ${result.stderr || "ffmpeg failed"}`);
  }
  const info = await probeMediaInfo(caps, outputPath);
  const clip: ClipInfo = {
    filePath: outputPath,
    fileName,
    gameTitle: getOverlaySession()?.name?.trim() || "GameIndex",
    timestamp: Date.now(),
    durationMs: info.durationMs ?? Math.round(range.endMs - range.startMs),
    width: info.width ?? details?.width ?? 0,
    height: info.height ?? details?.height ?? 0,
    kind: "trim",
  };
  emitClipSaved(clip);
  return clip;
}

/**
 * Record a short clip for the Settings "Test recording" button. Refuses while a
 * real take/buffer is active so a test can never interrupt gameplay capture.
 */
export async function recordTestClip(seconds?: number): Promise<ClipInfo | null> {
  if (active) throw new Error("stop the current recording or replay buffer first");
  const waitMs = clamp(Math.round((Number(seconds) || 5) * 1_000), 1_000, 30_000);
  await startRecording();
  await delay(waitMs);
  return stopRecording();
}

/** Finalize a recording / disarm the buffer when the tracked game exits. */
export async function stopForSessionEnd(): Promise<void> {
  cancelCountdown();
  const capture = active;
  if (!capture) return;
  try {
    if (capture.kind === "record") await stopRecording();
    else await stopReplay();
  } catch (error) {
    console.warn("[capture] could not stop the capture on session end:", error);
  }
}

// ── Queries ─────────────────────────────────────────────────────────
/** Current state; a missing encoder is reported through `error`. */
export async function getCaptureState(): Promise<RecordingState> {
  const caps = await engineCapabilities();
  if (!caps.supported) return errorState(caps.reason ?? "video capture is not supported");
  return stateSnapshot();
}

export async function captureIsSupported(): Promise<boolean> {
  const caps = await engineCapabilities();
  return caps.supported;
}

export async function captureCapabilities(): Promise<CaptureCapabilities> {
  return engineCapabilities();
}


/** Full recorder status for the Settings → Overlay  Video engine card. */
export async function captureEngineStatus(): Promise<CaptureEngineStatus> {
  const backend = selectedBackend();
  const caps = await engineCapabilities();
  // Keep the raw ffmpeg probe around for the optional encoder/update fields.
  const raw = backend === "ffmpeg" ? caps : await detectCapabilities();
  const platform =
    process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : process.platform === "darwin"
          ? "macos"
          : "other";
  const settings = getOverlaySettings();
  const format = String(settings.videoFormat ?? "mp4").toLowerCase();
  const container: CaptureConfig["container"] =
    format === "webm" ? "webm" : format === "mkv" ? "mkv" : "mp4";
  const encoders =
    raw.supported && raw.ffmpeg ? await availableEncoders(raw) : new Set<string>();
  return {
    ...caps,
    ffmpegSupported: raw.supported,
    platform,
    installing: ffmpegInstalling(),
    captureExclusion: overlayCaptureProtectionSupported(),
    systemAudio: systemAudioSupported(),
    hardwareEncoder: raw.supported ? chooseVideoEncoder(encoders, container) : null,
    updateAvailable: raw.supported ? ffmpegUpdateAvailable() : false,
  };
}

// ── Shutdown ────────────────────────────────────────────────────────
/**
 * Remove staging files and replay buffers left behind by a crashed session.
 * Windows refuses to delete files an orphaned encoder still holds open, so a
 * live process is never disturbed — only abandoned files are reclaimed.
 */
function cleanAbandonedWork(now: number): void {
  try {
    const cutoff = now - 6 * 60 * 60 * 1_000;
    for (const folder of clipFolders()) {
      if (!fs.existsSync(folder)) continue;
      for (const name of fs.readdirSync(folder)) {
        if (!name.startsWith(".recording-")) continue;
        const file = path.join(folder, name);
        try {
          if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
        } catch {
          /* still open, or vanished */
        }
      }
    }
  } catch (error) {
    console.warn("[capture] could not clean stale staging files:", error);
  }

  try {
    const root = path.join(app.getPath("userData"), "capture", "replay");
    if (!fs.existsSync(root)) return;
    const cutoff = now - 24 * 60 * 60 * 1_000;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("buffer-")) continue;
      const dir = path.join(root, entry.name);
      try {
        if (fs.statSync(dir).mtimeMs < cutoff) fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* a live buffer holds its segments open */
      }
    }
  } catch (error) {
    console.warn("[capture] could not clean stale replay buffers:", error);
  }
}

void app.whenReady().then(() => cleanAbandonedWork(Date.now()));

/**
 * Kill the encoder and finalize the file before the process table is torn
 * down. Called from `before-quit`; the remux runs synchronously because the
 * event loop will not survive another tick of async work.
 */
export function stopAllOnQuit(): void {
  clearReplayRearmTimer();
  cancelCountdown();
  const capture = active;
  active = null;
  if (!capture) return;
  capture.stopping = true;
  clearDiskWatch(capture);
  if (capture.systemAudio) {
    discardSystemAudioCapture(capture.systemAudio.takeId);
    capture.systemAudio = null;
  }
  const handle = capture.handle;
  if (isMediaHandle(handle)) {
    // MediaRecorder takes have no child process; the synchronous path closes
    // the temp file, tears down the hidden window and promotes the recording.
    if (capture.kind === "record") {
      try {
        handle.finalizeSync();
      } catch (error) {
        console.error("[capture] could not finalize the recording on quit:", error);
      }
    } else {
      handle.clearReplay();
    }
    restoreOverlay(capture);
    return;
  }
  try {
    handle.child.kill();
  } catch {
    /* already gone */
  }
  if (handle.pruneTimer) {
    clearInterval(handle.pruneTimer);
    handle.pruneTimer = null;
  }
  if (capture.kind === "record") {
    try {
      finalizeRecordingSync(handle, cachedCapabilities());
    } catch (error) {
      console.error("[capture] could not finalize the recording on quit:", error);
    }
  } else {
    clearReplayBuffer(handle);
  }
  restoreOverlay(capture);
}

app.on("before-quit", stopAllOnQuit);
