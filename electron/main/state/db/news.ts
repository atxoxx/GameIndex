/**
 * Targeted operations for the news tables.
 *
 * `newsCodec.save` still replaces the whole news snapshot as the legacy/import
 * path, but the feature's hot paths are row-sized: a read marker, a bookmark,
 * a history entry, a reader preference or a feed list must never re-insert the
 * article corpus (up to 2000 rows carrying 40 000-character bodies). These
 * functions own the individual tables so those writes stay single-row, and the
 * corpus itself is only written by `upsertArticles` during an ingest.
 *
 * Every function here is the durable half of a write. Callers that keep the
 * `NewsDocument` in memory must mirror the same change through
 * `SqliteStore.mutateCache`, which is exactly why none of these touch a table
 * they are not named after.
 */
import { openDb, prepare, withTransaction } from "./sqlite";
import { asCount, asOptionalText, asText } from "./rowDecode";

type Row = Record<string, unknown>;

/** A `news_feeds` row, structurally compatible with `NewsFeedRecord`. */
interface NewsFeedRow {
  url: string;
  name: string;
  category: string;
  region?: string | null;
  isDefault: boolean;
  enabled: boolean;
}

/** A full `news_articles` row, including the body. */
export interface NewsArticleRow {
  link: string;
  title: string;
  description: string;
  content: string;
  pubDate: string;
  sourceName: string;
  sourceUrl: string;
  imageUrl: string | null;
  firstSeen: number;
  fetchedAt: number;
}

/** A `news_saved` row, structurally compatible with `NewsSavedRecord`. */
interface NewsSavedRow {
  link: string;
  title: string;
  description: string;
  sourceName: string;
  sourceUrl: string;
  pubDate: string;
  imageUrl: string | null;
  savedAt: number;
}

/** A `news_history` row, structurally compatible with `NewsHistoryRecord`. */
interface NewsHistoryRow {
  link: string;
  title: string;
  description: string;
  sourceName: string;
  sourceUrl: string;
  pubDate: string;
  imageUrl: string | null;
  readAt: number;
}

function readAtSeconds(atSec?: number): number {
  return Math.trunc(asCount(atSec ?? Math.floor(Date.now() / 1000)));
}

/**
 * Delete the oldest rows of `table` (by `timestampColumn`) until at most `max`
 * remain. The table/column names are internal constants, never user input.
 *
 * Two cheap statements rather than one aggregate subquery: `COUNT(*)` on a
 * table capped in the hundreds/thousands is effectively free, and it lets the
 * no-op case (the normal case) skip the delete entirely.
 */
function trimNewest(
  table: "news_read" | "news_history",
  timestampColumn: string,
  max: number,
): void {
  const limit = Math.trunc(asCount(max));
  const row = prepare("news", `SELECT COUNT(*) AS count FROM ${table}`).get() as
    | { count?: unknown }
    | undefined;
  const overflow = Math.trunc(asCount(row?.count)) - limit;
  if (overflow <= 0) return;
  prepare(
    "news",
    `DELETE FROM ${table} WHERE link IN (
       SELECT link FROM ${table} ORDER BY ${timestampColumn} ASC, rowid ASC LIMIT ?
     )`,
  ).run(overflow);
}

// ── news_read ───────────────────────────────────────────────────────────────

/** Mark (or unmark) one article as read — no other news table is touched. */
export function setArticleRead(link: string, read: boolean, atSec?: number): void {
  const key = asText(link);
  if (!key) return;
  if (read) {
    prepare("news", "INSERT OR IGNORE INTO news_read(link, read_at) VALUES (?, ?)").run(
      key,
      readAtSeconds(atSec),
    );
  } else {
    prepare("news", "DELETE FROM news_read WHERE link = ?").run(key);
  }
}

/** Mark a batch of links read in one transaction, keeping existing markers. */
export function markArticlesRead(links: string[], atSec?: number): number {
  const db = openDb("news");
  const insert = prepare("news", "INSERT OR IGNORE INTO news_read(link, read_at) VALUES (?, ?)");
  const at = readAtSeconds(atSec);
  return withTransaction(db, () => {
    let written = 0;
    for (const link of links) {
      const key = asText(link);
      if (!key) continue;
      written += insert.run(key, at).changes;
    }
    return written;
  });
}

/** Enforce the read-link cap by dropping the oldest markers beyond `max`. */
export function trimReadLinks(max: number): void {
  trimNewest("news_read", "read_at", max);
}

/**
 * Reconcile `news_read` with the renderer's read-link list: insert newly read
 * links, drop the ones that became unread, leave every other row (including
 * its original `read_at`) alone. Used by the codec's snapshot save so the read
 * table is never blindly wiped.
 */
export function syncReadLinks(links: readonly unknown[], atSec?: number): void {
  const db = openDb("news");
  withTransaction(db, () => {
    const wanted = new Set(
      links.filter((link): link is string => typeof link === "string" && link.length > 0),
    );
    const existing = new Set(
      (prepare("news", "SELECT link FROM news_read").all() as { link?: unknown }[])
        .map((row) => asText(row.link))
        .filter((link) => link.length > 0),
    );
    const insert = prepare("news", "INSERT OR IGNORE INTO news_read(link, read_at) VALUES (?, ?)");
    const remove = prepare("news", "DELETE FROM news_read WHERE link = ?");
    const at = readAtSeconds(atSec);
    for (const link of wanted) {
      if (!existing.has(link)) insert.run(link, at);
    }
    for (const link of existing) {
      if (!wanted.has(link)) remove.run(link);
    }
  });
}

// ── news_prefs ──────────────────────────────────────────────────────────────

/** Write one reader preference; upsert keeps the key unique. */
export function setPref(key: string, value: string): void {
  const name = asText(key);
  if (!name) return;
  prepare(
    "news",
    `INSERT INTO news_prefs(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(name, asText(value));
}

// ── news_saved ──────────────────────────────────────────────────────────────

/** True when the link is bookmarked; a single primary-key lookup. */
export function hasSaved(link: string): boolean {
  const key = asText(link);
  if (!key) return false;
  return prepare("news", "SELECT 1 AS found FROM news_saved WHERE link = ?").get(key) !== undefined;
}

/** Insert or replace one bookmark row. */
export function upsertSaved(record: NewsSavedRow): void {
  const key = asText(record.link);
  if (!key) return;
  prepare(
    "news",
    `INSERT INTO news_saved(link, saved_at, title, source_name, pub_date, image_url, description, source_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(link) DO UPDATE SET
       saved_at = excluded.saved_at,
       title = excluded.title,
       source_name = excluded.source_name,
       pub_date = excluded.pub_date,
       image_url = excluded.image_url,
       description = excluded.description,
       source_url = excluded.source_url`,
  ).run(
    key,
    Math.trunc(asCount(record.savedAt)),
    asText(record.title),
    asText(record.sourceName),
    asText(record.pubDate),
    asOptionalText(record.imageUrl) ?? null,
    asText(record.description),
    asText(record.sourceUrl),
  );
}

/** Remove one bookmark row. */
export function deleteSaved(link: string): void {
  const key = asText(link);
  if (!key) return;
  prepare("news", "DELETE FROM news_saved WHERE link = ?").run(key);
}

// ── news_history ────────────────────────────────────────────────────────────

/** Insert or replace one history row (re-opening a link refreshes its time). */
export function upsertHistory(record: NewsHistoryRow): void {
  const key = asText(record.link);
  if (!key) return;
  prepare(
    "news",
    `INSERT INTO news_history(link, read_at, title, source_name, pub_date, image_url, description, source_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(link) DO UPDATE SET
       read_at = excluded.read_at,
       title = excluded.title,
       source_name = excluded.source_name,
       pub_date = excluded.pub_date,
       image_url = excluded.image_url,
       description = excluded.description,
       source_url = excluded.source_url`,
  ).run(
    key,
    Math.trunc(asCount(record.readAt)),
    asText(record.title),
    asText(record.sourceName),
    asText(record.pubDate),
    asOptionalText(record.imageUrl) ?? null,
    asText(record.description),
    asText(record.sourceUrl),
  );
}

/** Remove one history row. */
export function deleteHistory(link: string): void {
  const key = asText(link);
  if (!key) return;
  prepare("news", "DELETE FROM news_history WHERE link = ?").run(key);
}

/** Delete every history row in one statement. */
export function clearHistory(): void {
  prepare("news", "DELETE FROM news_history").run();
}

/** Enforce the history cap by dropping the oldest entries beyond `max`. */
export function trimHistory(max: number): void {
  trimNewest("news_history", "read_at", max);
}

// ── news_feeds ──────────────────────────────────────────────────────────────

/**
 * Replace the feed list: upsert every supplied row, then delete rows whose URL
 * is no longer present. The feed list is small (tens of rows), so this keeps the
 * table stable instead of deleting and re-inserting it, and it never touches
 * `news_articles`.
 */
export function replaceFeedRows(feeds: readonly NewsFeedRow[]): void {
  const db = openDb("news");
  withTransaction(db, () => {
    const keep = new Set<string>();
    const upsert = prepare(
      "news",
      `INSERT INTO news_feeds(url, name, category, region, is_default, enabled, position)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(url) DO UPDATE SET
         name = excluded.name,
         category = excluded.category,
         region = excluded.region,
         is_default = excluded.is_default,
         enabled = excluded.enabled,
         position = excluded.position`,
    );
    feeds.forEach((feed, index) => {
      const url = asText(feed.url);
      if (!url) return;
      keep.add(url);
      upsert.run(
        url,
        asText(feed.name),
        asText(feed.category, "general"),
        asOptionalText(feed.region) ?? null,
        feed.isDefault ? 1 : 0,
        feed.enabled !== false ? 1 : 0,
        index,
      );
    });
    const remove = prepare("news", "DELETE FROM news_feeds WHERE url = ?");
    for (const row of prepare("news", "SELECT url FROM news_feeds").all() as {
      url?: unknown;
    }[]) {
      const url = asText(row.url);
      if (url && !keep.has(url)) {
        remove.run(url);
      }
    }
  });
}

// ── news_articles ───────────────────────────────────────────────────────────

/**
 * Upsert the articles that arrived in an ingest, then prune the corpus: rows
 * past the TTL are deleted, and only the `max` newest (by `fetched_at`) survive.
 *
 * `first_seen` is deliberately not in the `DO UPDATE` list, so a link that is
 * fetched again keeps its original timestamp. Both the upsert and the two
 * prunes run in one transaction, so an interrupted ingest cannot leave the
 * corpus half-pruned.
 */
export function upsertArticles(
  articles: readonly NewsArticleRow[],
  options: { cutoff: number; max: number },
): void {
  const db = openDb("news");
  const cutoff = Math.trunc(asCount(options.cutoff));
  const max = Math.trunc(asCount(options.max));
  withTransaction(db, () => {
    const upsert = prepare(
      "news",
      `INSERT INTO news_articles(link, title, description, content, pub_date, source_name, source_url, image_url, first_seen, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(link) DO UPDATE SET
         title = excluded.title,
         description = excluded.description,
         content = excluded.content,
         pub_date = excluded.pub_date,
         source_name = excluded.source_name,
         source_url = excluded.source_url,
         image_url = excluded.image_url,
         fetched_at = excluded.fetched_at`,
    );
    for (const article of articles) {
      const link = asText(article.link);
      if (!link) continue;
      upsert.run(
        link,
        asText(article.title),
        asText(article.description),
        asText(article.content),
        asText(article.pubDate),
        asText(article.sourceName),
        asText(article.sourceUrl),
        asOptionalText(article.imageUrl) ?? null,
        Math.trunc(asCount(article.firstSeen)),
        Math.trunc(asCount(article.fetchedAt)),
      );
    }
    prepare("news", "DELETE FROM news_articles WHERE fetched_at < ?").run(cutoff);
    prepare(
      "news",
      `DELETE FROM news_articles WHERE link NOT IN (
         SELECT link FROM news_articles ORDER BY fetched_at DESC, rowid DESC LIMIT ?
       )`,
    ).run(max);
  });
}

/** Read one article, body included, without decoding the rest of the corpus. */
export function getArticle(link: string): NewsArticleRow | null {
  const key = asText(link);
  if (!key) return null;
  const row = prepare("news", "SELECT * FROM news_articles WHERE link = ?").get(key) as
    | Row
    | undefined;
  if (!row) return null;
  return {
    link: asText(row.link),
    title: asText(row.title),
    description: asText(row.description),
    content: asText(row.content),
    pubDate: asText(row.pub_date),
    sourceName: asText(row.source_name),
    sourceUrl: asText(row.source_url),
    imageUrl: asOptionalText(row.image_url) ?? null,
    firstSeen: asCount(row.first_seen),
    fetchedAt: asCount(row.fetched_at),
  };
}

/** Empty the article corpus (the explicit "clear news" command). */
export function clearArticleRows(): void {
  prepare("news", "DELETE FROM news_articles").run();
}

export interface NewsPruneStats {
  count: number;
  bytes: number;
}

/**
 * Read-only preview of article bodies older than `cutoffSec` that are not
 * bookmarked, plus the legacy feed-payload cache rows past the same cutoff.
 */
export function newsOlderThanStats(cutoffSec: number): {
  articles: NewsPruneStats;
  cache: NewsPruneStats;
} {
  const at = Math.trunc(cutoffSec);
  const articleRow = prepare(
    "news",
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(LENGTH(content) + LENGTH(title) + LENGTH(description)), 0) AS bytes
     FROM news_articles
     WHERE fetched_at < ? AND link NOT IN (SELECT link FROM news_saved)`,
  ).get(at) as { n?: unknown; bytes?: unknown } | undefined;
  const cacheRow = prepare(
    "news",
    "SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload_json)), 0) AS bytes FROM news_cache WHERE fetched_at < ?",
  ).get(at) as { n?: unknown; bytes?: unknown } | undefined;
  return {
    articles: {
      count: Math.max(0, Math.trunc(Number(articleRow?.n) || 0)),
      bytes: Math.max(0, Math.trunc(Number(articleRow?.bytes) || 0)),
    },
    cache: {
      count: Math.max(0, Math.trunc(Number(cacheRow?.n) || 0)),
      bytes: Math.max(0, Math.trunc(Number(cacheRow?.bytes) || 0)),
    },
  };
}

/** Delete old non-bookmarked articles and stale feed-payload cache rows. */
export function deleteNewsOlderThan(cutoffSec: number): {
  articles: NewsPruneStats;
  cache: NewsPruneStats;
} {
  const at = Math.trunc(cutoffSec);
  const stats = newsOlderThanStats(at);
  const db = openDb("news");
  withTransaction(db, () => {
    prepare(
      "news",
      "DELETE FROM news_articles WHERE fetched_at < ? AND link NOT IN (SELECT link FROM news_saved)",
    ).run(at);
    prepare("news", "DELETE FROM news_cache WHERE fetched_at < ?").run(at);
  });
  return stats;
}

/** Reclaim the file pages left behind by deleted article/cache rows. */
export function vacuumNews(): void {
  const db = openDb("news");
  db.exec("VACUUM");
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    /* checkpoint is best-effort; the quit path checkpoints anyway */
  }
}
