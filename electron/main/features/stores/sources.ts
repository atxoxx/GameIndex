/**
 * Custom download sources.
 *
 * Port of `src-tauri/src/source_manager.rs` + `src-tauri/src/db/sources.rs`.
 * The Rust build persisted metadata to SQLite and indexed downloads in FTS5.
 * This pass keeps the metadata in `sources.db` (`sources` + `sources_cache`,
 * one payload per fetched catalogue) which is enough for CRUD, refresh, toggle
 * and offline search. The renderer's availability map lives in the same
 * database as the `source_cache` document through `save_source_cache` /
 * `load_source_cache`.
 *
 * Search is a pure local pass over the cached catalogues (the plugin runtime
 * is not wired into this build); when no catalogue has been fetched yet the
 * command returns `[]` and logs the reason, exactly like the "no plugin engine"
 * degradation contract.
 */
import { sourcesCodec } from "../../state/db/codecs";
import { readDocumentText, writeDocumentText } from "../../state/db/documents";
import { createSqliteStore } from "../../state/sqliteStore";
import { yieldToEventLoop } from "../../lib/concurrency";
import { httpText } from "../../lib/http";
import type {
  BulkAddResult,
  GameSource,
  MatchedDownload,
  SourceDownload,
  SourceLink,
} from "../../../../src/types/source";
import { applyReleaseYearAdjustment, bestTitleSimilarity } from "../plugins/scoring";
import { mapBoundedOrder } from "./proc";
import { unixNow } from "./types";

const NEW_SOURCE_WINDOW_SECS = 7 * 24 * 60 * 60;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const SEARCH_SCORE_FLOOR = 0.2;

/** Canonical document name of the renderer's opaque availability map. */
export const SOURCE_CACHE_DOCUMENT = "source_cache";

interface CachedSourceEntry {
  fetchedAt: number;
  data: GameSource;
}

interface SourcesDocument {
  version: number;
  sources: SourceLink[];
  cache: Record<string, CachedSourceEntry>;
}

const sourcesStore = createSqliteStore<SourcesDocument>({
  domain: "sources",
  document: "sources",
  createDefault: () => ({ version: 1, sources: [], cache: {} }),
  normalize: (value) => ({
    version: 1,
    sources: Array.isArray(value.sources)
      ? value.sources.filter(
          (source): source is SourceLink =>
            !!source && typeof source.id === "string" && typeof source.url === "string",
        )
      : [],
    cache:
      value.cache && typeof value.cache === "object" ? value.cache : {},
  }),
  codec: sourcesCodec,
});

let sourceCounter = 0;

function nextSourceId(): string {
  sourceCounter += 1;
  return `src_${Date.now()}_${sourceCounter}`;
}

/** `sources_list`: persisted metadata, name-ordered like the Rust DAO. */
export function listSources(): SourceLink[] {
  return [...sourcesStore.read().sources].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

function writeSources(
  mutate: (document: SourcesDocument) => SourcesDocument,
): void {
  sourcesStore.update(mutate);
}

function deriveNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split("/").filter(Boolean).pop() ?? "Source";
    const stem = last.replace(/\.json$/i, "").replace(/[-_]+/g, " ").trim();
    if (!stem) return "Source";
    return stem
      .split(/\s+/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  } catch {
    return "Source";
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Tolerant parse of the source JSON (`fileSize`/`filesize`, `uploadDate`, …). */
export function parseGameSource(raw: string): GameSource {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Source JSON parse failed — ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Source JSON must be an object with `name` and `downloads`.");
  }
  const document = parsed as Record<string, unknown>;
  const downloadsRaw = Array.isArray(document.downloads) ? document.downloads : [];
  const downloads: SourceDownload[] = [];
  for (const entry of downloadsRaw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const title = asString(row.title).trim();
    if (!title) continue;
    const uris = Array.isArray(row.uris)
      ? row.uris.filter((uri): uri is string => typeof uri === "string" && uri.trim() !== "")
      : [];
    const uploadDateRaw =
      asString(row.uploadDate) || asString(row.uploaddate) || asString(row.upload_date);
    const magnet = asString(row.magnet).trim();
    downloads.push({
      title,
      fileSize:
        asString(row.fileSize) || asString(row.filesize) || asString(row.file_size),
      uris,
      uploadDate: uploadDateRaw || undefined,
      magnet: magnet || undefined,
    });
  }

  return {
    name: asString(document.name).trim() || "Source",
    downloads,
  };
}

async function fetchSource(url: string): Promise<GameSource> {
  const response = await httpText(url, {
    timeoutMs: FETCH_TIMEOUT_MS,
    retries: 1,
    maxBytes: MAX_SOURCE_BYTES,
    headers: { accept: "application/json,text/plain,*/*" },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from the source URL.`);
  }
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/html")) {
    throw new Error(
      "The source URL returned HTML (likely a Cloudflare challenge) instead of JSON.",
    );
  }
  return parseGameSource(response.text);
}

function cacheSource(id: string, data: GameSource, fetchedAt: number): void {
  writeSources((document) => ({
    ...document,
    cache: { ...document.cache, [id]: { fetchedAt, data } },
    sources: document.sources.map((source) =>
      source.id === id
        ? {
            ...source,
            lastFetched: fetchedAt,
            gameCount: data.downloads.length,
          }
        : source,
    ),
  }));
}

/** `sources_add`: validate, fetch and persist one source. */
export async function addSource(url: string, name: string): Promise<SourceLink> {
  const trimmed = url.trim();
  if (!trimmed) throw new Error("Source URL is empty.");
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error("Source URL must start with http:// or https://.");
  }
  if (sourcesStore.read().sources.some((source) => source.url === trimmed)) {
    throw new Error("This source URL has already been added.");
  }

  const gameSource = await fetchSource(trimmed);
  const now = unixNow();
  const source: SourceLink = {
    id: nextSourceId(),
    url: trimmed,
    name: name.trim() || deriveNameFromUrl(trimmed),
    enabled: true,
    lastFetched: now,
    gameCount: gameSource.downloads.length,
  };

  writeSources((document) => ({
    ...document,
    sources: [...document.sources, source],
    cache: { ...document.cache, [source.id]: { fetchedAt: now, data: gameSource } },
  }));
  return source;
}

/** `sources_add_bulk`: per-URL outcome, duplicates reported as skipped. */
export async function addSourcesBulk(
  urls: string[],
  names: string[],
): Promise<BulkAddResult> {
  const added: SourceLink[] = [];
  const skipped: string[] = [];
  const failed: Array<{ url: string; error: string }> = [];

  for (let index = 0; index < urls.length; index += 1) {
    const url = urls[index].trim();
    if (!url) continue;
    try {
      added.push(await addSource(url, names[index] ?? ""));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("already been added")) skipped.push(url);
      else failed.push({ url, error: message });
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  return { added, skipped, failed };
}

export function removeSource(id: string): void {
  writeSources((document) => {
    const cache = { ...document.cache };
    delete cache[id];
    return {
      ...document,
      sources: document.sources.filter((source) => source.id !== id),
      cache,
    };
  });
}

export function toggleSource(id: string): void {
  writeSources((document) => ({
    ...document,
    sources: document.sources.map((source) =>
      source.id === id ? { ...source, enabled: !source.enabled } : source,
    ),
  }));
}

export async function refreshSource(id: string): Promise<void> {
  const source = sourcesStore.read().sources.find((entry) => entry.id === id);
  if (!source) throw new Error(`Source not found: ${id}`);
  const data = await fetchSource(source.url);
  cacheSource(source.id, data, unixNow());
}

export async function refreshAllSources(): Promise<void> {
  const enabled = sourcesStore.read().sources.filter((source) => source.enabled);
  if (enabled.length === 0) return;
  // Fetches are independent network calls: run a few at a time, then apply
  // the cache writes (and warnings) sequentially in source order.
  const outcomes = await mapBoundedOrder(enabled, 4, async (source): Promise<{ source: SourceLink; data: GameSource } | { source: SourceLink; error: unknown }> => {
    try {
      return { source, data: await fetchSource(source.url) };
    } catch (error) {
      return { source, error };
    }
  });
  let refreshed = 0;
  for (const outcome of outcomes) {
    if ("data" in outcome) {
      cacheSource(outcome.source.id, outcome.data, unixNow());
      refreshed += 1;
    } else {
      console.warn(
        `[sources] refresh ${outcome.source.id} failed:`,
        outcome.error instanceof Error ? outcome.error.message : outcome.error,
      );
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  if (refreshed === 0) {
    throw new Error(
      `Failed to refresh any of ${enabled.length} enabled source(s) — check the source URLs and network connection.`,
    );
  }
}

// ── Local search over cached catalogues ────────────────────────────────

/** Keep aliases short, unique and distinct from the primary query. */
function searchAliases(query: string, aliases: readonly string[] | undefined): string[] {
  const seen = new Set<string>([query.trim().toLowerCase()]);
  const out: string[] = [];
  for (const raw of aliases ?? []) {
    const alias = typeof raw === "string" ? raw.trim() : "";
    const key = alias.toLowerCase();
    if (!alias || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
    if (out.length >= 8) break;
  }
  return out;
}

function countTrackerParams(uri: string): number {
  return uri
    .toLowerCase()
    .split("&")
    .filter((part) => part.startsWith("tr=") && part.length > 3).length;
}

function isBareMagnet(uri: string): boolean {
  return uri.startsWith("magnet:") && countTrackerParams(uri) === 0;
}

function isTorrentFile(uri: string): boolean {
  return uri.endsWith(".torrent") || uri.includes(".torrent?");
}

/** Merge an explicit magnet and promote the best default mirror to index 0. */
export function mergeAndPickBest(uris: string[], magnet: string | undefined): string[] {
  const merged = [...uris];
  if (magnet && !merged.includes(magnet)) merged.unshift(magnet);
  if (merged.length === 0 || !isBareMagnet(merged[0])) return merged;

  const torrentIndex = merged.findIndex(
    (uri, index) => index > 0 && isTorrentFile(uri),
  );
  const trackeredIndex =
    torrentIndex >= 0
      ? -1
      : merged.findIndex(
          (uri, index) =>
            index > 0 && uri.startsWith("magnet:") && countTrackerParams(uri) > 0,
        );
  const best = torrentIndex >= 0 ? torrentIndex : trackeredIndex;
  if (best > 0) {
    const [promoted] = merged.splice(best, 1);
    merged.unshift(promoted);
  }
  return merged;
}

/** Parse the cached catalogues into memory once, off the click path. */
export function warmSourcesCache(): void {
  sourcesStore.read();
}

interface PreparedSourceSearch {
  trimmed: string;
  alternativeNames: string[];
  document: SourcesDocument;
  cached: SourceLink[];
  releaseYear: number | null;
}

/**
 * Enabled sources with a cached catalogue, keyed by document identity.
 * `sourcesStore.read()` returns the same object until a write replaces it,
 * and every write in this module goes through `writeSources` (an `update`
 * whose mutators all return a fresh spread object), so a changed document
 * is exactly a changed object — no manual invalidation. A `WeakMap` (not a
 * single-entry strong cache) so a superseded document and its catalogues
 * stay collectible after a write.
 */
const cachedSourcesByDocument = new WeakMap<SourcesDocument, SourceLink[]>();

function cachedEnabledSources(document: SourcesDocument): SourceLink[] {
  let cached = cachedSourcesByDocument.get(document);
  if (!cached) {
    cached = document.sources
      .filter((source) => source.enabled)
      .filter((source) => document.cache[source.id]);
    cachedSourcesByDocument.set(document, cached);
  }
  return cached;
}

function prepareSourceSearch(
  query: string,
  aliases?: readonly string[],
  releaseYear: number | null = null,
): PreparedSourceSearch | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const alternativeNames = searchAliases(trimmed, aliases);

  const document = sourcesStore.read();
  const cached = cachedEnabledSources(document);
  if (cached.length === 0) {
    // No catalogue has ever been fetched (or every source is disabled). The
    // plugin runtime that will execute live source search is not wired into
    // this build, so the honest answer is an empty result.
    console.info(
      "[sources] search skipped: no cached catalogue — add a source and refresh it first",
    );
    return null;
  }
  return { trimmed, alternativeNames, document, cached, releaseYear };
}

/** Downloads scored between slice boundaries (`null` yields) in the scan below. */
const SEARCH_SLICE_DOWNLOADS = 512;

/**
 * Score every cached download against the query, yielding matches and a
 * `null` slice boundary every {@link SEARCH_SLICE_DOWNLOADS} scanned
 * listings. The synchronous consumer drains it in one go (unchanged
 * behaviour); the async twin awaits the event loop at each boundary so a
 * catalogue-wide scan cannot freeze the main thread.
 */
function* scanSourceMatches(
  prepared: PreparedSourceSearch,
): Generator<MatchedDownload | null> {
  const { trimmed, alternativeNames, document, cached, releaseYear } = prepared;
  const now = unixNow();
  let scanned = 0;
  for (const source of cached) {
    const entry = document.cache[source.id];
    const isNew =
      entry.fetchedAt > 0 && now - entry.fetchedAt <= NEW_SOURCE_WINDOW_SECS;
    for (const download of entry.data.downloads) {
      // Aliases improve recall for localized / renamed titles without
      // weakening the score: the best name wins per listing. The release
      // year adjustment applies here too, so sources and plugins score a
      // listing identically (plugins get it in toDownloadResult).
      const score = applyReleaseYearAdjustment(
        bestTitleSimilarity(trimmed, alternativeNames, download.title),
        download.title,
        releaseYear,
      );
      if (score >= SEARCH_SCORE_FLOOR) {
        const uris = mergeAndPickBest(download.uris, download.magnet);
        const resolvedMagnet = uris.find((uri) => uri.startsWith("magnet:")) ?? null;
        yield {
          sourceName: source.name,
          sourceId: source.id,
          title: download.title,
          fileSize: download.fileSize,
          uris,
          magnet: resolvedMagnet,
          uploadDate: download.uploadDate ?? null,
          matchScore: score,
          isNew,
        };
      }
      scanned += 1;
      if (scanned % SEARCH_SLICE_DOWNLOADS === 0) yield null;
    }
  }
}

/** `sources_search_game`: rank cached downloads against a game name. */
export function searchSources(
  query: string,
  aliases?: readonly string[],
  releaseYear: number | null = null,
): MatchedDownload[] {
  const prepared = prepareSourceSearch(query, aliases, releaseYear);
  if (!prepared) return [];
  const matches: MatchedDownload[] = [];
  for (const match of scanSourceMatches(prepared)) {
    if (match) matches.push(match);
  }
  matches.sort((a, b) => b.matchScore - a.matchScore);
  return matches;
}

/**
 * Async twin of {@link searchSources} for search paths that run while the
 * shell is interactive (the game-page update check): identical ranking, but
 * the scan yields to the event loop between slices instead of blocking the
 * main thread for the whole catalogue.
 */
export async function searchSourcesAsync(
  query: string,
  aliases?: readonly string[],
  releaseYear: number | null = null,
): Promise<MatchedDownload[]> {
  const prepared = prepareSourceSearch(query, aliases, releaseYear);
  if (!prepared) return [];
  const matches: MatchedDownload[] = [];
  for (const match of scanSourceMatches(prepared)) {
    if (match) matches.push(match);
    else await yieldToEventLoop();
  }
  matches.sort((a, b) => b.matchScore - a.matchScore);
  return matches;
}

// ── Renderer availability cache (`source_cache.json`) ─────────────────

export function loadSourceCacheRaw(): string {
  return readDocumentText("sources", SOURCE_CACHE_DOCUMENT, "");
}

export function saveSourceCacheRaw(data: string): void {
  if (typeof data !== "string") {
    throw new Error("save_source_cache expects the serialised availability map.");
  }
  // The renderer owns this shape; it is only stored for the next mount, but a
  // syntax check keeps a corrupt write from silencing the filter forever.
  if (data.trim() !== "") {
    try {
      JSON.parse(data);
    } catch (error) {
      throw new Error(
        `save_source_cache could not parse the payload — ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  writeDocumentText("sources", SOURCE_CACHE_DOCUMENT, data);
}
