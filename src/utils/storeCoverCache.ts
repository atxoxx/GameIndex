/**
 * Slug → cover-URL index over the persisted store catalogue.
 *
 * The friends/profile screens resolve a cover for every session row whose
 * `gameId` is a store id (`store_<slug>`). That resolver used to run
 * `JSON.parse(localStorage["gamelib.store.cache"])` *inside the per-session
 * callback*: a profile with a few dozen store sessions re-parsed the whole
 * catalogue (often several MB and a handful of categories) on every render,
 * which froze the page.
 *
 * The raw string is compared before parsing, so repeated resolutions only pay
 * for the lookup, and a catalogue rewrite is noticed exactly once.
 */

import type { StoreCache } from "../types/game";

const STORAGE_KEY = "gamelib.store.cache";

interface CachedCatalogue {
  /** The raw localStorage value this index was built from. */
  raw: string | null;
  /** First cover URL seen per store id (matches the old first-match search). */
  covers: Map<string, string>;
}

let cached: CachedCatalogue | null = null;

/** Build the index from a raw catalogue document (exported for tests). */
export function buildStoreCoverIndex(raw: string | null): Map<string, string> {
  const covers = new Map<string, string>();
  if (!raw) return covers;
  try {
    const parsed = JSON.parse(raw) as Partial<StoreCache> | null;
    const categories = parsed?.categories;
    if (!categories || typeof categories !== "object") return covers;
    for (const entry of Object.values(categories)) {
      const data = (entry as { data?: unknown })?.data;
      if (!Array.isArray(data)) continue;
      for (const row of data) {
        if (!row || typeof row !== "object") continue;
        const record = row as { id?: number | string; coverUrl?: string };
        if (record.id === undefined || !record.coverUrl) continue;
        const key = String(record.id);
        // First category with a cover wins, exactly like the old linear scan.
        if (!covers.has(key)) covers.set(key, record.coverUrl);
      }
    }
  } catch {
    // A corrupt cache must never break the session list.
    return covers;
  }
  return covers;
}

/** Cover URL for one store slug, or undefined when the catalogue has none. */
export function getStoreCoverBySlug(slug: string): string | undefined {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode): fall through to an empty index.
  }
  if (!cached || cached.raw !== raw) {
    cached = { raw, covers: buildStoreCoverIndex(raw) };
  }
  return cached.covers.get(slug);
}

/** Test hook: forget the parsed catalogue. */
export function resetStoreCoverCacheForTest(): void {
  cached = null;
}
