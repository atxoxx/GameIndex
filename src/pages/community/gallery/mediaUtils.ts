import {
  loadCustomFolders,
  loadRecentCaptures,
  loadScreenshotCache,
  saveRecentCaptures,
  selectRecentCaptures,
} from "../statsStorage";
import type { MediaFile } from "../statsTypes";

export const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "mkv"];

export function isVideoPath(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return VIDEO_EXTENSIONS.includes(ext);
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function sourceLabel(source: string): string {
  switch (source) {
    case "steam":
      return "Steam";
    case "nvidia":
      return "NVIDIA";
    case "amd":
      return "AMD";
    case "obs":
      return "OBS";
    case "windows":
      return "Xbox";
    case "custom":
      return "Custom";
    case "gameindex":
      return "GameIndex";
    default:
      return source;
  }
}

export const SOURCE_IDS = ["steam", "nvidia", "amd", "obs", "windows", "custom", "gameindex"] as const;

/** Locale-aware short date for a capture timestamp (0 renders nothing). */
export function formatCaptureDate(modifiedAt: number, locale?: string): string {
  if (!modifiedAt) return "";
  return new Date(modifiedAt * 1000).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Newest captures known from the last scan, across every detected folder.
 * Overview reads the persisted eight-item projection. Profiles from before
 * that projection pay for one full-cache migration, then stay lightweight.
 */
export function readRecentCaptures(limit: number): MediaFile[] {
  const cached = loadRecentCaptures();
  if (cached) return cached.slice(0, Math.max(0, limit));

  const all: MediaFile[] = [];
  for (const group of loadScreenshotCache()) all.push(...group.screenshots);
  for (const folder of loadCustomFolders()) all.push(...folder.media);
  const recent = selectRecentCaptures(all);
  saveRecentCaptures(recent);
  return recent.slice(0, Math.max(0, limit));
}
