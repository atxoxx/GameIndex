/**
 * Capture-root registry and path guards for the media commands.
 *
 * The Gallery sends absolute folders the user picked, and the delete action
 * sends a file path that came back from a previous scan. Neither is trusted:
 * listing is only allowed for a real directory that is not a filesystem or
 * profile root, and deletion additionally requires the file to live below a
 * root this process has actually scanned (or a known capture root).
 *
 * Ported from the guards in `src-tauri/src/media.rs` and
 * `src-tauri/src/library_health.rs`, extended with a persisted root list so a
 * renderer bug cannot turn `delete_media_file` into a general delete primitive.
 */
import { app } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { userDataPath } from "../../lib/paths";
import { createSqliteStore } from "../../state/sqliteStore";
import { loadOverlayStore } from "../../surfaces/overlaySettings";

export interface MediaFileRef {
  path: string;
  /** Unix seconds; 0 when metadata could not be read. */
  modifiedAt: number;
}

interface MediaRootsDocument {
  version: number;
  roots: string[];
}

const MAX_ROOTS = 128;

const rootsStore = createSqliteStore<MediaRootsDocument>({
  domain: "kv",
  document: "media-roots",
  createDefault: () => ({ version: 1, roots: [] }),
  normalize: (value) => ({
    version: 1,
    roots: Array.isArray(value.roots)
      ? value.roots.filter((entry): entry is string => typeof entry === "string")
      : [],
  }),
});

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "bmp", "webp"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "mkv"]);

export function isCaptureExtension(extension: string, includeVideo: boolean): boolean {
  const lower = extension.trim().toLowerCase().replace(/^\./, "");
  return IMAGE_EXTENSIONS.has(lower) || (includeVideo && VIDEO_EXTENSIONS.has(lower));
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32"
    ? resolved.toLowerCase().replace(/\//g, "\\")
    : resolved.replace(/\\/g, "/");
}

export function isInsideRoot(candidate: string, root: string): boolean {
  if (!candidate || !root) return false;
  return isInsideNormalized(
    normalizeForCompare(candidate),
    normalizeForCompare(root),
  );
}

/** `isInsideRoot` on already-normalised compare strings (no re-resolving). */
function isInsideNormalized(child: string, parentRaw: string): boolean {
  const parent = parentRaw.replace(/[\\/]+$/, "");
  if (!parent) return false;
  if (child === parent) return true;
  // Use the separator of the normalised form, not the host's `path.sep`: tests
  // (and future callers) may compare Windows-shaped paths on a POSIX host.
  const separator = parent.includes("\\") ? "\\" : "/";
  return child.startsWith(`${parent}${separator}`);
}

function realPathOrResolved(value: string): string {
  try {
    return fs.realpathSync.native(value);
  } catch {
    try {
      return fs.realpathSync(value);
    } catch {
      return path.resolve(value);
    }
  }
}

function isFilesystemRoot(value: string): boolean {
  const resolved = path.resolve(value);
  return path.parse(resolved).root === resolved;
}

function forbiddenRoots(): string[] {
  const candidates: string[] = [];
  const push = (value: string | undefined | null) => {
    if (value && value.trim()) candidates.push(realPathOrResolved(value));
  };
  try {
    push(app.getPath("userData"));
  } catch {
    push(userDataPath());
  }
  try {
    push(app.getPath("appData"));
  } catch {
    /* not available in the harness */
  }
  try {
    push(app.getPath("temp"));
  } catch {
    /* not available in the harness */
  }
  push(os.homedir());
  push(process.env.SystemRoot);
  push(process.env.ProgramFiles);
  push(process.env["ProgramFiles(x86)"]);
  push(process.env.ProgramW6432);
  return candidates;
}

/** A folder root the Gallery is allowed to scan. */
export function assertListableFolder(folderPath: string): string {
  const raw = folderPath?.trim();
  if (!raw) throw new Error("A folder path is required.");
  if (raw.includes("\0")) throw new Error("Invalid folder path.");
  if (raw.split(/[\\/]+/).includes("..")) {
    throw new Error("Refusing a folder path that traverses upward — pick the folder directly.");
  }
  if (!path.isAbsolute(raw)) throw new Error("Choose an absolute capture folder.");
  const resolved = path.resolve(raw);
  if (isFilesystemRoot(resolved)) {
    throw new Error("Refusing to scan an entire drive — choose a capture folder instead.");
  }
  const resolvedNorm = normalizeForCompare(resolved);
  const forbidden = forbiddenRoots();
  if (forbidden.some((root) => normalizeForCompare(root) === resolvedNorm)) {
    throw new Error("Refusing to scan a system or profile folder — choose a capture folder.");
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error("Folder not found — it may have been moved or deleted.");
  }
  if (!stat.isDirectory()) throw new Error("That path is not a folder.");

  // Do not let a normalized ".." walk upward to a parent of a folder the
  // Gallery already scanned: deleting from that parent would widen the root
  // set beyond the user's chosen capture folder.
  for (const root of rootsStore.read().roots) {
    const rootNorm = normalizeForCompare(root);
    if (rootNorm !== resolvedNorm && isInsideNormalized(rootNorm, resolvedNorm)) {
      throw new Error(
        "Refusing to scan a parent of an existing capture folder — pick the capture folder directly.",
      );
    }
  }

  return realPathOrResolved(resolved);
}

/**
 * Default capture folders plus the ones the user configured in overlay.json.
 * Returned unresolved: the sole caller (`knownRoots`) realpaths each entry
 * exactly once, instead of paying a second `realpathSync` per root per call.
 */
function configuredRoots(): string[] {
  const roots: string[] = [];
  const push = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    roots.push(trimmed);
  };
  try {
    push(path.join(app.getPath("pictures"), "Screenshots"));
  } catch {
    push(path.join(os.homedir(), "Pictures", "Screenshots"));
  }
  try {
    push(path.join(app.getPath("videos"), "Captures"));
  } catch {
    push(path.join(os.homedir(), "Videos", "Captures"));
  }
  try {
    const { settings } = loadOverlayStore();
    if (typeof settings.screenshotFolder === "string") push(settings.screenshotFolder);
    if (typeof settings.videoFolder === "string") push(settings.videoFolder);
  } catch {
    /* overlay settings are optional */
  }
  return roots;
}

interface KnownRoot {
  resolved: string;
  normalized: string;
}

/**
 * Every root a delete may target, newest registered first, with the compare
 * string precomputed so per-file checks do not re-normalise every root.
 * Realpaths are memoised within the call (the same raw string can appear as
 * both a registered and a configured root), never across calls.
 */
function knownRoots(): KnownRoot[] {
  const out: KnownRoot[] = [];
  const seen = new Set<string>();
  const realpathByRaw = new Map<string, string>();
  for (const root of [...rootsStore.read().roots, ...configuredRoots()]) {
    let resolved = realpathByRaw.get(root);
    if (resolved === undefined) {
      resolved = realPathOrResolved(root);
      realpathByRaw.set(root, resolved);
    }
    const normalized = normalizeForCompare(resolved);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({ resolved, normalized });
  }
  return out;
}

/** Every root a delete may target, newest registered first. */
export function knownMediaRoots(): string[] {
  return knownRoots().map((root) => root.resolved);
}

/** Remember a folder the Gallery successfully scanned. */
export function registerMediaRoot(folderPath: string): void {
  const resolved = realPathOrResolved(folderPath);
  if (isFilesystemRoot(resolved)) return;
  const key = normalizeForCompare(resolved);
  const doc = rootsStore.read();
  if (doc.roots.some((root) => normalizeForCompare(root) === key)) return;
  const roots = [...doc.roots, resolved].slice(-MAX_ROOTS);
  rootsStore.write({ version: 1, roots });
}

export interface ResolvedCaptureFile {
  /** Real path after symlink resolution. */
  absolutePath: string;
  extension: string;
  sizeBytes: number;
  /** Source mtime in milliseconds, used to key read-only cache derivatives. */
  modifiedAtMs: number;
}

/**
 * Shared validation for a file inside a known/configured capture root.
 *
 * Read-only consumers (thumbnail derivatives) and destructive consumers
 * (`delete_media_file`) use the same root/realpath/extension checks; only the
 * destructive caller is allowed to request video extensions and proceed.
 */
function resolveKnownMediaFile(filePath: string, includeVideo: boolean): ResolvedCaptureFile {
  const raw = filePath?.trim();
  if (!raw) throw new Error("A capture file path is required.");
  if (raw.includes("\0")) throw new Error("Invalid capture path.");
  if (raw.split(/[\\/]+/).includes("..")) {
    throw new Error("Refusing a capture path that traverses upward.");
  }
  if (!path.isAbsolute(raw)) throw new Error("Capture paths must be absolute.");
  const absolute = realPathOrResolved(path.resolve(raw));
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absolute);
  } catch {
    throw new Error("Capture file not found — it may have been moved or deleted.");
  }
  if (!stat.isFile()) throw new Error("That path is not a file.");
  const extension = path.extname(absolute).replace(/^\./, "").toLowerCase();
  if (!isCaptureExtension(extension, includeVideo)) {
    throw new Error(
      includeVideo
        ? "Not a capture file — only images and clips can be deleted."
        : "Not a capture image.",
    );
  }
  const childNorm = normalizeForCompare(absolute);
  const roots = knownRoots();
  if (!roots.some((root) => isInsideNormalized(childNorm, root.normalized))) {
    throw new Error(
      includeVideo
        ? "Refusing to delete a file outside the configured capture folders — rescan the folder first."
        : "Refusing to read a file outside the configured capture folders — rescan the folder first.",
    );
  }
  return { absolutePath: absolute, extension, sizeBytes: stat.size, modifiedAtMs: stat.mtimeMs };
}

/** Resolve a file the Gallery asked to delete (images and video clips). */
export function resolveCaptureFile(filePath: string): ResolvedCaptureFile {
  return resolveKnownMediaFile(filePath, true);
}

/**
 * Resolve a read-only image capture for a cache derivative. Returns `null`
 * instead of throwing so the renderer simply keeps the original fallback for
 * unknown, outside-root, missing or video paths.
 */
export function resolveThumbnailSource(filePath: string): ResolvedCaptureFile | null {
  try {
    return resolveKnownMediaFile(filePath, false);
  } catch {
    return null;
  }
}
