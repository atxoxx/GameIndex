import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { WishlistProvider, useWishlistedSlugs } from "./context/WishlistContext";
import { NewsProvider, useNewsDemand } from "./context/NewsContext";

/**
 * Regression for BUG A: NewsContext used to call the stateful `useWishlist()`
 * hook, creating a second owner of `wishlist_cache.json` alongside
 * WishlistProvider. Mounting NewsProvider inside the provider must not trigger
 * a second `load_wishlist` (nor any competing save path).
 */
const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd === "load_wishlist") {
      return JSON.stringify({
        entries: {
          "a-wishlisted-game": {
            slug: "a-wishlisted-game",
            name: "A Wishlisted Game",
            addedAt: 1,
          },
        },
      });
    }
    return undefined;
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("./context/LanguageContext", () => ({
  useLanguage: () => ({ language: "en", t: (key: string) => key }),
}));
vi.mock("./context/GameContext", () => ({
  useGames: () => ({ games: [] }),
  useLibraryTitleIndex: () => ({ byTitle: new Map(), byId: new Map() }),
}));
vi.mock("./utils/news/storage", () => ({
  newsStorage: {
    snapshot: vi.fn(async () => ({
      feeds: [],
      articles: [],
      read: [],
      saved: [],
      history: [],
      prefs: {},
    })),
    ingest: vi.fn(async () => []),
    setPref: vi.fn(async () => undefined),
  },
}));
vi.mock("./utils/news/feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/news/feed")>();
  return {
    ...actual,
    fetchUrlText: vi.fn(async () => "<rss></rss>"),
    hasTauri: () => false,
  };
});

function SlugProbe() {
  const entries = useWishlistedSlugs();
  return <div data-testid="slugs">{entries.map((entry) => entry.slug).join(",")}</div>;
}

function NewsProbe() {
  const news = useNewsDemand();
  return <div data-testid="news">{news.hydrated ? "hyd" : "boot"}</div>;
}

beforeEach(() => {
  invokeMock.mockClear();
});

describe("wishlist single ownership", () => {
  it("loads the wishlist cache exactly once with NewsProvider mounted inside", async () => {
    render(
      <WishlistProvider>
        <SlugProbe />
        <NewsProvider>
          <NewsProbe />
        </NewsProvider>
      </WishlistProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("slugs")).toHaveTextContent("a-wishlisted-game"),
    );
    await waitFor(() => expect(screen.getByTestId("news")).toHaveTextContent("hyd"));

    const loads = invokeMock.mock.calls.filter(([cmd]) => cmd === "load_wishlist");
    expect(loads).toHaveLength(1);
  });

  it("useWishlistedSlugs is a read-only view that is empty outside a provider", () => {
    render(<SlugProbe />);
    expect(screen.getByTestId("slugs")).toHaveTextContent("");
  });
});
