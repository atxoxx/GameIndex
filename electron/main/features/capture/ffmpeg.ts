/**
 * ffmpeg-backed video capture for Windows and Linux (X11).
 *
 * The Tauri build drove Windows Graphics Capture + Media Foundation in Rust.
 * Electron has no encoder, so this port shells out to ffmpeg (`gdigrab` +
 * `dshow` on Windows, `x11grab` + `pulse` on Linux). Everything is spawned
 * with an argv array and `shell: false`, so a game title or device name can
 * never be interpreted by a command shell. The argv itself lives in
 * `./args.ts` (pure, testable).
 *
 * Engine discovery is layered so recording works without a system-wide
 * install:
 *   1. the binary the user picked in Settings (`videoFfmpegPath`)
 *   2. the app-managed copy under `userData/bin` (installed from Settings)
 *   3. a bundled `resources/ffmpeg` directory, when a build ships one
 *   4. `ffmpeg` on `PATH`
 *
 * Honest degradation:
 *   • no ffmpeg → `detectCapabilities()` reports unsupported with a reason and
 *     every start/save command throws instead of writing an empty clip.
 *   • Windows has no SIGINT for a child process: `child.kill()` terminates
 *     ffmpeg immediately. Manual recordings are therefore written to an MPEG-TS
 *     transport stream (which stays readable when truncated) and remuxed to MP4
 *     with `-c copy` after the process exits. The replay buffer writes
 *     independent `.ts` segments (one file per roll, never overwritten) that are
 *     concatenated on demand, so saving a replay never touches the live buffer.
 *   • audio is limited to what `dshow` exposes. Game audio needs a loopback
 *     endpoint (Stereo Mix / virtual-audio-capturer); without one it is simply
 *     not recorded — no silent fake track. On Linux the pulse equivalent is
 *     the default sink's `.monitor` source (PipeWire-pulse included), and
 *     capture itself needs an X11 session for `x11grab` — a Wayland-only
 *     session reports unsupported instead of pretending to work.
 */
import { app } from "electron";
import { createZip } from "../../lib/lazyDeps";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseAvailableEncoders } from "./encoders";
import {
  checkForUpdate,
  clearDownloadMarker,
  downloadMarkerPath,
  downloadWithResume,
  promoteDownload,
  readDownloadMarker,
  verifyZipEntries,
  writeDownloadMarker,
} from "./download";
import {
  buildReplayArgs,
  buildRecordingArgs,
  clipFileName,
  ffmpegCandidates,
  ffprobeSibling,
  isLoopbackEndpointName,
  pulseDeviceName,
  replaySegmentSeconds,
  uniqueOutputPath,
} from "./args";
import {
  type AudioDeviceInfo,
  type AudioDeviceList,
  type CaptureCapabilities,
  type CaptureConfig,
  type CaptureContainer,
  type FfmpegInstallProgress,
} from "./types";

// Re-exported for the controller/commands, which historically imported these
// from this module.
export { buildRecordingArgs, buildReplayArgs, clipFileName, replaySegmentSeconds, uniqueOutputPath };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Process helpers ─────────────────────────────────────────────────
interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

const MAX_CAPTURED = 64 * 1024;

/** Run a short-lived helper command (`-version`, `-list_devices`, remux…). */
async function run(command: string, args: string[], timeoutMs = 15_000): Promise<RunResult> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let timer: NodeJS.Timeout | null = null;

    const finish = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: "", error: messageOf(error) });
      return;
    }

    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      finish({ code: null, stdout, stderr, error: `timed out after ${timeoutMs} ms` });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURED) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURED) stderr += chunk.toString();
    });
    child.on("error", (error) => {
      finish({ code: null, stdout, stderr, error: messageOf(error) });
    });
    child.on("close", (code) => {
      finish({ code, stdout, stderr, error: null });
    });
  });
}

function lastLines(text: string, count: number): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-count)
    .join(" ");
}

/** Turn ffmpeg's stderr into something the renderer can show. */
function formatFfmpegError(stderr: string, code: number | null): string {
  const detail = lastLines(stderr, 2);
  const lower = stderr.toLowerCase();
  let hint: string | null = null;
  if (lower.includes("cannot open video device") || lower.includes("gdigrab")) {
    hint = "the desktop capture device could not be opened";
  } else if (lower.includes("could not find audio") || lower.includes("audio device")) {
    hint = "the configured audio device could not be opened — pick another one in Settings → Overlay → Video";
  } else if (lower.includes("no such file or directory") && lower.includes("ffmpeg")) {
    hint = "ffmpeg could not be found — install it from Settings → Overlay → Video";
  } else if (
    lower.includes("x11grab") ||
    lower.includes("cannot open display") ||
    lower.includes("connection to display")
  ) {
    hint = "the X11 display could not be opened — recording needs an X11 session with DISPLAY set";
  } else if (
    lower.includes("pulse") &&
    (lower.includes("could not") || lower.includes("failed") || lower.includes("connection"))
  ) {
    hint =
      "the PulseAudio/PipeWire audio source could not be opened — pick another device in Settings → Overlay → Video";
  }
  const base = detail || `ffmpeg exited with code ${code ?? "unknown"}`;
  return hint ? `${hint} (${base})` : base;
}

// ── Engine discovery (once, cached) ─────────────────────────────────
let capabilities: CaptureCapabilities | null = null;
let detection: Promise<CaptureCapabilities> | null = null;
/** `ffmpeg -encoders` probe, cached with the engine capability. */
let encoderCache: Set<string> | null = null;
/** Shared in-flight `-encoders` probe (status card + recording start can race). */
let encoderInFlight: Promise<Set<string>> | null = null;
/**
 * Bumped by `resetCapabilities`. A probe started before a reset must not
 * write its (now stale) answer into the caches the reset just cleared —
 * otherwise a settings change or ffmpeg install is silently undone by
 * whichever in-flight probe lands last.
 */
let capabilitiesGeneration = 0;

/**
 * Set by `controller.ts` so this module can read the user's configured binary
 * without importing the overlay settings (and Electron/SQLite) at module load.
 */
let configuredPathProvider: () => string | null = () => null;

export function setFfmpegPathProvider(provider: () => string | null): void {
  configuredPathProvider = provider;
  resetCapabilities();
}

/** `userData/bin`, where the in-app installer keeps ffmpeg.exe/ffprobe.exe. */
export function managedFfmpegDir(): string | null {
  try {
    return path.join(app.getPath("userData"), "bin");
  } catch {
    return null;
  }
}

/** `resources/ffmpeg`, reserved for builds that ship the binary themselves. */
function bundledFfmpegDir(): string | null {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return resources ? path.join(resources, "ffmpeg") : null;
}

async function versionOf(command: string): Promise<string | null> {
  const result = await run(command, ["-version"], 8_000);
  if (result.code !== 0 || result.error) return null;
  const first = result.stdout.split(/\r?\n/)[0]?.trim();
  return first && first.length > 0 ? first : "unknown";
}

/** Probe one explicit binary path (Settings → "Choose ffmpeg.exe"). */
export async function probeFfmpegBinary(file: string): Promise<string | null> {
  return versionOf(file);
}

async function resolveFfprobe(
  ffmpegCommand: string,
  platform: NodeJS.Platform,
): Promise<string | null> {
  const sibling = ffprobeSibling(ffmpegCommand, platform);
  if (sibling) {
    if (sibling === "ffprobe") return (await versionOf("ffprobe")) ? "ffprobe" : null;
    if (await versionOf(sibling)) return sibling;
  }
  // A picked/installed ffmpeg may sit next to no ffprobe; PATH can still
  // provide one, and losing it only disables duration probing.
  return (await versionOf("ffprobe")) ? "ffprobe" : null;
}

async function detect(): Promise<CaptureCapabilities> {
  const platform = process.platform;
  const configured = configuredPathProvider()?.trim() || null;
  const managedDir = platform === "win32" ? managedFfmpegDir() : null;
  const candidates = ffmpegCandidates({
    configured,
    managedDir,
    bundledDir: bundledFfmpegDir(),
    platform,
  });

  let found: { command: string; source: CaptureCapabilities["source"]; version: string } | null =
    null;
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate.command) && !fs.existsSync(candidate.command)) continue;
    const version = await versionOf(candidate.command);
    if (version) {
      found = { command: candidate.command, source: candidate.source, version };
      break;
    }
  }

  if (!found) {
    const reason =
      platform === "linux"
        ? configured
          ? `ffmpeg could not be started from "${configured}" — pick another ffmpeg in Settings → Overlay → Video, or install ffmpeg with your package manager`
          : "ffmpeg not found — install ffmpeg with your package manager (or point GameIndex at it in Settings → Overlay → Video)"
        : configured
          ? `ffmpeg could not be started from "${configured}" — pick another ffmpeg.exe in Settings → Overlay → Video, or install it there`
          : "ffmpeg not found — open Settings → Overlay → Video and press “Install ffmpeg” (or point GameIndex at ffmpeg.exe)";
    return {
      supported: false,
      backend: null,
      ffmpeg: null,
      ffprobe: null,
      version: null,
      reason,
      source: null,
      configuredPath: configured,
      managedDir,
      canInstall: platform === "win32",
    };
  }

  const windows = platform === "win32";
  const linux = platform === "linux";
  // Linux capture is x11grab-only, so it is supported exactly when an X11
  // display is available. A Wayland-only session has no DISPLAY and must
  // report unsupported honestly rather than fake Wayland support.
  let supported = windows;
  let reason: string | null = windows
    ? null
    : "video capture is implemented for Windows (gdigrab/dshow) and Linux X11 (x11grab/pulse) only";
  if (linux) {
    if (process.env.DISPLAY?.trim()) {
      supported = true;
      reason = null;
    } else if (process.env.WAYLAND_DISPLAY?.trim()) {
      reason =
        "video capture on Linux needs an X11 session for x11grab — no DISPLAY is set in this Wayland session, and Wayland capture is not supported";
    } else {
      reason = "video capture on Linux needs an X11 session for x11grab — DISPLAY is not set";
    }
  }
  return {
    supported,
    backend: "ffmpeg",
    ffmpeg: found.command,
    ffprobe: await resolveFfprobe(found.command, platform),
    version: found.version,
    reason,
    source: found.source,
    configuredPath: configured,
    managedDir,
    canInstall: windows,
  };
}

/** Detect ffmpeg/ffprobe once and cache the answer for the session. */
export async function detectCapabilities(): Promise<CaptureCapabilities> {
  if (capabilities) return capabilities;
  if (!detection) {
    const generation = capabilitiesGeneration;
    detection = detect()
      .then((result) => {
        if (generation === capabilitiesGeneration) capabilities = result;
        return result;
      })
      .catch((error: unknown) => {
        const fallback: CaptureCapabilities = {
          supported: false,
          backend: null,
          ffmpeg: null,
          ffprobe: null,
          version: null,
          reason: `could not probe ffmpeg — ${messageOf(error)}`,
          source: null,
          configuredPath: null,
          managedDir: managedFfmpegDir(),
          canInstall: process.platform === "win32",
        };
        if (generation === capabilitiesGeneration) capabilities = fallback;
        return fallback;
      })
      .finally(() => {
        if (generation === capabilitiesGeneration) detection = null;
      });
  }
  return detection;
}

export function cachedCapabilities(): CaptureCapabilities | null {
  return capabilities;
}

/** Forget the cached probe so the next call re-reads PATH/settings/disk. */
export function resetCapabilities(): void {
  capabilities = null;
  detection = null;
  encoderCache = null;
  encoderInFlight = null;
  capabilitiesGeneration += 1;
}

/**
 * Encoder names this ffmpeg build offers (NVENC/AMF/QSV/libx264…). Cached with
 * the engine probe; `-encoders` prints to stdout and needs no GPU.
 */
export async function availableEncoders(caps: CaptureCapabilities): Promise<Set<string>> {
  if (encoderCache) return encoderCache;
  if (encoderInFlight) return encoderInFlight;
  if (!caps.ffmpeg) {
    encoderCache = new Set();
    return encoderCache;
  }
  const generation = capabilitiesGeneration;
  const pending = (async (): Promise<Set<string>> => {
    const result = await run(caps.ffmpeg as string, ["-hide_banner", "-encoders"], 10_000);
    const encoders =
      result.code === 0
        ? parseAvailableEncoders(`${result.stdout}\n${result.stderr}`)
        : new Set<string>();
    // A reset while this probe ran means the binary changed underneath it;
    // the caller still gets its own answer, but it must not become the cache.
    if (generation === capabilitiesGeneration) encoderCache = encoders;
    return encoders;
  })();
  encoderInFlight = pending;
  const release = (): void => {
    if (encoderInFlight === pending) encoderInFlight = null;
  };
  pending.then(release, release);
  return pending;
}

/** One short ffmpeg helper run (trim, thumbnail, mux, concat). */
export async function runFfmpegHelper(
  caps: CaptureCapabilities,
  args: string[],
  timeoutMs = 120_000,
): Promise<{ ok: boolean; stderr: string }> {
  if (!caps.ffmpeg) return { ok: false, stderr: "ffmpeg not found" };
  const result = await run(caps.ffmpeg, args, timeoutMs);
  return {
    ok: result.code === 0,
    stderr: [result.stderr, result.error].filter(Boolean).join(" ").trim(),
  };
}

/** duration/width/height/size for a saved clip; fields are null when unknown. */
export async function probeMediaInfo(
  caps: CaptureCapabilities,
  filePath: string,
): Promise<{
  durationMs: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
}> {
  const sizeBytes = fileSizeOf(filePath);
  if (!caps.ffprobe) return { durationMs: null, width: null, height: null, sizeBytes };
  const result = await run(
    caps.ffprobe,
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=width,height",
      "-of",
      "json",
      filePath,
    ],
    30_000,
  );
  if (result.code !== 0) return { durationMs: null, width: null, height: null, sizeBytes };
  try {
    const parsed = JSON.parse(result.stdout) as {
      format?: { duration?: string };
      streams?: Array<{ width?: number; height?: number }>;
    };
    const seconds = Number.parseFloat(String(parsed.format?.duration ?? ""));
    const stream = parsed.streams?.find((entry) => Number(entry.width) > 0);
    return {
      durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1_000) : null,
      width: Number(stream?.width) || null,
      height: Number(stream?.height) || null,
      sizeBytes,
    };
  } catch {
    return { durationMs: null, width: null, height: null, sizeBytes };
  }
}

export interface SystemAudioMuxOptions {
  /** Seconds to skip at the start of the audio file. */
  trimStartSec?: number;
  /** Seconds of silence to prepend (audio started after the video). */
  delaySec?: number;
  /** Seconds of audio to take (the rest is dropped). */
  durationSec?: number;
  container: CaptureContainer;
}

/**
 * Mux a loopback system-audio recording into an already encoded video.
 * Video is copied (no re-encode); the audio is sliced by wall-clock offsets so
 * an audio window recorded separately still lines up with the take.
 */
export async function muxSystemAudio(
  caps: CaptureCapabilities,
  videoPath: string,
  audioPath: string,
  outputPath: string,
  options: SystemAudioMuxOptions,
): Promise<boolean> {
  if (!caps.ffmpeg) return false;
  if (!fs.existsSync(audioPath) || (fileSizeOf(audioPath) ?? 0) < 512) return false;
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-i", videoPath];
  const trim = Math.max(0, options.trimStartSec ?? 0);
  const delay = Math.max(0, options.delaySec ?? 0);
  const duration = Math.max(0, options.durationSec ?? 0);
  if (trim > 0.001) args.push("-ss", trim.toFixed(3));
  if (duration > 0.001) args.push("-t", duration.toFixed(3));
  if (delay > 0.001) args.push("-itsoffset", delay.toFixed(3));
  args.push("-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy");
  if (options.container === "webm") args.push("-c:a", "libopus", "-b:a", "160k");
  else args.push("-c:a", "aac", "-b:a", "160k");
  args.push("-shortest");
  if (options.container === "mp4") args.push("-movflags", "+faststart");
  args.push(outputPath);
  const result = await run(caps.ffmpeg, args, 180_000);
  return result.code === 0 && (fileSizeOf(outputPath) ?? 0) > 0;
}

/** File size helper for callers that only need the byte count. */
export function fileSizeBytes(filePath: string): number | null {
  return fileSizeOf(filePath);
}

// ── Installer ───────────────────────────────────────────────────────
/**
 * Static Windows builds. gyan.dev is a long-lived direct link; BtbN's rolling
 * release is the fallback when the first host is unreachable.
 */
export const FFMPEG_DOWNLOAD_URLS = [
  "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
  "https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip",
] as const;

let installTask: Promise<CaptureCapabilities> | null = null;

/** Whether an install is already running (used for the Settings button state). */
export function ffmpegInstalling(): boolean {
  return installTask !== null;
}

function unlinkQuietly(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* best effort */
  }
}

/** Where the installed archive's ETag/size/version is remembered. */
function installMarkerPath(managedDir: string): string {
  return path.join(managedDir, ".ffmpeg-install.json");
}

let updateCheck: { at: number; available: boolean; remoteBytes: number | null } | null = null;
let updatePending = false;
const UPDATE_CHECK_MS = 10 * 60_000;

/**
 * Whether the managed copy is older than the archive the installer would fetch
 * (ETag/size comparison). Cached for ten minutes; never blocks the caller — the
 * first call starts the probe and reports `false` until it lands, so opening
 * Settings cannot wait on a slow mirror.
 */
export function ffmpegUpdateAvailable(): boolean {
  if (process.platform !== "win32") return false;
  const managedDir = managedFfmpegDir();
  if (!managedDir) return false;
  if (updateCheck && Date.now() - updateCheck.at < UPDATE_CHECK_MS) {
    return updateCheck.available;
  }
  if (!updatePending) {
    updatePending = true;
    void (async () => {
      try {
        const caps = await detectCapabilities();
        if (caps.source !== "managed") return;
        const marker = readDownloadMarker(installMarkerPath(managedDir));
        const remote = await checkForUpdate(FFMPEG_DOWNLOAD_URLS[0], marker);
        updateCheck = {
          at: Date.now(),
          available: remote.updateAvailable,
          remoteBytes: remote.remoteBytes,
        };
      } catch {
        updateCheck = { at: Date.now(), available: false, remoteBytes: null };
      } finally {
        updatePending = false;
      }
    })();
  }
  return false;
}

function extractEngine(zipPath: string, targetDir: string): { ffmpeg: string; ffprobe: string | null } {
  const zip = createZip(zipPath);
  const entries = zip.getEntries();
  const binEntry = (name: string) =>
    entries.find((entry) => new RegExp(`(^|/)bin/${name}$`, "i").test(entry.entryName));
  const ffmpegEntry = binEntry("ffmpeg\\.exe");
  if (!ffmpegEntry) throw new Error("the downloaded archive does not contain bin/ffmpeg.exe");

  fs.mkdirSync(targetDir, { recursive: true });
  const ffmpeg = path.join(targetDir, "ffmpeg.exe");
  fs.writeFileSync(ffmpeg, ffmpegEntry.getData());

  const ffprobeEntry = binEntry("ffprobe\\.exe");
  let ffprobe: string | null = null;
  if (ffprobeEntry) {
    ffprobe = path.join(targetDir, "ffprobe.exe");
    fs.writeFileSync(ffprobe, ffprobeEntry.getData());
  }
  return { ffmpeg, ffprobe };
}

/**
 * Download and install a static ffmpeg into `userData/bin`, then return the
 * freshly probed capabilities. Serialized: a second click joins the running
 * download instead of starting a parallel one.
 */
export async function installFfmpeg(
  onProgress?: (progress: FfmpegInstallProgress) => void,
): Promise<CaptureCapabilities> {
  if (process.platform !== "win32") {
    throw new Error("the automatic ffmpeg install is Windows-only — install ffmpeg with your package manager and point GameIndex at it");
  }
  if (installTask) return installTask;

  const report = onProgress ?? (() => {});
  const managedDir = managedFfmpegDir();
  if (!managedDir) throw new Error("could not resolve the app data folder for ffmpeg");

  installTask = (async () => {
    const zipPath = path.join(managedDir, ".ffmpeg-download.zip");
    const partPath = `${zipPath}.part`;
    const partMarker = downloadMarkerPath(partPath);
    fs.mkdirSync(managedDir, { recursive: true });
    let lastError: string = "no download source reachable";
    for (const url of FFMPEG_DOWNLOAD_URLS) {
      try {
        const marker = readDownloadMarker(partMarker);
        const downloaded = await downloadWithResume(url, partPath, marker, (progress) =>
          report({
            phase: "download",
            url,
            receivedBytes: progress.receivedBytes,
            totalBytes: progress.totalBytes ?? undefined,
            percent: progress.percent ?? undefined,
            resumedFrom: progress.resumedFrom || undefined,
          }),
        );
        // A truncated or corrupt archive must not overwrite a working install.
        const verification = verifyZipEntries(partPath, ["bin/ffmpeg.exe", "bin/ffprobe.exe"]);
        if (!verification.ok) {
          unlinkQuietly(partPath);
          clearDownloadMarker(partMarker);
          throw new Error(verification.error ?? "the downloaded archive is corrupt");
        }
        promoteDownload(partPath, zipPath);
        clearDownloadMarker(partMarker);
        report({ phase: "extract", url });
        const installed = extractEngine(zipPath, managedDir);
        report({ phase: "verify", url });
        const version = await versionOf(installed.ffmpeg);
        if (!version) {
          unlinkQuietly(installed.ffmpeg);
          if (installed.ffprobe) unlinkQuietly(installed.ffprobe);
          throw new Error("the downloaded ffmpeg.exe could not be started");
        }
        writeDownloadMarker(installMarkerPath(managedDir), {
          url,
          etag: downloaded.etag,
          lastModified: downloaded.lastModified,
          totalBytes: downloaded.totalBytes,
          receivedBytes: downloaded.bytes,
          version,
          updatedAt: Date.now(),
        });
        unlinkQuietly(zipPath);
        updateCheck = null;
        resetCapabilities();
        return await detectCapabilities();
      } catch (error) {
        lastError = messageOf(error);
        unlinkQuietly(zipPath);
        // Keep the part file for network/ABI failures so the next attempt can
        // resume; a corrupt archive was already removed above.
      }
    }
    throw new Error(lastError);
  })()
    .finally(() => {
      installTask = null;
    });

  return installTask;
}

// ── Audio endpoints ─────────────────────────────────────────────────
function parseDshowAudioDevices(stderr: string): string[] {
  const names: string[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const match = /\][ \t]*"([^"]+)"[ \t]*\(audio\)/i.exec(line);
    if (!match) continue;
    const name = match[1].trim();
    if (!name || name.toLowerCase() === "alternative name") continue;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** Split `pactl list sources short` output into monitor vs. capture sources. */
function parsePactlSourcesShort(stdout: string): { monitors: string[]; inputs: string[] } {
  const monitors: string[] = [];
  const inputs: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    // Short format is tab-separated: index, name, driver, sample spec, state.
    // Source names never contain whitespace, so a whitespace split is safe.
    const name = line.trim().split(/\s+/)[1]?.trim();
    if (!name) continue;
    const list = name.endsWith(".monitor") ? monitors : inputs;
    if (!list.includes(name)) list.push(name);
  }
  return { monitors, inputs };
}

/**
 * PulseAudio/PipeWire endpoints for the recorder dropdowns. Sink `.monitor`
 * sources are the game-audio (loopback) candidates and every other source
 * is a microphone candidate; ids are the bare source names
 * `ffmpeg -f pulse -i <name>` accepts. When pactl is missing or unusable,
 * fall back to PulseAudio's `@DEFAULT_MONITOR@`/`@DEFAULT_SOURCE@` aliases —
 * `probeAudioDevice` still opens each candidate before a take starts, so a
 * server that rejects an alias degrades to "no audio track", never a stall.
 */
async function listPulseAudioDevices(): Promise<AudioDeviceList> {
  const fallback = (): AudioDeviceList => ({
    output: [{ id: "@DEFAULT_MONITOR@", name: "Default output monitor", isDefault: true }],
    input: [{ id: "@DEFAULT_SOURCE@", name: "Default microphone", isDefault: true }],
  });
  const listed = await run("pactl", ["list", "sources", "short"], 8_000);
  if (listed.code !== 0 || listed.error) return fallback();
  const { monitors, inputs } = parsePactlSourcesShort(listed.stdout);
  if (monitors.length === 0 && inputs.length === 0) return fallback();

  // Mark the server defaults when this pactl can report them (older builds
  // lack `get-default-*`); the first entry stays the fallback default.
  let defaultSource: string | null = null;
  let defaultMonitor: string | null = null;
  const [sourceResult, sinkResult] = await Promise.all([
    run("pactl", ["get-default-source"], 5_000),
    run("pactl", ["get-default-sink"], 5_000),
  ]);
  if (sourceResult.code === 0 && !sourceResult.error) {
    defaultSource = sourceResult.stdout.trim() || null;
  }
  if (sinkResult.code === 0 && !sinkResult.error) {
    const sink = sinkResult.stdout.trim();
    defaultMonitor = sink ? `${sink}.monitor` : null;
  }
  const toInfo = (names: string[], preferred: string | null): AudioDeviceInfo[] =>
    names.map((name, index) => ({
      id: name,
      name,
      isDefault: preferred ? name === preferred : index === 0,
    }));
  let output = toInfo(monitors, defaultMonitor);
  let input = toInfo(inputs, defaultSource);
  // A reported default that is not enumerated (e.g. the `@DEFAULT_*@` alias
  // itself) must not leave the list with no default at all.
  if (output.length > 0 && !output.some((device) => device.isDefault)) {
    output = toInfo(monitors, null);
  }
  if (input.length > 0 && !input.some((device) => device.isDefault)) {
    input = toInfo(inputs, null);
  }
  return { output, input };
}

let audioCache: { at: number; list: AudioDeviceList } | null = null;
const AUDIO_CACHE_MS = 60_000;
/** Shared in-flight enumeration so concurrent non-force callers spawn ffmpeg once. */
let audioListInFlight: Promise<AudioDeviceList> | null = null;
/** Bumped by `resetAudioDevices`; stale in-flight probes must not re-cache. */
let audioGeneration = 0;

/**
 * Enumerate audio endpoints (dshow names on Windows, PulseAudio sources on
 * Linux). ffmpeg does not say which dshow endpoints are playback and which
 * are capture, so the Windows split is a documented name heuristic; ids are
 * the device names ffmpeg itself accepts for `-i audio="<name>"` there, and
 * the bare PulseAudio source names on Linux. Cached for a minute because
 * spawning ffmpeg per recording start was a visible delay.
 */

export async function listAudioDevices(force = false): Promise<AudioDeviceList> {
  if (!force && audioCache && Date.now() - audioCache.at < AUDIO_CACHE_MS) {
    return audioCache.list;
  }
  if (!force && audioListInFlight) return audioListInFlight;
  const generation = audioGeneration;
  const pending = (async (): Promise<AudioDeviceList> => {
    const caps = await detectCapabilities();
    if (!caps.supported || !caps.ffmpeg) return { output: [], input: [] };
    let list: AudioDeviceList;
    if (process.platform === "linux") {
      list = await listPulseAudioDevices();
    } else {
      const result = await run(
        caps.ffmpeg,
        ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
        12_000,
      );
      const names = parseDshowAudioDevices(result.stderr);
      const output: AudioDeviceInfo[] = [];
      const input: AudioDeviceInfo[] = [];
      for (const name of names) {
        if (isLoopbackEndpointName(name)) {
          output.push({ id: name, name, isDefault: output.length === 0 });
        } else {
          input.push({ id: name, name, isDefault: input.length === 0 });
        }
      }
      list = { output, input };
    }
    if (generation === audioGeneration) audioCache = { at: Date.now(), list };
    return list;
  })();
  audioListInFlight = pending;
  const release = (): void => {
    if (audioListInFlight === pending) audioListInFlight = null;
  };
  pending.then(release, release);
  return pending;
}

let audioProbeCache: Map<string, { ok: boolean; at: number }> | null = null;
const AUDIO_PROBE_MS = 60_000;
/** Shared in-flight probes per device (game + mic resolution can race). */
const audioProbeInFlight = new Map<string, Promise<boolean>>();

/**
 * Open one audio endpoint (dshow on Windows, pulse on Linux) for a fraction
 * of a second before a take starts.
 *
 * Some endpoints take seconds to open and a few block forever (a virtual audio
 * driver with no host app). ffmpeg then never writes a frame, and a short take
 * ends with an empty file. Probing first keeps that failure out of the
 * recording path; the answer is cached for a minute because the probe itself
 * can take a couple of seconds.
 */
export async function probeAudioDevice(device: string): Promise<boolean> {
  const name = device.trim();
  if (!name) return false;
  audioProbeCache ??= new Map();
  const cached = audioProbeCache.get(name);
  if (cached && Date.now() - cached.at < AUDIO_PROBE_MS) return cached.ok;
  const inFlight = audioProbeInFlight.get(name);
  if (inFlight) return inFlight;

  const generation = audioGeneration;
  const pending = (async (): Promise<boolean> => {
    const caps = await detectCapabilities();
    if (!caps.supported || !caps.ffmpeg) return false;
    const inputArgs =
      process.platform === "linux"
        ? [
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "pulse",
            "-i",
            pulseDeviceName(name),
            "-t",
            "0.2",
            "-f",
            "null",
            "-",
          ]
        : [
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "dshow",
            "-i",
            `audio=${name}`,
            "-t",
            "0.2",
            "-f",
            "null",
            "-",
          ];
    const result = await run(caps.ffmpeg as string, inputArgs, 6_000);
    const ok = result.code === 0;
    if (generation === audioGeneration) audioProbeCache?.set(name, { ok, at: Date.now() });
    if (!ok) {
      console.warn(
        `[capture] audio endpoint "${name}" could not be opened:`,
        lastLines(result.stderr, 1) || result.error || `exit ${result.code}`,
      );
    }
    return ok;
  })();
  audioProbeInFlight.set(name, pending);
  const release = (): void => {
    if (audioProbeInFlight.get(name) === pending) audioProbeInFlight.delete(name);
  };
  pending.then(release, release);
  return pending;
}

/** Drop the cached device list/probe answers (settings/engine changes). */
export function resetAudioDevices(): void {
  audioCache = null;
  audioListInFlight = null;
  audioGeneration += 1;
  audioProbeInFlight.clear();
  audioProbeCache?.clear();
  audioProbeCache = null;
}

// ── Capture processes ───────────────────────────────────────────────
export interface CaptureHandle {
  kind: "record" | "replay";
  child: ChildProcess;
  startedAt: number;
  /**
   * `record`: the transport-stream file ffmpeg writes (promoted on stop).
   * `replay`: the directory holding the rolling `.ts` segments.
   */
  tempPath: string;
  /** Final clip path for manual recordings (`""` for replay). */
  outputPath: string;
  container: CaptureContainer;
  /** Length of one replay segment, in seconds. */
  segmentSeconds: number;
  /** Last stderr bytes; surfaced in actionable errors. */
  stderrTail: string;
  exited: Promise<number | null>;
  pruneTimer: NodeJS.Timeout | null;
}

function replaySegmentDirectory(bufferRoot: string): string {
  return path.join(bufferRoot, `buffer-${Date.now()}-${process.pid}`);
}

function listSegments(directory: string): string[] {
  try {
    return fs
      .readdirSync(directory)
      .filter((name) => name.startsWith("buf_") && name.endsWith(".ts"))
      .map((name) => path.join(directory, name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Delete old replay segments. Segments are uniquely named and never
 * overwritten, so pruning is a plain mtime sweep that keeps a small tail.
 */
function pruneSegments(directory: string, keepMs: number): void {
  const files = listSegments(directory);
  if (files.length <= 2) return;
  const cutoff = Date.now() - keepMs;
  for (const file of files.slice(0, -2)) {
    try {
      if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
    } catch {
      /* a segment may roll while we sweep */
    }
  }
}

function spawnCapture(
  params: {
    kind: "record" | "replay";
    args: string[];
    tempPath: string;
    outputPath: string;
    container: CaptureContainer;
    segmentSeconds: number;
    /** How long segments are retained, for replay pruning. */
    keepMs: number;
  },
  command: string,
): Promise<CaptureHandle> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(command, params.args, {
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (error) {
      reject(new Error(`ffmpeg could not start — ${messageOf(error)}`));
      return;
    }

    let resolveExit: (code: number | null) => void = () => {};
    const exited = new Promise<number | null>((resolvePromise) => {
      resolveExit = resolvePromise;
    });

    const handle: CaptureHandle = {
      kind: params.kind,
      child,
      startedAt: Date.now(),
      tempPath: params.tempPath,
      outputPath: params.outputPath,
      container: params.container,
      segmentSeconds: params.segmentSeconds,
      stderrTail: "",
      exited,
      pruneTimer: null,
    };

    child.stderr?.on("data", (chunk: Buffer) => {
      handle.stderrTail = (handle.stderrTail + chunk.toString()).slice(-8_000);
    });
    child.on("close", (code) => resolveExit(code));
    child.on("error", (error) => {
      handle.stderrTail += `\n${messageOf(error)}`;
    });

    let settled = false;
    const fail = (message: string): void => {
      if (settled) return;
      settled = true;
      if (handle.pruneTimer) clearInterval(handle.pruneTimer);
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      reject(new Error(message));
    };

    child.once("error", (error) => {
      fail(`ffmpeg could not start — ${messageOf(error)}`);
    });

    child.once("spawn", () => {
      // Capture-device failures (gdigrab/x11grab, dshow/pulse) usually
      // surface within the first frames.
      setTimeout(async () => {
        if (settled) return;
        if (child.exitCode !== null) {
          fail(formatFfmpegError(handle.stderrTail, child.exitCode));
          return;
        }
        if (params.kind === "record") {
          // ffmpeg only creates the output once the first frame is encoded.
          // A busy/hanging audio endpoint can keep it from ever getting there,
          // so a take that produced no output in 4 s is a failed start (the
          // controller then retries without audio).
          let ready = false;
          const deadline = Date.now() + 4_000;
          while (Date.now() < deadline) {
            if (child.exitCode !== null) break;
            try {
              if (fs.statSync(handle.tempPath).size > 0) {
                ready = true;
                break;
              }
            } catch {
              /* not created yet */
            }
            await new Promise((resolve) => setTimeout(resolve, 120));
          }
          if (!ready) {
            const detail = lastLines(handle.stderrTail, 2);
            fail(
              child.exitCode !== null
                ? formatFfmpegError(handle.stderrTail, child.exitCode)
                : `ffmpeg did not produce video within 4 s${
                    detail ? ` — ${detail}` : " — an audio device may be busy or unavailable"
                  }`,
            );
            return;
          }
        } else {
          pruneSegments(params.tempPath, params.keepMs);
          const timer = setInterval(() => pruneSegments(params.tempPath, params.keepMs), 10_000);
          timer.unref?.();
          handle.pruneTimer = timer;
        }
        settled = true;
        resolve(handle);
      }, 700);
    });
  });
}

/** Start a manual recording. The temp stream is promoted by `finalizeRecording`. */
export async function startRecordingProcess(
  config: CaptureConfig,
  caps: CaptureCapabilities,
  outputPath: string,
): Promise<CaptureHandle> {
  if (!caps.ffmpeg) throw new Error(caps.reason ?? "ffmpeg not found");
  const tempPath =
    config.container === "mp4"
      ? path.join(path.dirname(outputPath), `.recording-${Date.now()}-${process.pid}.ts`)
      : outputPath;
  const args = buildRecordingArgs(config, tempPath);
  return spawnCapture(
    {
      kind: "record",
      args,
      tempPath,
      outputPath,
      container: config.container,
      segmentSeconds: 0,
      keepMs: 0,
    },
    caps.ffmpeg,
  );
}

/** Arm the rolling replay buffer. */
export async function startReplayProcess(
  config: CaptureConfig,
  caps: CaptureCapabilities,
  bufferRoot: string,
): Promise<CaptureHandle> {
  if (!caps.ffmpeg) throw new Error(caps.reason ?? "ffmpeg not found");
  const directory = replaySegmentDirectory(bufferRoot);
  fs.mkdirSync(directory, { recursive: true });
  const segmentSeconds = replaySegmentSeconds(config.replaySeconds);
  const args = buildReplayArgs(config, directory);
  const keepMs = (config.replaySeconds + segmentSeconds * 2 + 15) * 1_000;
  return spawnCapture(
    {
      kind: "replay",
      args,
      tempPath: directory,
      outputPath: "",
      container: "mp4",
      segmentSeconds,
      keepMs,
    },
    caps.ffmpeg,
  );
}

/** Terminate a capture process and wait for it to release the output file. */
export async function stopProcess(handle: CaptureHandle): Promise<void> {
  if (handle.pruneTimer) {
    clearInterval(handle.pruneTimer);
    handle.pruneTimer = null;
  }
  if (handle.child.exitCode !== null) return;
  try {
    // Windows maps this to TerminateProcess; the transport-stream output keeps
    // the file readable, which is why recordings are staged in MPEG-TS.
    handle.child.kill();
  } catch {
    /* already gone */
  }
  const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const exited = await Promise.race([
    handle.exited.then(() => true),
    delay(5_000).then(() => false),
  ]);
  if (!exited) {
    try {
      handle.child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    await Promise.race([handle.exited, delay(3_000)]);
  }
}

/** Throw away a replay buffer's segment directory. */
export function clearReplayBuffer(handle: CaptureHandle): void {
  try {
    fs.rmSync(handle.tempPath, { recursive: true, force: true });
  } catch (error) {
    console.warn("[capture] could not remove replay buffer:", error);
  }
}

function fileSizeOf(filePath: string): number | null {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat.size : null;
  } catch {
    return null;
  }
}

/** Promote a finished `.ts` staging file into the final clip. */
export async function finalizeRecording(
  handle: CaptureHandle,
  caps: CaptureCapabilities,
): Promise<{ filePath: string; sizeBytes: number }> {
  const tempPath = handle.tempPath;
  const size = fileSizeOf(tempPath);
  if (size === null || size < 1_024) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      /* best effort */
    }
    const detail = lastLines(handle.stderrTail, 2);
    throw new Error(
      `the recorder produced no video data${
        detail ? ` — ${detail}` : " — ffmpeg exited before writing any frames"
      }`,
    );
  }

  if (handle.container !== "mp4") {
    // Matroska/WebM are written straight to the final path; no remux needed.
    const finalSize = fileSizeOf(handle.outputPath);
    if (finalSize === null) throw new Error("the recording file disappeared before it was finalized");
    return { filePath: handle.outputPath, sizeBytes: finalSize };
  }

  const remux = await run(
    caps.ffmpeg ?? "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      tempPath,
      "-map",
      "0",
      "-c",
      "copy",
      "-bsf:a",
      "aac_adtstoasc",
      "-movflags",
      "+faststart",
      handle.outputPath,
    ],
    120_000,
  );
  const remuxed = fileSizeOf(handle.outputPath);
  if (remux.code === 0 && remuxed !== null && remuxed > 0) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      /* best effort */
    }
    return { filePath: handle.outputPath, sizeBytes: remuxed };
  }

  // Remux failed: keep the (playable) transport stream rather than losing the
  // take. The UI plays it through the OS player and lists `.ts` clips.
  const fallback = handle.outputPath.replace(/\.[^.]+$/, ".ts");
  try {
    fs.rmSync(fallback, { force: true });
  } catch {
    /* best effort */
  }
  try {
    fs.renameSync(tempPath, fallback);
  } catch {
    fs.copyFileSync(tempPath, fallback);
    fs.rmSync(tempPath, { force: true });
  }
  const fallbackSize = fileSizeOf(fallback);
  if (fallbackSize === null) throw new Error("the recording could not be finalized");
  return { filePath: fallback, sizeBytes: fallbackSize };
}

/** Blocking variant used only while the app is quitting. */
export function finalizeRecordingSync(
  handle: CaptureHandle,
  caps: CaptureCapabilities | null,
): string | null {
  const tempPath = handle.tempPath;
  if (fileSizeOf(tempPath) === null) return null;
  if (handle.container !== "mp4") return handle.outputPath;

  // If the remux cannot run during shutdown, keep the (playable) transport
  // stream under a visible name instead of leaving a hidden staging file.
  const fallback = handle.outputPath.replace(/\.[^.]+$/, ".ts");
  const keepTransportStream = (): string | null => {
    try {
      fs.rmSync(fallback, { force: true });
    } catch {
      /* best effort */
    }
    try {
      fs.renameSync(tempPath, fallback);
      return fallback;
    } catch {
      return null;
    }
  };

  if (!caps?.ffmpeg) return keepTransportStream();
  const result = spawnSync(
    caps.ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      tempPath,
      "-map",
      "0",
      "-c",
      "copy",
      "-bsf:a",
      "aac_adtstoasc",
      "-movflags",
      "+faststart",
      handle.outputPath,
    ],
    { windowsHide: true, timeout: 20_000, encoding: "utf8" },
  );
  if (result.status !== 0) return keepTransportStream();
  try {
    fs.rmSync(tempPath, { force: true });
  } catch {
    /* best effort */
  }
  return handle.outputPath;
}

/** Exact duration in ms when ffprobe exists, else `null`. */
export async function probeDurationMs(
  filePath: string,
  caps: CaptureCapabilities,
): Promise<number | null> {
  if (!caps.ffprobe) return null;
  const result = await run(
    caps.ffprobe,
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      filePath,
    ],
    30_000,
  );
  if (result.code !== 0) return null;
  const seconds = Number.parseFloat(result.stdout.trim());
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1_000) : null;
}

/**
 * Promote the newest segment window into a permanent clip. The live buffer is
 * untouched, so the user can keep saving clips while it stays armed.
 */
export async function saveReplayBuffer(
  handle: CaptureHandle,
  caps: CaptureCapabilities,
  outputPath: string,
  wantedSeconds: number,
): Promise<{ filePath: string; sizeBytes: number; estimatedSeconds: number }> {
  const all = listSegments(handle.tempPath);
  if (all.length === 0) {
    throw new Error(
      "the replay buffer has no finished segments yet — wait a few seconds and try again",
    );
  }
  const wanted = Math.max(1, Math.ceil(wantedSeconds / Math.max(1, handle.segmentSeconds)) + 1);
  let count = Math.min(all.length, wanted);
  const listPath = path.join(handle.tempPath, "concat.txt");
  let lastError = "";

  try {
    while (count >= 1) {
      const files = all.slice(all.length - count);
      fs.writeFileSync(
        listPath,
        `${files.map((file) => `file '${file.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n")}\n`,
        "utf8",
      );
      const result = await run(
        caps.ffmpeg ?? "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listPath,
          "-map",
          "0",
          "-c",
          "copy",
          "-bsf:a",
          "aac_adtstoasc",
          "-movflags",
          "+faststart",
          outputPath,
        ],
        120_000,
      );
      const size = fileSizeOf(outputPath);
      if (result.code === 0 && size !== null && size > 0) {
        return {
          filePath: outputPath,
          sizeBytes: size,
          estimatedSeconds: count * handle.segmentSeconds,
        };
      }
      lastError = formatFfmpegError(result.stderr, result.code);
      // The newest segment may still be open; retry without it.
      try {
        fs.rmSync(outputPath, { force: true });
      } catch {
        /* best effort */
      }
      count -= 1;
    }
  } finally {
    try {
      fs.rmSync(listPath, { force: true });
    } catch {
      /* best effort */
    }
  }

  throw new Error(`the replay clip could not be written — ${lastError || "ffmpeg failed"}`);
}
