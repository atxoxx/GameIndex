import { describe, expect, it, vi } from "vitest";
import type {
  HistoryEntry,
  NewsArticle,
  NewsCardItem,
  NewsCluster,
  SavedArticle,
} from "../../types/news";
import { emptyFilterState } from "../../utils/news/filters";
import { deriveActiveNewsList, type NewsListInput } from "./newsLists";

const article = (link: string): NewsArticle => ({
  title: `Story ${link}`,
  link,
  description: "",
  content: "",
  pubDate: "2026-01-01T00:00:00Z",
  sourceName: "Wire",
  sourceUrl: "https://example.com",
  imageUrl: null,
});

const cluster = (link: string): NewsCluster => ({
  id: link,
  lead: article(link),
  related: [],
  topics: [],
  unread: true,
  latestAt: 1,
});

const saved: SavedArticle[] = [
  {
    link: "saved-1",
    title: "Saved one",
    description: "",
    sourceName: "Wire",
    sourceUrl: "https://example.com",
    pubDate: "2026-01-01T00:00:00Z",
    imageUrl: null,
    savedAt: 1,
  },
];

const history: HistoryEntry[] = [
  {
    ...saved[0],
    link: "history-1",
    title: "Read one",
    readAt: 2,
  },
];

function input(tab: NewsListInput["tab"]): NewsListInput {
  return {
    tab,
    feedClusters: [cluster("a"), cluster("b")],
    saved,
    history,
    readLinks: new Set(),
    categoryBySource: new Map(),
    filters: emptyFilterState(),
  };
}

describe("deriveActiveNewsList", () => {
  it("does not build feed cards on the briefing", () => {
    const convert = vi.fn(
      (value: NewsCluster): NewsCardItem => ({
        key: value.id,
        article: value.lead,
        related: [],
        topics: [],
        unread: value.unread,
      }),
    );

    expect(deriveActiveNewsList(input("overview"), convert)).toEqual([]);
    expect(convert).not.toHaveBeenCalled();
  });

  it("converts only the active feed rows", () => {
    const convert = vi.fn(
      (value: NewsCluster): NewsCardItem => ({
        key: value.id,
        article: value.lead,
        related: [],
        topics: [],
        unread: value.unread,
      }),
    );

    expect(deriveActiveNewsList(input("feed"), convert)).toHaveLength(2);
    expect(convert).toHaveBeenCalledTimes(2);
  });

  it("builds saved rows without touching feed clusters or history", () => {
    const convert = vi.fn();

    const items = deriveActiveNewsList(input("saved"), convert);

    expect(items.map((item) => item.key)).toEqual(["saved:saved-1"]);
    expect(convert).not.toHaveBeenCalled();
  });
});
