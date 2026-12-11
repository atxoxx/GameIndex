/**
 * Bounded, cached derivatives for Gallery capture tiles.
 *
 * The Gallery wall and filmstrip render hundreds of full-resolution captures
 * (a 4K screenshot is ~10–20 MB decoded) in ~200 px tiles. This module builds
 * a small PNG once per source revision, caches it under
 * `<userData>/cache/capture-thumbs`, and lets the renderer show the original
 * only when a derivative cannot be produced.
 *
 * Cache file names embed the source path hash plus its size/mtime, so replacing
 * a screenshot transparently invalidates the derivative. The cache is pruned
 * back to a fixed entry cap; generation runs through the shared bounded
 * image-decode queue because `nativeImage` decode/resize/encode is synchronous.
 */
import { nativeImage } from "electron";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

import { cachePath } from "../../lib/paths";
import { writeFileAtomic } from "./atomicFile";
import { imageDecodePending, runImageDecode } from "./imageDecodeQueue";
import { resolveThumbnailSource } from "./paths";

/** Longest edge of a capture derivative, in device pixels. */
const MAX_THUMB_EDGE = 480;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
/** Keep the cache bounded; pruning removes the oldest entries above this. */
const MAX_CACHE_FILES = 2_000;
const PRUNE_EVERY = 200;

/** Refuse extra work instead of growing an unbounded main-thread backlog. */
const MAX_PENDING_GENERATIONS = 24;
let generatedSincePrune = 0;
let pruneChain: Promise<void> = Promise.resolve();

export function captureThumbRoot(): string {
  // Cache data, not user data: `cachePath` lives under `<userData>/cache` and
  // is safe to prune wholesale without touching backups or artwork.
  return cachePath("capture-thumbs");
}

function pathHash(filePath: string): string {
  const key = process.platform === "win32" ? filePath.toLowerCase() : filePath;
  return crypto.createHash("sha1").update(key).digest("hex");
}

function cacheFileName(filePath: string, sizeBytes: number, mtimeMs: number): string {
  return `${pathHash(filePath)}-${sizeBytes}-${Math.trunc(mtimeMs)}.png`;
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await fsp.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function pruneCache(): Promise<void> {
  const root = captureThumbRoot();
  let entries: Array<{ path: string; mtimeMs: number }>;
  try {
    const names = await fsp.readdir(root);
    const pngNames = names.filter((name) => name.toLowerCase().endsWith(".png"));
    const statted = await Promise.all(
      pngNames.map(async (name) => {
        const file = path.join(root, name);
        try {
          const stat = await fsp.stat(file);
          return stat.isFile() ? { path: file, mtimeMs: stat.mtimeMs } : null;
        } catch {
          /* raced away */
          return null;
        }
      }),
    );
    entries = statted.filter(
      (entry): entry is { path: string; mtimeMs: number } => entry !== null,
    );
  } catch {
    return;
  }
  if (entries.length <= MAX_CACHE_FILES) return;
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const excess = entries.slice(MAX_CACHE_FILES);
  for (let index = 0; index < excess.length; index += 32) {
    await Promise.all(
      excess
        .slice(index, index + 32)
        .map((entry) => fsp.rm(entry.path, { force: true }).catch(() => undefined)),
    );
  }
}

function schedulePrune(): void {
  generatedSincePrune += 1;
  if (generatedSincePrune < PRUNE_EVERY) return;
  generatedSincePrune = 0;
  pruneChain = pruneChain.then(pruneCache).catch(() => undefined);
}

async function generate(filePath: string, sizeBytes: number, mtimeMs: number): Promise<string | null> {
  const destination = path.join(captureThumbRoot(), cacheFileName(filePath, sizeBytes, mtimeMs));
  if (await exists(destination)) return destination;

  let image = null as ReturnType<typeof nativeImage.createFromPath> | null;
  // Windows/macOS can decode at the target size directly. Try that first so a
  // full-resolution decode is never paid on the primary capture platforms.
  if (
    (process.platform === "win32" || process.platform === "darwin") &&
    typeof nativeImage.createThumbnailFromPath === "function"
  ) {
    try {
      const thumbnail = await nativeImage.createThumbnailFromPath(filePath, {
        width: MAX_THUMB_EDGE,
        height: MAX_THUMB_EDGE,
      });
      if (!thumbnail.isEmpty()) image = thumbnail;
    } catch {
      /* fall back to the full decode below */
    }
  }
  if (!image || image.isEmpty()) image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) return null;
  const size = image.getSize();
  if (size.width <= 0 || size.height <= 0) return null;

  const scale = Math.min(1, MAX_THUMB_EDGE / Math.max(size.width, size.height));
  const resized =
    scale < 1
      ? image.resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
          quality: "good",
        })
      : image;
  const bytes = resized.toPNG();
  if (!bytes.length) return null;
  await writeFileAtomic(destination, bytes);
  schedulePrune();
  return destination;
}

/**
 * Absolute path of a cached capture derivative, or `null` when the source is
 * not an image inside a known/configured capture root, is a video, is
 * unreadable, oversized, or corrupt.
 *
 * Validation is the same realpath/root check `delete_media_file` uses, without
 * any delete capability. Only the cache directory is ever written to.
 */
export async function captureThumbnailPath(filePath: string): Promise<string | null> {
  const source = resolveThumbnailSource(filePath);
  if (!source || source.sizeBytes > MAX_SOURCE_BYTES) return null;

  const mtimeMs = Math.trunc(source.modifiedAtMs);
  const destination = path.join(
    captureThumbRoot(),
    cacheFileName(source.absolutePath, source.sizeBytes, mtimeMs),
  );
  if (await exists(destination)) return destination;
  if (imageDecodePending() >= MAX_PENDING_GENERATIONS) return null;

  return runImageDecode(async () => {
    try {
      if (await exists(destination)) return destination;
      return await generate(source.absolutePath, source.sizeBytes, mtimeMs);
    } catch {
      return null;
    }
  });
}

/**
 * Remove every cached derivative for a deleted capture. Called after the
 * source is gone, so it cannot re-resolve/stat the file; the delete command
 * passes the real path it already resolved. Only cache entries whose hash
 * matches this exact path are removed.
 */
export async function removeCaptureThumbnails(filePath: string): Promise<void> {
  const raw = filePath?.trim();
  if (!raw || raw.includes("\0") || !path.isAbsolute(raw)) return;
  // Prefer the real path: Windows can report the same folder through an 8.3
  // short name and its long name, and only one of those hashes matches the
  // derivative written from `resolveThumbnailSource`. A deleted/missing source
  // falls back to the resolved path (the delete command passes the real one).
  const resolved = await fsp.realpath(path.resolve(raw)).catch(() => path.resolve(raw));
  const prefix = `${pathHash(resolved)}-`;
  let names: string[];
  try {
    names = await fsp.readdir(captureThumbRoot());
  } catch {
    return;
  }
  const matching = names
    .filter((name) => name.startsWith(prefix) && name.toLowerCase().endsWith(".png"))
    .map((name) => path.join(captureThumbRoot(), name));
  await Promise.all(
    matching.map((file) => fsp.rm(file, { force: true }).catch(() => undefined)),
  );
}
