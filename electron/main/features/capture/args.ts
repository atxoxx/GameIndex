/**
 * Pure argv builders for the ffmpeg recorder.
 *
 * Split out of `ffmpeg.ts` so the command line — the part that silently breaks
 * a capture when it is wrong — is testable without Electron, a real encoder or
 * a desktop session. Every array here is spawned with `shell: false`.
 */
import { videoEncoderArgs, type VideoEncoder } from "./encoders";
import fs from "node:fs";
import path from "node:path";
import type { CaptureConfig, CaptureContainer } from "./types";

/** Wall-clock format used by the Rust recorder: `YYYYMMDD_HHMMSS`. */
export function stamp(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function clipFileName(kind: "record" | "replay", container: CaptureContainer): string {
  const prefix = kind === "record" ? "Record" : "Replay";
  return `${prefix}_${stamp()}.${container}`;
}

export function uniqueOutputPath(folder: string, fileName: string): string {
  const ext = path.extname(fileName);
  const base = fileName.slice(0, fileName.length - ext.length);
  let candidate = path.join(folder, fileName);
  let suffix = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(folder, `${base}_${suffix}${ext}`);
    suffix += 1;
  }
  return candidate;
}

export function even(value: number): number {
  const rounded = Math.round(value);
  return Math.max(2, rounded - (rounded % 2));
}

/**
 * Names that look like a playback loopback endpoint rather than a mic.
 * Deliberately specific: "virtual audio" alone matched *microphones* exposed by
 * a virtual audio driver (e.g. "Headset Microphone (Oculus Virtual Audio
 * Device)"), which then got auto-picked as game audio and stalled the encoder.
 */
const LOOPBACK_HINTS =
  /stereo mix|what u hear|wave out|loopback|virtual-audio-capturer|virtual audio cable|vb-audio|voicemeeter|cable output|sound mapper/i;
/** Capture-side endpoints; never treat these as game audio even if virtual. */
const CAPTURE_ENDPOINT_HINTS = /\bmic(rophone)?\b|headset|camera|webcam|capture/i;

/** Is this dshow endpoint a plausible system-audio loopback? */
export function isLoopbackEndpointName(name: string): boolean {
  return LOOPBACK_HINTS.test(name) && !CAPTURE_ENDPOINT_HINTS.test(name);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Unique audio endpoints in input order: microphone first, then game audio. */
export function audioDevices(config: CaptureConfig): string[] {
  const devices: string[] = [];
  for (const device of [config.micDevice, config.gameAudioDevice]) {
    if (device && !devices.includes(device)) devices.push(device);
  }
  return devices.slice(0, 2);
}

/** Platform the capture args are built for (explicit config wins over host). */
export function capturePlatform(config: CaptureConfig): NodeJS.Platform {
  return config.platform ?? process.platform;
}

/** True when this config drives the Linux (x11grab/pulse) capture path. */
export function isLinuxCapture(config: CaptureConfig): boolean {
  return capturePlatform(config) === "linux";
}

/**
 * X11 display string for Linux capture: explicit config, then `$DISPLAY`,
 * then `:0`. Pure when `env` is supplied (tests).
 */
export function x11Display(
  config: CaptureConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return config.display?.trim() || env.DISPLAY?.trim() || ":0";
}

/**
 * Normalize a configured audio device into a bare PulseAudio source name.
 * Stored values may still carry dshow-style quoting or an `audio=` prefix
 * from Windows-era settings; PulseAudio names are bare
 * (`alsa_output.…analog-stereo.monitor`, `@DEFAULT_MONITOR@`, …).
 */
export function pulseDeviceName(device: string): string {
  let name = device.trim();
  if (name.toLowerCase().startsWith("audio=")) name = name.slice("audio=".length).trim();
  if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) {
    name = name.slice(1, -1).trim();
  }
  return name;
}

/** True when the Linux VAAPI encoder needs its device + hwupload plumbing. */
function usesVaapi(config: CaptureConfig): boolean {
  return isLinuxCapture(config) && config.videoEncoder === "h264_vaapi";
}

/**
 * The video + audio inputs. On Windows `gdigrab` is given the physical
 * rectangle of the display the game/HUD is on, so a multi-monitor desktop
 * records the right screen instead of always the primary one; on Linux
 * `x11grab` takes the same rectangle as `-video_size` plus a
 * `<display>+<x>,<y>` offset in the input URL.
 *
 * No `-thread_queue_size`: ffmpeg 9 made it an output-only muxer option, and
 * passing it before an input (`-i desktop` / `audio=…`) fails the whole spawn
 * with "Option thread_queue_size … cannot be applied to input url". The old
 * input-side hint is not worth breaking current ffmpeg builds for.
 */
export function buildInputArgs(config: CaptureConfig): string[] {
  if (isLinuxCapture(config)) {
    const args: string[] = [];
    // VAAPI encode needs its render device created before the first input;
    // the matching `format=nv12,hwupload` video filter lives in `streamArgs`.
    if (usesVaapi(config)) args.push("-vaapi_device", "/dev/dri/renderD128");
    args.push(
      "-f",
      "x11grab",
      "-framerate",
      String(config.fps),
      "-video_size",
      `${even(config.captureWidth)}x${even(config.captureHeight)}`,
      "-i",
      `${x11Display(config)}+${Math.round(config.offsetX)},${Math.round(config.offsetY)}`,
    );
    // Input #1 (and #2) are the PulseAudio sources; `audioCountFor` counts
    // them in this exact order. No `-draw_mouse`: x11grab has no equivalent
    // option — the cursor follows the X server's grab settings.
    for (const device of audioDevices(config)) {
      const source = pulseDeviceName(device);
      if (source) args.push("-f", "pulse", "-i", source);
    }
    return args;
  }
  const args = [
    "-f",
    "gdigrab",
    "-framerate",
    String(config.fps),
    "-draw_mouse",
    config.showCursor ? "1" : "0",
    "-offset_x",
    String(Math.round(config.offsetX)),
    "-offset_y",
    String(Math.round(config.offsetY)),
    "-video_size",
    `${even(config.captureWidth)}x${even(config.captureHeight)}`,
    "-i",
    "desktop",
  ];
  // Input #1 (and #2) are the dshow audio endpoints; `audioCountFor` counts
  // them in this exact order.
  for (const device of audioDevices(config)) {
    args.push("-f", "dshow", "-i", `audio=${device}`);
  }
  return args;
}

export function videoCodecArgs(config: CaptureConfig): string[] {
  const encoder: VideoEncoder =
    config.videoEncoder ??
    (config.container === "webm" ? "libvpx-vp9" : "libx264");
  return videoEncoderArgs(
    {
      bitrateKbps: config.bitrateKbps,
      fps: config.fps,
      container: config.container,
    },
    encoder,
  );
}

export function audioCodecArgs(config: CaptureConfig): string[] {
  return config.container === "webm"
    ? ["-c:a", "libopus", "-b:a", "160k"]
    : ["-c:a", "aac", "-b:a", "160k"];
}

export function scaleFilter(config: CaptureConfig): string | null {
  if (config.resolutionScale >= 0.999) return null;
  const scale = config.resolutionScale.toFixed(3);
  return `scale=trunc(iw*${scale}/2)*2:trunc(ih*${scale}/2)*2,setsar=1`;
}

/** Video/audio filter graph plus the stream maps for the chosen inputs. */
export function streamArgs(config: CaptureConfig, audioCount: number): string[] {
  const scale = scaleFilter(config);
  // VAAPI consumes hardware surfaces: convert + upload after any software
  // scale (or alone on an unscaled take) so the encoder never sees
  // system-memory frames. Off the VAAPI path `filter` is exactly `scale`.
  const filter = usesVaapi(config)
    ? [scale, "format=nv12,hwupload"].filter(Boolean).join(",")
    : scale;
  const args: string[] = [];
  if (audioCount === 2) {
    const graph: string[] = [];
    if (filter) graph.push(`[0:v]${filter}[vout]`);
    graph.push("[1:a][2:a]amix=inputs=2:duration=longest[aout]");
    args.push("-filter_complex", graph.join(";"));
    args.push("-map", filter ? "[vout]" : "0:v:0", "-map", "[aout]");
  } else {
    if (filter) args.push("-vf", filter);
    args.push("-map", "0:v:0");
    if (audioCount === 1) args.push("-map", "1:a:0");
  }
  return args;
}

export function audioCountFor(config: CaptureConfig): number {
  return audioDevices(config).length;
}

/** The exact argv a manual recording spawns. */
export function buildRecordingArgs(config: CaptureConfig, tempPath: string): string[] {
  const audioCount = audioCountFor(config);
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-y",
    ...buildInputArgs(config),
    ...streamArgs(config, audioCount),
    ...videoCodecArgs(config),
  ];
  if (audioCount > 0) args.push(...audioCodecArgs(config));
  if (config.maxClipSeconds > 0) args.push("-t", String(Math.round(config.maxClipSeconds)));
  if (config.container === "mp4") {
    // Transport stream: still readable if ffmpeg is terminated mid-write.
    args.push("-f", "mpegts", tempPath);
  } else {
    args.push("-f", config.container === "webm" ? "webm" : "matroska", tempPath);
  }
  return args;
}

export function replaySegmentSeconds(replaySeconds: number): number {
  return clamp(Math.ceil(replaySeconds / 6), 2, 10);
}

/** The exact argv the rolling replay buffer spawns. */
export function buildReplayArgs(config: CaptureConfig, directory: string): string[] {
  const audioCount = audioCountFor(config);
  const segmentSeconds = replaySegmentSeconds(config.replaySeconds);
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-y",
    ...buildInputArgs(config),
    ...streamArgs(config, audioCount),
    // The replay buffer is always H.264/MPEG-TS so the segments concatenate
    // without re-encoding (mp4/`-c copy` is the only reliable Windows path).
    ...videoCodecArgs({ ...config, container: "mp4" }),
  ];
  if (audioCount > 0) args.push(...audioCodecArgs({ ...config, container: "mp4" }));
  args.push(
    "-f",
    "segment",
    "-segment_time",
    String(segmentSeconds),
    "-segment_format",
    "mpegts",
    "-reset_timestamps",
    "1",
    "-strftime",
    "1",
    path.join(directory, "buf_%Y%m%d_%H%M%S.ts"),
  );
  return args;
}

/**
 * Candidate ffmpeg locations in priority order. Pure: the caller supplies the
 * environment-specific directories (see `ffmpeg.ts`).
 */
export function ffmpegCandidates(input: {
  configured: string | null;
  managedDir: string | null;
  bundledDir: string | null;
  platform: NodeJS.Platform;
}): Array<{ command: string; source: "settings" | "managed" | "bundled" | "path" }> {
  const exe = input.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const out: Array<{ command: string; source: "settings" | "managed" | "bundled" | "path" }> = [];
  const configured = input.configured?.trim();
  if (configured) out.push({ command: configured, source: "settings" });
  if (input.managedDir) out.push({ command: path.join(input.managedDir, exe), source: "managed" });
  if (input.bundledDir) out.push({ command: path.join(input.bundledDir, exe), source: "bundled" });
  out.push({ command: exe, source: "path" });
  return out;
}

/** Sibling `ffprobe` next to a resolved ffmpeg binary, if it exists. */
export function ffprobeSibling(ffmpegPath: string, platform: NodeJS.Platform): string | null {
  if (!path.isAbsolute(ffmpegPath)) return "ffprobe";
  const name = platform === "win32" ? "ffprobe.exe" : "ffprobe";
  const sibling = path.join(path.dirname(ffmpegPath), name);
  return fs.existsSync(sibling) ? sibling : null;
}
