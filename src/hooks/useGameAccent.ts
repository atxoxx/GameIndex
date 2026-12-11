import { useEffect, useState } from "react";
import {
  boostSaturation,
  medianCutQuantize,
  rgbToHex,
  selectGamePalette,
  type WeightedPixel,
} from "../utils/color";
import {
  ARTWORK_SAMPLE_SIZE,
  loadArtworkPixels,
} from "../utils/adaptiveTheme";
import {
  readCachedGameAccent,
  writeCachedGameAccent,
} from "../utils/gameAccentCache";

/**
 * A small coherent palette extracted from a game's cover/hero art.
 *
 * `primary` drives the global accent, `secondary` the global gradient
 * partner (`--color-accent-2`), and `deep` the global deepened wash
 * (`--color-accent-deep`) — all applied together via
 * `applyGameAccentFamily`. The same values also tint the hero locally
 * through the `--game-accent` scope.
 */
export interface GameAccentPalette {
  /** Dominant art color, `rgb(r, g, b)` — drives the global accent. */
  primary: string;
  /** A second real artwork color, hex — global `--color-accent-2`
   *  plus hero gradients/borders. Falls back to a harmonized shade
   *  for monochrome art. */
  secondary: string;
  /** Darkest chromatic artwork color, hex — global `--color-accent-deep`
   *  plus hero washes and depth. */
  deep: string;
}

/** Cap the in-memory URL cache so a long browsing session stays bounded. */
const MAX_CACHE_SIZE = 64;
const PALETTE_CACHE = new Map<string, GameAccentPalette>();

/** Read a palette as most-recently-used so eviction is LRU. */
function readPaletteCache(url: string): GameAccentPalette | undefined {
  const cached = PALETTE_CACHE.get(url);
  if (!cached) return undefined;
  PALETTE_CACHE.delete(url);
  PALETTE_CACHE.set(url, cached);
  return cached;
}

function writePaletteCache(url: string, palette: GameAccentPalette): void {
  if (PALETTE_CACHE.has(url)) PALETTE_CACHE.delete(url);
  PALETTE_CACHE.set(url, palette);
  while (PALETTE_CACHE.size > MAX_CACHE_SIZE) {
    const oldestKey = PALETTE_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    PALETTE_CACHE.delete(oldestKey);
  }
}

/** Sample size for the shared off-DOM canvas — identical to the Adaptive
 *  theme's tap so both can reuse one decoded buffer. */
const SAMPLE_SIZE = ARTWORK_SAMPLE_SIZE;

/**
 * useGameAccent
 *
 * Samples a game's cover/hero art with a tiny off-DOM <canvas>, quantizes
 * the pixels with weighted median-cut, and derives a small palette whose
 * members are *actual artwork colors*: the dominant vibrant cluster drives
 * the accent, a second clearly-different cluster becomes the gradient
 * partner, and the darkest chromatic cluster becomes the deep wash. Falls
 * back to `null` so callers can keep using the global `--color-accent`.
 *
 * Design notes:
 *  - Median-cut replaces the old center-weighted *average*, which mixed
 *    distinct colors together (a red/white cover read as pink). Quantized
 *    clusters preserve the real hues, and center-bias + vibrancy weights
 *    nudge the split toward the subject instead of letterbox bars.
 *  - A URL cache avoids re-decoding the same cover on repeat visits; the
 *    per-game result is deterministic for a given image. Palettes are also
 *    persisted in localStorage (see `gameAccentCache`) so they apply
 *    instantly on revisit without a canvas round-trip.
 *  - CORS: Tauri `asset://` / `http(s)://` images with
 *    crossOrigin="anonymous" decode fine locally; if sampling throws
 *    (tainted canvas / broken URL) we simply keep the fallback.
 *  - The effect runs after the image loads, not on every render.
 */
export function useGameAccent(
  imageUrl: string | null | undefined
): GameAccentPalette | null {
  // Hydrate from the durable cache synchronously so a revisited game applies
  // its accent on the very first render, before the decode effect runs. The
  // found palette is mirrored into the in-memory LRU so the effect below does
  // not parse localStorage a second time for the same mount.
  const [palette, setPalette] = useState<GameAccentPalette | null>(() => {
    if (!imageUrl) return null;
    const stored = readPaletteCache(imageUrl) ?? readCachedGameAccent(imageUrl);
    if (stored) writePaletteCache(imageUrl, stored);
    return stored;
  });

  useEffect(() => {
    if (!imageUrl) {
      setPalette(null);
      return;
    }

    // In-memory first (hot path), then the durable localStorage layer for a
    // cold start. Found results seed both and skip the canvas round-trip.
    const cached = readPaletteCache(imageUrl) ?? readCachedGameAccent(imageUrl);
    if (cached) {
      writePaletteCache(imageUrl, cached);
      setPalette(cached);
      return;
    }

    let cancelled = false;

    // Shared with the Adaptive theme: one `Image` decode per artwork URL even
    // when the hero and the global accent sync sample the same cover.
    void loadArtworkPixels(imageUrl).then(
      (data) => {
        if (cancelled) return;
        if (!data) {
          setPalette(null);
          return;
        }
        try {
          // Weighted pixel list: skip transparency, then weight by center
          // bias (cover subjects sit mid-frame) and vibrancy so letterbox
          // bars and dull fills lose out to the actual artwork.
          const pixels: WeightedPixel[] = [];
          for (let y = 0; y < SAMPLE_SIZE; y++) {
            for (let x = 0; x < SAMPLE_SIZE; x++) {
              const i = (y * SAMPLE_SIZE + x) * 4;
              const r = data[i];
              const g = data[i + 1];
              const b = data[i + 2];
              if (data[i + 3] < 128) continue;
              const chroma = Math.max(r, g, b) - Math.min(r, g, b);
              const dx = x - SAMPLE_SIZE / 2;
              const dy = y - SAMPLE_SIZE / 2;
              const distWeight = 1 + (SAMPLE_SIZE - Math.hypot(dx, dy)) / SAMPLE_SIZE;
              const w = distWeight * (1 + (chroma / 255) * 1.5);
              pixels.push({ r, g, b, w });
            }
          }
          if (pixels.length === 0) {
            // Fully transparent art has no accent of its own — clear any
            // palette left over from a previous image instead of keeping it.
            setPalette(null);
            return;
          }

          const clusters = medianCutQuantize(pixels, 6);
          const chosen = selectGamePalette(clusters);
          if (!chosen) {
            // No usable (chromatic, mid-luminance) cluster — same as above:
            // the previous image's palette must not tint this one.
            setPalette(null);
            return;
          }

          const primary = boostSaturation(chosen.primary);
          const result: GameAccentPalette = {
            primary: `rgb(${primary.r}, ${primary.g}, ${primary.b})`,
            secondary: rgbToHex(chosen.secondary),
            deep: rgbToHex(chosen.deep),
          };

          writePaletteCache(imageUrl, result);
          writeCachedGameAccent(imageUrl, result);

          setPalette(result);
        } catch {
          // tainted canvas / decode failure → fall back to no accent rather
          // than a previous image's palette.
          setPalette(null);
        }
      },
      () => {
        // Decoder failure → keep the fallback accent.
      }
    );

    return () => {
      cancelled = true;
    };
  }, [imageUrl]);

  return palette;
}
