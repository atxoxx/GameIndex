import { describe, expect, it } from "vitest";

import type { WebGameSource, WebGameSummary } from "../../types/webgames";
import {
  filterMergedByPortal,
  mergeWebGames,
  normalizeWebGameTitle,
  sortMergedWebGames,
  webGameMergeKey,
} from "./useAllWebGames";

function game(
  id: string,
  source: WebGameSource,
  overrides: Partial<WebGameSummary> = {},
): WebGameSummary {
  return {
    source,
    id,
    slug: id,
    title: `Game ${id}`,
    author: null,
    url: `https://example.com/${source}/${id}`,
    coverUrl: null,
    blurb: null,
    genres: [],
    rating: null,
    ratingCount: null,
    plays: null,
    releasedAt: null,
    playMode: "framed",
    playable: true,
    ...overrides,
  };
}

describe("merged web-game feed", () => {
  it("normalises punctuation, case and spacing for matching", () => {
    expect(normalizeWebGameTitle("  Neon  Racer!! ")).toBe("neon racer");
    expect(normalizeWebGameTitle("Pokémon")).toBe("pokemon");
  });

  it("dedupes by normalised title + author and keeps the richest row", () => {
    const gx = game("a", "gx", {
      title: "Neon Racer",
      author: "Studio One",
      coverUrl: null,
      rating: null,
      plays: null,
      genres: ["racing"],
    });
    const newgrounds = game("b", "newgrounds", {
      title: "neon racer!",
      author: "Studio One",
      coverUrl: "https://cdn/newgrounds/cover.png",
      rating: 4.4,
      plays: 1200,
      genres: ["Racing", "arcade"],
    });

    const merged = mergeWebGames([gx, newgrounds]);
    expect(merged).toHaveLength(1);
    const row = merged[0];
    expect(row.source).toBe("newgrounds");
    expect(row.id).toBe("b");
    expect(row.coverUrl).toBe("https://cdn/newgrounds/cover.png");
    expect(row.rating).toBe(4.4);
    expect(row.alsoOn).toEqual(["gx"]);
    expect(row.genres).toEqual(["Racing", "arcade"]);
  });

  it("does not merge different authors or different titles", () => {
    const first = game("a", "gx", { title: "Same Name", author: "Studio A" });
    const second = game("b", "foundplay", { title: "Same Name", author: "Studio B" });
    const third = game("c", "browsercraft", { title: "Other Game", author: "Studio A" });
    expect(mergeWebGames([first, second, third])).toHaveLength(3);
  });

  it("merges genres without duplicates and records every other portal", () => {
    const gx = game("a", "gx", { title: "Sky", author: "X", genres: ["Puzzle"] });
    const newgrounds = game("b", "newgrounds", {
      title: "Sky",
      author: "X",
      genres: ["puzzle", "Adventure"],
    });
    const foundplay = game("c", "foundplay", {
      title: "Sky",
      author: "X",
      genres: ["Adventure"],
    });

    const [row] = mergeWebGames([gx, newgrounds, foundplay]);
    expect(row.genres).toEqual(["Puzzle", "Adventure"]);
    expect(row.alsoOn).toEqual(["newgrounds", "foundplay"]);
    expect(webGameMergeKey(row)).toBe(webGameMergeKey(firstWithTitle("Sky")));
  });

  it("sorts locally by rating, plays, date and title", () => {
    const low = game("low", "gx", { title: "Alpha", rating: 2, plays: 10 });
    const high = game("high", "newgrounds", { title: "Zeta", rating: 4.8, plays: 5 });
    const old = game("old", "gx", { title: "Beta", releasedAt: "2020-01-01" });
    const recent = game("recent", "gx", { title: "Gamma", releasedAt: "2025-06-01" });

    expect(sortMergedWebGames([low, high], "topRated").map((g) => g.id)).toEqual([
      "high",
      "low",
    ]);
    expect(
      sortMergedWebGames([low, high], "mostPlayed").map((g) => g.id),
    ).toEqual(["low", "high"]);
    expect(sortMergedWebGames([old, recent], "newest").map((g) => g.id)).toEqual([
      "recent",
      "old",
    ]);
    expect(
      sortMergedWebGames([high, low, old, recent], "az").map((g) => g.title),
    ).toEqual(["Alpha", "Beta", "Gamma", "Zeta"]);
  });

  it("keeps a Spawn row in the merged feed and its portal filter", () => {
    const spawn = game("s1", "spawn", {
      title: "Spawned",
      author: "@studio",
      likes: 12,
      minAge: 18,
    });
    const merged = mergeWebGames([spawn]);

    expect(merged).toHaveLength(1);
    expect(merged[0].source).toBe("spawn");
    expect(merged[0].likes).toBe(12);
    expect(merged[0].minAge).toBe(18);
    expect(filterMergedByPortal(merged, "spawn")).toHaveLength(1);
    expect(filterMergedByPortal(merged, "gx")).toHaveLength(0);
  });

  it("filters the merged list by any portal that carries the game", () => {
    const merged = mergeWebGames([
      game("a", "gx", { title: "One", author: "X" }),
      game("b", "newgrounds", { title: "One", author: "X" }),
      game("c", "foundplay", { title: "Two", author: "X" }),
    ]);
    expect(merged).toHaveLength(2);
    expect(filterMergedByPortal(merged, "all")).toHaveLength(2);
    expect(filterMergedByPortal(merged, "gx").map((g) => g.title)).toEqual(["One"]);
    expect(filterMergedByPortal(merged, "browsercraft")).toHaveLength(0);
  });
});

/** Only used to build the key comparison above. */
function firstWithTitle(title: string): WebGameSummary {
  return game("whatever", "gx", { title, author: "X" });
}
