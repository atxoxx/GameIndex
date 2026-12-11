import { describe, expect, it } from "vitest";
import type { Game } from "../../types/game";
import { getLibraryGameSearchFields, rankGames } from "./commandPaletteScoring";
import { scoreFoldedMatch, scoreMatch } from "./commandPaletteUtils";
import { foldSearchText } from "../../utils/search";

function game(id: string, name: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name,
    path: `C:\\Games\\${id}`,
    platform: "Steam",
    installed: true,
    playTime: "0h",
    addedAt: 1,
    ...overrides,
  };
}

describe("command palette library search index", () => {
  it("folds library fields once per game object", () => {
    const row = game("1", "Pokémon Édition", {
      developer: "FromSoftware",
      genres: ["Role-Playing"],
      themes: ["Fantasy"],
    });

    const fields = getLibraryGameSearchFields(row);
    expect(getLibraryGameSearchFields(row)).toBe(fields);
    expect(fields.target).toBe("pokemon edition");
    expect(fields.extraTerms).toEqual([
      "fromsoftware",
      "steam",
      "role playing",
      "fantasy",
      "c games",
    ]);
  });

  it("preserves relevance and acronym matching with precomputed fields", () => {
    const cyberpunk = game("1", "Cyberpunk 2077");
    const fromsoft = game("2", "Elden Ring", { developer: "FromSoftware" });
    const unrelated = game("3", "Hades");
    const rows = [unrelated, fromsoft, cyberpunk];

    expect(rankGames(rows, "cp2077", false).map((row) => row.id)).toEqual(["1"]);
    expect(rankGames(rows, "fromsoft", false).map((row) => row.id)).toEqual(["2"]);
  });

  it("scores folded fields identically to the compatibility scorer", () => {
    const row = game("1", "The Witcher III: Wild Hunt", {
      developer: "CD PROJEKT RED",
      genres: ["Role-playing"],
    });
    const fields = getLibraryGameSearchFields(row);
    const extras = [row.developer, row.publisher, row.platform, ...(row.genres ?? [])];

    for (const query of ["witcher", "the witcher 3", "cd projekt", "witchr", "tw3"]) {
      expect(scoreFoldedMatch(foldSearchText(query), fields)).toBe(
        scoreMatch(query, row.name, extras)
      );
    }
  });
});
