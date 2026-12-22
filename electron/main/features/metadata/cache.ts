/**
 * Metadata workstream cache.
 *
 * Providers are billed (IGDB, SteamGridDB, OpenCritic RapidAPI) or rate
 * limited (HLTB, CheapShark, MapGenie), so every read goes through this
 * two-tier cache:
 *
 *   memory  -> survives until the process exits, avoids disk I/O per call
 *   disk    -> `cache/metadata/<namespace>/<sha256(key)>.json`, one entry per
 *              file so a write never rewrites (or even reads) the namespace
 *
 * Values are stored with the wall-clock time they were written and are only
 * served while younger than their namespace TTL. A `null` value is a cached
 * negative ("provider says this game has no art"), which matters just as much
 * as a hit: without it a grid of unmatched cards would re-query on every
 * paint.
 *
 * Why per-key files: the `steam` namespace reaches ~4000 appdetails payloads
 * (~1 KB each). The previous layout rewrote the whole namespace JSON
 * synchronously on every `cacheSet`, including the 60-second player-count
 * heartbeat, which blocked the Electron main thread and re-read the file
 * whenever providers alternated namespaces. Now a write only touches memory;
 * dirty keys are coalesced and flushed to their own small files after a short
 * debounce, with async I/O. `flushCacheSync` covers the quit path.
 *
 * The previous `<namespace>.json` file is migrated once, on first access, into
 * per-key files (see `ensureLoaded`).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { cachePath } from "../../lib/paths";

interface Envelope {
  updatedAt: number;
  value: unknown;
}

/** Same intent as before: keep the on-disk namespace bounded. */
const MAX_DISK_ENTRIES = 4000;
/** Debounce for a dirty key -> file write. Short enough to survive a crash. */
const FLUSH_DELAY_MS = 300;
/** Prune the directory at most once every N flushes (and once after migration). */
const PRUNE_EVERY_FLUSHES = 64;
/** Per flush, how many files may be written in parallel. */
const WRITE_CONCURRENCY = 32;
/** Memory is a cross-namespace LRU-ish bound, unchanged from the old cache. */
const MAX_MEMORY_ENTRIES = 8000;
/**
 * Entry-count alone is a poor cap: one maps index or Steam history series can
 * be megabytes while a player count is a few bytes. Bound the retained values
 * with an approximate byte budget too. Sizes are estimates (the pending disk
 * write serialises the same value); a single value larger than the budget is
 * served but not retained, because it can be re-read from its per-key file.
 */
const MAX_MEMORY_BYTES = 32 * 1024 * 1024;

interface MemoryEntry {
  envelope: Envelope;
  /** Approximate retained size of the key + value, in characters. */
  bytes: number;
}

interface PendingWrite {
  /** `null` means "delete this entry's file". */
  envelope: Envelope | null;
  /** Bumped on every write; lets an in-flight flush detect it was superseded. */
  gen: number;
  /**
   * `JSON.stringify(envelope.value)` computed once by `cacheSet`, reused for
   * the byte estimate and the eventual disk write instead of serialising a
   * large payload twice. Absent when the value cannot be serialised (the
   * flush then falls back to `serializeEntry`, as before).
   */
  serializedValue?: string;
}

interface NamespaceState {
  /** Legacy migration has been considered (even when there was no old file). */
  loaded: boolean;
  /** Renamed legacy file kept until its split has been persisted. */
  migrationStaging: string | null;
  dirty: Map<string, PendingWrite>;
  generation: Map<string, number>;
  timer: ReturnType<typeof setTimeout> | null;
  flushing: Promise<void> | null;
  flushQueued: boolean;
  flushesSincePrune: number;
  prunedOnce: boolean;
  pruning: boolean;
}

const memory = new Map<string, MemoryEntry>();
let memoryTotalBytes = 0;
const states = new Map<string, NamespaceState>();
/** Miss loaders keyed by namespace/key/TTL; settled entries never remain here. */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Incremented by `flushCacheSync`. An async flush that saw an older epoch
 * aborts before renaming/deleting, so a slow write can never overwrite the
 * synchronous quit flush.
 */
let flushEpoch = 0;

function stateFor(namespace: string): NamespaceState {
  let state = states.get(namespace);
  if (!state) {
    state = {
      loaded: false,
      migrationStaging: null,
      dirty: new Map(),
      generation: new Map(),
      timer: null,
      flushing: null,
      flushQueued: false,
      flushesSincePrune: 0,
      prunedOnce: false,
      pruning: false,
    };
    states.set(namespace, state);
  }
  return state;
}

function namespaceDir(namespace: string): string {
  return cachePath("metadata", namespace);
}

function legacyFile(namespace: string): string {
  return cachePath("metadata", `${namespace}.json`);
}

/**
 * File name for one key. Keys contain `:`, `/`, spaces, URLs and titles long
 * enough to exceed Windows' 255-character file name limit, so a hash is used
 * instead of a readable encoding. The key is stored inside the envelope, so a
 * (cryptographically implausible) collision would be detected and ignored.
 */
function entryFile(namespace: string, key: string): string {
  const hash = createHash("sha256").update(key).digest("hex");
  return path.join(namespaceDir(namespace), `${hash}.json`);
}

function keyOf(namespace: string, key: string): string {
  return `${namespace}|${key}`;
}

function isEnvelope(value: unknown): value is Envelope {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { updatedAt?: unknown }).updatedAt === "number" &&
    "value" in (value as object)
  );
}

/** Serialized shape on disk, including the original key for collision checks. */
function serializeEntry(key: string, envelope: Envelope, serializedValue?: string): string {
  if (serializedValue !== undefined) {
    // Byte-identical to JSON.stringify({key, updatedAt, value}) for the same
    // parts (same key order, same string escaping).
    return `{"key":${JSON.stringify(key)},"updatedAt":${envelope.updatedAt},"value":${serializedValue}}`;
  }
  return JSON.stringify({ key, updatedAt: envelope.updatedAt, value: envelope.value });
}

/**
 * Read one per-key file. Missing, unreadable, corrupt or colliding files are a
 * miss, never a throw. `readFileSync` is fine here: it is one small file, and
 * the old cache read a multi-megabyte namespace file synchronously.
 */
function readEntry(
  namespace: string,
  key: string,
): { envelope: Envelope; rawLength: number } | null {
  try {
    const raw = fs.readFileSync(entryFile(namespace, key), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as { key?: unknown; updatedAt?: unknown; value?: unknown };
    // A hash collision would surface here; treat it as a miss rather than
    // serving another key's value.
    if (record.key !== key) return null;
    if (typeof record.updatedAt !== "number") return null;
    return {
      envelope: { updatedAt: record.updatedAt, value: record.value },
      rawLength: raw.length,
    };
  } catch {
    return null;
  }
}

let tmpCounter = 0;

function tmpFile(file: string): string {
  tmpCounter += 1;
  return `${file}.${process.pid}.${tmpCounter}.tmp`;
}

function writeEntrySync(
  namespace: string,
  key: string,
  envelope: Envelope,
  serializedValue?: string,
): void {
  const file = entryFile(namespace, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tmpFile(file);
  fs.writeFileSync(tmp, serializeEntry(key, envelope, serializedValue), "utf8");
  fs.renameSync(tmp, file);
}

function unlinkSyncIfExists(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * Load a namespace once. If the old monolithic `<namespace>.json` is present,
 * claim it (rename) so it cannot be parsed again, seed memory from it, mark
 * every entry dirty for the debounced split into per-key files, and remove the
 * old file. A partially written / corrupt old file is discarded.
 *
 * The one synchronous multi-file read happens here, on first access, not on
 * every write. Splitting is done by the normal flush path.
 */
function ensureLoaded(namespace: string): void {
  const state = stateFor(namespace);
  if (state.loaded) return;
  state.loaded = true;

  const legacy = legacyFile(namespace);
  const staging = `${legacy}.migrating`;
  let source: string | null = null;

  try {
    if (fs.existsSync(legacy)) {
      try {
        fs.renameSync(legacy, staging);
        source = staging;
      } catch {
        // Another handle / filesystem refused the rename: read it in place.
        source = legacy;
      }
    } else if (fs.existsSync(staging)) {
      // A previous launch crashed mid-migration; finish from the staging file.
      source = staging;
    }
  } catch {
    // Existence checks are best effort.
  }

  if (source) {
    let seeded = 0;
    try {
      const raw = fs.readFileSync(source, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, envelope] of Object.entries(parsed as Record<string, unknown>)) {
          if (!isEnvelope(envelope)) continue;
          const fullKey = keyOf(namespace, key);
          if (!memory.has(fullKey)) remember(fullKey, envelope);
          markDirty(namespace, key, envelope);
          seeded += 1;
        }
      }
    } catch {
      // Corrupt or partially written legacy file: drop it (it is only a cache).
    }

    if (source === staging && seeded > 0) {
      // The old file was claimed but its split may not have reached disk yet.
      // Keep the staging copy until a flush persists it, then delete it; a
      // crash in between simply re-runs the migration next launch.
      state.migrationStaging = staging;
    } else {
      try {
        unlinkSyncIfExists(source);
      } catch {
        // A failed cleanup only means one extra parse next launch.
      }
      // Also clear a staging file left over from an earlier failed rename so
      // it can never be replayed after the live legacy file is gone.
      if (source !== staging) {
        try {
          unlinkSyncIfExists(staging);
        } catch {
          /* best effort */
        }
      }
    }
  }

  if (state.dirty.size > 0) scheduleFlush(namespace, state);
}

export function cacheGet<T>(namespace: string, key: string, ttlMs: number): T | undefined {
  const fullKey = keyOf(namespace, key);
  const hit = memory.get(fullKey);
  if (hit) {
    if (Date.now() - hit.envelope.updatedAt < ttlMs) {
      // Refresh insertion order so the byte/entry cap behaves like an LRU.
      memory.delete(fullKey);
      memory.set(fullKey, hit);
      return hit.envelope.value as T;
    }
    forget(fullKey);
    return undefined;
  }

  ensureLoaded(namespace);
  const state = stateFor(namespace);

  // A write that has not reached disk yet is still authoritative. This also
  // keeps a pending delete from resurrecting the old file into memory.
  const pending = state.dirty.get(key);
  if (pending) {
    if (!pending.envelope) return undefined;
    if (Date.now() - pending.envelope.updatedAt >= ttlMs) return undefined;
    remember(
      fullKey,
      pending.envelope,
      pending.serializedValue !== undefined
        ? fullKey.length * 2 + pending.serializedValue.length + 48
        : undefined,
    );
    return pending.envelope.value as T;
  }

  const diskHit = readEntry(namespace, key);
  if (!diskHit) return undefined;
  if (Date.now() - diskHit.envelope.updatedAt >= ttlMs) return undefined;
  // The raw file length is the size estimate, so a cold read of a large
  // payload does not pay a second JSON.stringify just to weigh it.
  remember(fullKey, diskHit.envelope, diskHit.rawLength + fullKey.length);
  return diskHit.envelope.value as T;
}

/** Approximate retained size; values are JSON-serialisable by construction. */
function estimateBytes(fullKey: string, envelope: Envelope): number {
  const value = envelope.value;
  // Primitive fast paths: the 60 s player-count heartbeat and similar tiny
  // scalars are the hottest `remember` callers and need no serialisation.
  if (typeof value === "string") return fullKey.length * 2 + value.length + 50;
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === undefined
  ) {
    return fullKey.length * 2 + 53;
  }
  try {
    return fullKey.length * 2 + JSON.stringify(value).length + 48;
  } catch {
    // Circular or exotic value: charge a nominal size instead of throwing.
    return 1024;
  }
}

function forget(fullKey: string): void {
  const entry = memory.get(fullKey);
  if (!entry) return;
  memoryTotalBytes -= entry.bytes;
  memory.delete(fullKey);
}

function remember(fullKey: string, envelope: Envelope, bytesHint?: number): void {
  const bytes =
    bytesHint !== undefined && Number.isFinite(bytesHint) && bytesHint >= 0
      ? bytesHint
      : estimateBytes(fullKey, envelope);
  forget(fullKey);
  // A single value over the whole budget is served from this call, written to
  // its file, and re-read from disk next time instead of pinning memory.
  if (bytes > MAX_MEMORY_BYTES) return;
  memory.set(fullKey, { envelope, bytes });
  memoryTotalBytes += bytes;
  evictMemoryIfNeeded();
}

/** Throttle memory growth; entries still pending on disk are unaffected. */
function evictMemoryIfNeeded(): void {
  while (memory.size > MAX_MEMORY_ENTRIES || memoryTotalBytes > MAX_MEMORY_BYTES) {
    const oldest = memory.keys().next().value;
    if (!oldest) return;
    forget(oldest);
  }
}

function markDirty(
  namespace: string,
  key: string,
  envelope: Envelope | null,
  serializedValue?: string,
): PendingWrite {
  const state = stateFor(namespace);
  const gen = (state.generation.get(key) ?? 0) + 1;
  state.generation.set(key, gen);
  const pending: PendingWrite =
    serializedValue !== undefined ? { envelope, gen, serializedValue } : { envelope, gen };
  // Replacing the map entry coalesces repeated writes to the same key.
  state.dirty.set(key, pending);
  return pending;
}

export function cacheSet(namespace: string, key: string, value: unknown): void {
  const envelope: Envelope = { updatedAt: Date.now(), value };
  // Serialise once: the string sizes the memory entry now and is reused by
  // the debounced disk write, instead of stringifying a large payload in
  // both places. A non-serialisable value keeps the old behaviour (the
  // flush warns and drops the write; memory charges a nominal size).
  let serializedValue: string | undefined;
  try {
    serializedValue = JSON.stringify(value);
  } catch {
    serializedValue = undefined;
  }
  const fullKey = keyOf(namespace, key);
  remember(
    fullKey,
    envelope,
    serializedValue !== undefined ? fullKey.length * 2 + serializedValue.length + 48 : undefined,
  );

  ensureLoaded(namespace);
  markDirty(namespace, key, envelope, serializedValue);
  scheduleFlush(namespace, stateFor(namespace));
}

/** Read-through cache. A provider miss (`null`) is cached like any value. */
export function cached<T>(
  namespace: string,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const hit = cacheGet<T>(namespace, key, ttlMs);
  if (hit !== undefined) return Promise.resolve(hit);

  // JSON tuple encoding keeps namespace/key separators and the TTL distinct.
  const flightKey = JSON.stringify([namespace, key, ttlMs]);
  const existing = inFlight.get(flightKey);
  if (existing) return existing as Promise<T>;
  const generation = stateFor(namespace).generation.get(key) ?? 0;

  const flight: Promise<T> = Promise.resolve()
    .then(loader)
    .then((value) => {
      // A forced refresh may invalidate this request while it is in flight.
      // Return its result to existing waiters, but never let it re-cache the
      // stale value over the newer generation.
      if ((stateFor(namespace).generation.get(key) ?? 0) === generation) {
        cacheSet(namespace, key, value);
      }
      return value;
    })
    .finally(() => {
      // A rejected loader must remain retryable, and an older flight must not
      // delete a newer one for the same key.
      if (inFlight.get(flightKey) === flight) inFlight.delete(flightKey);
    });
  inFlight.set(flightKey, flight);
  return flight;
}

/** Drop one entry (used when a user explicitly re-resolves artwork). */
export function cacheDelete(namespace: string, key: string): void {
  // Migrate first: otherwise legacy seeding could put the entry back into
  // memory after we remove it.
  ensureLoaded(namespace);
  forget(keyOf(namespace, key));
  markDirty(namespace, key, null);
  // A forced refresh must start a new request even for a different TTL. The
  // generation check above prevents the invalidated request from re-caching.
  // Flight keys are JSON `[namespace, key, ttlMs]` tuples; the prefix up to
  // the TTL slot identifies (namespace, key) exactly (same JSON escaping)
  // without parsing every in-flight key on each delete.
  const flightPrefix = `${JSON.stringify([namespace, key]).slice(0, -1)},`;
  for (const flightKey of inFlight.keys()) {
    if (flightKey.startsWith(flightPrefix)) {
      inFlight.delete(flightKey);
    }
  }
  scheduleFlush(namespace, stateFor(namespace));
}

function scheduleFlush(namespace: string, state: NamespaceState): void {
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    void flushNamespace(namespace);
  }, FLUSH_DELAY_MS);
  // Never hold the process open just for a cache write.
  (state.timer as unknown as { unref?: () => void }).unref?.();
}

async function writePending(
  namespace: string,
  state: NamespaceState,
  epoch: number,
  key: string,
  pending: PendingWrite,
): Promise<void> {
  if (state.generation.get(key) !== pending.gen) return;

  const file = entryFile(namespace, key);
  if (!pending.envelope) {
    if (epoch !== flushEpoch) return;
    try {
      await fsp.unlink(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(`[metadata-cache] could not delete ${namespace}/${key}:`, error);
        return;
      }
    }
  } else {
    const tmp = tmpFile(file);
    try {
      await fsp.writeFile(
        tmp,
        serializeEntry(key, pending.envelope, pending.serializedValue),
        "utf8",
      );
      // A newer write, a sync quit flush, or another namespace flush may have
      // superseded this entry while the write was in flight.
      if (epoch !== flushEpoch || state.generation.get(key) !== pending.gen) {
        await fsp.unlink(tmp).catch(() => {});
        return;
      }
      await fsp.rename(tmp, file);
    } catch (error) {
      console.warn(`[metadata-cache] could not write ${namespace}/${key}:`, error);
      await fsp.unlink(tmp).catch(() => {});
      return;
    }
  }

  // Only clear the dirty entry if it is still this exact write; a newer write
  // installed meanwhile stays queued for the next flush.
  if (state.generation.get(key) === pending.gen && state.dirty.get(key) === pending) {
    state.dirty.delete(key);
    state.generation.delete(key);
  }
}

function flushNamespace(namespace: string): Promise<void> {
  const state = stateFor(namespace);
  if (state.flushing) {
    // A timer fired while a flush was running; run again when it settles.
    state.flushQueued = true;
    return state.flushing;
  }
  if (state.dirty.size === 0) return Promise.resolve();

  const epoch = flushEpoch;
  const batch = [...state.dirty];

  const run = (async () => {
    try {
      await fsp.mkdir(namespaceDir(namespace), { recursive: true });
    } catch (error) {
      console.warn(`[metadata-cache] could not create ${namespace} cache dir:`, error);
      return;
    }

    for (let i = 0; i < batch.length; i += WRITE_CONCURRENCY) {
      const chunk = batch.slice(i, i + WRITE_CONCURRENCY);
      await Promise.all(
        chunk.map(([key, pending]) => writePending(namespace, state, epoch, key, pending)),
      );
      // A quit flush owns the disk now; stop writing stale temp files.
      if (epoch !== flushEpoch) break;
    }

    // The split is on disk, so the claimed legacy file is no longer needed.
    // On failure the entries stay dirty and staging is retried next launch.
    if (epoch === flushEpoch && state.dirty.size === 0 && state.migrationStaging) {
      const staging = state.migrationStaging;
      state.migrationStaging = null;
      await fsp.unlink(staging).catch(() => {});
    }

    state.flushesSincePrune += 1;
    if (epoch === flushEpoch && (!state.prunedOnce || state.flushesSincePrune >= PRUNE_EVERY_FLUSHES)) {
      state.prunedOnce = true;
      state.flushesSincePrune = 0;
      // Idle-time work: listing/statting a directory must not sit in a write.
      void pruneNamespace(namespace);
    }
  })();

  const tracked = run.finally(() => {
    state.flushing = null;
    if (state.flushQueued) {
      state.flushQueued = false;
      if (state.dirty.size > 0) scheduleFlush(namespace, state);
    }
  });
  state.flushing = tracked;
  return tracked;
}

/**
 * Bounded growth is enforced lazily: writes never pay for a directory listing.
 * The first flush of a namespace (which also covers migration) and then every
 * `PRUNE_EVERY_FLUSHES` flushes delete the oldest files by `mtime` beyond
 * `MAX_DISK_ENTRIES`. Disk may briefly exceed the cap between prunes; memory
 * already has its own global cap.
 */
async function pruneNamespace(namespace: string): Promise<void> {
  const state = stateFor(namespace);
  if (state.pruning) return;
  state.pruning = true;
  try {
    const dir = namespaceDir(namespace);
    const names = (await fsp.readdir(dir)).filter((name) => name.endsWith(".json"));
    if (names.length <= MAX_DISK_ENTRIES) return;

    const stats = await Promise.all(
      names.map(async (name) => {
        try {
          const stat = await fsp.stat(path.join(dir, name));
          return { name, mtime: stat.mtimeMs };
        } catch {
          return null;
        }
      }),
    );
    const files = stats.filter((file): file is { name: string; mtime: number } => file !== null);
    files.sort((a, b) => a.mtime - b.mtime);
    const excess = files.length - MAX_DISK_ENTRIES;
    for (let i = 0; i < excess; i += 1) {
      await fsp.unlink(path.join(dir, files[i].name)).catch(() => {});
    }
  } catch {
    // A missing directory is normal on a fresh cache.
  } finally {
    state.pruning = false;
  }
}

function flushNamespaceSync(namespace: string, state: NamespaceState): void {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  if (state.dirty.size === 0) return;

  const batch = [...state.dirty];
  for (const [key, pending] of batch) {
    if (state.generation.get(key) !== pending.gen) continue;
    try {
      if (pending.envelope) {
        writeEntrySync(namespace, key, pending.envelope, pending.serializedValue);
      } else {
        unlinkSyncIfExists(entryFile(namespace, key));
      }
      if (state.generation.get(key) === pending.gen && state.dirty.get(key) === pending) {
        state.dirty.delete(key);
        state.generation.delete(key);
      }
    } catch (error) {
      console.warn(`[metadata-cache] could not flush ${namespace}/${key}:`, error);
    }
  }

  if (state.dirty.size === 0 && state.migrationStaging) {
    const staging = state.migrationStaging;
    state.migrationStaging = null;
    try {
      unlinkSyncIfExists(staging);
    } catch {
      /* next launch re-runs the migration */
    }
  }
}

/**
 * Write every pending entry synchronously. Call this from the app quit path;
 * a cache failure must never block quitting, so callers wrap it in try/catch.
 */
export function flushCacheSync(): void {
  // Invalidate async flushes that are mid-write; their entries stay dirty
  // until they are written here, so nothing is lost.
  flushEpoch += 1;
  for (const [namespace, state] of states) {
    flushNamespaceSync(namespace, state);
  }
}

export const TTL = {  /** Live Steam player counts. */
  playerCount: 60_000,
  /** Static Steam appdetails payloads. */
  steamDetails: 24 * 60 * 60_000,
  /** Steam review aggregates. */
  steamReviews: 60 * 60_000,
  /** Steam player history (steamcharts is one request per appid). */
  playerHistory: 6 * 60 * 60_000,
  /** Store catalogue pages and spotlight rails. */
  storePage: 6 * 60 * 60_000,
  /** IGDB game rows / searches. */
  igdb: 24 * 60 * 60_000,
  /** SteamGridDB artwork (community art rarely churns). */
  sgdb: 7 * 24 * 60 * 60_000,
  /** HowLongToBeat stats. */
  hltb: 12 * 60 * 60_000,
  /** Metacritic/OpenCritic score summaries. */
  scores: 24 * 60 * 60_000,
  /** CheapShark prices. */
  price: 6 * 60 * 60_000,
  /** ITAD deals / giveaways / Game Pass catalogue. */
  deals: 15 * 60_000,
  /** Map provider catalogues (into the on-disk index). */
  mapIndex: 24 * 60 * 60_000,
  /** Resolved map lookup for one title. */
  mapLookup: 24 * 60 * 60_000,
  /** LaunchBox media lists. */
  launchbox: 24 * 60 * 60_000,
  /** ProtonDB summaries. */
  protondb: 12 * 60 * 60_000,
  /** PCGamingWiki game pages (structured wiki data changes slowly). */
  pcgamingwiki: 7 * 24 * 60 * 60_000,
  /** Store "Most played" Steam chart (Steam updates it every few minutes). */
  mostPlayed: 5 * 60_000,
  /** Live Twitch viewers for one category (Helix allows generous polling). */
  twitchViewers: 2 * 60_000,
  /** MMO Stats daily estimates — one row per day, site caches for an hour. */
  mmoEstimate: 6 * 60 * 60_000,
  /** Retry window after a transient MMO Stats failure (not an abstention). */
  mmoEstimateMiss: 30 * 60_000,
  /** MMO Stats slug index parsed from its sitemap. */
  mmoSlugIndex: 24 * 60 * 60_000,
} as const;

export interface MetadataCachePruneResult {
  count: number;
  bytes: number;
}

/**
 * Namespaces the user explicitly excluded from housekeeping (map indexes,
 * LaunchBox media lists, ProtonDB summaries and the ports catalogue). They are
 * large, re-fetched rarely and can be expensive to rebuild, so they keep their
 * own count-based pruning instead.
 */
const SKIPPED_CACHE_NAMESPACES = new Set(["maps", "launchbox", "protondb", "ports"]);

function cacheNamespaceOf(entryName: string): string {
  return entryName.replace(/\.(json|migrating|tmp)$/i, "");
}

interface MetadataCacheFile {
  file: string;
  namespaceDir: string | null;
  bytes: number;
}

/** One pass over `cache/metadata`, collecting files older than `cutoffMs`. */
async function collectMetadataCacheFiles(cutoffMs: number): Promise<MetadataCacheFile[]> {
  const root = cachePath("metadata");
  const out: MetadataCacheFile[] = [];
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }

  const inspect = async (
    filePath: string,
    namespaceDir: string | null,
  ): Promise<MetadataCacheFile | null> => {
    try {
      const stat = await fsp.stat(filePath);
      if (!stat.isFile() || stat.mtimeMs >= cutoffMs) return null;
      return { file: filePath, namespaceDir, bytes: stat.size };
    } catch {
      /* vanished between listing and stat */
      return null;
    }
  };

  let visited = 0;
  for (const entry of entries) {
    visited += 1;
    if (visited % 200 === 0) await new Promise((resolve) => setImmediate(resolve));
    if (SKIPPED_CACHE_NAMESPACES.has(cacheNamespaceOf(entry.name))) continue;
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      let files: fs.Dirent[];
      try {
        files = await fsp.readdir(entryPath, { withFileTypes: true });
      } catch {
        continue;
      }
      // Stats are independent and their order does not matter (callers only
      // sum/delete), so inspect a directory's files in bounded batches
      // instead of one stat round-trip after another.
      const filePaths = files
        .filter((file) => file.isFile())
        .map((file) => path.join(entryPath, file.name));
      for (let index = 0; index < filePaths.length; index += WRITE_CONCURRENCY) {
        const batch = await Promise.all(
          filePaths
            .slice(index, index + WRITE_CONCURRENCY)
            .map((filePath) => inspect(filePath, entryPath)),
        );
        for (const found of batch) if (found) out.push(found);
        if (index + WRITE_CONCURRENCY < filePaths.length) {
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
    } else if (entry.isFile()) {
      // Legacy `<namespace>.json`, `.migrating` and `.tmp` leftovers.
      const found = await inspect(entryPath, null);
      if (found) out.push(found);
    }
  }
  return out;
}

/** Read-only size/count of metadata-cache files older than `cutoffMs`. */
export async function previewMetadataCacheOlderThan(
  cutoffMs: number,
): Promise<MetadataCachePruneResult> {
  const files = await collectMetadataCacheFiles(cutoffMs);
  return {
    count: files.length,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
  };
}

/** Delete old per-key metadata entries, legacy files and temp leftovers. */
export async function pruneMetadataCacheOlderThan(
  cutoffMs: number,
): Promise<MetadataCachePruneResult> {
  const files = await collectMetadataCacheFiles(cutoffMs);
  const dirs = new Set<string>();
  let count = 0;
  let bytes = 0;
  for (const file of files) {
    try {
      await fsp.unlink(file.file);
      count += 1;
      bytes += file.bytes;
    } catch {
      continue;
    }
    if (file.namespaceDir) dirs.add(file.namespaceDir);
  }
  for (const dir of dirs) {
    try {
      const remaining = await fsp.readdir(dir);
      if (remaining.length === 0) await fsp.rmdir(dir);
    } catch {
      /* not empty, gone, or locked */
    }
  }
  return { count, bytes };
}
