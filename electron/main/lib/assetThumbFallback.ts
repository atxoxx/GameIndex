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

async function isFileAsync(filePath: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * Candidate paths in priority order, or `null` when the request is not a
 * thumbnail name. Prefers the full-size source: it is guaranteed to be a valid
 * image in a format the renderer already supports; old `_thumb.webp` files may
 * contain PNG bytes from the pre-backfill era.
 */
function fallbackCandidates(filePath: string): string[] | null {
  const fileName = path.basename(filePath);
  const match = THUMB.exec(fileName);
  if (!match) return null;

  const stem = match[1].toLowerCase();
  const aliases = stem === "hero" ? ["hero", "banner"] : stem === "banner" ? ["banner", "hero"] : [stem];
  const directory = path.dirname(filePath);

  const candidates: string[] = [];
  for (const alias of aliases) {
    for (const extension of SOURCE_EXTENSIONS) {
      candidates.push(path.join(directory, `${alias}.${extension}`));
    }
  }
  for (const alias of aliases) {
    candidates.push(path.join(directory, `${alias}_thumb.webp`));
  }
  return candidates;
}

/** Original or legacy derivative for a missing current thumbnail, if present. */
export function findArtworkThumbnailFallback(filePath: string): string | null {
  const candidates = fallbackCandidates(filePath);
  if (!candidates) return null;
  return candidates.find(isFile) ?? null;
}

/**
 * Non-blocking variant for the asset protocol: probes every candidate in
 * parallel on the libuv pool so the main thread never waits on a stat chain,
 * then picks the first hit in the same priority order as the sync lookup.
 */
export async function findArtworkThumbnailFallbackAsync(filePath: string): Promise<string | null> {
  const candidates = fallbackCandidates(filePath);
  if (!candidates) return null;
  const hits = await Promise.all(candidates.map(isFileAsync));
  const index = hits.indexOf(true);
  return index === -1 ? null : candidates[index];
}
