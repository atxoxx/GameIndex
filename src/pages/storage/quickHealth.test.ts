import { describe, expect, it } from "vitest";
import type { Game } from "../../types/game";
import { quickLibraryHealth } from "./quickHealth";

/**
 * A fully-filled row: unique path, measured size, complete metadata and
 * play history. Any detector only fires when a test overrides one of the
 * fields it cares about.
 */
function cleanGame(index: number, overrides: Partial<Game> = {}): Game {
  return {
    id: `g${index}`,
    name: `Game ${index}`,
    path: `C:/Games/Game${index}/game.exe`,
    sizeRootPath: `C:/Games/Game${index}`,
    platform: "Local",
    installed: true,
    playTime: "2h",
    addedAt: 0,
    sizeBytes: 1_000_000_000,
    sizeDetectedAt: new Date().toISOString(),
    description: "A game.",
    developer: "Studio",
    publisher: "Publisher",
    genres: ["Action"],
    coverArtUrl: "asset://cover",
    iconUrl: "asset://icon",
    bannerUrl: "asset://banner",
    logoUrl: "asset://logo",
    ...overrides,
  };
}

/** `count` clean rows, so a test can stay above the small-library floor. */
function cleanLibrary(count = 6): Game[] {
  return Array.from({ length: count }, (_, index) => cleanGame(index + 1));
}

describe("quickLibraryHealth", () => {
  it("returns zeroes for a clean library", () => {
    expect(quickLibraryHealth(cleanLibrary())).toEqual({
      total: 0,
      duplicates: 0,
      metadata: 0,
      sizes: 0,
      backlog: 0,
    });
  });

  it("counts duplicate groups", () => {
    const games = cleanLibrary();
    games.push(
      cleanGame(7, {
        sizeRootPath: games[0].sizeRootPath,
        path: "C:/Games/Copy/Game1.exe",
      }),
    );

    const summary = quickLibraryHealth(games);
    expect(summary.duplicates).toBe(1);
    expect(summary.metadata).toBe(0);
    expect(summary.sizes).toBe(0);
    expect(summary.backlog).toBe(0);
  });

  it("counts games with metadata gaps", () => {
    const games = cleanLibrary();
    games[0] = cleanGame(1, { description: "" });

    const summary = quickLibraryHealth(games);
    expect(summary.metadata).toBe(1);
    expect(summary.duplicates).toBe(0);
    expect(summary.sizes).toBe(0);
    expect(summary.backlog).toBe(0);
  });

  it("counts installed games with size problems", () => {
    const games = cleanLibrary();
    games[0] = cleanGame(1, { sizeBytes: undefined });

    const summary = quickLibraryHealth(games);
    expect(summary.sizes).toBe(1);
    expect(summary.metadata).toBe(0);
    expect(summary.duplicates).toBe(0);
    expect(summary.backlog).toBe(0);
  });

  it("counts installed games that were never played", () => {
    const games = cleanLibrary();
    games[0] = cleanGame(1, { playTime: "0h" });

    const summary = quickLibraryHealth(games);
    expect(summary.backlog).toBe(1);
    expect(summary.metadata).toBe(0);
    expect(summary.sizes).toBe(0);
    expect(summary.duplicates).toBe(0);
  });

  it("sums the buckets into the total", () => {
    const games = cleanLibrary();
    // One duplicate pair, one metadata gap, one unmeasured row and one
    // unplayed row — each isolated so the buckets cannot bleed together.
    games.push(
      cleanGame(7, { sizeRootPath: games[0].sizeRootPath, path: "C:/Games/Copy/Game1.exe" }),
    );
    games[1] = cleanGame(2, { publisher: "" });
    games[2] = cleanGame(3, { sizeBytes: undefined, playTime: "1h" });
    games[3] = cleanGame(4, { playTime: "0h" });

    const summary = quickLibraryHealth(games);
    expect(summary).toEqual({
      duplicates: 1,
      metadata: 1,
      sizes: 1,
      backlog: 1,
      total: 4,
    });
  });

  it("stays quiet for tiny libraries", () => {
    const games = [
      cleanGame(1, { description: "" }),
      cleanGame(2, { sizeBytes: undefined }),
      cleanGame(3, { sizeRootPath: "C:/Games/Shared", playTime: "0h" }),
      cleanGame(4, { sizeRootPath: "C:/Games/Shared", path: "C:/Games/Copy/game.exe" }),
    ];

    expect(quickLibraryHealth(games)).toEqual({
      total: 0,
      duplicates: 0,
      metadata: 0,
      sizes: 0,
      backlog: 0,
    });
  });

  it("never throws on malformed input", () => {
    expect(quickLibraryHealth(null as unknown as Game[])).toEqual({
      total: 0,
      duplicates: 0,
      metadata: 0,
      sizes: 0,
      backlog: 0,
    });
  });
});
