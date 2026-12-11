import { describe, it, expect } from "vitest";
import {
  browserOnlyHoster,
  filterMatches,
  hosterNeedsBrowser,
  isDirectlyDownloadable,
  mergeDuplicateResults,
  sortMatches,
  stableMatchId,
} from "./helpers";
import type { DisplayMatch } from "./types";

function match(overrides: Partial<DisplayMatch>): DisplayMatch {
  return {
    sourceName: "Source",
    sourceId: "s",
    title: "Game",
    fileSize: "1 GB",
    uris: [],
    magnet: null,
    uploadDate: null,
    matchScore: 0.8,
    isNew: false,
    provider: "source",
    id: "id",
    ...overrides,
  };
}

describe("isDirectlyDownloadable", () => {
  it("accepts magnets, torrent files, and plain direct links", () => {
    expect(isDirectlyDownloadable(match({ magnet: "magnet:?xt=urn:btih:abc" }))).toBe(true);
    expect(
      isDirectlyDownloadable(match({ uris: ["https://example.com/game.torrent"] })),
    ).toBe(true);
    expect(
      isDirectlyDownloadable(match({ uris: ["https://cdn.example.com/game.zip"] })),
    ).toBe(true);
  });

  it("rejects browser-challenge hosters and web-link-only hits", () => {
    expect(
      isDirectlyDownloadable(match({ uris: ["https://ankergames.net/download/eyJ4"] })),
    ).toBe(false);
    expect(
      isDirectlyDownloadable(match({ uris: ["https://rapidgator.net/file/abc"] })),
    ).toBe(false);
    expect(isDirectlyDownloadable(match({}))).toBe(false);
  });

  it("directOnly filter keeps only directly downloadable rows", () => {
    const rows = [
      match({ id: "a", magnet: "magnet:?xt=urn:btih:abc" }),
      match({ id: "b", uris: ["https://ankergames.net/download/eyJ4"] }),
      match({ id: "c", uris: ["https://cdn.example.com/game.zip"] }),
    ];
    const filtered = filterMatches(rows, "all", "", "all", "all", "all", false, null, true);
    expect(filtered.map((m) => m.id)).toEqual(["a", "c"]);
  });
});

describe("stableMatchId", () => {
  it("survives score/order changes but separates distinct releases", () => {
    const base = match({ title: "Elden Ring", infohash: "a".repeat(40) });
    const rescored = { ...base, matchScore: 0.42 };
    const mirror = {
      ...base,
      uris: ["https://example.com/other.torrent"],
    };
    const otherSource = { ...base, sourceId: "s2" };

    expect(stableMatchId(rescored)).toBe(stableMatchId(base));
    expect(stableMatchId(mirror)).not.toBe(stableMatchId(base));
    expect(stableMatchId(otherSource)).not.toBe(stableMatchId(base));
  });

  it("separates variants of one source that differ only by version", () => {
    const base = match({ title: "Paint the Town Red", version: "0.14.10" });
    const older = { ...base, version: "0.14.7" };
    expect(stableMatchId(base)).not.toBe(stableMatchId(older));
  });
});

describe("filterMatches token search", () => {
  const list = [
    match({ id: "a", title: "Elden Ring [FitGirl Repack]" }),
    match({ id: "b", title: "Dark Souls III" }),
  ];

  it("requires every token, in any order", () => {
    expect(filterMatches(list, "all", "ring elden").map((m) => m.id)).toEqual(["a"]);
    expect(filterMatches(list, "all", "elden souls").length).toBe(0);
  });

  it("matches across diacritics and punctuation", () => {
    const pk = [match({ id: "p", title: "Pokémon: Legends" })];
    expect(filterMatches(pk, "all", "pokemon").map((m) => m.id)).toEqual(["p"]);
    expect(filterMatches(pk, "all", "legends pokemon").map((m) => m.id)).toEqual(["p"]);
  });

  it("is neutral for a blank query", () => {
    expect(filterMatches(list, "all", "   ").length).toBe(2);
  });
});

describe("sortMatches recommended", () => {
  it("orders by the injected recommendation score", () => {
    const list = [
      match({ id: "x", matchScore: 0.9 }),
      match({ id: "y", matchScore: 0.5 }),
    ];
    const scores: Record<string, number> = { x: 0.1, y: 0.9 };
    const sorted = sortMatches(list, "recommended", false, (m) => scores[m.id] ?? 0);
    expect(sorted.map((m) => m.id)).toEqual(["y", "x"]);
  });

  it("sorts results by the chosen key across providers (unified ordering)", () => {
    const list = [
      match({ id: "s1", provider: "source", fileSize: "1 GB" }),
      match({ id: "p1", provider: "plugin", fileSize: "5 GB" }),
      match({ id: "p2", provider: "plugin", fileSize: "40 GB" }),
    ];
    const sorted = sortMatches(list, "size_desc", false);
    // Unified ordering (helpers.ts): the old sources-first partition was
    // removed so "recommended" is one ranking, not two block-local ones —
    // plugins are no longer grouped last, they interleave by the key.
    expect(sorted.map((m) => m.id)).toEqual(["p2", "p1", "s1"]);
  });
});

describe("sortMatches name_asc", () => {
  it("orders case-insensitively by release title", () => {
    const list = [
      match({ id: "c", title: "Cyberpunk 2077" }),
      match({ id: "a", title: "alan wake 2" }),
      match({ id: "b", title: "Baldur's Gate 3" }),
    ];
    const sorted = sortMatches(list, "name_asc", true);
    expect(sorted.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });
});


describe("mergeDuplicateResults", () => {
  it("merges rows with the same infohash and unions mirrors", () => {
    // mergeDuplicateResults only honours a valid 40-hex infohash (or a
    // btih extracted from a magnet) — a short pseudo-hash like "ABC" no
    // longer keys a merge. Use real 40-hex values differing only by
    // case/trailing space, which normalise to the same key.
    const merged = mergeDuplicateResults([
      match({ id: "a", infohash: "a".repeat(40), uris: ["magnet:a"], matchScore: 0.5 }),
      match({ id: "b", infohash: `${"A".repeat(40)} `, uris: ["magnet:b"], matchScore: 0.7 }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].matchScore).toBe(0.7);
    expect(merged[0].uris).toEqual(["magnet:b", "magnet:a"]);
    expect(merged[0].mirrorCount).toBe(2);
  });

  it("merges same-title rows across provider without an infohash", () => {
    const merged = mergeDuplicateResults([
      match({ id: "a", title: "Elden Ring", matchScore: 0.8 }),
      match({ id: "b", title: "elden.ring", matchScore: 0.6, provider: "plugin" }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].matchScore).toBe(0.8);
    expect(merged[0].mirrorCount).toBe(2);
  });

  it("keeps different games apart", () => {
    const merged = mergeDuplicateResults([
      match({ id: "a", title: "Elden Ring" }),
      match({ id: "b", title: "Farming Simulator 22" }),
    ]);
    expect(merged).toHaveLength(2);
  });

  it("keeps versions of the same release apart for the version picker", () => {
    const merged = mergeDuplicateResults([
      match({ id: "a", title: "Paint the Town Red", version: "0.14.10" }),
      match({ id: "b", title: "Paint the Town Red", version: "0.14.7" }),
    ]);
    expect(merged).toHaveLength(2);
  });

  it("takes the size from a mirror when the kept row has none", () => {
    const merged = mergeDuplicateResults([
      match({ id: "a", title: "Elden Ring", fileSize: "", matchScore: 0.9 }),
      match({ id: "b", title: "Elden Ring", fileSize: "49.5 GB", matchScore: 0.5 }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].fileSize).toBe("49.5 GB");
  });

  it("adopts browser target and referer when the winner lacks them", () => {
    const merged = mergeDuplicateResults([
      match({ id: "a", title: "Portal 2", matchScore: 0.9 }),
      match({
        id: "b",
        title: "Portal_2",
        matchScore: 0.5,
        browserUrl: "https://freetp.org/getfile-874",
        referer: "https://freetp.org/po-seti/portal-2.html",
      }),
    ]);
    expect(merged[0].browserUrl).toBe("https://freetp.org/getfile-874");
    expect(merged[0].referer).toBe("https://freetp.org/po-seti/portal-2.html");
  });

  it("adopts swarm and verification data the winner lacks", () => {
    const merged = mergeDuplicateResults([
      match({ id: "a", title: "Elden Ring", matchScore: 0.9 }),
      match({
        id: "b", title: "Elden_RING", matchScore: 0.4,
        seeds: 42, peers: 5, verified: true,
      }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].seeds).toBe(42);
    expect(merged[0].peers).toBe(5);
    expect(merged[0].verified).toBe(true);
  });
});

describe("browser-only hosters", () => {
  const minted =
    "https://ankergames.net/download/eyJkb3dubG9hZF9pZCI6MTV9/6be13e754329a6dd99ae92307f76ab22";

  it("flags AnkerGames signed download pages", () => {
    expect(browserOnlyHoster(minted)).toBe(true);
    expect(
      browserOnlyHoster("https://ankergames.net/download-file/abc?cf-turnstile-response=t"),
    ).toBe(true);
    expect(hosterNeedsBrowser(minted)).toBe(true);
  });

  it("leaves the AnkerGames catalogue page and plain files alone", () => {
    expect(browserOnlyHoster("https://ankergames.net/game/elden-ring")).toBe(false);
    expect(hosterNeedsBrowser("https://ankergames.net/game/elden-ring")).toBe(false);
    expect(browserOnlyHoster("https://cdn.example.com/game.part1.rar")).toBe(false);
  });

  it("keeps the known challenge hosts browser-only", () => {
    expect(browserOnlyHoster("https://filecrypt.cc/Container/ABC123.html")).toBe(true);
    expect(browserOnlyHoster("https://ouo.io/abc")).toBe(true);
    expect(browserOnlyHoster("https://datavaults.co/qg1pyxcfkk5k/game.rar")).toBe(true);
    expect(browserOnlyHoster("https://fileditchfiles.st/abc/file.zip")).toBe(true);
    expect(browserOnlyHoster("https://privatebin.axekin.com/?abc")).toBe(true);
    expect(browserOnlyHoster("https://datanodes.to/x/file")).toBe(true);
    expect(browserOnlyHoster("https://freetp.org/index.php?do=download&id=874&area=")).toBe(true);
    expect(hosterNeedsBrowser("https://datavaults.co/qg1pyxcfkk5k/game.rar")).toBe(true);
    expect(browserOnlyHoster(null)).toBe(false);
    expect(browserOnlyHoster("not a url")).toBe(false);
  });
});
