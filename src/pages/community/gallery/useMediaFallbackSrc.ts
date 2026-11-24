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

export interface MediaSrcOptions {
  /**
   * Ask the backend for a bounded, cached derivative first (Gallery wall and
   * filmstrip tiles). Videos and failed derivatives fall back to the original
   * capture, so a missing cache never turns a tile blank.
   */
  thumbnail?: boolean;
}

/**
 * Resolve a capture file to a displayable URL.
 *
 * With `thumbnail`, the small cached derivative is requested first; without
 * it (the lightbox) the original is used. `convertFileSrc` (the asset
 * protocol) is tried next, and a media element error falls back to
 * `read_media_file` and a Blob URL that is revoked when the path changes or
 * the component unmounts — memory stays bounded by what is mounted.
 */
export function useMediaFallbackSrc(path: string, options: MediaSrcOptions = {}) {
  const { thumbnail = false } = options;
  const wantsThumbnail = thumbnail && !isVideoPath(path);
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

    if (!thumbnail || isVideoPath(path)) {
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
    invoke<string | null>("media_thumbnail_path", { filePath: path })
      .then((thumbnailPath) => {
        if (gen !== genRef.current) return;
        if (thumbnailPath) {
          showingThumbnailRef.current = true;
          setSrc(convertFileSrc(thumbnailPath));
        } else {
          setSrc(convertFileSrc(path));
        }
      })
      .catch(() => {
        if (gen === genRef.current) setSrc(convertFileSrc(path));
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
    if (inflightRef.current || blobUrlRef.current) return;
    inflightRef.current = true;
    const gen = genRef.current;
    invoke<ArrayBuffer>("read_media_file", { filePath: path })
      .then((bytes) => {
        if (gen !== genRef.current) return;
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
