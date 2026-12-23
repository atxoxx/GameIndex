/**
 * In-game screenshot capture + the "Captures" folder browser for the overlay.
 *
 * The Tauri build grabbed the frame with GDI (Windows) and encoded PNG/JPEG
 * itself. Electron's equivalent is `desktopCapturer`: Chromium grabs the
 * monitor at native resolution and hands back a `NativeImage`, which already
 * knows how to encode PNG and JPEG.
 *
 * Caveat (documented in the port notes): exclusive-fullscreen games and
 * protected video can come back black through the OS capture path; borderless
 * / windowed games capture fine.
 */
import {
  app,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  nativeImage,
  screen,
  shell,
  type DesktopCapturerSource,
} from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OverlaySettings } from "./overlaySettings";

/** Ceiling on the recent-captures list returned to the frontend. */
const MAX_RECENT_CAPTURES = 100;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "bmp", "webp"]);

export interface ScreenshotResult {
  filePath: string;
  fileName: string;
  gameTitle: string;
  timestamp: number;
  width: number;
  height: number;
}

/** Videos\Captures (`app.getPath("videos")` is the real shell folder). */
export function capturesRoot(): string {
  try {
    return path.join(app.getPath("videos"), "Captures");
  } catch {
    return path.join(app.getPath("userData"), "Captures");
  }
}

function sanitizeTitle(title: string): string {
  const cleaned = title
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "GameIndex";
}

/** Where a capture for `title` belongs: the custom folder, else per game. */
export function captureDir(settings: OverlaySettings, title: string): string {
  const custom = settings.screenshotFolder?.trim();
  if (custom) return custom;
  return path.join(capturesRoot(), sanitizeTitle(title));
}

function isImageFile(filePath: string): boolean {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

/** Newest-first image listing for one game folder. */
export async function listRecentScreenshots(
  settings: OverlaySettings,
  title: string,
): Promise<string[]> {
  const dir = captureDir(settings, title);
  let entries: Array<{ filePath: string; mtime: number }> = [];
  try {
    const dirents = await fsp.readdir(dir, { withFileTypes: true });
    entries = await Promise.all(
      dirents
        .filter((entry) => entry.isFile() && isImageFile(entry.name))
        .map(async (entry) => {
          const filePath = path.join(dir, entry.name);
          let mtime = 0;
          try {
            mtime = (await fsp.stat(filePath)).mtimeMs;
          } catch {
            /* vanished between readdir and stat */
          }
          return { filePath, mtime };
        }),
    );
  } catch {
    return [];
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  return entries.slice(0, MAX_RECENT_CAPTURES).map((entry) => entry.filePath);
}

/** Delete one capture, refusing anything that is not an image. */
export function deleteScreenshotFile(filePath: string): void {
  if (!isImageFile(filePath)) throw new Error("Invalid file type to delete");
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    throw new Error(`failed to delete screenshot: ${String(error)}`);
  }
}

/**
 * Reveal a capture (or the captures folder) in the OS file manager. With no
 * path it opens the configured screenshot folder, else `Videos\Captures` — the
 * same target the Tauri build used.
 */
export async function openCaptureLocation(
  settings: OverlaySettings,
  fileOrDirPath?: string | null,
): Promise<void> {
  const explicit = fileOrDirPath?.trim();
  if (explicit && fs.existsSync(explicit)) {
    if (fs.statSync(explicit).isFile()) {
      shell.showItemInFolder(explicit);
      return;
    }
    const error = await shell.openPath(explicit);
    if (error) throw new Error(error);
    return;
  }
  const folder = settings.screenshotFolder?.trim() || capturesRoot();
  fs.mkdirSync(folder, { recursive: true });
  const error = await shell.openPath(folder);
  if (error) throw new Error(error);
}

function timestampPrefix(date: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

let captureInFlight = false;

/**
 * Shared display selection for screenshots and recordings: the session
 * display first, then the display the HUD window sits on, then the cursor's
 * display, then primary. Callers supply whichever pieces they can resolve
 * without a capture↔overlay import cycle.
 */
export function resolveCaptureDisplay(options?: {
  sessionDisplay?: Electron.Display | null;
  overlayDisplay?: Electron.Display | null;
  overlayBounds?: { x: number; y: number; width: number; height: number } | null;
}): Electron.Display {
  if (options?.sessionDisplay) return options.sessionDisplay;
  try {
    if (options?.overlayBounds) {
      return screen.getDisplayMatching(options.overlayBounds);
    }
  } catch {
    /* fall through */
  }
  if (options?.overlayDisplay) return options.overlayDisplay;
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch {
    return screen.getPrimaryDisplay();
  }
}

/**
 * True when every sampled pixel of the frame is near-black — the signature of
 * a protected/exclusive-fullscreen surface that the OS capture path refuses
 * to expose, rather than a genuinely dark scene (which still has highlights).
 */
export function isNearUniformBlack(image: Electron.NativeImage): boolean {
  try {
    if (image.isEmpty()) return true;
    const sample = image.resize({ width: 16, height: 16, quality: "best" });
    const bitmap = sample.toBitmap();
    if (!bitmap || bitmap.length < 4) return true;
    // toBitmap is BGRA; a uniform-black grab has no channel above the noise floor.
    for (let i = 0; i + 2 < bitmap.length; i += 4) {
      if (bitmap[i] > 16 || bitmap[i + 1] > 16 || bitmap[i + 2] > 16) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface GrabbedFrame {
  image: Electron.NativeImage;
  width: number;
  height: number;
}

const LINUX_CAPTURE_TOOL_TIMEOUT_MS = 8_000;
let linuxCaptureCounter = 0;

interface LinuxCaptureTool {
  name: string;
  buildArgs: (filePath: string) => string[];
}

/**
 * External Linux screenshot tools, in preference order, used only when
 * `desktopCapturer` yields no usable frame. On Wayland without a portal
 * session Chromium commonly returns an empty/black thumbnail, even though
 * the compositor's own screenshot tool (e.g. grim on wlroots) can capture.
 */
const LINUX_CAPTURE_TOOLS: readonly LinuxCaptureTool[] = [
  // grim: wlroots/Wayland; file form captures the whole output/desktop.
  { name: "grim", buildArgs: (filePath) => [filePath] },
  { name: "gnome-screenshot", buildArgs: (filePath) => ["-f", filePath] },
  { name: "spectacle", buildArgs: (filePath) => ["-b", "-o", filePath] },
  { name: "maim", buildArgs: (filePath) => [filePath] },
  { name: "scrot", buildArgs: (filePath) => [filePath] },
];

function runLinuxCaptureTool(tool: LinuxCaptureTool, filePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      tool.name,
      tool.buildArgs(filePath),
      {
        shell: false,
        timeout: LINUX_CAPTURE_TOOL_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error) => {
        if (error) reject(error);
        else resolve();
      },
    );
  });
}

function describeLinuxCaptureFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return "not found";
  if (
    code === "ETIMEDOUT" ||
    (error as { killed?: unknown } | undefined)?.killed === true
  ) {
    return "timed out";
  }
  if (code !== undefined && code !== "") return `failed (${String(code)})`;
  return "failed";
}

/**
 * Linux-only fallback: try each external tool into a fresh temp PNG in
 * `os.tmpdir()`, accepting the first non-empty, non-uniform-black image.
 * A missing tool (ENOENT) simply moves on to the next one. The temp file is
 * removed on every path once the image has been decoded into memory.
 * Returned frames are at the captured output's native resolution, rather
 * than the `display.size * scaleFactor` size requested from `desktopCapturer`.
 */
async function grabFrameWithLinuxTools(): Promise<{
  frame: GrabbedFrame | null;
  attempts: string[];
}> {
  const attempts: string[] = [];
  for (const tool of LINUX_CAPTURE_TOOLS) {
    linuxCaptureCounter += 1;
    const filePath = path.join(
      os.tmpdir(),
      `gameindex-overlay-capture-${process.pid}-${Date.now()}-${linuxCaptureCounter}.png`,
    );
    try {
      try {
        await runLinuxCaptureTool(tool, filePath);
      } catch (error) {
        // ENOENT (tool not installed) moves silently to the next tool; the
        // outcome is only surfaced if every fallback fails.
        attempts.push(`${tool.name}: ${describeLinuxCaptureFailure(error)}`);
        continue;
      }
      let size = 0;
      try {
        size = (await fsp.stat(filePath)).size;
      } catch {
        /* missing file counts as no frame */
      }
      if (size <= 0) {
        attempts.push(`${tool.name}: no usable frame`);
        continue;
      }
      let image: Electron.NativeImage;
      try {
        image = nativeImage.createFromPath(filePath);
      } catch {
        attempts.push(`${tool.name}: no usable frame`);
        continue;
      }
      if (image.isEmpty() || isNearUniformBlack(image)) {
        attempts.push(`${tool.name}: empty/black frame`);
        continue;
      }
      const frameSize = image.getSize();
      if (frameSize.width <= 0 || frameSize.height <= 0) {
        attempts.push(`${tool.name}: no usable frame`);
        continue;
      }
      return {
        frame: { image, width: frameSize.width, height: frameSize.height },
        attempts,
      };
    } finally {
      try {
        await fsp.rm(filePath, { force: true });
      } catch {
        /* best-effort temp cleanup */
      }
    }
  }
  return { frame: null, attempts };
}

/**
 * Grab the monitor under the cursor (the display a borderless game is usually
 * on) at native resolution. Serialized: two overlapping hotkey presses would
 * otherwise interleave their hide/show cycles.
 *
 * On Linux, an empty/black `desktopCapturer` thumbnail (common on Wayland
 * without a portal session) falls back to external screenshot tools instead
 * of failing outright; every other platform keeps failing fast as before.
 */
export async function grabScreenFrame(
  preferredDisplay?: Electron.Display | null,
): Promise<GrabbedFrame> {
  if (captureInFlight) {
    throw new Error("another screen capture is already in progress");
  }
  captureInFlight = true;
  try {
    const display = resolveCaptureDisplay({ sessionDisplay: preferredDisplay ?? null });
    const scale = display.scaleFactor || 1;
    const width = Math.max(1, Math.round(display.size.width * scale));
    const height = Math.max(1, Math.round(display.size.height * scale));

    let sources: DesktopCapturerSource[] = [];
    let desktopFailure: string | null = null;
    try {
      sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      });
    } catch (error) {
      if (process.platform !== "linux") throw error;
      desktopFailure = `desktopCapturer failed: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }

    if (desktopFailure === null) {
      const source =
        sources.find((entry) => entry.display_id === String(display.id)) ?? sources[0];
      if (
        source &&
        !source.thumbnail.isEmpty() &&
        !isNearUniformBlack(source.thumbnail)
      ) {
        return { image: source.thumbnail, width, height };
      }
      if (!source || source.thumbnail.isEmpty()) {
        desktopFailure = "screen capture returned no frame";
      } else {
        desktopFailure =
          "protected/exclusive fullscreen: screen capture returned an uniform black frame";
      }
      if (process.platform !== "linux") {
        throw new Error(desktopFailure);
      }
    }

    // Linux only (other platforms threw, or returned, above): desktopCapturer
    // gave no usable frame, so try the external screenshot tools in order.
    const { frame, attempts } = await grabFrameWithLinuxTools();
    if (frame) return frame;
    throw new Error(
      `screen capture failed on Linux: ${desktopFailure ?? "screen capture returned no frame"}; ` +
        `external tools tried: ${attempts.join(", ") || "none"}; ` +
        `install grim, gnome-screenshot, spectacle, maim or scrot, or grant screen-capture (portal) permission`,
    );
  } finally {
    captureInFlight = false;
  }
}

/** Write one grabbed frame into the capture folder and report it. */
export async function writeCapture(
  settings: OverlaySettings,
  title: string,
  displayOptions?: {
    sessionDisplay?: Electron.Display | null;
    overlayDisplay?: Electron.Display | null;
    overlayBounds?: { x: number; y: number; width: number; height: number } | null;
  },
): Promise<ScreenshotResult> {
  const display = resolveCaptureDisplay(displayOptions);
  const frame = await grabScreenFrame(display);
  const wantsJpeg =
    settings.screenshotFormat.toLowerCase() === "jpg" ||
    settings.screenshotFormat.toLowerCase() === "jpeg";

  let bytes: Buffer;
  let ext = "png";
  if (wantsJpeg) {
    try {
      bytes = frame.image.toJPEG(92);
      ext = "jpg";
    } catch {
      bytes = frame.image.toPNG();
      ext = "png";
    }
  } else {
    bytes = frame.image.toPNG();
  }

  const dir = captureDir(settings, title);
  fs.mkdirSync(dir, { recursive: true });

  const now = new Date();
  const timestamp = now.getTime();
  const fileName = `Capture_${timestampPrefix(now)}_${String(timestamp % 1000).padStart(3, "0")}.${ext}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, bytes);

  if (settings.screenshotCopyToClipboard) {
    try {
      await clipboard.write([
        new ClipboardItem({
          "image/png": new Blob([frame.image.toPNG()], { type: "image/png" }),
        }),
      ]);
    } catch (error) {
      console.warn("[overlay] clipboard image write failed:", error);
    }
  }

  return {
    filePath,
    fileName,
    gameTitle: title,
    timestamp,
    width: frame.width,
    height: frame.height,
  };
}
