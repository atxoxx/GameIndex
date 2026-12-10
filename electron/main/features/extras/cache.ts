/**
 * Feature-local cache for store extras, CrackWatch and Playtester feeds.
 *
 * The Rust build kept these in the SQLite KV store. This wave uses a single
 * JSON document (allowed for feature-local caches) with the same freshness
 * model:
 *
 *  • fresh entries are served inside the caller's TTL,
 *  • stale entries survive and can be returned when an upstream outage makes
 *    a fresh read impossible (`staleOnError`),
 *  • explicit negative results (`null`) are cached just like data, so a title
 *    the provider does not know is not re-scraped on every render.
 *
 * File: `kv.db` (`documents` → `extras-cache`; see `state/STORAGE.md`).
 *
 * The document is several megabytes and the SQLite write is synchronous, so a
 * write per cache miss used to re-serialise the whole thing on the main thread.
 * The in-memory document is authoritative; mutations are coalesced and written
 * once after a short debounce, and `flushExtrasCache` covers the quit path.
 */
import { app } from "electron";
import { createSqliteStore } from "../../state/sqliteStore";

interface CacheEnvelope {
  at: number;
  value: unknown;
}

interface CacheDocument {
  version: number;
  entries: Record<string, CacheEnvelope>;
}

const MAX_ENTRIES = 800;

/** Coalesce bursts of misses into one synchronous document write. */
const WRITE_DEBOUNCE_MS = 500;

const store = createSqliteStore<CacheDocument>({
  domain: "kv",
  document: "extras-cache",
  createDefault: () => ({ version: 1, entries: {} }),
  normalize: (value) => ({
    version: 1,
    entries:
      value.entries && typeof value.entries === "object" && !Array.isArray(value.entries)
        ? (value.entries as Record<string, CacheEnvelope>)
        : {},
  }),
});

export interface CacheHit<T> {
  value: T;
  at: number;
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;
let writePending = false;

/**
 * Persist the in-memory document now. Called from the debounce timer and the
 * app's quit path; safe to call when nothing is pending.
 */
export function flushExtrasCache(): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!writePending) return;
  writePending = false;
  try {
    // `read()` is the cached document the writers just mutated, so this writes
    // the coalesced state without re-parsing the JSON.
    store.write(store.read());
  } catch (error) {
    // Keep the change in memory: the next mutation or the quit flush retries.
    writePending = true;
    console.warn("[extras-cache] failed to persist the cache document:", error);
  }
}

function scheduleWrite(): void {
  writePending = true;
  if (writeTimer) return;
  writeTimer = setTimeout(flushExtrasCache, WRITE_DEBOUNCE_MS);
  // Never hold the process open just for a cache write.
  (writeTimer as unknown as { unref?: () => void }).unref?.();
}

// The debounce is short, but a quit can beat it; persist what is pending.
app.on("before-quit", flushExtrasCache);

/**
 * Parse the multi-MB cache document into memory once, off the click path.
 * The first `cacheLookup` of a session otherwise pays the whole-document
 * SELECT + JSON.parse inside a game-page card's handler.
 */
export function warmExtrasCache(): void {
  store.read();
}

/** Any stored entry, fresh or stale. `undefined` means "never cached". */
export function cacheLookup<T>(key: string): CacheHit<T> | undefined {
  const entry = store.read().entries[key];
  if (!entry || typeof entry.at !== "number") return undefined;
  return { value: entry.value as T, at: entry.at };
}

export function cacheStore(key: string, value: unknown): void {
  const doc = store.read();
  doc.entries[key] = { at: Date.now(), value };
  const keys = Object.keys(doc.entries);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => (doc.entries[a]?.at ?? 0) - (doc.entries[b]?.at ?? 0))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((stale) => delete doc.entries[stale]);
  }
  scheduleWrite();
}

/**
 * Read-through cache. On a loader failure the most recent stale value is
 * returned when `staleOnError` is set; otherwise the loader error propagates
 * so the renderer can show a real failure instead of fabricated data.
 */
export async function cached<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  options: { staleOnError?: boolean } = {},
): Promise<T> {
  const hit = cacheLookup<T>(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  try {
    const value = await loader();
    cacheStore(key, value);
    return value;
  } catch (error) {
    if (options.staleOnError && hit) return hit.value;
    throw error;
  }
}

export const EXTRA_TTL = {
  /** Steam store page features (rarely change after launch). */
  steamFeatures: 24 * 60 * 60_000,
  /** Steam pc_requirements. */
  steamRequirements: 24 * 60 * 60_000,
  /** Steam localized about copy + trailers. */
  steamAbout: 6 * 60 * 60_000,
  /** CrackWatch status, matching the Rust KV TTL. */
  crackwatch: 24 * 60 * 60_000,
  /** Playtester listing pages. */
  playtesterFeed: 15 * 60_000,
  /** Playtester detail pages. */
  playtesterDetail: 60 * 60_000,
  /** Playtester category sitemap. */
  playtesterCategories: 6 * 60 * 60_000,
  /** itch.io browse/search pages (scraped, rate limited by the store). */
  itchFeed: 10 * 60_000,
  /** itch.io game pages (price/rating/tags change slowly). */
  itchDetail: 30 * 60_000,
  /** itch.io owned-games list from the signed-in session. */
  itchLibrary: 5 * 60_000,
  /** IGDB relation graphs (metered upstream). */
  igdbRelations: 6 * 60 * 60_000,
  /** IGDB collection members. */
  igdbCollection: 6 * 60 * 60_000,
} as const;
