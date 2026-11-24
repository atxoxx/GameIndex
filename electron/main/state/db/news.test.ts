/**
 * Targeted news writers against a real temporary `news.db`.
 *
 * These pin the hot-path contract: read markers, bookmarks, history, prefs and
 * feed edits must not rewrite `news_articles` (the article bodies are the
 * expensive part), and an ingest must update and prune the corpus in place.
 * None of the targeted paths may run the codec's whole-snapshot `save`; the
 * final test separately pins that explicit full-save/import path.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-news-store-"));

// `sqlite.ts` registers an Electron quit listener and resolves databases under
// `userData`; point both at this suite's temporary directory.
vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => userDataDir) },
}));

type NewsStore = typeof import("../../features/metadata/newsStore");
let news: NewsStore;
let db: Database.Database;

beforeAll(async () => {
  news = await import("../../features/metadata/newsStore");
  const { openDb } = await import("./sqlite");
  db = openDb("news");
});

afterAll(async () => {
  const { closeAllDatabases } = await import("./sqlite");
  closeAllDatabases();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

type ArticleState = {
  rowid: number;
  first_seen: number;
  content: string;
  title: string;
};

function row<T>(sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

function count(table: "news_articles" | "news_saved" | "news_read" | "news_history"): number {
  const result = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
    count: number;
  };
  return result.count;
}

function feed(link: string, title = `Title ${link}`) {
  return {
    sourceUrl: "https://example.test/feed.xml",
    sourceName: "Example",
    articles: [
      {
        link,
        title,
        description: `description of ${link}`,
        content: `body of ${link}`,
        sourceName: "Example",
      },
    ],
  };
}

describe("targeted news writes", () => {
  it("hydrates the snapshot without selecting article bodies", async () => {
    db.prepare(
      `INSERT INTO news_articles(link, title, description, content, pub_date, source_name, source_url, first_seen, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "projected-article",
      "Projected title",
      "Projected description",
      "heavy-body".repeat(1000),
      "2026-11-24",
      "Example",
      "https://example.test/feed.xml",
      100,
      200,
    );
    const prepareSpy = vi.spyOn(db, "prepare");

    const snapshot = news.newsSnapshot();

    expect(snapshot.articles.find((article) => article.link === "projected-article")).toMatchObject({
      title: "Projected title",
      description: "Projected description",
      content: "",
    });
    const articleSelects = prepareSpy.mock.calls
      .map(([statement]) => String(statement))
      .filter((statement) => /FROM\s+news_articles/i.test(statement));
    expect(articleSelects.length).toBeGreaterThan(0);
    expect(articleSelects.every((statement) => !/\bcontent\b/i.test(statement))).toBe(true);
    prepareSpy.mockRestore();

    expect(news.readArticle("projected-article")?.content).toBe("heavy-body".repeat(1000));
    const { newsCodec } = await import("./codecs");
    const full = newsCodec.load("news") as { articles: Array<{ content: string }> };
    expect(full.articles[0].content).toBe("heavy-body".repeat(1000));
  });

  it("writes a pref without touching the article corpus", () => {
    news.ingest([feed("pref-article")]);
    // A sentinel that only a full article rewrite (codec `save`) could lose.
    db.prepare("UPDATE news_articles SET content = ? WHERE link = ?").run(
      "sentinel-body",
      "pref-article",
    );
    const articles = count("news_articles");

    news.setPref("lastRefresh", "1000");
    expect(
      row<{ value: string }>("SELECT value FROM news_prefs WHERE key = ?", "lastRefresh")?.value,
    ).toBe("1000");
    expect(
      row<ArticleState>("SELECT rowid, content FROM news_articles WHERE link = ?", "pref-article")
        ?.content,
    ).toBe("sentinel-body");
    expect(count("news_articles")).toBe(articles);

    news.setPref("lastRefresh", "2000");
    expect(
      row<{ value: string }>("SELECT value FROM news_prefs WHERE key = ?", "lastRefresh")?.value,
    ).toBe("2000");
    expect(news.newsSnapshot().prefs.lastRefresh).toBe("2000");
  });

  it("reads one article with its body and returns null for an unknown link", () => {
    news.ingest([feed("single-read")]);
    expect(news.readArticle("single-read")?.content).toBe("body of single-read");
    expect(news.readArticle("not-there")).toBeNull();
  });

  it("toggles a bookmark back and forth", () => {
    news.ingest([feed("saved-article")]);
    const article = { link: "saved-article", title: "Saved", sourceName: "Example" };

    expect(news.toggleSaved(article)).toBe(true);
    expect(count("news_saved")).toBe(1);
    expect(news.newsSnapshot().saved.map((entry) => entry.link)).toContain("saved-article");

    expect(news.toggleSaved(article)).toBe(false);
    expect(count("news_saved")).toBe(0);
    expect(news.newsSnapshot().saved.map((entry) => entry.link)).not.toContain("saved-article");
  });

  it("keeps an existing read_at when the link is marked read again", () => {
    news.setRead("read-link", true);
    db.prepare("UPDATE news_read SET read_at = 111 WHERE link = ?").run("read-link");

    news.setRead("read-link", true);

    expect(count("news_read")).toBe(1);
    expect(
      row<{ read_at: number }>("SELECT read_at FROM news_read WHERE link = ?", "read-link")?.read_at,
    ).toBe(111);
    expect(news.newsSnapshot().read).toContain("read-link");

    news.setRead("read-link", false);
    expect(count("news_read")).toBe(0);
    expect(news.newsSnapshot().read).not.toContain("read-link");
  });

  it("updates an existing link in place and prunes expired rows on ingest", () => {
    news.ingest([feed("existing-link", "First title")]);
    const first = row<ArticleState>(
      "SELECT rowid, first_seen, title FROM news_articles WHERE link = ?",
      "existing-link",
    );

    news.ingest([feed("existing-link", "Second title")]);
    const second = row<ArticleState>(
      "SELECT rowid, first_seen, title FROM news_articles WHERE link = ?",
      "existing-link",
    );

    expect(first?.title).toBe("First title");

    expect(second?.rowid).toBe(first?.rowid);
    expect(second?.first_seen).toBe(first?.first_seen);
    expect(second?.title).toBe("Second title");
    expect(
      news.newsSnapshot().articles.find((entry) => entry.link === "existing-link")?.title,
    ).toBe("Second title");

    news.ingest([feed("expired-link")]);
    db.prepare("UPDATE news_articles SET fetched_at = 1 WHERE link = ?").run("expired-link");

    news.ingest([feed("fresh-link")]);

    expect(row("SELECT 1 AS found FROM news_articles WHERE link = ?", "expired-link")).toBeUndefined();
    expect(row("SELECT 1 AS found FROM news_articles WHERE link = ?", "fresh-link")).toBeDefined();
    expect(news.newsSnapshot().articles.map((entry) => entry.link)).toContain("fresh-link");
  });

  it("keeps the full codec save/load path body-preserving", async () => {
    const { newsCodec, newsSnapshotCodec } = await import("./codecs");
    const document = newsCodec.load("news") as {
      updatedAt: string;
      feeds: unknown[];
      articles: Array<Record<string, unknown>>;
      read: unknown[];
      saved: unknown[];
      history: unknown[];
      prefs: Record<string, string>;
    };
    document.articles = [
      {
        link: "full-save-article",
        title: "Full save",
        description: "description",
        content: "preserved full body",
        pubDate: "2026-11-24",
        sourceName: "Example",
        sourceUrl: "https://example.test/feed.xml",
        imageUrl: null,
        firstSeen: 1,
        fetchedAt: 2,
      },
    ];

    newsSnapshotCodec.save("news", document);

    const loaded = newsCodec.load("news") as typeof document;
    expect(loaded.articles[0].content).toBe("preserved full body");
    expect(news.readArticle("full-save-article")?.content).toBe("preserved full body");
  });
});
