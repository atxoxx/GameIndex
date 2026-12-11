/**
 * SQLite-backed replacement for `state/jsonStore.ts`.
 *
 * The previous pass kept every feature domain in one `*.json` file under
 * `userData`. This store keeps the exact same `JsonStore<T>` contract —
 * synchronous `read` / `write` / `update`, throwing on failure — but the bytes
 * live in the domain database under `<userData>/db/<domain>.db`:
 *
 *  • small documents go into the domain's `documents (name, json)` table;
 *  • domains whose shape maps onto the retired Rust tables pass a `codec`
 *    (see `state/db/codecs.ts`) and are stored as real rows.
 *
 * `fileName` still reports the legacy JSON file name (so diagnostics and the
 * backup workstream can name the document it replaced) while `filePath()`
 * returns the database that now backs it. `STORAGE.md` is the authoritative
 * file → database table.
 *
 * Corrupt documents (present in the table but not a JSON object) are
 * quarantined to `<userData>/<domain>-<document>.corrupt-<timestamp>.json`
 * before falling back to the default, and every created store registers an
 * invalidation callback so external writers (backup restore, document reset)
 * can drop all caches via `invalidateAllSqliteStores()`.
 */
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { databasePath, ensureStorage } from "./db";
import { readDocumentJson, readDocumentRow, writeDocumentJson } from "./db/documents";
import type { DbDomain } from "./db/schema";
import { recordBreadcrumb } from "../features/diagnostics/crashLog";
import type { JsonStore } from "./jsonStore";

/**
 * A domain-specific translator between the feature document and real tables.
 * Implementations must replace the domain's rows atomically and reconstruct
 * the exact document shape the feature code already reads/writes.
 */
export interface SqliteDocumentCodec {
  /** Current document value (never `null` for an empty domain). */
  load(name: string): unknown;
  /** Persist the whole document, replacing prior rows. */
  save(name: string, value: unknown): void;
}

interface SqliteStoreOptions<T> {
  /** Domain database under `<userData>/db/`. */
  domain: DbDomain;
  /** Document name inside the domain (usually the legacy file stem). */
  document: string;
  /** Legacy JSON file name; defaults to `<document>.json`. */
  fileName?: string;
  createDefault: () => T;
  normalize?: (value: T) => T;
  /** Optional real-table mapping; omitted means the `documents` table. */
  codec?: SqliteDocumentCodec;
}

export interface SqliteStore<T> extends JsonStore<T> {
  readonly domain: DbDomain;
  readonly document: string;
  /** Absolute path of the database file that holds the document. */
  databasePath(): string;
  /**
   * Update the cached document without calling the codec's `save`.
   *
   * Only for callers that have already applied the same change to the database
   * through targeted statements (e.g. `state/db/news.ts`), so the cache stays
   * truthful while no row rewrite is needed. A no-op when the cache was never
   * loaded — the database already holds the change and the next `read()` loads
   * it from disk.
   */
  mutateCache(mutate: (current: T) => T): void;
  /**
   * Flush a coalesced pending write synchronously. Throws on failure (the
   * same wrapped error `write` used to throw synchronously); the debounce
   * timer path logs instead. No-op when nothing is pending.
   */
  flush(): void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Invalidation callbacks registered by every `createSqliteStore`. */
const invalidateCallbacks = new Set<() => void>();

/** Live stores, for coalesced-write flushing (shutdown, cross-instance reads). */
interface LiveSqliteStore {
  domain: DbDomain;
  document: string;
  flush: () => void;
  invalidate: () => void;
}
const liveStores = new Set<LiveSqliteStore>();

/** Drop every store cache (e.g. after backup restore rewrote rows directly). */
export function invalidateAllSqliteStores(): void {
  for (const callback of [...invalidateCallbacks]) {
    try {
      callback();
    } catch {
      /* best effort per store */
    }
  }
}

/**
 * Flush every coalesced pending write (shutdown coordinator). Failures are
 * logged + breadcrumbed per store and never abort the remaining flushes.
 */
export function flushAllSqliteStores(): void {
  for (const store of [...liveStores]) {
    try {
      store.flush();
    } catch (error) {
      console.error(
        `[sqlite-store] flush failed for ${store.domain}/${store.document}:`,
        error,
      );
      recordBreadcrumb(
        "sqlite-store",
        `flush failed for ${store.domain}/${store.document}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** Flush pending writes for one document held by *other* store instances. */
function flushPendingFor(domain: DbDomain, document: string, except?: object): void {
  for (const store of [...liveStores]) {
    if (store.domain !== domain || store.document !== document) continue;
    if (except && (store as unknown) === except) continue;
    try {
      store.flush();
    } catch {
      /* the owner logs on its own path; a cold read must not fail here */
    }
  }
}

/** Debounce window coalescing a burst of writes into one codec save. */
export const SQLITE_STORE_DEBOUNCE_MS = 150;

export function createSqliteStore<T>(options: SqliteStoreOptions<T>): SqliteStore<T> {
  const { domain, document, codec, createDefault, normalize } = options;
  const fileName = options.fileName ?? `${document}.json`;
  let cache: T | null = null;

  const quarantineCorrupt = (raw: string): void => {
    try {
      const safeDomain = domain.replace(/[^A-Za-z0-9_-]/g, "-");
      const safeDocument = document.replace(/[^A-Za-z0-9_-]/g, "-");
      const file = path.join(
        app.getPath("userData"),
        `${safeDomain}-${safeDocument}.corrupt-${Date.now()}.json`,
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, raw, "utf8");
    } catch {
      /* quarantine is best-effort diagnostics */
    }
  };

  const read = (): T => {
    if (cache !== null) return cache;
    // A sibling instance may hold a coalesced write for this document that
    // is not on disk yet; flush it so a cold read sees the latest value.
    flushPendingFor(domain, document);
    ensureStorage(domain);

    let loaded: unknown = null;
    let readFailed = false;
    try {
      loaded = codec ? codec.load(document) : readDocumentJson(domain, document);
    } catch (error) {
      console.error(`[sqlite-store] failed to read ${domain}/${document}:`, error);
      readFailed = true;
      loaded = null;
    }

    if (!isObject(loaded)) {
      if (loaded !== null) {
        console.error(
          `[sqlite-store] ${domain}/${document} is not a JSON object; starting fresh`,
        );
      }
      // Falling back to the default from a present-but-unusable row must
      // never be silent (consistent document-store fallback): log +
      // breadcrumb. A merely absent document is a fresh install, not a
      // fallback, so it stays quiet.
      if (readFailed || loaded !== null) {
        recordBreadcrumb(
          "sqlite-store",
          `${domain}/${document} falling back to default (${
            readFailed ? "read failed" : "not a JSON object"
          })`,
        );
      }
      // A stored row that is present but unusable (unparseable, `null`, a
      // scalar/array) must not vanish silently: keep the raw bytes for
      // diagnosis, then proceed with the default. Codec stores reconstruct
      // from real tables, so raw-document quarantine does not apply.
      if (!codec) {
        try {
          const raw = readDocumentRow(domain, document);
          if (raw !== null && raw.trim().length > 0) quarantineCorrupt(raw);
        } catch {
          /* quarantine is best-effort */
        }
      }
      cache = createDefault();
      return cache;
    }

    const value = loaded as T;
    cache = normalize ? normalize(value) : value;
    return cache;
  };

  // ── Coalesced writes ────────────────────────────────────────────────────
  // Bursts of writes (settings toggles, progress ticks) collapse into one
  // codec save after a short debounce. `flush()` persists synchronously and
  // is what the shutdown coordinator + cross-instance reads rely on.
  let pendingValue: T | null = null;
  let hasPending = false;
  let pendingTimer: NodeJS.Timeout | null = null;

  const persistPending = (): void => {
    if (!hasPending) return;
    const value = pendingValue as T;
    hasPending = false;
    pendingValue = null;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    try {
      ensureStorage(domain);
      if (codec) codec.save(document, value);
      else writeDocumentJson(domain, document, value);
    } catch (error) {
      // A failed save must not consume the write: keep it pending so the
      // next flush/write retries it instead of silently losing it (the
      // in-memory cache already holds this value, so disk and cache would
      // otherwise diverge for good). A newer write that landed during the
      // failed save supersedes it and is left untouched.
      if (!hasPending) {
        pendingValue = value;
        hasPending = true;
      }
      throw new Error(
        `[sqlite-store] failed to write ${domain}/${document} (${fileName}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const flush = (): void => {
    persistPending();
  };

  const schedulePersist = (): void => {
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      try {
        persistPending();
      } catch (error) {
        console.error(
          `[sqlite-store] coalesced write failed for ${domain}/${document}:`,
          error,
        );
        recordBreadcrumb(
          "sqlite-store",
          `coalesced write failed for ${domain}/${document}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }, SQLITE_STORE_DEBOUNCE_MS);
    pendingTimer.unref?.();
  };

  const write = (value: T): T => {
    cache = value;
    pendingValue = value;
    hasPending = true;
    schedulePersist();
    return value;
  };

  const update = (mutate: (current: T) => T): T => write(mutate(read()));

  // Callers own the database write; this only keeps an already-loaded cache in
  // step. A cold cache stays cold so the next read() sees the committed rows.
  const mutateCache = (mutate: (current: T) => T): void => {
    if (cache === null) return;
    cache = mutate(cache);
    // A coalesced write is pending for the pre-mutation value: fold the
    // mutation in so the eventual persist does not roll the cache back.
    if (hasPending) pendingValue = cache;
  };

  const invalidate = (): void => {
    cache = null;
    // Discard (do not flush) a pending write: invalidation follows an
    // external rewrite (backup restore), and flushing the stale value
    // would overwrite it.
    hasPending = false;
    pendingValue = null;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };
  invalidateCallbacks.add(invalidate);
  const liveEntry: LiveSqliteStore = { domain, document, flush, invalidate };
  liveStores.add(liveEntry);

  return {
    domain,
    document,
    fileName,
    filePath: () => databasePath(domain),
    databasePath: () => databasePath(domain),
    read,
    write,
    update,
    mutateCache,
    invalidate,
    flush,
  };
}
