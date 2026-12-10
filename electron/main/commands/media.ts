/**
 * Media library: screenshot folders, orphaned artwork, shared image/video files.
 *
 * Workstream: `media`. Reference: `git show 1b4a698b:src-tauri/src/media.rs`,
 * `system_screenshots.rs`, `library_health.rs`.
 */
import { registerCommands, type CommandHandler } from "../ipc";
import {
  deleteMediaFile,
  detectSteamScreenshotFolders,
  detectSystemScreenshotFolders,
  listMediaFiles,
} from "../features/media/captures";
import {
  deleteOrphanedArtwork,
  scanOrphanedArtwork,
} from "../features/media/artworkScan";
import { captureThumbnailPath } from "../features/media/captureThumbs";

function text(args: Record<string, unknown>, key: string, fallback = ""): string {
  const value = args[key];
  return typeof value === "string" ? value : fallback;
}

export const mediaCommands: Record<string, CommandHandler> = {
  list_media_files: (args) => listMediaFiles(text(args, "folderPath")),

  delete_media_file: (args) => deleteMediaFile(text(args, "path")),

  /** Small cached derivative for a Gallery tile; `null` keeps the original. */
  media_thumbnail_path: (args) =>
    captureThumbnailPath(text(args, "filePath") || text(args, "file_path")),

  /**
   * Batch form of `media_thumbnail_path`: maps each requested path to its
   * cached derivative (or `null`). Sequential by design — generation already
   * runs through the bounded image-decode queue, so the singular logic's
   * pending-work cap applies unchanged.
   */
  media_thumbnail_paths: async (args) => {
    const paths = Array.isArray(args.paths)
      ? args.paths.filter((entry): entry is string => typeof entry === "string")
      : [];
    const result: Record<string, string | null> = {};
    for (const filePath of paths) {
      result[filePath] = await captureThumbnailPath(filePath);
    }
    return result;
  },

  detect_steam_screenshot_folders: () => detectSteamScreenshotFolders(),

  detect_system_screenshot_folders: () => detectSystemScreenshotFolders(),

  scan_orphaned_artwork: () => scanOrphanedArtwork(),

  delete_orphaned_artwork: (args) => {
    const relativePaths = Array.isArray(args.relativePaths)
      ? args.relativePaths.filter((entry): entry is string => typeof entry === "string")
      : [];
    return deleteOrphanedArtwork(relativePaths);
  },
};

export function registerMediaCommands(): void {
  registerCommands(mediaCommands, { override: true });
}
