import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { NewsCardItem } from "../../types/news";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

vi.mock("./NewsArticleCard", () => ({
  default: ({ item }: { item: NewsCardItem }) => (
    <article data-testid="news-card">{item.key}</article>
  ),
  NewsArticleCardSkeleton: () => <div data-testid="news-skeleton" />,
}));

import NewsArticleGrid from "./NewsArticleGrid";

const items: NewsCardItem[] = Array.from({ length: 300 }, (_, index) => ({
  key: `story-${index}`,
  article: {
    title: `Story ${index}`,
    link: `https://example.com/${index}`,
    description: "",
    content: "",
    pubDate: "2026-01-01T00:00:00Z",
    sourceName: "Wire",
    sourceUrl: "https://example.com",
    imageUrl: null,
  },
  related: [],
  topics: [],
  unread: true,
}));

describe("NewsArticleGrid", () => {
  it("mounts a bounded window for a large loaded list", () => {
    render(
      <NewsArticleGrid
        items={items}
        total={items.length}
        tab="feed"
        density="compact"
        loading={false}
        error={null}
        hasMore={false}
        searching={false}
        filtering={false}
        sourceCount={1}
        savedLinks={new Set()}
        relatedGames={new Map()}
        onOpen={vi.fn()}
        onToggleSave={vi.fn()}
        onToggleRead={vi.fn()}
        onSelectTopic={vi.fn()}
        onLoadMore={vi.fn()}
        onRetry={vi.fn()}
        onResetFilters={vi.fn()}
        onOpenSources={vi.fn()}
        onGoToFeed={vi.fn()}
      />,
    );

    const mounted = screen.getAllByTestId("news-card");
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.length).toBeLessThan(items.length);

    const outer = document.querySelector('[data-virtualized="true"]');
    expect(outer).not.toBeNull();
    expect(outer!.classList.contains("news-grid-virtual")).toBe(true);
    const row = outer!.querySelector(".news-grid[data-virtual-grid-row]");
    expect(row).not.toBeNull();
    expect(row!.querySelectorAll(".virtual-grid-cell")).toHaveLength(3);
  });
});
