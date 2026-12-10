/**
 * Disk cache for web-game cover images.
 *
 * Portal covers are remote URLs and the renderer needs a stable local path to
 * hand to the `giasset://` protocol (offline cards, no per-render request to
 * the portal). One file per URL, named by a SHA-256 of the URL so the original
 * (often very long, signed, sometimes reused) path is irrelevant.
 *
 * Everything here is best-effort: a cover is decoration, so a bad URL, an
 * upstream error or a full disk resolves `null` instead of rejecting the IPC
 * call. Downloads are bounded and deduped so a grid of cards requesting the
 * same cover fires one request.
 */
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { httpBuffer } from "../../lib/http";
import { cachePath, ensureDir } from "../../lib/paths";

/** A cover is a thumbnail; anything bigger is not a cover worth caching. */
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const COVER_TIMEOUT_MS = 15_000;

/** Bound on the cache directory; the newest files win. */
const MAX_COVER_FILES = 600;
/** Total-corpus bound (~256 MB); pruning stats sizes while it walks. */
const MAX_COVER_DIR_BYTES = 256 * 1024 * 1024;
/** Failed URLs are not retried for this long (a grid re-asks constantly). */
const NEGATIVE_TTL_MS = 10 * 60_000;
/** Cached covers revalidate after a week; failures keep serving the stale file. */
const COVER_TTL_MS = 7 * 24 * 60 * 60_000;

/** Re-scan the directory at most this often, not on every card. */
const PRUNE_INTERVAL_MS = 30 * 60_000;

/** Image extensions kept from the URL; anything else falls back to `.jpg`. */
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]);

/** In-flight downloads, so concurrent cards share one request per URL. */
const inflight = new Map<string, Promise<string | null>>();

/** Recent failures by URL → timestamp; skipped while fresh (see downloadCover). */
const negatives = new Map<string, number>();

function sweepNegatives(now: number): void {
  if (negatives.size < 1000) return;
  for (const [url, at] of negatives) {
    if (now - at >= NEGATIVE_TTL_MS) negatives.delete(url);
  }
}

/**
 * Magic-byte sniff for the image formats portals serve as covers. The
 * `httpBuffer` helper discards response headers, so there is no content-type
 * to validate against; magic bytes are the validator (an HTML error page
 * wearing a `.jpg` URL is not cached). AVIF is recognised via its `ftyp`
 * brand since `.avif` covers are allowed by extension.
 */
function isImageBytes(bytes: Buffer): boolean {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true; // JPEG
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true; // PNG
  }
  if (
    bytes.length >= 6 &&
    bytes.toString("ascii", 0, 4) === "GIF8" &&
    (bytes[4] === 0x37 || bytes[4] === 0x39)
  ) {
    return true; // GIF87a/GIF89a
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return true; // WebP
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 4, 8) === "ftyp" &&
    (bytes.toString("ascii", 8, 12) === "avif" || bytes.toString("ascii", 8, 12) === "avis")
  ) {
    return true; // AVIF/AVIS
  }
  return false;
}

let lastPruneAt = 0;

function coverDir(): string {
  return ensureDir(cachePath("webgames", "covers"));
}

/** Only plain http(s) URLs are fetchable; everything else is ignored. */
function normaliseCoverUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const value = rawUrl.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Re-serialise so the hash is stable for logically identical URLs.
    return url.toString();
  } catch {
    return null;
  }
}

function extensionOf(url: string): string {
  try {
    const extension = path.extname(new URL(url).pathname).toLowerCase();
    return ALLOWED_EXTENSIONS.has(extension) ? extension : ".jpg";
  } catch {
    return ".jpg";
  }
}

/** Absolute cache path for a URL; the hash makes it filesystem-safe. */
function webGameCoverPath(rawUrl: string): string | null {
  const url = normaliseCoverUrl(rawUrl);
  if (!url) return null;
  const hash = createHash("sha256").update(url).digest("hex");
  return path.join(coverDir(), `${hash}${extensionOf(url)}`);
}

/**
 * Drop the oldest files once the cache grows past `MAX_COVER_FILES`. Runs after
 * a write and is throttled, so a feed of 40 cards does not stat 600 files 40
 * times. Failures (permissions, a file removed mid-scan) are ignored.
 */
async function pruneCovers(dir: string): Promise<void> {
  const now = Date.now();
  if (now - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = now;
  try {
    const dirents = await fsp.readdir(dir, { withFileTypes: true });
    const files = (
      await Promise.all(
        dirents
          .filter((entry) => entry.isFile() && !entry.name.endsWith(".part"))
          .map(async (entry) => {
            const file = path.join(dir, entry.name);
            try {
              const stat = await fsp.stat(file);
              return { file, at: stat.mtimeMs, size: stat.size };
            } catch {
              return null;
            }
          }),
      )
    )
      .filter((entry): entry is { file: string; at: number; size: number } => Boolean(entry))
      .sort((a, b) => b.at - a.at);
    // Newest files win against both caps: keep walking until either the
    // count or the total-bytes budget runs out, prune the rest.
    let kept = 0;
    let keptBytes = 0;
    for (const { file, size } of files) {
      if (kept >= MAX_COVER_FILES || keptBytes + size > MAX_COVER_DIR_BYTES) {
        try {
          await fsp.rm(file, { force: true });
        } catch {
          // A locked file is retried on the next prune; it is only cache.
        }
        continue;
      }
      kept += 1;
      keptBytes += size;
    }
  } catch {
    // No directory or an unreadable one: nothing to prune.
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

async function writeCover(file: string, bytes: Buffer): Promise<boolean> {
  // Write beside the final name and rename: a killed process never leaves a
  // truncated image at the path the renderer is about to load.
  const temp = `${file}.${process.pid}.${Date.now()}.part`;
  try {
    await fsp.writeFile(temp, bytes);
    await fsp.rename(temp, file);
    return true;
  } catch (error) {
    try {
      await fsp.rm(temp, { force: true });
    } catch {
      // Best effort.
    }
    // Another instance may have won the same URL race; its file is fine.
    if (await exists(file)) return true;
    console.warn("[webgames] failed to write a cover:", error);
    return false;
  }
}

async function downloadCover(url: string): Promise<string | null> {
  const file = webGameCoverPath(url);
  if (!file) return null;
  const now = Date.now();
  sweepNegatives(now);

  // Fresh-enough cache hit wins outright; an older file is kept as the stale
  // fallback while revalidation runs.
  let staleFile: string | null = null;
  try {
    const stat = await fsp.stat(file);
    if (now - stat.mtimeMs < COVER_TTL_MS) return file;
    staleFile = file;
  } catch {
    // No cached file yet.
  }

  const failedAt = negatives.get(url);
  if (failedAt !== undefined && now - failedAt < NEGATIVE_TTL_MS) {
    return staleFile;
  }

  try {
    const bytes = await httpBuffer(url, {
      timeoutMs: COVER_TIMEOUT_MS,
      retries: 0,
      maxBytes: MAX_COVER_BYTES,
      headers: { accept: "image/*,*/*;q=0.8" },
    });
    // An empty/stub response, or bytes that are not a recognisable image
    // (e.g. an HTML error page), are not worth a cache entry.
    if (bytes.length < 24 || !isImageBytes(bytes)) {
      negatives.set(url, Date.now());
      return staleFile;
    }
    if (!(await writeCover(file, bytes))) {
      negatives.set(url, Date.now());
      return staleFile;
    }
    negatives.delete(url);

    void pruneCovers(path.dirname(file));
    return file;
  } catch {
    negatives.set(url, Date.now());
    return staleFile;
  }
}

/**
 * Return the absolute path of a cached cover, downloading it on first use.
 * Resolves `null` for anything that is not a usable http(s) image; callers can
 * simply fall back to the remote URL or a placeholder.
 */
export function cacheWebGameCover(rawUrl: unknown): Promise<string | null> {
  const url = normaliseCoverUrl(rawUrl);
  if (!url) return Promise.resolve(null);

  const existing = inflight.get(url);
  if (existing) return existing;

  let job: Promise<string | null>;
  job = downloadCover(url).finally(() => {
    if (inflight.get(url) === job) inflight.delete(url);
  });
  inflight.set(url, job);
  return job;
}
