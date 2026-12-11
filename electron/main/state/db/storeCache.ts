/**
 * Row-sized persistence for the Store catalogue cache.
 *
 * `storeCacheCodec.save` remains the full import/replacement path. Catalogue
 * and detail fetches use these upserts so one new page does not rewrite every
 * cached page (or every cached detail) in `store_cache.db`.
 */
import { boundParamsEqual, openDb, prepare, withTransaction } from "./sqlite";

export interface StoreCacheEntryWrite {
  data: unknown;
  fetchedAt: number;
}

export interface StoreCacheEvictions {
  categories?: readonly string[];
  details?: readonly string[];
}

interface StoreCacheBatchWrite {
  categories?: Readonly<Record<string, StoreCacheEntryWrite>>;
  details?: Readonly<Record<string, StoreCacheEntryWrite>>;
  evictions?: StoreCacheEvictions;
}

interface StoreCacheBatchResult {
  categories: number;
  details: number;
}

function fetchedAt(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
}

function payload(value: unknown): string {
  return JSON.stringify(value);
}

/** Upsert one category page and atomically remove keys evicted by pruning. */
export function upsertStoreCacheCategory(
  category: string,
  entry: StoreCacheEntryWrite,
  evict: readonly string[] = [],
): void {
  const db = openDb("store_cache");
  withTransaction(db, () => {
    prepare(
      "store_cache",
      `INSERT INTO store_cache(category, page, payload_json, fetched_at) VALUES (?, 0, ?, ?)
       ON CONFLICT(category, page) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at`,
    ).run(category, payload(entry.data), fetchedAt(entry.fetchedAt));
    const remove = prepare("store_cache", "DELETE FROM store_cache WHERE category = ? AND page = 0");
    for (const key of evict) {
      if (key !== category) remove.run(key);
    }
  });
}

/** Upsert one detail slug and atomically remove keys evicted by pruning. */
export function upsertStoreCacheDetail(
  slug: string,
  entry: StoreCacheEntryWrite,
  evict: readonly string[] = [],
): void {
  const db = openDb("store_cache");
  withTransaction(db, () => {
    prepare(
      "store_cache",
      `INSERT INTO store_detail(slug, payload_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at`,
    ).run(slug, payload(entry.data), fetchedAt(entry.fetchedAt));
    const remove = prepare("store_cache", "DELETE FROM store_detail WHERE slug = ?");
    for (const key of evict) {
      if (key !== slug) remove.run(key);
    }
  });
}

/** Upsert supplied category/detail rows and apply every eviction atomically. */
export function patchStoreCacheEntries(patch: StoreCacheBatchWrite): StoreCacheBatchResult {
  const categories = Object.entries(patch.categories ?? {});
  const details = Object.entries(patch.details ?? {});
  const evictedCategories = patch.evictions?.categories ?? [];
  const evictedDetails = patch.evictions?.details ?? [];
  if (
    categories.length === 0 &&
    details.length === 0 &&
    evictedCategories.length === 0 &&
    evictedDetails.length === 0
  ) {
    return { categories: 0, details: 0 };
  }

  const db = openDb("store_cache");
  return withTransaction(db, () => {
    let writtenCategories = 0;
    let writtenDetails = 0;
    if (categories.length > 0) {
      const upsert = prepare(
        "store_cache",
        `INSERT INTO store_cache(category, page, payload_json, fetched_at) VALUES (?, 0, ?, ?)
         ON CONFLICT(category, page) DO UPDATE SET
           payload_json = excluded.payload_json,
           fetched_at = excluded.fetched_at`,
      );
      for (const [key, entry] of categories) {
        writtenCategories += upsert.run(
          key,
          payload(entry.data),
          fetchedAt(entry.fetchedAt),
        ).changes;
      }
    }
    if (details.length > 0) {
      const upsert = prepare(
        "store_cache",
        `INSERT INTO store_detail(slug, payload_json, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           payload_json = excluded.payload_json,
           fetched_at = excluded.fetched_at`,
      );
      for (const [slug, entry] of details) {
        writtenDetails += upsert.run(
          slug,
          payload(entry.data),
          fetchedAt(entry.fetchedAt),
        ).changes;
      }
    }
    if (evictedCategories.length > 0) {
      const remove = prepare(
        "store_cache",
        "DELETE FROM store_cache WHERE category = ? AND page = 0",
      );
      for (const key of evictedCategories) remove.run(key);
    }
    if (evictedDetails.length > 0) {
      const remove = prepare("store_cache", "DELETE FROM store_detail WHERE slug = ?");
      for (const key of evictedDetails) remove.run(key);
    }
    return { categories: writtenCategories, details: writtenDetails };
  });
}

/** Atomically remove category/detail keys evicted by bounded cache reads. */
export function deleteStoreCacheEntries(evictions: StoreCacheEvictions): void {  const categories = evictions.categories ?? [];
  const details = evictions.details ?? [];
  if (categories.length === 0 && details.length === 0) return;
  const db = openDb("store_cache");
  withTransaction(db, () => {
    if (categories.length > 0) {
      const remove = prepare(
        "store_cache",
        "DELETE FROM store_cache WHERE category = ? AND page = 0",
      );
      for (const key of categories) remove.run(key);
    }
    if (details.length > 0) {
      const remove = prepare("store_cache", "DELETE FROM store_detail WHERE slug = ?");
      for (const key of details) remove.run(key);
    }
  });
}

export interface StoreCacheReplacement {
  categories?: Record<string, { data?: unknown; fetchedAt?: number }>;
  detailCache?: Record<string, { data?: unknown; fetchedAt?: number }>;
}

/**
 * Full codec save: replace both caches in one transaction — diff-based, so
 * unchanged pages/slugs are not rewritten.
 */
export function replaceStoreCacheEntries(doc: StoreCacheReplacement): void {
  const db = openDb("store_cache");
  withTransaction(db, () => {
    type ExistingRow = { [key: string]: unknown };
    const sync = (
      table: "store_cache" | "store_detail",
      keyColumn: string,
      entries: Array<[string, { data?: unknown; fetchedAt?: number }]>,
      upsertSqlText: string,
      deleteSqlText: string,
    ): void => {
      const existing = new Map<string, unknown[]>();
      const rows = prepare(
        "store_cache",
        `SELECT ${keyColumn}, payload_json, fetched_at FROM ${table}`,
      ).all() as ExistingRow[];
      for (const row of rows) {
        const key = typeof row[keyColumn] === "string" ? (row[keyColumn] as string) : "";
        if (!key) continue;
        existing.set(key, [row.payload_json ?? null, row.fetched_at ?? null]);
      }
      const upsert = prepare("store_cache", upsertSqlText);
      const remove = prepare("store_cache", deleteSqlText);
      const seen = new Set<string>();
      for (const [key, entry] of entries) {
        if (!entry || entry.data === undefined) continue;
        seen.add(key);
        const params: unknown[] =
          table === "store_cache"
            ? [key, payload(entry.data), fetchedAt(entry.fetchedAt)]
            : [key, payload(entry.data), fetchedAt(entry.fetchedAt)];
        const stored = existing.get(key);
        if (!stored || !boundParamsEqual(stored, [params[1], params[2]])) upsert.run(...params);
      }
      for (const key of existing.keys()) {
        if (!seen.has(key)) remove.run(key);
      }
    };

    sync(
      "store_cache",
      "category",
      Object.entries(doc.categories ?? {}),
      `INSERT INTO store_cache(category, page, payload_json, fetched_at) VALUES (?, 0, ?, ?)
       ON CONFLICT(category, page) DO UPDATE SET
         payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`,
      "DELETE FROM store_cache WHERE category = ? AND page = 0",
    );
    sync(
      "store_detail",
      "slug",
      Object.entries(doc.detailCache ?? {}),
      `INSERT INTO store_detail(slug, payload_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`,
      "DELETE FROM store_detail WHERE slug = ?",
    );
  });
}

export interface StoreCachePruneStats {
  count: number;
  bytes: number;
}

function olderThanStats(
  table: "store_cache" | "store_detail",
  cutoff: number,
): StoreCachePruneStats {
  const row = prepare(
    "store_cache",
    `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload_json)), 0) AS bytes
     FROM ${table} WHERE fetched_at < ?`,
  ).get(cutoff) as { n?: unknown; bytes?: unknown } | undefined;
  return {
    count: Math.max(0, Math.trunc(Number(row?.n) || 0)),
    bytes: Math.max(0, Math.trunc(Number(row?.bytes) || 0)),
  };
}

/** Read-only size/count of the catalogue and detail rows a sweep would drop. */
export function storeCacheOlderThanStats(cutoff: number): {
  categories: StoreCachePruneStats;
  details: StoreCachePruneStats;
} {
  const at = Math.trunc(cutoff);
  return {
    categories: olderThanStats("store_cache", at),
    details: olderThanStats("store_detail", at),
  };
}

/** Delete catalogue/detail rows fetched before `cutoff`. Returns what went. */
export function deleteStoreCacheOlderThan(cutoff: number): {
  categories: StoreCachePruneStats;
  details: StoreCachePruneStats;
} {
  const at = Math.trunc(cutoff);
  const stats = storeCacheOlderThanStats(at);
  const db = openDb("store_cache");
  withTransaction(db, () => {
    prepare("store_cache", "DELETE FROM store_cache WHERE fetched_at < ?").run(at);
    prepare("store_cache", "DELETE FROM store_detail WHERE fetched_at < ?").run(at);
  });
  return stats;
}

/** Reclaim the file pages left behind by deleted cache rows. */
export function vacuumStoreCache(): void {
  const db = openDb("store_cache");
  db.exec("VACUUM");
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    /* checkpoint is best-effort; the quit path checkpoints anyway */
  }
}
