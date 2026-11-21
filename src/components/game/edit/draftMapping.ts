import type { Game } from "../../../types/game";

/** Deep-ish equality used by the dirty tracker (arrays and plain objects). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/** Windows paths are case-insensitive, so instance identity is compared that way. */
export function mo2PathKey(path: string): string {
  return path.trim().toLowerCase();
}

/** Backend rejections are strings; anything else falls back to the caller's text. */
export function mo2ErrorText(err: unknown): string {
  if (typeof err === "string") return err.trim();
  if (err instanceof Error) return err.message.trim();
  return "";
}

export type ArtworkSlot = "icon" | "cover" | "hero" | "banner" | "logo";
type NormalizedSlot = "icon" | "cover" | "hero" | "logo";

function normalizeSlot(key: ArtworkSlot): NormalizedSlot {
  return key === "banner" ? "hero" : key;
}

/** Draft-level artwork patch (accepts `undefined` to keep a slot untouched). */
export function artworkPatch(
  key: ArtworkSlot,
  value: string,
  sourceUrl?: string,
): Partial<Game> {
  const slot = normalizeSlot(key);
  const url = value || undefined;
  if (slot === "icon") return { iconUrl: url };
  if (slot === "cover") {
    return {
      coverArtUrl: url,
      coverSourceUrl: sourceUrl ?? (/^https:\/\//i.test(value) ? value : undefined),
    };
  }
  if (slot === "hero") return { bannerUrl: url };
  return {
    logoUrl: url,
    logoSourceUrl: sourceUrl ?? (/^https:\/\//i.test(value) ? value : undefined),
  };
}

/** DB-only artwork patch for `patch_game`: only touched columns, `null` clears. */
export function artworkDbPatch(
  key: ArtworkSlot,
  value: string,
  sourceUrl?: string,
): Record<string, string | null> {
  const slot = normalizeSlot(key);
  const url = value || null;
  if (slot === "icon") return { iconUrl: url };
  if (slot === "cover") {
    return {
      coverArtUrl: url,
      coverSourceUrl: sourceUrl ?? (/^https:\/\//i.test(value) ? value : null),
    };
  }
  if (slot === "hero") return { bannerUrl: url };
  return {
    logoUrl: url,
    logoSourceUrl: sourceUrl ?? (/^https:\/\//i.test(value) ? value : null),
  };
}

/** Cache-busting query for a freshly written artwork asset. */
export function freshAssetUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}`;
}
