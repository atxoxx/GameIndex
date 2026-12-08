/**
 * Store catalogue cache.
 *
 * The Rust build split the renderer's `<app_data>/store_cache.json` blob into
 * `store_cache` / `store_detail` tables. The renderer's full-blob load/save
 * commands remain the import/replacement path, while catalogue and detail
 * fetches upsert only the key they just refreshed. The Store page browses and
 * searches offline from whatever was cached last time.
 *
 * Nothing here fabricates catalogue data: a category with no cached snapshot
 * returns `[]`, and a detail with no cached entry returns `null` — the same
 * empty states the renderer already renders.
 */
import { storeCacheCodec } from "../../state/db/codecs";
import {
  deleteStoreCacheEntries,
  deleteStoreCacheOlderThan,
  patchStoreCacheEntries,
  storeCacheOlderThanStats,
  upsertStoreCacheCategory,
  upsertStoreCacheDetail,
  vacuumStoreCache,
} from "../../state/db/storeCache";
import { createSqliteStore } from "../../state/sqliteStore";
import { fetchIgdbGameBySlug, fetchIgdbStoreGames, fetchRandomIgdbStoreGames } from "../metadata/igdb";
import type { GameMetadataResult, StoreGameSummary } from "../../../../src/types/game";
import { argNumber, argString, argStringArray } from "./types";

/** Canonical document name for the store catalogue cache in `store_cache.db`. */
export const STORE_CACHE_DOCUMENT = "store-cache";

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

export interface StoreCacheDocument {
  categories: Record<string, CacheEntry<StoreGameSummary[]>>;
  detailCache: Record<string, CacheEntry<GameMetadataResult>>;
}

function emptyCache(): StoreCacheDocument {
  return { categories: {}, detailCache: {} };
}

/**
 * Filter/slug combinations grow without bound otherwise, and the whole blob is
 * serialised to the renderer on every Store mount. Keep the most recent keys.
 */
const MAX_CATEGORY_KEYS = 120;
const MAX_DETAIL_KEYS = 600;

function pruneKeys<T>(map: Record<string, CacheEntry<T>>, max: number): string[] {
  const keys = Object.keys(map);
  if (keys.length <= max) return [];
  keys.sort((a, b) => map[a].fetchedAt - map[b].fetchedAt);
  const evicted = keys.slice(0, keys.length - max);
  for (const key of evicted) delete map[key];
  return evicted;
}

function pruneDocument(doc: StoreCacheDocument): StoreCacheDocument {
  pruneKeys(doc.categories, MAX_CATEGORY_KEYS);
  pruneKeys(doc.detailCache, MAX_DETAIL_KEYS);
  return doc;
}

/** Build a bounded copy plus the exact keys that must be removed from SQLite. */
function boundedDocument(doc: StoreCacheDocument): {
  document: StoreCacheDocument;
  categories: string[];
  details: string[];
} {
  const categories = { ...doc.categories };
  const detailCache = { ...doc.detailCache };
  const evictedCategories = pruneKeys(categories, MAX_CATEGORY_KEYS);
  const evictedDetails = pruneKeys(detailCache, MAX_DETAIL_KEYS);
  return {
    document: { categories, detailCache },
    categories: evictedCategories,
    details: evictedDetails,
  };
}

const cacheStore = createSqliteStore<StoreCacheDocument>({
  domain: "store_cache",
  document: STORE_CACHE_DOCUMENT,
  createDefault: emptyCache,
  normalize: (value) => {
    const categories: Record<string, CacheEntry<StoreGameSummary[]>> = {};
    const detailCache: Record<string, CacheEntry<GameMetadataResult>> = {};
    if (value.categories && typeof value.categories === "object") {
      for (const [key, entry] of Object.entries(value.categories)) {
        if (!entry || typeof entry !== "object") continue;
        const data = (entry as CacheEntry<StoreGameSummary[]>).data;
        if (!Array.isArray(data)) continue;
        categories[key] = {
          data,
          fetchedAt: Number((entry as CacheEntry<StoreGameSummary[]>).fetchedAt) || 0,
        };
      }
    }
    if (value.detailCache && typeof value.detailCache === "object") {
      for (const [key, entry] of Object.entries(value.detailCache)) {
        if (!entry || typeof entry !== "object") continue;
        const data = (entry as CacheEntry<GameMetadataResult>).data;
        if (!data || typeof data !== "object") continue;
        detailCache[key] = {
          data,
          fetchedAt: Number((entry as CacheEntry<GameMetadataResult>).fetchedAt) || 0,
        };
      }
    }
    return { categories, detailCache };
  },
  codec: storeCacheCodec,
});

/** Raw JSON string the renderer hydrates from (`load_store_cache`). */
export function loadStoreCacheRaw(): string {
  try {
    const bounded = boundedDocument(cacheStore.read());
    if (bounded.categories.length > 0 || bounded.details.length > 0) {
      // Read-time pruning is only safe if the same evicted keys leave SQLite.
      // Persist first, then update the warm cache; a failed delete must not make
      // later targeted writes forget about rows that still exist on disk.
      deleteStoreCacheEntries({
        categories: bounded.categories,
        details: bounded.details,
      });
      cacheStore.mutateCache(() => bounded.document);
    }
    return JSON.stringify(bounded.document);
  } catch (error) {
    console.error("[store-cache] could not serialise cache:", error);
    return JSON.stringify(emptyCache());
  }
}

/** Replace the whole cache from the renderer's blob (`save_store_cache`). */
export function saveStoreCacheRaw(data: string): void {
  if (typeof data !== "string" || data.trim() === "") {
    throw new Error(
      "save_store_cache needs the serialised store cache — the renderer sent an empty payload.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch (error) {
    throw new Error(
      `save_store_cache could not parse the payload as JSON — ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("save_store_cache expected a JSON object with `categories`/`detailCache`.");
  }
  const document = parsed as Partial<StoreCacheDocument>;
  const categories: Record<string, CacheEntry<StoreGameSummary[]>> = {};
  const detailCache: Record<string, CacheEntry<GameMetadataResult>> = {};
  const now = Date.now();

  if (document.categories && typeof document.categories === "object") {
    for (const [key, entry] of Object.entries(document.categories)) {
      if (!entry || typeof entry !== "object") continue;
      const data = (entry as CacheEntry<StoreGameSummary[]>).data;
      if (!Array.isArray(data)) continue;
      // Drop malformed rows instead of poisoning the browse grid.
      categories[key] = {
        data: data.filter(
          (row): row is StoreGameSummary => !!row && typeof row.slug === "string",
        ),
        fetchedAt: Number((entry as CacheEntry<StoreGameSummary[]>).fetchedAt) || now,
      };
    }
  }
  if (document.detailCache && typeof document.detailCache === "object") {
    for (const [key, entry] of Object.entries(document.detailCache)) {
      if (!entry || typeof entry !== "object") continue;
      const data = (entry as CacheEntry<GameMetadataResult>).data;
      if (!data || typeof data !== "object") continue;
      detailCache[key] = {
        data,
        fetchedAt: Number((entry as CacheEntry<GameMetadataResult>).fetchedAt) || now,
      };
    }
  }

  cacheStore.write(pruneDocument({ categories, detailCache }));
}

export interface StoreCacheEntryPatch<T> {
  data: T;
  /** Defaults to one `Date.now()` value for the whole patch, like full save. */
  fetchedAt?: number;
}

export interface StoreCachePatch {
  /** Keys are persisted verbatim (renderer category keys and backend keys coexist). */
  categories?: Record<string, StoreCacheEntryPatch<StoreGameSummary[]>>;
  /** Detail keys are renderer/backend slugs and are also persisted verbatim. */
  detailCache?: Record<string, StoreCacheEntryPatch<GameMetadataResult>>;
  evictions?: {
    categories?: readonly string[];
    details?: readonly string[];
  };
}

export interface StoreCachePatchResult {
  categories: number;
  details: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function optionalPatchMap(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new Error(`save_store_cache_patch expected \`${label}\` to be an object.`);
  }
  return value;
}

function evictionKeys(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`save_store_cache_patch expected \`${label}\` to be an array of keys.`);
  }
  return value.map((key) => {
    if (typeof key !== "string" || key.length === 0) {
      throw new Error(`save_store_cache_patch ${label} must contain non-empty string keys.`);
    }
    return key;
  });
}

function uniqueKeys(keys: readonly string[]): string[] {
  return [...new Set(keys)];
}

/**
 * Renderer-facing targeted write. Validate the complete patch first, then
 * upsert only the supplied keys and apply explicit/automatic evictions in the
 * repository's single transaction. The full-blob save above remains unchanged
 * for import and replacement.
 */
export function saveStoreCachePatch(patch: unknown): StoreCachePatchResult {
  if (!isRecord(patch)) {
    throw new Error("save_store_cache_patch expected an object.");
  }
  const rawCategories = optionalPatchMap(patch.categories, "categories");
  const rawDetails = optionalPatchMap(patch.detailCache, "detailCache");
  const rawEvictions = patch.evictions === undefined ? {} : patch.evictions;
  if (!isRecord(rawEvictions)) {
    throw new Error("save_store_cache_patch expected `evictions` to be an object.");
  }
  const explicitCategories = evictionKeys(rawEvictions.categories, "evictions.categories");
  const explicitDetails = evictionKeys(rawEvictions.details, "evictions.details");
  const now = Date.now();

  const categories: Record<string, CacheEntry<StoreGameSummary[]>> = {};
  for (const [key, value] of Object.entries(rawCategories)) {
    if (!key) throw new Error("save_store_cache_patch category keys must be non-empty.");
    if (!isRecord(value) || !Array.isArray(value.data)) {
      throw new Error(`save_store_cache_patch category "${key}" needs a \`data\` array.`);
    }
    categories[key] = {
      // Match the full-save validator: malformed rows never poison the grid.
      data: value.data.filter(
        (row): row is StoreGameSummary => !!row && typeof row.slug === "string",
      ),
      fetchedAt: Number(value.fetchedAt) || now,
    };
  }

  const detailCache: Record<string, CacheEntry<GameMetadataResult>> = {};
  for (const [key, value] of Object.entries(rawDetails)) {
    if (!key) throw new Error("save_store_cache_patch detail keys must be non-empty.");
    if (!isRecord(value) || !isRecord(value.data)) {
      throw new Error(`save_store_cache_patch detail "${key}" needs a \`data\` object.`);
    }
    detailCache[key] = {
      data: value.data as unknown as GameMetadataResult,
      fetchedAt: Number(value.fetchedAt) || now,
    };
  }

  if (
    Object.keys(categories).length === 0 &&
    Object.keys(detailCache).length === 0 &&
    explicitCategories.length === 0 &&
    explicitDetails.length === 0
  ) {
    return { categories: 0, details: 0 };
  }

  const current = cacheStore.read();
  const nextCategories = { ...current.categories, ...categories };
  const nextDetails = { ...current.detailCache, ...detailCache };
  const suppliedCategories = new Set(Object.keys(categories));
  const suppliedDetails = new Set(Object.keys(detailCache));

  // An explicit eviction never removes a key supplied by this same patch,
  // matching the existing single-row repository helpers.
  const evictedCategories = explicitCategories.filter((key) => !suppliedCategories.has(key));
  const evictedDetails = explicitDetails.filter((key) => !suppliedDetails.has(key));
  for (const key of evictedCategories) delete nextCategories[key];
  for (const key of evictedDetails) delete nextDetails[key];

  const bounded = boundedDocument({ categories: nextCategories, detailCache: nextDetails });
  const result = patchStoreCacheEntries({
    categories,
    details: detailCache,
    evictions: {
      categories: uniqueKeys([...evictedCategories, ...bounded.categories]),
      details: uniqueKeys([...evictedDetails, ...bounded.details]),
    },
  });
  cacheStore.mutateCache(() => bounded.document);
  return result;
}

function allCachedSummaries(): StoreGameSummary[] {
  const document = cacheStore.read();
  const bySlug = new Map<string, StoreGameSummary>();
  for (const entry of Object.values(document.categories)) {
    for (const game of entry.data) {
      if (game && typeof game.slug === "string" && !bySlug.has(game.slug)) {
        bySlug.set(game.slug, game);
      }
    }
  }
  return [...bySlug.values()];
}

interface Filters {
  genres: string[];
  platforms: number[];
  yearMin: number | null;
  yearMax: number | null;
  ratingMin: number | null;
  sort: string | null;
}

function parseFilters(args: Record<string, unknown>): Filters {
  const genres = argStringArray(args.genres).map((genre) => genre.toLowerCase());
  const platformsRaw = Array.isArray(args.platforms) ? args.platforms : [];
  const platforms: number[] = [];
  for (const value of platformsRaw) {
    const n = Number(value);
    if (Number.isFinite(n)) platforms.push(n);
  }
  return {
    genres,
    platforms,
    yearMin: argNumber(args, "yearMin", "year_min"),
    yearMax: argNumber(args, "yearMax", "year_max"),
    ratingMin: argNumber(args, "ratingMin", "rating_min"),
    sort: argString(args, "sort") || null,
  };
}

function releaseYear(game: StoreGameSummary): number | null {
  if (!game.firstReleaseDate) return null;
  const date = new Date(game.firstReleaseDate);
  const year = date.getFullYear();
  return Number.isFinite(year) ? year : null;
}

function matchesFilters(game: StoreGameSummary, filters: Filters): boolean {
  if (filters.genres.length > 0) {
    const genres = game.genres.map((genre) => genre.toLowerCase());
    if (!filters.genres.some((genre) => genres.includes(genre))) return false;
  }
  // Platform filters arrive as IGDB numeric ids; cached summaries only carry
  // platform names, so the filter is intentionally a no-op rather than
  // dropping every row.
  if (filters.yearMin !== null || filters.yearMax !== null) {
    const year = releaseYear(game);
    if (year === null) return false;
    if (filters.yearMin !== null && year < filters.yearMin) return false;
    if (filters.yearMax !== null && year > filters.yearMax) return false;
  }
  if (filters.ratingMin !== null) {
    const rating = game.aggregatedRating ?? game.rating ?? 0;
    if (rating < filters.ratingMin) return false;
  }
  return true;
}

function sortGames(games: StoreGameSummary[], sort: string | null): StoreGameSummary[] {
  const copy = [...games];
  switch (sort) {
    case "rating":
      copy.sort(
        (a, b) => (b.aggregatedRating ?? b.rating ?? 0) - (a.aggregatedRating ?? a.rating ?? 0),
      );
      break;
    case "trending":
      copy.sort((a, b) => (b.hypes ?? 0) - (a.hypes ?? 0));
      break;
    case "follows":
      // `follows` is deprecated by IGDB (always zero); offline fallbacks use
      // pre-release hype as the closest cached signal.
      copy.sort((a, b) => (b.hypes ?? 0) - (a.hypes ?? 0));
      break;
    case "release_new":
      copy.sort((a, b) => (b.firstReleaseDate ?? "").localeCompare(a.firstReleaseDate ?? ""));
      break;
    case "release_old":
      copy.sort((a, b) => (a.firstReleaseDate ?? "9999").localeCompare(b.firstReleaseDate ?? "9999"));
      break;
    case "name":
      copy.sort((a, b) => a.name.localeCompare(b.name));
      break;
    case "name_desc":
      copy.sort((a, b) => b.name.localeCompare(a.name));
      break;
    case "popularity":
    default:
      copy.sort((a, b) => (b.totalRatingCount ?? 0) - (a.totalRatingCount ?? 0));
      break;
  }
  return copy;
}

function page<T>(rows: T[], offset: number, limit: number): T[] {
  const start = Math.max(0, offset);
  const size = limit > 0 ? limit : 20;
  return rows.slice(start, start + size);
}

/** `fetch_store_games`: cached category page, filtered and paged locally. */
const CATALOGUE_TTL_MS = 10 * 60_000;
/**
 * Bump when the IGDB query semantics change (sorting, filters, field mapping):
 * pages cached under the old semantics are then ignored instead of served.
 */
const CATALOGUE_KEY_VERSION = 4;

/** Cache key for one IGDB catalogue page (every facet in the query). */
function catalogueKey(
  kind: "cat" | "search",
  name: string,
  filters: Filters,
  offset: number,
  limit: number,
): string {
  return [
    `v${CATALOGUE_KEY_VERSION}`,
    kind,
    name,
    filters.genres.join("+"),
    filters.platforms.join("+"),
    filters.yearMin ?? "",
    filters.yearMax ?? "",
    filters.ratingMin ?? "",
    filters.sort ?? "",
    offset,
    limit,
  ].join("|");
}

function evictedKeys<T>(before: Record<string, T>, after: Record<string, T>): string[] {
  return Object.keys(before).filter((key) => !Object.prototype.hasOwnProperty.call(after, key));
}

function persistCategory(key: string, entry: CacheEntry<StoreGameSummary[]>): void {
  const current = cacheStore.read();
  const categories = { ...current.categories, [key]: entry };
  pruneKeys(categories, MAX_CATEGORY_KEYS);
  const evicted = evictedKeys(current.categories, categories);
  upsertStoreCacheCategory(key, entry, evicted);
  cacheStore.mutateCache((doc) => {
    const next = { ...doc.categories, [key]: entry };
    for (const oldKey of evicted) delete next[oldKey];
    return { ...doc, categories: next };
  });
}

function persistDetail(slug: string, entry: CacheEntry<GameMetadataResult>): void {
  const current = cacheStore.read();
  const detailCache = { ...current.detailCache, [slug]: entry };
  pruneKeys(detailCache, MAX_DETAIL_KEYS);
  const evicted = evictedKeys(current.detailCache, detailCache);
  upsertStoreCacheDetail(slug, entry, evicted);
  cacheStore.mutateCache((doc) => {
    const next = { ...doc.detailCache, [slug]: entry };
    for (const oldKey of evicted) delete next[oldKey];
    return { ...doc, detailCache: next };
  });
}

function storeCacheWrite(key: string, rows: StoreGameSummary[]): void {
  try {
    persistCategory(key, { data: rows, fetchedAt: Date.now() });
  } catch (error) {
    console.warn("[store] could not persist the catalogue cache:", error);
  }
}

/** IGDB marks `logoUrl` optional; the renderer contract requires null. */
function fromIgdb(rows: Awaited<ReturnType<typeof fetchIgdbStoreGames>>): StoreGameSummary[] {
  return rows.map((row) => ({ ...row, logoUrl: row.logoUrl ?? null }));
}

export async function fetchStoreGames(
  args: Record<string, unknown>,
): Promise<StoreGameSummary[]> {
  const category = argString(args, "category") || "all";
  const offset = argNumber(args, "offset") ?? 0;
  const limit = argNumber(args, "limit") ?? 20;
  const filters = parseFilters(args);
  const key = catalogueKey("cat", category, filters, offset, limit);

  const cached = cacheStore.read().categories[key];
  if (cached && Date.now() - cached.fetchedAt < CATALOGUE_TTL_MS) {
    return cached.data;
  }

  try {
    // IGDB needs the genre *names* as the sidebar sends them; `filters.genres`
    // is lower-cased for local matching only.
    const rows = fromIgdb(await fetchIgdbStoreGames({
      category,
      offset,
      limit,
      genres: argStringArray(args.genres),
      platforms: filters.platforms,
      yearMin: filters.yearMin,
      yearMax: filters.yearMax,
      ratingMin: filters.ratingMin,
      sort: filters.sort,
    }));
    storeCacheWrite(key, rows);
    return rows;
  } catch (error) {
    console.warn(
      "[store] IGDB catalogue fetch failed:",
      error instanceof Error ? error.message : error,
    );
    // Offline/failed: serve the last successful page, else the cached pool.
    if (cached?.data?.length) return cached.data;
    return page(sortGames(allCachedSummaries().filter((g) => matchesFilters(g, filters)), filters.sort), offset, limit);
  }
}

interface ScoredGame {
  game: StoreGameSummary;
  score: number;
}

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2);
}

/** Token-coverage score against name, slug, summary, genres and aliases. */
function scoreGame(game: StoreGameSummary, tokens: string[]): number {
  const name = game.name.toLowerCase();
  const haystack = [
    name,
    game.slug,
    game.summary ?? "",
    game.genres.join(" "),
    game.platforms.join(" "),
    (game.themes ?? []).join(" "),
    (game.alternativeNames ?? []).join(" "),
  ]
    .join(" ")
    .toLowerCase();

  if (!tokens.some((token) => haystack.includes(token))) return 0;

  let score = 0;
  for (const token of tokens) {
    if (name === token) score += 3;
    else if (name.startsWith(token)) score += 2;
    else if (name.includes(token)) score += 1.5;
    else if (game.slug.includes(token)) score += 1;
    else if (haystack.includes(token)) score += 0.4;
  }
  // Normalise by token count so a many-word query is not automatically
  // preferred over a tight match.
  return score / tokens.length;
}

/** `search_store_games`: local search over every cached category page. */
export async function searchStoreGames(
  args: Record<string, unknown>,
): Promise<StoreGameSummary[]> {
  const query = argString(args, "query").trim();
  if (!query) return [];
  const offset = argNumber(args, "offset") ?? 0;
  const limit = argNumber(args, "limit") ?? 20;
  const filters = parseFilters(args);
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const key = catalogueKey("search", query.toLowerCase(), filters, offset, limit);
  const cached = cacheStore.read().categories[key];
  if (cached && Date.now() - cached.fetchedAt < CATALOGUE_TTL_MS) {
    return cached.data;
  }

  try {
    const rows = fromIgdb(await fetchIgdbStoreGames({
      query,
      offset,
      limit: limit + 10,
      genres: argStringArray(args.genres),
      platforms: filters.platforms,
      yearMin: filters.yearMin,
      yearMax: filters.yearMax,
      ratingMin: filters.ratingMin,
      sort: filters.sort,
    }));
    // IGDB's `search` clause ignores facets, so apply them locally.
    const pageRows = page(
      rows.filter((game) => matchesFilters(game, filters)),
      offset,
      limit,
    );
    storeCacheWrite(key, pageRows);
    return pageRows;
  } catch (error) {
    console.warn(
      "[store] IGDB search failed, using the cached catalogue:",
      error instanceof Error ? error.message : error,
    );
  }

  // Offline fallback: score everything already cached.
  const scored: ScoredGame[] = [];
  for (const game of allCachedSummaries()) {
    if (!matchesFilters(game, filters)) continue;
    const score = scoreGame(game, tokens);
    if (score < 0.3) continue;
    scored.push({ game, score });
  }

  scored.sort(
    (a, b) => b.score - a.score || (b.game.totalRatingCount ?? 0) - (a.game.totalRatingCount ?? 0),
  );
  return page(
    scored.map((entry) => entry.game),
    offset,
    limit,
  );
}

/** `get_store_game_detail`: cached detail payload, or `null`. */
export async function getStoreGameDetail(
  slug: string,
): Promise<GameMetadataResult | null> {
  if (!slug) return null;
  const cached = cacheStore.read().detailCache[slug];
  if (cached && Date.now() - cached.fetchedAt < CATALOGUE_TTL_MS) {
    return cached.data;
  }
  try {
    const fetched = await fetchIgdbGameBySlug(slug);
    if (!fetched) return cached?.data ?? null;
    const data = fetched as unknown as GameMetadataResult;
    persistDetail(slug, { data, fetchedAt: Date.now() });
    return data;
  } catch (error) {
    console.warn(
      "[store] IGDB detail fetch failed:",
      error instanceof Error ? error.message : error,
    );
    return cached?.data ?? null;
  }
}

/** `get_random_store_games`: a fresh IGDB sample, falling back to the cached
 *  catalogue when IGDB is unavailable (offline, missing key, rate limited). */
export async function getRandomStoreGames(limit: number): Promise<StoreGameSummary[]> {
  const size = Math.max(1, Math.trunc(limit) || 10);
  try {
    const fresh = await fetchRandomIgdbStoreGames(size);
    if (fresh.length > 0) return fromIgdb(fresh);
  } catch (error) {
    console.warn(
      "[store] random IGDB sample failed:",
      error instanceof Error ? error.message : error,
    );
  }

  const all = allCachedSummaries();
  const cachedSize = Math.min(size, all.length);
  if (cachedSize <= 0) return [];
  const pool = [...all];
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [pool[index], pool[swap]] = [pool[swap], pool[index]];
  }
  return pool.slice(0, cachedSize);
}

/** Cache stats, used by the scan report and diagnostics. */
export function storeCacheStats(): {
  categories: number;
  games: number;
  details: number;
  newestFetch: number;
} {
  const document = cacheStore.read();
  let games = 0;
  let newestFetch = 0;
  for (const entry of Object.values(document.categories)) {
    games += entry.data.length;
    newestFetch = Math.max(newestFetch, entry.fetchedAt);
  }
  return {
    categories: Object.keys(document.categories).length,
    games,
    details: Object.keys(document.detailCache).length,
    newestFetch,
  };
}

export interface StoreCachePruneResult {
  count: number;
  bytes: number;
}

/** Read-only preview of catalogue/detail rows older than `cutoffMs`. */
export function previewStoreCacheOlderThan(cutoffMs: number): StoreCachePruneResult {
  const stats = storeCacheOlderThanStats(cutoffMs);
  return {
    count: stats.categories.count + stats.details.count,
    bytes: stats.categories.bytes + stats.details.bytes,
  };
}

/**
 * Delete catalogue/detail rows older than `cutoffMs`, drop the warm store copy
 * so the next renderer read sees the pruned data, and compact the database.
 */
export function pruneStoreCacheOlderThan(cutoffMs: number): StoreCachePruneResult {
  const stats = deleteStoreCacheOlderThan(cutoffMs);
  const result = {
    count: stats.categories.count + stats.details.count,
    bytes: stats.categories.bytes + stats.details.bytes,
  };
  cacheStore.invalidate();
  if (result.count > 0) {
    try {
      vacuumStoreCache();
    } catch (error) {
      console.warn("[store-cache] vacuum after cleanup failed:", error);
    }
  }
  return result;
}
