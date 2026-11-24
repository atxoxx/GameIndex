import { describe, expect, it } from "vitest";
import type { Game } from "../../../types/game";
import {
  buildHomeSections,
  playtimeMinutes,
  topKBy,
} from "./useHomeSections";

function game(id: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name: id.toUpperCase(),
    path: `C:/games/${id}`,
    platform: "Local",
    installed: false,
    playTime: "0h",
    addedAt: 0,
    ...overrides,
  };
}

describe("topKBy", () => {
  it("matches a stable descending sort followed by slice", () => {
    const rows = Array.from({ length: 50 }, (_, index) => ({
      id: `g${index}`,
      score: (index * 7) % 11,
    }));

    const expected = [...rows]
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((row) => row.id);
    const actual = topKBy(rows, 8, (row) => row.score).map((row) => row.id);

    expect(actual).toEqual(expected);
  });

  it("counts every playtime source once and prefers store playtime", () => {
    expect(playtimeMinutes(game("a", { steamPlaytime: 90, playTime: "1h" }))).toBe(90);
    expect(playtimeMinutes(game("b", { gogPlaytime: 45, playTime: "1h" }))).toBe(45);
    expect(playtimeMinutes(game("c", { playTime: "2h 15m" }))).toBe(135);
  });
});

describe("buildHomeSections", () => {
  it("builds differently sorted shelves from one library pass", () => {
    const games = [
      game("low", { addedAt: 10, lastPlayed: 100, installed: true }),
      game("new", { addedAt: 300, lastPlayed: 0, favorite: true }),
      game("old", { addedAt: 1, lastPlayed: 300, installed: true }),
      game("time", {
        addedAt: 200,
        lastPlayed: 50,
        favorite: true,
        steamPlaytime: 600,
      }),
      game("also-time", { addedAt: 150, playTime: "4h" }),
    ];

    const sections = buildHomeSections(games);

    expect(sections.all).toBe(games);
    expect(sections.continuePlaying.map((row) => row.id)).toEqual([
      "old",
      "low",
      "time",
    ]);
    expect(sections.recentlyAdded.slice(0, 3).map((row) => row.id)).toEqual([
      "new",
      "time",
      "also-time",
    ]);
    expect(sections.favorites.map((row) => row.id)).toEqual(["time", "new"]);
    expect(sections.installed.map((row) => row.id)).toEqual(["old", "low"]);
    expect(sections.mostPlayed.map((row) => row.id)).toEqual(["time", "also-time"]);
    expect(sections.installedCount).toBe(2);
    expect(sections.favoritesCount).toBe(2);
    expect(sections.pool[0].id).toBe("old");
    expect(sections.pool).toHaveLength(games.length);
  });
});
