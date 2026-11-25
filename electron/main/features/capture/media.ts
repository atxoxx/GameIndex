/**
 * Pure helpers for clip post-processing: trimming a saved clip and generating
 * a JPEG thumbnail.
 *
 * Nothing here touches Electron, the filesystem or a child process. The caller
 * spawns the argv arrays and supplies file metadata, which keeps the fragile
 * parts (timestamp formatting, stream copy vs re-encode, cache keys) unit
 * testable without a desktop session or a real encoder.
 */
import { createHash } from "node:crypto";
import path from "node:path";

export interface TrimRange {
  startMs: number;
  endMs: number;
}

/** A trim shorter than this is not worth offering in the UI. */
const MIN_TRIM_MS = 250;

/** Seconds with the three decimals ffmpeg/ffprobe accept. */
function seconds(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  return (safe / 1000).toFixed(3);
}

/** Positive finite number, otherwise 0. Zero is a valid edge (start of clip). */
function nonNegative(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Clamp a requested range into `[0, durationMs]`.
 *
 * `startMs`/`endMs` that are missing, non-finite or negative become 0, which
 * makes a missing/unusable end fall back to the whole clip. A request that
 * ends before it starts is also treated as "whole clip". The returned range is
 * always at least {@link MIN_TRIM_MS} long when the clip allows it; short clips
 * are returned whole instead of padded past their duration.
 */
export function clampTrimRange(range: Partial<TrimRange>, durationMs: number): TrimRange {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    // Unknown/empty clip: the only honest range is an empty whole-clip marker.
    return { startMs: 0, endMs: 0 };
  }

  const duration = durationMs;
  const start = Math.min(nonNegative(range.startMs), duration);
  const end = Math.min(nonNegative(range.endMs), duration);

  if (end <= start) return { startMs: 0, endMs: duration };

  if (end - start < MIN_TRIM_MS) {
    if (duration <= MIN_TRIM_MS) return { startMs: 0, endMs: duration };
    // Grow forward first, then back from the end when the request sits at the
    // very end of the clip. Never leave the `[0, duration]` window.
    const grownEnd = Math.min(duration, start + MIN_TRIM_MS);
    const grownStart = Math.max(0, grownEnd - MIN_TRIM_MS);
    return { startMs: grownStart, endMs: grownEnd };
  }

  return { startMs: start, endMs: end };
}

/**
 * ffmpeg argv for a trim.
 *
 * `reencode: false` is a stream copy: fast and keyframe accurate, which is what
 * a gallery "trim" wants. `reencode: true` re-encodes frame-accurately (and is
 * the only mode that can cut inside a keyframe). `-ss` always precedes `-i` so
 * the demuxer seeks instead of decoding and discarding.
 */
export function trimArgs(
  inputPath: string,
  outputPath: string,
  range: TrimRange,
  options: { container: "mp4" | "mkv" | "webm"; reencode: boolean },
): string[] {
  const startMs = Number.isFinite(range.startMs) ? Math.max(0, range.startMs) : 0;
  const endMs = Number.isFinite(range.endMs) ? Math.max(startMs, range.endMs) : startMs;
  const durationMs = endMs - startMs;
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    seconds(startMs),
    "-i",
    inputPath,
    "-t",
    seconds(durationMs),
    "-map",
    "0",
  ];

  if (options.reencode) {
    if (options.container === "webm") {
      args.push("-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p");
      args.push("-c:a", "libopus", "-b:a", "160k");
    } else {
      args.push(
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
      );
    }
  } else {
    args.push("-c", "copy", "-avoid_negative_ts", "make_zero");
  }

  // Faststart rewrites the moov atom, so it only makes sense for the MP4
  // muxer; matroska/webm reject the flag.
  if (options.container === "mp4") args.push("-movflags", "+faststart");

  args.push(outputPath);
  return args;
}

/**
 * One-frame JPEG thumbnail argv at `atMs`.
 *
 * `maxWidth` caps the width (the common case is landscape gameplay, where it
 * is also the longest side); `-2` keeps the height even for the encoder.
 */
export function thumbnailArgs(
  inputPath: string,
  outputPath: string,
  atMs: number,
  maxWidth = 480,
): string[] {
  const width =
    typeof maxWidth === "number" && Number.isFinite(maxWidth) && maxWidth > 0
      ? Math.max(2, Math.round(maxWidth))
      : 480;

  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    seconds(atMs),
    "-i",
    inputPath,
    "-frames:v",
    "1",
    "-vf",
    // The single quotes protect the comma inside min() from ffmpeg's filter
    // parser (they are consumed by ffmpeg; we spawn with argv only, no shell).
    `scale='min(${width},iw)':-2`,
    "-q:v",
    "3",
    outputPath,
  ];
}

/**
 * Stable cache key for one revision of a clip file: sha1 of the path plus its
 * mtime and size. Any edit/touch changes the key, so a stale thumbnail can
 * never shadow a newer clip.
 */
export function clipThumbKey(filePath: string, mtimeMs: number, sizeBytes: number): string {
  const hash = createHash("sha1");
  // NUL cannot appear in a path, so the fields stay unambiguous.
  hash.update(filePath, "utf8");
  hash.update("\0");
  hash.update(String(mtimeMs), "utf8");
  hash.update("\0");
  hash.update(String(sizeBytes), "utf8");
  return hash.digest("hex");
}

/** `<cacheDir>/<first two chars>/<key>.jpg` */
export function clipThumbPath(cacheDir: string, key: string): string {
  return path.join(cacheDir, key.slice(0, 2), `${key}.jpg`);
}

/**
 * Parse the numeric stdout of ffprobe's `format=duration` query.
 * Returns null for empty, non-numeric, negative or non-finite output.
 */
export function parseDurationSeconds(stdout: string): number | null {
  const text = stdout.trim();
  // Decimal only: `Number()` alone would accept "0x10" and "Infinity".
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
}

/**
 * Suggested output name for a trimmed clip, in the same directory as the
 * original: `<base>.trim.<ext>`, then `<base>.trim_2.<ext>`, ... until one is
 * free. `exists` receives the bare file name (not a full path).
 */
export function trimmedFileName(filePath: string, exists: (name: string) => boolean): string {
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);

  let candidate = `${base}.trim${ext}`;
  if (!exists(candidate)) return candidate;

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    candidate = `${base}.trim_${suffix}${ext}`;
    if (!exists(candidate)) return candidate;
  }
  // Practically unreachable; keep the last candidate instead of looping.
  return candidate;
}
