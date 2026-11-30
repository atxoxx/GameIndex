import { describe, expect, it } from "vitest";
import { WEB_GAME_SOURCES } from "../../types/webgames";
import {
  SPAWN_GENRES,
  WEBGAMES_FACETS,
  defaultWebGamesFilters,
  webGameGenreLabel,
} from "./webgamesConstants";

const t = (key: string) => key;

describe("Spawn web-game facets", () => {
  it("is a first-class source", () => {
    expect(WEB_GAME_SOURCES).toContain("spawn");
    expect(WEBGAMES_FACETS.spawn).toBeDefined();
  });

  it("exposes the 35 genre slugs and the portal's three sorts", () => {
    expect(SPAWN_GENRES).toHaveLength(35);
    expect(new Set(SPAWN_GENRES).size).toBe(35);
    expect(WEBGAMES_FACETS.spawn.categories.map((category) => category.value)).toEqual([
      ...SPAWN_GENRES,
    ]);
    expect(WEBGAMES_FACETS.spawn.sorts.map((sort) => sort.value)).toEqual([
      "hot",
      "top",
      "recent",
    ]);
  });

  it("lands on the home (hot) feed by default", () => {
    expect(defaultWebGamesFilters("spawn").sort).toBe("hot");
    expect(defaultWebGamesFilters("spawn").category).toBe("all");
  });

  it("uses shared genre keys where they exist and a title fallback otherwise", () => {
    expect(webGameGenreLabel("action", t)).toBe("webgames.genre.action");
    expect(webGameGenreLabel("platformer", t)).toBe("webgames.genre.platformer");
    expect(webGameGenreLabel("arena-brawler", t)).toBe("Arena Brawler");
    expect(webGameGenreLabel("city-builder", t)).toBe("City Builder");
  });
});
