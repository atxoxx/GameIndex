import { Profiler } from "react";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { NewsCluster } from "../../types/news";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

vi.mock("./NewsArticleCard", () => ({
  default: () => <article className="news-card" />,
}));

import NewsRail from "./NewsRail";

const cluster = (id: string): NewsCluster => ({
  id,
  lead: {
    title: id,
    link: `https://example.com/${id}`,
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
  latestAt: 1,
});

describe("NewsRail", () => {
  it("does not repaint when a scroll frame leaves the arrow state unchanged", () => {
    let renders = 0;
    const view = render(
      <Profiler
        id="rail"
        onRender={() => {
          renders += 1;
        }}
      >
        <NewsRail
          title="Latest"
          icon={null}
          clusters={[cluster("a"), cluster("b")]}
          density="compact"
          savedLinks={new Set()}
          relatedGames={new Map()}
          onOpen={vi.fn()}
          onToggleSave={vi.fn()}
          onToggleRead={vi.fn()}
        />
      </Profiler>,
    );

    const track = view.container.querySelector<HTMLDivElement>(".news-rail__track");
    expect(track).not.toBeNull();
    Object.defineProperty(track, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(track, "clientWidth", { configurable: true, value: 300 });

    const baseline = renders;
    act(() => {
      track!.dispatchEvent(new Event("scroll"));
    });
    const afterStateChange = renders;
    expect(afterStateChange).toBe(baseline + 1);

    act(() => {
      track!.dispatchEvent(new Event("scroll"));
    });
    expect(renders).toBe(afterStateChange);
  });
});
