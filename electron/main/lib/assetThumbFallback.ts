/**
 * Legacy/backfill fallback for artwork thumbnail URLs.
 *
 * The renderer always requests the current derivative name (`cover_thumb.png`,
 * `hero_thumb.png`, …). A profile migrated from an older build may only have
 * the legacy `_thumb.webp` or the full-size source until the deferred backfill
 * runs. The asset protocol resolves that request to the source image instead
 * of returning a broken thumbnail.
 */
import fs from "node:fs";
import path from "node:path";

const THUMB = /^(cover|banner|hero)_thumb\.[a-z0-9]+$/i;
const SOURCE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif", "ico", "avif"];

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Original or legacy derivative for a missing current thumbnail, if present. */
export function findArtworkThumbnailFallback(filePath: string): string | null {
  const fileName = path.basename(filePath);
  const match = THUMB.exec(fileName);
  if (!match) return null;

  const stem = match[1].toLowerCase();
  const aliases = stem === "hero" ? ["hero", "banner"] : stem === "banner" ? ["banner", "hero"] : [stem];
  const directory = path.dirname(filePath);

  // Prefer the full-size source. It is guaranteed to be a valid image in a
  // format the renderer already supports; old `_thumb.webp` files may contain
  // PNG bytes from the pre-backfill era.
  for (const alias of aliases) {
    for (const extension of SOURCE_EXTENSIONS) {
      const candidate = path.join(directory, `${alias}.${extension}`);
      if (isFile(candidate)) return candidate;
    }
  }
  for (const alias of aliases) {
    const candidate = path.join(directory, `${alias}_thumb.webp`);
    if (isFile(candidate)) return candidate;
  }
  return null;
}
