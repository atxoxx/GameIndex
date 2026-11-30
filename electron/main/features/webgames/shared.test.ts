/**
 * Feed staleness metadata: `cachedPortalFeed` must say whether the payload came
 * from a fresh fetch, a fresh cache hit, or a stale cache fallback — the three
 * cases the renderer's "showing cached results" notice depends on.
 *
 * The extras cache is mocked so the test does not touch SQLite/Electron; the
 * feed helper only uses `cacheLookup`/`cacheStore`, which is what this drives.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebGamesFeed } from "../../../../src/types/webgames";

const cache = vi.hoisted(() => ({
  hits: new Map<string, { value: unknown; at: number }>(),
  cached: vi.fn(),
  lookup: vi.fn(),
  store: vi.fn(),
}));

vi.mock("../extras/cache", () => ({
  cached: cache.cached,
  cacheLookup: cache.lookup,
  cacheStore: cache.store,
  flushExtrasCache: vi.fn(),
}));

import { cachedPortalFeed } from "./shared";

const FEED: WebGamesFeed = {
  games: [],
  total: 0,
  hasMore: false,
  nextPage: null,
};

beforeEach(() => {
  cache.hits.clear();
  cache.cached.mockReset();
  cache.lookup.mockReset();
  cache.store.mockReset();
  cache.lookup.mockImplementation((key: string) => cache.hits.get(key));
  cache.store.mockImplementation((key: string, value: unknown) => {
    cache.hits.set(key, { value, at: Date.now() });
  });
});

describe("cachedPortalFeed", () => {
  it("dates a fresh fetch and stores the payload", async () => {
    const before = Date.now();
    const feed = await cachedPortalFeed("webgames:test:list", 60_000, async () => FEED);

    expect(feed).toEqual({ ...FEED, stale: false, fetchedAt: expect.any(Number) });
    expect(feed.fetchedAt).toBeGreaterThanOrEqual(before);
    expect(cache.store).toHaveBeenCalledWith("webgames:test:list", FEED);
  });

  it("serves a fresh cache hit with its original timestamp", async () => {
    const at = Date.now() - 1_000;
    cache.hits.set("key", { value: FEED, at });
    const loader = vi.fn(async () => FEED);

    const feed = await cachedPortalFeed("key", 60_000, loader);

    expect(loader).not.toHaveBeenCalled();
    expect(feed).toEqual({ ...FEED, stale: false, fetchedAt: at });
  });

  it("marks a stale fallback and keeps the cached timestamp", async () => {
    const at = Date.now() - 120_000;
    cache.hits.set("key", { value: FEED, at });
    const loader = vi.fn(async () => {
      throw new Error("portal down");
    });

    const feed = await cachedPortalFeed("key", 60_000, loader);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(feed).toEqual({ ...FEED, stale: true, fetchedAt: at });
  });

  it("propagates the loader error when nothing is cached", async () => {
    await expect(
      cachedPortalFeed("missing", 60_000, async () => {
        throw new Error("portal down");
      }),
    ).rejects.toThrow("portal down");
    expect(cache.store).not.toHaveBeenCalled();
  });

  it("bypasses a fresh hit when an explicit refresh asks for it", async () => {
    const at = Date.now() - 1_000;
    cache.hits.set("key", { value: FEED, at });
    const fresh: WebGamesFeed = { ...FEED, total: 42 };
    const loader = vi.fn(async () => fresh);

    const feed = await cachedPortalFeed("key", 60_000, loader, { force: true });

    expect(loader).toHaveBeenCalledTimes(1);
    expect(feed.total).toBe(42);
    expect(feed.stale).toBe(false);
    expect(cache.store).toHaveBeenCalledWith("key", fresh);
  });

  it("still serves a stale fallback when a forced reload fails", async () => {
    const at = Date.now() - 1_000;
    cache.hits.set("key", { value: FEED, at });

    const feed = await cachedPortalFeed(
      "key",
      60_000,
      async () => {
        throw new Error("portal down");
      },
      { force: true },
    );

    expect(feed).toEqual({ ...FEED, stale: true, fetchedAt: at });
  });
});
