import { describe, expect, it } from "vitest";
import type { Game } from "../types/game";
import { EMPTY_LIBRARY_FILTERS, filterGames } from "./libraryFilters";
import { deriveLibraryProjection } from "./libraryProjection";

const games: Game[] = [
  { id: "b", name: "Beta", path: "B.exe", platform: "Steam", genres: ["RPG", "Action"], installed: true, playTime: "0h", addedAt: 1 },
  { id: "a", name: "Alpha", path: "A.exe", platform: "GOG", genres: ["Strategy"], installed: false, playTime: "0h", addedAt: 2 },
  { id: "c", name: "Gamma", path: "C.exe", platform: "Steam", genres: ["RPG"], installed: true, playTime: "0h", addedAt: 3 },
];

describe("deriveLibraryProjection", () => {
  it("keeps filter semantics and builds sorted unique facets", () => {
    const filters = {
      ...EMPTY_LIBRARY_FILTERS,
      genres: ["RPG"],
      status: "installed" as const,
    };

    const projection = deriveLibraryProjection(games, filters);

    expect(projection.games).toEqual(filterGames(games, filters));
    expect(projection.games.map((game) => game.id)).toEqual(["b", "c"]);
    expect(projection.availableGenres).toEqual(["Action", "RPG", "Strategy"]);
    expect(projection.availablePlatforms).toEqual(["GOG", "Steam"]);
  });

  it("preserves the source array when no filter is active", () => {
    const projection = deriveLibraryProjection(games, EMPTY_LIBRARY_FILTERS);
    expect(projection.games).toBe(games);
  });
});
