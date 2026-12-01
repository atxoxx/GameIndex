import { describe, expect, it } from "vitest";
import { toSharedGameInputs, transferableCoverUrl } from "./sharedGames";
import type { Game } from "../../types/game";

function game(overrides: Partial<Game> = {}): Game {
  return {
    id: "game-1",
    name: "Hades",
    path: "",
    platform: "Steam",
    installed: true,
    playTime: "1h 30m",
    addedAt: 0,
    ...overrides,
  };
}

describe("toSharedGameInputs", () => {
  it("carries completion, genres and Steam identity", () => {
    const [shared] = toSharedGameInputs(
      [game({ steamAppId: 1145360, genres: ["Roguelike"], lastPlayed: 123 })],
      { "game-1": { unlocked: 12, total: 48 } },
    );
    expect(shared).toMatchObject({
      id: "game-1",
      name: "Hades",
      playTimeMin: 90,
      achievementPercent: 25,
      achievementsUnlocked: 12,
      achievementsTotal: 48,
      genres: ["Roguelike"],
      platform: "Steam",
      steamAppId: 1145360,
      lastPlayed: 123,
    });
  });

  it("prefers the larger of parsed and Steam playtime", () => {
    const [shared] = toSharedGameInputs([
      game({ playTime: "0h", steamPlaytime: 300 }),
    ]);
    expect(shared.playTimeMin).toBe(300);
  });

  it("shares only public https artwork", () => {
    expect(
      transferableCoverUrl(game({ coverSourceUrl: "https://cdn.example.com/a.jpg" })),
    ).toBe("https://cdn.example.com/a.jpg");
    expect(transferableCoverUrl(game({ steamAppId: 42 }))).toContain(
      "/steam/apps/42/",
    );
    expect(transferableCoverUrl(game({ coverSourceUrl: "data:image/png;base64,x" }))).toBeUndefined();
  });
});
