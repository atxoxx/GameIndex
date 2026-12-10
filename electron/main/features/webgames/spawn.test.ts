/**
 * Query mapping and normalisation for the Spawn adapter.
 *
 * The shared fetch/cache layer is mocked so the tests exercise only this
 * adapter: which URL it asks for, how it paginates, and how a feed row plus the
 * game page are assembled into a detail row. No network, no Electron cache.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  json: vi.fn(),
  text: vi.fn(),
  feed: vi.fn(),
  cached: vi.fn(),
}));

// `shared.ts` imports the SQLite-backed extras cache at module load; the real
// module expects an initialized Electron app, so it is stubbed here too.
vi.mock("../extras/cache", () => ({
  cached: vi.fn(),
  cacheLookup: vi.fn(),
  cacheStore: vi.fn(),
  flushExtrasCache: vi.fn(),
}));

// Spawn now persists its page index through sqliteStore; stub it empty so
// these tests stay memory-only (the real store needs an Electron app).
vi.mock("../../state/sqliteStore", () => ({
  createSqliteStore: () => ({
    domain: "kv",
    document: "webgame-spawn-pages",
    fileName: "webgame-spawn-pages.json",
    filePath: () => "",
    databasePath: () => "",
    read: () => ({ order: [], urls: {} }),
    write: () => undefined,
    update: () => undefined,
    mutateCache: () => undefined,
    invalidate: () => undefined,
  }),
}));

vi.mock("./shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./shared")>();
  return {
    ...actual,
    fetchPortalJson: mocks.json,
    fetchPortalText: mocks.text,
    cachedPortalFeed: mocks.feed,
    cachedPortal: mocks.cached,
  };
});

import { fetchSpawnDetail, fetchSpawnGames, resolveSpawnPlay } from "./spawn";

interface RowOverrides {
  [key: string]: unknown;
}

function feedRow(
  appId: string,
  username: string,
  adventure: string,
  overrides: RowOverrides = {},
): Record<string, unknown> {
  return {
    id: `row-${appId}`,
    app_id: appId,
    custom_thumbnail_url: `https://cdn.example/${appId}-thumb.webp`,
    og_image_url: `https://cdn.example/${appId}-og.webp`,
    back_art_url: `https://cdn.example/${appId}-back.webp`,
    inside_spread_url: `https://cdn.example/${appId}-inside.webp`,
    box_copy: {
      headline: "Headline",
      blurb: "Box blurb",
      features: ["Feature one"],
    },
    genre_tags: ["strategy"],
    ai_genre_tags: ["ai-genre"],
    like_count: 91,
    play_count: 63043,
    posted_at: "2026-10-01T00:00:00.000Z",
    last_published_at: "2026-10-02T00:00:00.000Z",
    works_on_desktop: null,
    mobile_playable: true,
    games: {
      name: `Game ${appId}`,
      adventure_name: adventure,
      world_id: `world-${appId}`,
      min_age: 13,
    },
    profiles: { username, avatar_url: "https://cdn.example/pfp.webp" },
    ...overrides,
  };
}

function detailHtml(
  appId: string,
  username: string,
  adventure: string,
  overrides: RowOverrides = {},
): string {
  const record = {
    ...feedRow(appId, username, adventure, overrides),
    games: {
      ...(feedRow(appId, username, adventure).games as Record<string, unknown>),
      description: 'Long description with "quotes".\n\nSecond paragraph.',
      min_age: 18,
      ...((overrides.games as Record<string, unknown> | undefined) ?? {}),
    },
  };
  const flight = `1:${JSON.stringify(record)}`;
  return `<!doctype html><html><head>
    <title>Game ${appId} | Spawn</title>
    <link rel="canonical" href="https://www.spawn.co/@${username}/${adventure}"/>
    <meta property="og:image" content="https://cdn.example/${appId}-og.webp"/>
  </head><body>
    <script>self.__next_f.push([1,${JSON.stringify(flight)}])</script>
  </body></html>`;
}

function ok(url: string, text: string) {
  return { status: 200, url, text, headers: new Headers() };
}

function listParams(): URLSearchParams {
  const url = mocks.json.mock.calls[0]?.[0] as string;
  return new URL(url).searchParams;
}

beforeEach(() => {
  for (const mock of [mocks.json, mocks.text, mocks.feed, mocks.cached]) mock.mockReset();
  mocks.feed.mockImplementation(
    async (_key: string, _ttl: number, load: () => Promise<unknown>) => load(),
  );
  mocks.cached.mockImplementation(
    async (_key: string, _ttl: number, load: () => Promise<unknown>) => load(),
  );
  mocks.text.mockImplementation(async (url: string) => ok(url, "<html></html>"));
});

describe("fetchSpawnGames", () => {
  it("requests the default hot feed with limit 48 and no genre", async () => {
    mocks.json.mockResolvedValue({
      ok: true,
      games: [feedRow("a", "alice", "game-a"), feedRow("b", "bob", "game-b")],
      creators: [{ username: "ignored" }],
    });

    const feed = await fetchSpawnGames({});

    const params = listParams();
    expect(params.get("sort")).toBe("hot");
    expect(params.get("limit")).toBe("48");
    expect(params.get("offset")).toBe("0");
    expect(params.has("genre")).toBe(false);
    expect(params.has("q")).toBe(false);

    expect(feed.games.map((game) => game.id)).toEqual(["a", "b"]);
    expect(feed.total).toBe(2);
    expect(feed.hasMore).toBe(false);
    expect(feed.nextPage).toBeNull();
    expect(mocks.feed).toHaveBeenCalledWith(
      expect.stringContaining("webgames:spawn:list:"),
      10 * 60_000,
      expect.any(Function),
      { force: false },
    );
  });

  it("maps renderer sort ids and page numbers", async () => {
    mocks.json.mockResolvedValue({ ok: true, games: [] });

    await fetchSpawnGames({ sort: "new", page: 2 });

    const params = listParams();
    expect(params.get("sort")).toBe("recent");
    expect(params.get("offset")).toBe("48");
  });

  it("forces sort=top whenever a genre is selected", async () => {
    mocks.json.mockResolvedValue({ ok: true, games: [] });

    await fetchSpawnGames({ sort: "hot", category: "genre/puzzle" });

    const params = listParams();
    expect(params.get("sort")).toBe("top");
    expect(params.get("genre")).toBe("puzzle");
  });

  it("keeps an explicit newest sort for a genre", async () => {
    mocks.json.mockResolvedValue({ ok: true, games: [] });

    await fetchSpawnGames({ sort: "recent", category: "puzzle" });

    const params = listParams();
    expect(params.get("sort")).toBe("recent");
    expect(params.get("genre")).toBe("puzzle");
  });

  it("sends q as a single page and ignores creators", async () => {
    const rows = Array.from({ length: 48 }, (_, index) =>
      feedRow(`q-${index}`, "carol", `search-${index}`),
    );
    mocks.json.mockResolvedValue({ ok: true, games: rows, creators: [{ username: "x" }] });

    const feed = await fetchSpawnGames({ query: "  shogun  " });

    const params = listParams();
    expect(params.get("q")).toBe("shogun");
    expect(feed.games).toHaveLength(48);
    expect(feed.total).toBe(48);
    expect(feed.hasMore).toBe(false);
    expect(feed.nextPage).toBeNull();
  });

  it("deduplicates repeated app ids and advances when a page is full", async () => {
    const rows = Array.from({ length: 48 }, (_, index) =>
      feedRow(`full-${index}`, "dave", `full-${index}`),
    );
    rows.push(feedRow("full-0", "dave", "full-0"));
    mocks.json.mockResolvedValue({ ok: true, games: rows });

    const feed = await fetchSpawnGames({});

    expect(feed.games).toHaveLength(48);
    expect(feed.total).toBe(48);
    expect(feed.hasMore).toBe(true);
    expect(feed.nextPage).toBe(2);
  });

  it("passes the refresh flag through as force", async () => {
    mocks.json.mockResolvedValue({ ok: true, games: [] });

    await fetchSpawnGames({ refresh: true });

    expect(mocks.feed.mock.calls[0][3]).toEqual({ force: true });
  });

  it("rejects a payload without a games array", async () => {
    mocks.json.mockResolvedValue({ ok: false });

    await expect(fetchSpawnGames({})).rejects.toThrow("unexpected catalogue");
  });
});

describe("fetchSpawnDetail", () => {
  it("uses the page URL learned from the list and parses the RSC record", async () => {
    const id = "detail-session";
    mocks.json.mockResolvedValue({ ok: true, games: [feedRow(id, "alice", "game-one")] });
    await fetchSpawnGames({});
    mocks.text.mockResolvedValue(
      ok(
        "https://www.spawn.co/@alice/game-one",
        detailHtml(id, "alice", "game-one"),
      ),
    );

    const detail = await fetchSpawnDetail(id);

    expect(mocks.text).toHaveBeenCalledWith("https://www.spawn.co/@alice/game-one");
    expect(detail).toMatchObject({
      source: "spawn",
      id,
      title: `Game ${id}`,
      author: "alice",
      url: "https://www.spawn.co/@alice/game-one",
      playUrl: "https://www.spawn.co/@alice/game-one/play",
      embeddable: false,
      blurb: 'Long description with "quotes". Second paragraph.',
      genres: ["strategy"],
      tags: ["strategy"],
      plays: 63043,
      likes: 91,
      minAge: 18,
      screenshots: [
        `https://cdn.example/${id}-back.webp`,
        `https://cdn.example/${id}-inside.webp`,
      ],
    });
    expect(detail.descriptionHtml).toBe(
      '<p>Long description with "quotes".</p><p>Second paragraph.</p>',
    );
  });

  it("resolves play after a detail-first visit with a pageUrl hint", async () => {
    const id = "detail-hint";
    mocks.text.mockResolvedValue(
      ok(
        "https://www.spawn.co/@carol/hint-game",
        detailHtml(id, "carol", "hint-game"),
      ),
    );

    const detail = await fetchSpawnDetail(
      id,
      "https://www.spawn.co/@carol/hint-game/play?utm=1",
    );

    // The hint is normalised to the canonical page before fetching.
    expect(mocks.text).toHaveBeenCalledWith("https://www.spawn.co/@carol/hint-game");
    expect(detail.url).toBe("https://www.spawn.co/@carol/hint-game");

    const playUrl = await resolveSpawnPlay(id);
    expect(playUrl).toBe("https://www.spawn.co/@carol/hint-game/play");
    expect(mocks.cached).toHaveBeenCalledWith(
      `webgames:spawn:play:${id}`,
      5 * 60_000,
      expect.any(Function),
    );
  });

  it("falls back to the feed row when the page has no RSC payload", async () => {
    const id = "detail-fallback";
    mocks.json.mockResolvedValue({ ok: true, games: [feedRow(id, "erin", "fallback-game")] });
    await fetchSpawnGames({});
    mocks.text.mockResolvedValue(
      ok(
        "https://www.spawn.co/@erin/fallback-game",
        `<html><head>
          <title>Fallback | Spawn</title>
          <link rel="canonical" href="https://www.spawn.co/@erin/fallback-game"/>
          <meta property="og:image" content="https://cdn.example/meta.webp"/>
          <meta property="og:description" content="Generic meta description"/>
        </head><body></body></html>`,
      ),
    );

    const detail = await fetchSpawnDetail(id);

    expect(detail).toMatchObject({
      title: `Game ${id}`,
      coverUrl: `https://cdn.example/${id}-thumb.webp`,
      blurb: "Box blurb",
      genres: ["strategy"],
      plays: 63043,
      likes: 91,
      minAge: 13,
      screenshots: [],
      playUrl: "https://www.spawn.co/@erin/fallback-game/play",
      embeddable: false,
    });
    expect(detail.descriptionHtml).toBe("<p>Box blurb</p>");
  });

  it("rejects an unknown id with no pageUrl hint", async () => {
    await expect(fetchSpawnDetail("never-seen-detail")).rejects.toThrow(
      /no page URL is known/i,
    );
  });
});

describe("resolveSpawnPlay", () => {
  it("rejects an id the session has never listed", async () => {
    await expect(resolveSpawnPlay("never-seen-play")).rejects.toThrow(/no page URL is known/i);
  });
});
