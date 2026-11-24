import { describe, expect, it } from "vitest";
import type { StoreGameSummary } from "../types/game";
import { getStoreGameSearchIndex, localSearchGames } from "./storeSearch";

function game(
  id: number,
  name: string,
  overrides: Partial<StoreGameSummary> = {}
): StoreGameSummary {
  return {
    id,
    name,
    slug: `game-${id}`,
    summary: null,
    rating: null,
    aggregatedRating: null,
    coverUrl: null,
    logoUrl: null,
    genres: [],
    platforms: [],
    firstReleaseDate: null,
    totalRatingCount: 0,
    hypes: 0,
    ...overrides,
  };
}

describe("Store search index", () => {
  it("computes folded fields once per game object", () => {
    const row = game(1, "Pokémon Édition", {
      genres: ["Role-Playing (RPG)"],
      themes: ["Fantasy"],
    });

    const first = getStoreGameSearchIndex(row);
    const second = getStoreGameSearchIndex(row);

    expect(second).toBe(first);
    expect(first.name).toBe("pokemon edition");
    expect(first.genres).toEqual(["role playing rpg"]);
    expect(first.expanded).toContain("fantasy");
  });

  it("keeps tokenized AND matching and relevance order", () => {
    const exact = game(1, "Elden Ring");
    const prefix = game(2, "Elden Ring: Shadow of the Erdtree");
    const expanded = game(3, "A Fantasy Quest", { themes: ["Elden Ring"] });
    const rows = [expanded, prefix, exact];

    expect(localSearchGames(rows, "ELDEN ring").map((row) => row.id)).toEqual([1, 2, 3]);
    expect(localSearchGames(rows, "elden missing")).toEqual([]);
  });

  it("matches folded expanded fields across games", () => {
    const rows = [
      game(1, "Alpha", { platforms: ["PlayStation 5"] }),
      game(2, "Beta", { alternativeNames: ["Édition Deluxe"] }),
    ];

    expect(localSearchGames(rows, "playstation").map((row) => row.id)).toEqual([1]);
    expect(localSearchGames(rows, "edition deluxe").map((row) => row.id)).toEqual([2]);
  });
});
