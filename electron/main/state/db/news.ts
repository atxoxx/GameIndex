/**
 * Targeted operations for the `news_read` table.
 *
 * `newsCodec.save` still replaces the whole news snapshot for the feature that
 * owns that document, but the read markers are too small and too frequently
 * toggled to justify a six-table delete/reinsert cycle. These functions own
 * that table directly so a single "mark article read" can be a one-row write,
 * and the codec can reconcile the renderer's read list without resetting the
 * original `read_at` of links that were already read.
 */
import { openDb, prepare, withTransaction } from "./sqlite";
import { asCount, asText } from "./rowDecode";

function readAtSeconds(atSec?: number): number {
  return Math.trunc(asCount(atSec ?? Math.floor(Date.now() / 1000)));
}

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
