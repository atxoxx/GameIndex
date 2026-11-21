// Download folder / file naming helpers.
//
// Two problems this solves:
//   1. The modal silently appended a game subfolder to whatever folder the user
//      picked, so choosing `D:\Games\Skyrim` produced
//      `D:\Games\Skyrim\Skyrim`. `downloadFolderFor` is the single place that
//      decides the final folder, and it can be told not to add the subfolder.
//   2. Game names are not valid Windows folder names as-is: characters such as
//      `:` or `?` are illegal, names may not end in a dot or space, and names
//      like `CON` or `COM1` are reserved. Windows rejects those silently or
//      renames them, so the download landed somewhere unexpected.
//      `sanitizeFolderName` normalises them once for every caller.

/** Folder used when a game name sanitises down to nothing. */
export const FALLBACK_FOLDER_NAME = "Game";

/** Windows rejects these device names with or without an extension. */
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Keeps a single path segment well inside the 255-character limit. */
const MAX_FOLDER_SEGMENT = 80;

/** Keeps generated file names inside the same limit. */
const MAX_FILE_SEGMENT = 150;

function stripTrailingDotsAndSpaces(value: string): string {
  return value.replace(/[. ]+$/g, "").trim();
}

function truncate(value: string, max: number): string {
  // Array.from keeps surrogate pairs (emoji, some CJK) in one piece.
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

/**
 * Turn a display name into a folder name Windows, macOS and Linux all accept.
 * Illegal characters become spaces, runs of whitespace collapse, trailing dots
 * and spaces are removed, reserved device names are prefixed with `_`, and the
 * result is capped so long release names cannot break the path.
 */
export function sanitizeFolderName(
  raw: string,
  fallback: string = FALLBACK_FOLDER_NAME,
): string {
  let name = (raw ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  name = stripTrailingDotsAndSpaces(name);

  // "CON" and "CON.txt" are both reserved; judge the stem, not the suffix.
  const stem = name.split(".")[0]?.trim() ?? "";
  if (RESERVED_WINDOWS_NAMES.test(stem)) name = `_${name}`;

  name = stripTrailingDotsAndSpaces(truncate(name, MAX_FOLDER_SEGMENT));

  if (!name || /^\.+$/.test(name)) return fallback;
  return name;
}

/**
 * Turn a suggested download file name into something safe to write. Extension
 * dots are preserved; only the characters and edge cases Windows rejects are
 * changed.
 */
export function sanitizeFileName(
  raw: string,
  fallback: string = "download",
): string {
  let name = (raw ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>:"/\\|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  name = stripTrailingDotsAndSpaces(name);

  const stem = name.split(".")[0]?.trim() ?? "";
  if (RESERVED_WINDOWS_NAMES.test(stem)) name = `_${name}`;

  name = stripTrailingDotsAndSpaces(truncate(name, MAX_FILE_SEGMENT));

  if (!name || /^\.+$/.test(name)) return fallback;
  return name;
}

/**
 * Join a base folder and a child name, keeping the separator style the user's
 * path already uses. Trailing/leading separators are not doubled.
 */
export function joinPath(base: string, child: string): string {
  const left = (base ?? "").trim();
  const right = (child ?? "").trim();
  if (!left) return right;
  if (!right) return left;
  const separator = left.includes("\\") ? "\\" : "/";
  return `${left.replace(/[\\/]+$/, "")}${separator}${right.replace(/^[\\/]+/, "")}`;
}

/** Paths handed to the backend always use forward slashes. */
export function toEnginePath(path: string): string {
  return (path ?? "").replace(/\\/g, "/");
}

/** Path shown to the user uses the platform's separator. */
export function toDisplayPath(
  path: string,
  separator: "\\" | "/" = detectPathSeparator(),
): string {
  if (!path) return path;
  return path.replace(/[\\/]+/g, separator);
}

function detectPathSeparator(): "\\" | "/" {
  if (typeof navigator === "undefined") return "/";
  return /^win/i.test(navigator.platform ?? "") ? "\\" : "/";
}

/**
 * The folder a download actually lands in.
 *
 * Returns "" when no folder has been picked yet (the caller shows its
 * "choose a folder" state). With `createSubfolder`, the game name is added
 * unless the picked folder already ends with it.
 */
export function downloadFolderFor(
  savePath: string | null | undefined,
  gameName: string,
  createSubfolder: boolean,
): string {
  const base = (savePath ?? "").trim();
  if (!base) return "";

  if (!createSubfolder) return toEnginePath(base);

  const folder = sanitizeFolderName(gameName);
  const normalizedBase = toEnginePath(base).replace(/\/+$/, "");
  if (!normalizedBase) return `/${folder}`;

  const lowerBase = normalizedBase.toLowerCase();
  const lowerFolder = folder.toLowerCase();
  if (lowerBase.endsWith(`/${lowerFolder}`)) return normalizedBase;

  return `${normalizedBase}/${folder}`;
}
