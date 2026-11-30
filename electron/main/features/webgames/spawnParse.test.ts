import { describe, expect, it } from "vitest";
import {
  parseSpawnFeed,
  parseSpawnPage,
  playUrlForPage,
  spawnPageUrl,
  spawnPlayUrl,
  toSpawnSummary,
} from "./spawnParse";

const ROW = {
  id: "row-1",
  app_id: "app-1",
  custom_thumbnail_url: "https://cdn.example/thumb.webp",
  og_image_url: "https://cdn.example/og.webp",
  back_art_url: "https://cdn.example/back.webp",
  inside_spread_url: "https://cdn.example/inside.webp",
  box_copy: {
    headline: "CLAIM YOUR DOMAIN",
    blurb: "You build, recruit, and wage war across a living feudal empire.",
    features: ["Assign workers", "Recruit armies"],
  },
  genre_tags: ["strategy", "mmo"],
  ai_genre_tags: ["ai-only"],
  like_count: 91,
  play_count: 63043,
  posted_at: "2026-10-26T18:05:20.493512+00:00",
  last_published_at: "2026-11-30T12:46:53.776711+00:00",
  works_on_desktop: null,
  mobile_playable: true,
  games: {
    name: "Shogun’s Fate",
    adventure_name: "shogun-s-fate",
    world_id: "b132844d-c800-4116-b49c-0f93637543c2",
    min_age: 13,
    description:
      'Real-time feudal strategy. "Quotes" and an em dash — both survive.\n\nSecond paragraph.',
  },
  profiles: {
    username: "poisoncode",
    avatar_url: "https://cdn.example/pfp.webp",
  },
};

function pageHtml(flight: string, extraHead = ""): string {
  return `<!doctype html><html><head>
    <title>Shogun’s Fate &amp; Friends | Spawn</title>
    <link rel="canonical" href="https://www.spawn.co/@poisoncode/shogun-s-fate"/>
    <meta property="og:image" content="https://cdn.example/meta-og.webp"/>
    <meta property="og:description" content="Meta fallback description."/>
    ${extraHead}
  </head><body>
    <script>self.__next_f.push([1,${JSON.stringify(flight)}])</script>
  </body></html>`;
}

describe("toSpawnSummary", () => {
  it("maps the feed row fields and builds the canonical URLs", () => {
    const game = toSpawnSummary(ROW);

    expect(game).toMatchObject({
      source: "spawn",
      id: "app-1",
      slug: "shogun-s-fate",
      title: "Shogun’s Fate",
      author: "poisoncode",
      url: "https://www.spawn.co/@poisoncode/shogun-s-fate",
      coverUrl: "https://cdn.example/thumb.webp",
      blurb: "You build, recruit, and wage war across a living feudal empire.",
      genres: ["strategy", "mmo"],
      rating: null,
      ratingCount: null,
      plays: 63043,
      likes: 91,
      minAge: 13,
      releasedAt: "2026-10-26T18:05:20.493512+00:00",
      playable: true,
    });
  });

  it("falls back to og art, ai genres and last_published_at", () => {
    const game = toSpawnSummary({
      ...ROW,
      custom_thumbnail_url: null,
      genre_tags: [],
      posted_at: null,
      works_on_desktop: false,
      mobile_playable: false,
    });

    expect(game).toMatchObject({
      coverUrl: "https://cdn.example/og.webp",
      genres: ["ai-only"],
      releasedAt: "2026-11-30T12:46:53.776711+00:00",
      playable: false,
    });
  });

  it("rejects rows that cannot produce a page URL", () => {
    expect(toSpawnSummary({ ...ROW, app_id: null })).toBeNull();
    expect(toSpawnSummary({ ...ROW, games: { name: "No slug" } })).toBeNull();
    expect(toSpawnSummary({ ...ROW, profiles: {} })).toBeNull();
  });
});

describe("parseSpawnFeed", () => {
  it("deduplicates by app_id and ignores creators", () => {
    const games = parseSpawnFeed({
      ok: true,
      games: [ROW, { ...ROW, id: "row-2" }, { ...ROW, app_id: "app-2", games: { name: "x" } }],
      creators: [{ username: "someone" }],
    });

    expect(games).toHaveLength(1);
    expect(games[0].id).toBe("app-1");
  });

  it("returns an empty list for a malformed payload", () => {
    expect(parseSpawnFeed({ ok: false })).toEqual([]);
    expect(parseSpawnFeed(null)).toEqual([]);
  });
});

describe("spawn URL helpers", () => {
  it("builds the page and /play URLs", () => {
    expect(spawnPageUrl("poisoncode", "shogun-s-fate")).toBe(
      "https://www.spawn.co/@poisoncode/shogun-s-fate",
    );
    expect(spawnPlayUrl("poisoncode", "shogun-s-fate")).toBe(
      "https://www.spawn.co/@poisoncode/shogun-s-fate/play",
    );
  });

  it("appends /play without duplicating it or keeping a query", () => {
    expect(playUrlForPage("https://www.spawn.co/@a/b?x=1")).toBe(
      "https://www.spawn.co/@a/b/play",
    );
    expect(playUrlForPage("https://www.spawn.co/@a/b/play")).toBe(
      "https://www.spawn.co/@a/b/play",
    );
  });
});

describe("parseSpawnPage", () => {
  it("reads the game record out of the RSC flight payload", () => {
    const flight = `1:${JSON.stringify(ROW)}\n2:["$","div",null,${JSON.stringify(ROW)}]`;

    const page = parseSpawnPage(pageHtml(flight), "app-1");

    expect(page).toMatchObject({
      name: "Shogun’s Fate",
      username: "poisoncode",
      adventureName: "shogun-s-fate",
      minAge: 13,
      genres: ["strategy", "mmo"],
      coverUrl: "https://cdn.example/thumb.webp",
      backArtUrl: "https://cdn.example/back.webp",
      insideSpreadUrl: "https://cdn.example/inside.webp",
      likeCount: 91,
      playCount: 63043,
      postedAt: "2026-10-26T18:05:20.493512+00:00",
      pageUrl: "https://www.spawn.co/@poisoncode/shogun-s-fate",
      title: "Shogun’s Fate & Friends",
      hasRscRecord: true,
      boxCopy: {
        headline: "CLAIM YOUR DOMAIN",
        blurb: "You build, recruit, and wage war across a living feudal empire.",
        features: ["Assign workers", "Recruit armies"],
      },
    });
    expect(page.description).toContain('"Quotes" and an em dash — both survive.');
    expect(page.description).toContain("\n\nSecond paragraph.");
  });

  it("matches the requested app_id when recommendations are in the payload", () => {
    const other = {
      ...ROW,
      app_id: "app-other",
      back_art_url: "https://cdn.example/wrong-back.webp",
      games: { ...ROW.games, name: "Wrong Game", description: "Wrong description" },
    };
    const flight = `${JSON.stringify(other)}\n${JSON.stringify(ROW)}`;

    const page = parseSpawnPage(pageHtml(flight), "app-1");

    expect(page.name).toBe("Shogun’s Fate");
    expect(page.description).toContain("Real-time feudal strategy");
    expect(page.backArtUrl).toBe("https://cdn.example/back.webp");
  });

  it("falls back to the page meta tags when the RSC payload is missing", () => {
    const html = `<!doctype html><html><head>
      <title>Meta Game | Spawn</title>
      <link rel="canonical" href="https://www.spawn.co/@carol/meta-game/play"/>
      <meta property="og:description" content="Only the meta description."/>
      <meta property="og:image" content="https://cdn.example/only-og.webp"/>
    </head><body><h1>Meta Game</h1></body></html>`;

    const page = parseSpawnPage(html, "app-missing");

    expect(page).toMatchObject({
      name: "Meta Game",
      username: "carol",
      adventureName: "meta-game",
      description: "Only the meta description.",
      coverUrl: "https://cdn.example/only-og.webp",
      pageUrl: "https://www.spawn.co/@carol/meta-game",
      minAge: null,
      backArtUrl: null,
      insideSpreadUrl: null,
      boxCopy: null,
      hasRscRecord: false,
    });
  });

  it("ignores a malformed flight chunk", () => {
    const html = `<html><head><title>Broken | Spawn</title></head>
      <body><script>self.__next_f.push([1,"not-a-payload"])</script></body></html>`;

    const page = parseSpawnPage(html, "app-1");

    expect(page.name).toBe("Broken");
    expect(page.description).toBeNull();
    expect(page.minAge).toBeNull();
  });
});
