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

export interface SqliteStoreOptions<T> {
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
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Invalidation callbacks registered by every `createSqliteStore`. */
const invalidateCallbacks = new Set<() => void>();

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
    ensureStorage(domain);

    let loaded: unknown = null;
    try {
      loaded = codec ? codec.load(document) : readDocumentJson(domain, document);
    } catch (error) {
      console.error(`[sqlite-store] failed to read ${domain}/${document}:`, error);
      loaded = null;
    }

    if (!isObject(loaded)) {
      if (loaded !== null) {
        console.error(
          `[sqlite-store] ${domain}/${document} is not a JSON object; starting fresh`,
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

  const write = (value: T): T => {
    ensureStorage(domain);
    try {
      if (codec) codec.save(document, value);
      else writeDocumentJson(domain, document, value);
    } catch (error) {
      throw new Error(
        `[sqlite-store] failed to write ${domain}/${document} (${fileName}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    cache = value;
    return value;
  };

  const update = (mutate: (current: T) => T): T => write(mutate(read()));

  // Callers own the database write; this only keeps an already-loaded cache in
  // step. A cold cache stays cold so the next read() sees the committed rows.
  const mutateCache = (mutate: (current: T) => T): void => {
    if (cache === null) return;
    cache = mutate(cache);
  };

  const invalidate = (): void => {
    cache = null;
  };
  invalidateCallbacks.add(invalidate);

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
  };
}
