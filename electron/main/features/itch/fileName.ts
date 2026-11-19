/**
 * File-name resolution for itch.io downloads.
 *
 * itch's upload widget shows a human label ("Windows build", "TreesHateYou.zip")
 * while the signed CDN URL carries the actual file. Saving under the label is
 * what produced extension-less downloads, so the extension is resolved from the
 * signed URL first, then from the response `content-type`, and appended to the
 * label unless it already ends in a file extension.
 */

/** Content types itch's CDN uses for the files the app downloads. */
const EXTENSION_BY_MIME: Record<string, string> = {
  "application/zip": ".zip",
  "application/x-zip-compressed": ".zip",
  "application/x-zip": ".zip",
  "application/x-rar-compressed": ".rar",
  "application/vnd.rar": ".rar",
  "application/x-rar": ".rar",
  "application/x-7z-compressed": ".7z",
  "application/x-7z": ".7z",
  "application/x-tar": ".tar",
  "application/gzip": ".gz",
  "application/x-gzip": ".gz",
  "application/x-bzip2": ".bz2",
  "application/x-xz": ".xz",
  "application/x-msdownload": ".exe",
  "application/x-msdos-program": ".exe",
  "application/vnd.microsoft.portable-executable": ".exe",
  "application/x-msi": ".msi",
  "application/x-apple-diskimage": ".dmg",
  "application/x-iso9660-image": ".iso",
  "application/java-archive": ".jar",
  "application/vnd.android.package-archive": ".apk",
  "application/x-debian-package": ".deb",
  "application/vnd.debian.binary-package": ".deb",
  "application/pdf": ".pdf",
  "application/unitypackage": ".unitypackage",
};

/** Extensions that identify a real file even when they start with a digit. */
const KNOWN_EXTENSIONS = new Set([
  "zip",
  "rar",
  "7z",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "exe",
  "msi",
  "dmg",
  "pkg",
  "appimage",
  "deb",
  "rpm",
  "apk",
  "jar",
  "iso",
  "bin",
  "pdf",
  "love",
  "unitypackage",
  "html",
  "swf",
]);

/** True when the label already carries a plausible extension (`Game 1.0` does not). */
function hasFileExtension(name: string): boolean {
  const match = /\.([a-z0-9]{1,12})$/i.exec(name);
  if (!match) return false;
  const extension = match[1].toLowerCase();
  if (KNOWN_EXTENSIONS.has(extension)) return true;
  // `Game.v1` stays a name; `.pak`, `.wad`, `.rom` are extensions.
  return /^[a-z]{2,6}$/i.test(extension);
}

/** Last path segment's extension, e.g. `.zip` from a signed CDN URL. */
export function extensionFromUrl(rawUrl: string): string | null {
  try {
    const path = new URL(rawUrl).pathname;
    const base = path.slice(path.lastIndexOf("/") + 1);
    const decoded = decodeURIComponent(base);
    const match = /\.([a-z0-9]{1,12})$/i.exec(decoded);
    return match ? `.${match[1].toLowerCase()}` : null;
  } catch {
    return null;
  }
}

/**
 * Map a response `content-type` to an extension. Generic types
 * (`application/octet-stream`) and pages (`text/html`) intentionally return
 * null so a redirect to a login page never renames a download.
 */
export function extensionFromContentType(raw: string | null | undefined): string | null {
  const type = (raw ?? "").split(";")[0].trim().toLowerCase();
  if (!type) return null;
  return EXTENSION_BY_MIME[type] ?? null;
}

/**
 * Extension from a `content-disposition` header, which is where signed CDN
 * responses keep the author's original file name (`filename="Game.zip"`).
 */
export function extensionFromDisposition(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const utf8 = /filename\*\s*=\s*(?:[^']*'[^']*')?([^;]+)/i.exec(raw);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(raw);
  const name = (utf8?.[1] ?? plain?.[1] ?? "").trim();
  if (!name) return null;
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    // Keep the raw name when it is not URI-encoded.
  }
  const match = /\.([a-z0-9]{1,12})$/i.exec(decoded.trim());
  return match ? `.${match[1].toLowerCase()}` : null;
}

/**
 * Build the name to save an itch.io upload as: the upload label, made safe for
 * Windows/Linux file systems, with the resolved extension appended when the
 * label lacks one.
 */
export function itchDownloadFileName(rawName: unknown, extension: string | null): string {
  const cleaned = String(rawName ?? "")
    // Windows forbids these outright; Linux only rejects `/` and NUL.
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    // Trailing dots and spaces produce names Windows silently trims.
    .replace(/[. ]+$/g, "")
    .trim();
  const base = cleaned.slice(0, 150) || "itch-download";
  if (hasFileExtension(base)) return base;
  return extension ? `${base}${extension}` : base;
}
