/**
 * Durable news store.
 *
 * Mirrors `db/news.rs` + `news.rs` on top of `state/sqliteStore.ts`: feeds,
 * merged article rows, read links, bookmarks, reading history and reader
 * preferences live in `news.db` (`news_feeds`, `news_articles`, `news_read`,
 * `news_saved`, `news_history`, `news_prefs`).
 *
 * Article bodies are stored but omitted from `news_snapshot`/`news_ingest`
 * responses; the reader fetches the one body it opens through `news_article`.
 *
 * The small tables (feeds, read markers, bookmarks, history, prefs) are written
 * through the targeted statements in `state/db/news.ts`; `ingest` is the only
 * path that touches `news_articles`. Each write is mirrored into the cached
 * document with `mutateCache`, so `read()` stays truthful without running the
 * codec's whole-snapshot `save`. Targeted writes therefore do not advance the
 * document's `updatedAt` (the codec save path owns that marker).
 *
 * The in-memory document is a snapshot: article bodies stay in `news_articles`
 * and are loaded one at a time by `readArticle`. It must never be passed to the
 * full codec's `save`, which would replace the corpus with bodyless rows.
 */
import { newsSnapshotCodec } from "../../state/db/codecs";
import {
  clearArticleRows,
  clearHistory as clearHistoryRows,
  deleteHistory,
  deleteNewsOlderThan,
  deleteSaved,
  getArticle,
  hasSaved,
  markArticlesRead,
  newsOlderThanStats,
  replaceFeedRows,
  setArticleRead,
  setPref as writePref,
  trimHistory,
  trimReadLinks,
  upsertArticles,
  upsertHistory,
  upsertSaved,
  vacuumNews,
} from "../../state/db/news";
import { createSqliteStore } from "../../state/sqliteStore";

export interface NewsFeedRecord {
  url: string;
  name: string;
  category: string;
  region?: string | null;
  isDefault: boolean;
  enabled: boolean;
}

export interface NewsArticleRecord {
  link: string;
  title: string;
  description: string;
  content: string;
  pubDate: string;
  sourceName: string;
  sourceUrl: string;
  imageUrl: string | null;
  firstSeen: number;
  /** Internal: last fetch time, used only to order the snapshot. */
  fetchedAt?: number;
}

export interface NewsArticleInput {
  link: string;
  title: string;
  description?: string;
  content?: string;
  pubDate?: string;
  sourceName: string;
  sourceUrl?: string;
  imageUrl?: string | null;
}

export interface NewsSavedRecord {
  link: string;
  title: string;
  description: string;
  sourceName: string;
  sourceUrl: string;
  pubDate: string;
  imageUrl: string | null;
  savedAt: number;
}

export interface NewsHistoryRecord {
  link: string;
  title: string;
  description: string;
  sourceName: string;
  sourceUrl: string;
  pubDate: string;
  imageUrl: string | null;
  readAt: number;
}

export interface FeedPayload {
  sourceUrl: string;
  sourceName: string;
  articles: NewsArticleInput[];
}

export interface NewsSnapshot {
  feeds: NewsFeedRecord[];
  articles: NewsArticleRecord[];
  read: string[];
  saved: NewsSavedRecord[];
  history: NewsHistoryRecord[];
  prefs: Record<string, string>;
}

interface NewsDocument extends NewsSnapshot {
  version: 1;
  updatedAt: string;
}

const ARTICLE_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_ARTICLES = 2000;
const MAX_DESCRIPTION_CHARS = 2000;
const MAX_CONTENT_CHARS = 40_000;
const MAX_READ_LINKS = 2000;
const MAX_HISTORY = 100;

function emptyDocument(): NewsDocument {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    feeds: [],
    articles: [],
    read: [],
    saved: [],
    history: [],
    prefs: {},
  };
}

const store = createSqliteStore<NewsDocument>({
  domain: "news",
  document: "news",
  createDefault: emptyDocument,
  normalize: (value) => {
    const document = value as Partial<NewsDocument>;
    return {
      version: 1,
      updatedAt: document.updatedAt ?? new Date().toISOString(),
      feeds: Array.isArray(document.feeds) ? document.feeds : [],
      articles: Array.isArray(document.articles) ? document.articles : [],
      read: Array.isArray(document.read) ? document.read : [],
      saved: Array.isArray(document.saved) ? document.saved : [],
      history: Array.isArray(document.history) ? document.history : [],
      prefs:
        document.prefs && typeof document.prefs === "object" && !Array.isArray(document.prefs)
          ? document.prefs
          : {},
    };
  },
  codec: newsSnapshotCodec,
});

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function clip(value: string | undefined, max: number): string {
  const text = value ?? "";
  return text.length <= max ? text : text.slice(0, max);
}

function normalizeFeed(feed: Partial<NewsFeedRecord>): NewsFeedRecord {
  return {
    url: String(feed.url ?? "").trim(),
    name: String(feed.name ?? "").trim(),
    category: String(feed.category ?? "general"),
    region: feed.region ?? null,
    isDefault: Boolean(feed.isDefault),
    enabled: feed.enabled !== false,
  };
}

function articleRow(article: NewsArticleRecord, includeContent: boolean): NewsArticleRecord {
  return {
    link: article.link,
    title: article.title,
    description: article.description,
    content: includeContent ? article.content : "",
    pubDate: article.pubDate,
    sourceName: article.sourceName,
    sourceUrl: article.sourceUrl,
    imageUrl: article.imageUrl,
    firstSeen: article.firstSeen,
  };
}

function fetchedAtOf(article: NewsArticleRecord): number {
  return article.fetchedAt ?? article.firstSeen;
}

function snapshotOf(document: NewsDocument): NewsSnapshot {
  return {
    feeds: [...document.feeds],
    articles: [...document.articles]
      .sort((a, b) => fetchedAtOf(b) - fetchedAtOf(a))
      .slice(0, MAX_ARTICLES)
      .map((article) => articleRow(article, false)),
    read: [...document.read],
    saved: [...document.saved].sort((a, b) => b.savedAt - a.savedAt),
    history: [...document.history].sort((a, b) => b.readAt - a.readAt),
    prefs: { ...document.prefs },
  };
}

export function newsSnapshot(): NewsSnapshot {
  return snapshotOf(store.read());
}

export function replaceFeeds(feeds: Partial<NewsFeedRecord>[]): void {
  const rows = feeds.map(normalizeFeed).filter((feed) => feed.url && feed.name);
  replaceFeedRows(rows);
  store.mutateCache((document) => ({ ...document, feeds: rows }));
}

export function ingest(payloads: FeedPayload[]): NewsArticleRecord[] {
  const now = nowSeconds();
  // Ingest owns the article corpus and the snapshot below reads the document
  // anyway, so loading it here costs nothing extra. The database is written
  // only for the links that arrived in this payload; the rest of the corpus is
  // left alone and merely pruned.
  const document = store.read();
  const byLink = new Map(document.articles.map((article) => [article.link, article]));
  const changed = new Map<string, NewsArticleRecord & { fetchedAt: number }>();
  for (const payload of payloads) {
    for (const article of payload.articles) {
      const link = article.link?.trim();
      const title = article.title?.trim();
      if (!link || !title) continue;
      const existing = byLink.get(link);
      const record: NewsArticleRecord & { fetchedAt: number } = {
        link,
        title,
        description: clip(article.description, MAX_DESCRIPTION_CHARS),
        content: clip(article.content, MAX_CONTENT_CHARS),
        pubDate: article.pubDate ?? "",
        sourceName: article.sourceName ?? payload.sourceName,
        sourceUrl: article.sourceUrl ?? payload.sourceUrl,
        imageUrl: article.imageUrl ?? null,
        // The SQL upsert keeps `first_seen` for an existing link; the cache
        // mirrors that by taking the value it already holds.
        firstSeen: existing?.firstSeen ?? now,
        fetchedAt: now,
      };
      byLink.set(link, record);
      changed.set(link, record);
    }
  }

  const cutoff = now - ARTICLE_TTL_SECONDS;
  upsertArticles([...changed.values()], { cutoff, max: MAX_ARTICLES });

  store.mutateCache((current) => ({
    ...current,
    articles: [...byLink.values()]
      .filter((article) => fetchedAtOf(article) >= cutoff)
      .sort((a, b) => fetchedAtOf(b) - fetchedAtOf(a))
      .slice(0, MAX_ARTICLES),
  }));
  return newsSnapshot().articles;
}

export function readArticle(link: string): NewsArticleRecord | null {
  // One primary-key row, body included — never parse every stored article.
  return getArticle(link);
}

export function setRead(link: string, read: boolean): void {
  setArticleRead(link, read);
  trimReadLinks(MAX_READ_LINKS);
  store.mutateCache((document) => {
    const links = document.read.filter((entry) => entry !== link);
    if (read) links.push(link);
    return { ...document, read: links.slice(-MAX_READ_LINKS) };
  });
}

export function markAllRead(links: string[]): void {
  markArticlesRead(links);
  trimReadLinks(MAX_READ_LINKS);
  store.mutateCache((document) => {
    const known = new Set(document.read);
    for (const link of links) {
      // `markArticlesRead` skips empty links; keep the cached list in step.
      if (link) known.add(link);
    }
    return { ...document, read: [...known].slice(-MAX_READ_LINKS) };
  });
}

export function toggleSaved(article: NewsArticleInput): boolean {
  if (hasSaved(article.link)) {
    deleteSaved(article.link);
    store.mutateCache((document) => ({
      ...document,
      saved: document.saved.filter((entry) => entry.link !== article.link),
    }));
    return false;
  }

  const entry: NewsSavedRecord = {
    link: article.link,
    title: article.title,
    description: article.description ?? "",
    sourceName: article.sourceName,
    sourceUrl: article.sourceUrl ?? "",
    pubDate: article.pubDate ?? "",
    imageUrl: article.imageUrl ?? null,
    savedAt: nowSeconds(),
  };
  upsertSaved(entry);
  store.mutateCache((document) => ({
    ...document,
    saved: [entry, ...document.saved.filter((item) => item.link !== entry.link)],
  }));
  return true;
}

export function addHistory(article: NewsArticleInput): void {
  const entry: NewsHistoryRecord = {
    link: article.link,
    title: article.title,
    description: article.description ?? "",
    sourceName: article.sourceName,
    sourceUrl: article.sourceUrl ?? "",
    pubDate: article.pubDate ?? "",
    imageUrl: article.imageUrl ?? null,
    readAt: nowSeconds(),
  };
  upsertHistory(entry);
  trimHistory(MAX_HISTORY);
  store.mutateCache((document) => ({
    ...document,
    history: [entry, ...document.history.filter((item) => item.link !== entry.link)].slice(
      0,
      MAX_HISTORY,
    ),
  }));
}

export function clearHistory(): void {
  clearHistoryRows();
  store.mutateCache((document) => ({ ...document, history: [] }));
}

export function removeHistory(link: string): void {
  deleteHistory(link);
  store.mutateCache((document) => ({
    ...document,
    history: document.history.filter((entry) => entry.link !== link),
  }));
}

export function setPref(key: string, value: string): void {
  writePref(key, value);
  store.mutateCache((document) => ({
    ...document,
    prefs: { ...document.prefs, [key]: value },
  }));
}

export function clearArticles(): void {
  clearArticleRows();
  store.mutateCache((document) => ({ ...document, articles: [] }));
}

export interface NewsCachePruneResult {
  count: number;
  bytes: number;
}

/** Read-only preview of old non-bookmarked articles and feed payloads. */
export function previewNewsCacheOlderThan(cutoffMs: number): NewsCachePruneResult {
  const stats = newsOlderThanStats(Math.floor(cutoffMs / 1000));
  return {
    count: stats.articles.count + stats.cache.count,
    bytes: stats.articles.bytes + stats.cache.bytes,
  };
}

/**
 * Delete old non-bookmarked articles, drop stale feed payloads, keep the warm
 * snapshot in step, and compact the database file.
 */
export function pruneNewsCacheOlderThan(cutoffMs: number): NewsCachePruneResult {
  const cutoffSec = Math.floor(cutoffMs / 1000);
  const stats = deleteNewsOlderThan(cutoffSec);
  store.mutateCache((document) => {
    const saved = new Set(document.saved.map((entry) => entry.link));
    return {
      ...document,
      articles: document.articles.filter(
        (article) => saved.has(article.link) || fetchedAtOf(article) >= cutoffSec,
      ),
    };
  });
  if (stats.articles.count > 0 || stats.cache.count > 0) {
    try {
      vacuumNews();
    } catch (error) {
      console.warn("[news] vacuum after cleanup failed:", error);
    }
  }
  return {
    count: stats.articles.count + stats.cache.count,
    bytes: stats.articles.bytes + stats.cache.bytes,
  };
}
