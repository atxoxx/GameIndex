import { describe, expect, it } from "vitest";
import type { Game } from "../../types/game";
import {
  buildSpotlightDeck,
  deriveHomeLibraryProjections,
  selectQuickLaunchGames,
  selectTopGames,
} from "./homeLibraryProjections";

function game(id: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name: id,
    path: `${id}.exe`,
    platform: "PC",
    installed: true,
    playTime: "0h",
    addedAt: 0,
    ...overrides,
  };
}

describe("Home library projections", () => {
  it("matches a stable full sort for bounded top-N selection", () => {
    const games = [
      game("a", { addedAt: 5 }),
      game("b", { addedAt: 9 }),
      game("c", { addedAt: 9 }),
      game("d", { addedAt: 1 }),
    ];
    const compare = (a: Game, b: Game) => (b.addedAt ?? 0) - (a.addedAt ?? 0);
    const expected = [...games].sort(compare).slice(0, 2);

    expect(selectTopGames(games, 2, compare)).toEqual(expected);
    expect(selectTopGames(games, 2, compare).map((item) => item.id)).toEqual(["b", "c"]);
  });

  it("preserves Quick Launch ordering and running priority", () => {
    const games = [
      game("old", { lastPlayed: 100, addedAt: 1 }),
      game("running", { lastPlayed: 1, addedAt: 2 }),
      game("new", { lastPlayed: 100, addedAt: 3 }),
    ];

    expect(selectQuickLaunchGames(games, ["running"]).map((item) => item.id)).toEqual([
      "running",
      "new",
      "old",
    ]);
  });

  it("fills the excluded custom pick's category with the next eligible game", () => {
    const games = [
      game("top", { igdbRating: 95 }),
      game("next", { igdbRating: 80 }),
    ];

    const deck = buildSpotlightDeck(games, [], "top");

    expect(deck.map((item) => item.game.id)).toEqual(["next"]);
    expect(deck[0].categoryKey).toBe("home.spotlight.topRated");
    expect(buildSpotlightDeck([games[0]], [], "top")).toEqual([]);
  });

  it("derives hero stats, spotlight categories, and rails from one snapshot", () => {
    const now = 1_000_000_000_000;
    const games = [
      game("running", { lastPlayed: now - 2_000, addedAt: now }),
      game("continue", { lastPlayed: now - 1_000, addedAt: now - 1 }),
      game("rated", { igdbRating: 90, addedAt: now - 2 }),
      game("backlog", { igdbRating: 80, addedAt: now - 3 }),
      game("favorite", { playTime: "10h", addedAt: now - 4 }),
    ];

    const projection = deriveHomeLibraryProjections(games, ["running"], now);

    expect(projection.stats).toEqual({ total: 5, totalPlayTime: 600, recentlyAdded: 5 });
    expect(projection.spotlightDeck.map((item) => item.game.id)).toEqual([
      "running",
      "continue",
      "rated",
      "backlog",
      "favorite",
    ]);
    expect(projection.continuePlaying.map((item) => item.id)).toEqual(["continue", "running"]);
    expect(projection.recentlyAdded.map((item) => item.id)).toEqual([
      "running",
      "continue",
      "rated",
      "backlog",
      "favorite",
    ]);
    expect(projection.quickLaunch[0].id).toBe("running");
  });
});
