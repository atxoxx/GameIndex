/**
 * Small metadata workstream stores shared with other screens:
 *
 *   `fetch_url`             — CORS-free text GET used by the news feed reader
 *   `save/load_store_cache` — the Store browser's category/detail JSON blob
 *   `save/load_source_cache` — per-game download-source availability
 *
 * The two caches are owned by the store feature repositories in
 * `features/stores/*` (see `state/STORAGE.md`). These functions are kept as
 * thin command-facing aliases so the metadata command registrar still compiles,
 * but they contain no storage code of their own: no raw document names and no
 * `documents.ts` calls. Both registrars now reach the same canonical rows.
 */
import { loadSourceCacheRaw, saveSourceCacheRaw } from "../stores/sources";
import { loadStoreCacheRaw, saveStoreCacheRaw } from "../stores/storeCache";
import { httpText, ResponseTooLargeError } from "../../lib/http";

const MAX_FEED_BYTES = 10 * 1024 * 1024;

/** `fetch_url` — plain text fetch for RSS/Atom readers. */
export async function fetchUrlText(url: string): Promise<string> {
  const target = url.trim();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error("Only http(s) feed URLs can be fetched.");
  }
  try {
    const response = await httpText(target, {
      headers: {
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*",
      },
      timeoutMs: 15_000,
      retries: 1,
      maxBytes: MAX_FEED_BYTES,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${target}`);
    return response.text;
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      throw new Error("Feed is larger than the 10 MB limit.");
    }
    throw error;
  }
}

/** `save_store_cache` — delegate validation + persistence to the cache owner. */
export function saveStoreCache(data: string): void {
  saveStoreCacheRaw(data);
}

/** `load_store_cache` — the canonical cache blob (an empty object when cold). */
export function loadStoreCache(): string {
  return loadStoreCacheRaw();
}

/** `save_source_cache` — delegate to the source repository's document owner. */
export function saveSourceCache(data: string): void {
  saveSourceCacheRaw(data);
}

/** `load_source_cache` — "" on first run, matching the Rust contract. */
export function loadSourceCache(): string {
  return loadSourceCacheRaw();
}
