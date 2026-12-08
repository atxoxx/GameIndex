/**
 * Single naming/support decision for artwork thumbnails, shared by the
 * renderer URL helper and the Electron artwork store.
 *
 * `nativeImage` can only encode PNG, so a derivative is written only for the
 * source formats it can decode: PNG, JPEG, GIF and WebP. GIF/WebP are copied
 * verbatim (real bytes, animation preserved); the rest become `.png`.
 *
 * ICO and AVIF are deliberately unsupported: `nativeImage` decoding is not
 * guaranteed for them, so the backend does not create a derivative and the
 * renderer must not ask for one. Both sides use these functions so the
 * decision cannot drift.
 */

const SUPPORTED_SOURCE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const LEADING_DOT = /^\./;

function normalizeExtension(sourceExtension: string): string {
  return sourceExtension.trim().replace(LEADING_DOT, "").toLowerCase();
}

/** True when the backend can produce a derivative for this source format. */
export function supportsArtworkDerivative(sourceExtension: string): boolean {
  return SUPPORTED_SOURCE_EXTENSIONS.has(normalizeExtension(sourceExtension));
}

/**
 * Extension of the derivative for a supported source, or `null` when the
 * backend will not create one. GIF/WebP keep their format because the bytes
 * are copied; everything else becomes an honest `.png`.
 */
export function artworkThumbExtension(sourceExtension: string): string | null {
  const extension = normalizeExtension(sourceExtension);
  if (!SUPPORTED_SOURCE_EXTENSIONS.has(extension)) return null;
  return extension === "gif" || extension === "webp" ? extension : "png";
}

/** E.g. `cover` + `jpg` -> `cover_thumb.png`; unsupported -> `null`. */
export function artworkThumbFileName(
  slot: string,
  sourceExtension: string,
): string | null {
  const extension = artworkThumbExtension(sourceExtension);
  return extension ? `${slot}_thumb.${extension}` : null;
}

/** E.g. `cover` -> `cover_thumb.meta.json`. */
export function artworkThumbMetaFileName(slot: string): string {
  return `${slot}_thumb.meta.json`;
}

/** Every generated sibling of a source stem starts with this prefix. */
export function artworkThumbPrefix(stem: string): string {
  return `${stem}_thumb.`;
}

const THUMB_EXTENSION = /_thumb\.[a-z0-9]+$/i;
const THUMB_META = /_thumb\.meta\.json$/i;
const THUMB_META_CAPTURE = /^(.*)_thumb\.meta\.json$/i;
const THUMB_EXTENSION_CAPTURE = /^(.*)_thumb\.[a-z0-9]+$/i;

/** True when a file name is a generated thumbnail or its metadata sidecar. */
export function isGeneratedArtworkFile(fileName: string): boolean {
  return THUMB_EXTENSION.test(fileName) || THUMB_META.test(fileName);
}

/**
 * Source stem a generated sibling belongs to (`cover_thumb.png` → `cover`),
 * or `null` when the name is not a generated artwork file.
 */
export function generatedArtworkSourceStem(fileName: string): string | null {
  const meta = THUMB_META_CAPTURE.exec(fileName);
  if (meta?.[1]) return meta[1];
  const thumb = THUMB_EXTENSION_CAPTURE.exec(fileName);
  return thumb?.[1] ?? null;
}
