import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { isVideoPath } from "./mediaUtils";

// Map a capture extension to a MIME type so the Blob URL renders in
// `<img>`/`<video>` without relying on content sniffing.
const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
};

function mimeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/** Blob fallback is only worth it for small stills — a whole video buffer
 *  in renderer memory for a tile that failed once is never right. */
const MAX_BLOB_BYTES = 2 * 1024 * 1024;

// ── Module-level thumbnail cache + batching ────────────────────────────────
// Tiles mount by the dozen; each used to fire its own singular
// `media_thumbnail_path` IPC. Requests now collect for 50ms and flush as one
// `media_thumbnail_paths` batch (Worker C's backend contract), with results
// cached by path and concurrent requests for the same path deduplicated to
// one in-flight promise. If the batch invoke fails (older backend), every
// pending path falls back to the existing singular command.
const thumbCache = new Map<string, string | null>();
const thumbInFlight = new Map<string, Promise<string | null>>();
const batchWaiters = new Map<string, Array<(value: string | null) => void>>();
let batchTimer: ReturnType<typeof setTimeout> | null = null;

export function clearMediaThumbnailCache(): void {
  thumbCache.clear();
  thumbInFlight.clear();
  batchWaiters.clear();
  if (batchTimer) {
    clearTimeout(batchTimer);
    batchTimer = null;
  }
}

async function fetchSingularThumbnail(path: string): Promise<string | null> {
  try {
    const result = await invoke<string | null>("media_thumbnail_path", {
      filePath: path,
    });
    return result ?? null;
  } catch {
    return null;
  }
}

async function flushThumbnailBatch(): Promise<void> {
  batchTimer = null;
  const paths = [...batchWaiters.keys()];
  const waiters = new Map(batchWaiters);
  batchWaiters.clear();
  if (paths.length === 0) return;

  let results: Record<string, string | null> | null = null;
  try {
    const raw = await invoke<Record<string, string | null>>(
      "media_thumbnail_paths",
      { paths },
    );
    if (raw && typeof raw === "object") results = raw;
  } catch {
    results = null; // fall through to the singular command per path
  }

  for (const path of paths) {
    const value = results ? (results[path] ?? null) : await fetchSingularThumbnail(path);
    thumbCache.set(path, value);
    for (const resolve of waiters.get(path) ?? []) resolve(value);
  }
}

function requestThumbnail(path: string): Promise<string | null> {
  const cached = thumbCache.get(path);
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = thumbInFlight.get(path);
  if (existing) return existing;

  const promise = new Promise<string | null>((resolve) => {
    const waiters = batchWaiters.get(path);
    if (waiters) waiters.push(resolve);
    else batchWaiters.set(path, [resolve]);
    if (!batchTimer) {
      batchTimer = setTimeout(() => {
        void flushThumbnailBatch();
      }, 50);
    }
  }).then((value) => {
    thumbInFlight.delete(path);
    return value;
  });
  thumbInFlight.set(path, promise);
  return promise;
}

interface MediaSrcOptions {
  /**
   * Ask the backend for a bounded, cached derivative first (Gallery wall and
   * filmstrip tiles). A missing derivative falls back to the original
   * capture; for videos that fallback streams via range requests with
   * `preload="metadata"` (near-viewport tiles only), so the tile shows a
   * poster frame instead of pulling the whole clip file.
   */
  thumbnail?: boolean;
}

/**
 * Resolve a capture file to a displayable URL.
 *
 * With `thumbnail`, the small cached derivative is requested first (batched
 * across tiles, cached module-wide); without it (the lightbox) the original
 * is used. `convertFileSrc` (the asset protocol) is tried next, and a media
 * element error falls back to `read_media_file` + a Blob URL for stills
 * under 2MB only (never for video), revoked when the path changes or the
 * component unmounts.
 */
export function useMediaFallbackSrc(path: string, options: MediaSrcOptions = {}) {
  const { thumbnail = false } = options;
  const wantsThumbnail = thumbnail;
  const [src, setSrc] = useState<string | null>(() =>
    wantsThumbnail ? null : convertFileSrc(path)
  );
  const [failed, setFailed] = useState(false);
  const blobUrlRef = useRef<string | null>(null);
  const inflightRef = useRef(false);
  // True while `src` points at the backend derivative, so the first load
  // error falls back to the original instead of a Blob round-trip.
  const showingThumbnailRef = useRef(false);
  // Bumped on every path change/unmount so a late-resolving fetch or thumbnail
  // request for a previous path can't install a URL that is never revoked.
  const genRef = useRef(0);

  useEffect(() => {
    const gen = ++genRef.current;
    setFailed(false);
    inflightRef.current = false;
    showingThumbnailRef.current = false;
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }

    if (!thumbnail) {
      setSrc(convertFileSrc(path));
      return () => {
        genRef.current = gen + 1;
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
          blobUrlRef.current = null;
        }
      };
    }

    setSrc(null);
    const cached = thumbCache.get(path);
    if (cached !== undefined) {
      if (cached) {
        showingThumbnailRef.current = true;
        setSrc(convertFileSrc(cached));
      } else if (isVideoPath(path)) {
        // No poster frame from the backend: stream the original with range
        // requests (the tile uses preload="metadata", gated to near-viewport
        // tiles) so the clip shows its first frame as a preview.
        setSrc(convertFileSrc(path));
      } else {
        setSrc(convertFileSrc(path));
      }
      return () => {
        genRef.current = gen + 1;
      };
    }

    requestThumbnail(path)
      .then((thumbnailPath) => {
        if (gen !== genRef.current) return;
        if (thumbnailPath) {
          showingThumbnailRef.current = true;
          setSrc(convertFileSrc(thumbnailPath));
        } else if (isVideoPath(path)) {
          setSrc(convertFileSrc(path));
        } else {
          setSrc(convertFileSrc(path));
        }
      })
      .catch(() => {
        if (gen !== genRef.current) return;
        setSrc(convertFileSrc(path));
      });

    return () => {
      genRef.current = gen + 1;
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [path, thumbnail]);

  const handleError = useCallback(() => {
    // Derivative unavailable/corrupt at read time: show the original.
    if (showingThumbnailRef.current) {
      showingThumbnailRef.current = false;
      setSrc(convertFileSrc(path));
      return;
    }
    // Blob fallback is for stills only, and only small ones — never pull a
    // whole video (or a huge still) into renderer memory for a tile.
    if (isVideoPath(path)) {
      setFailed(true);
      return;
    }
    if (inflightRef.current || blobUrlRef.current) return;
    inflightRef.current = true;
    const gen = genRef.current;
    invoke<ArrayBuffer>("read_media_file", { filePath: path })
      .then((bytes) => {
        if (gen !== genRef.current) return;
        if (bytes.byteLength >= MAX_BLOB_BYTES) {
          setFailed(true);
          return;
        }
        const url = URL.createObjectURL(new Blob([bytes], { type: mimeFromPath(path) }));
        blobUrlRef.current = url;
        setSrc(url);
      })
      .catch(() => {
        if (gen === genRef.current) setFailed(true);
      })
      .finally(() => {
        inflightRef.current = false;
      });
  }, [path]);

  return { src, failed, handleError };
}
