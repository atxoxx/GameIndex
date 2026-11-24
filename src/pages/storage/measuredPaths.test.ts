import { describe, expect, it } from "vitest";
import type { Game } from "../../types/game";
import {
  addedMeasuredPaths,
  collectMeasuredPaths,
  distinctMeasuredPaths,
  measuredPathSignature,
} from "./measuredPaths";

function game(id: string, sizeRootPath?: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name: id,
    installed: true,
    sizeRootPath,
    ...overrides,
  } as Game;
}

describe("measured path signatures", () => {
  it("ignores metadata changes, array order, and library additions without roots", () => {
    const first = collectMeasuredPaths([
      game("b", "D:/Games/Beta", { sizeBytes: 10 }),
      game("a", "D:/Games/Alpha", { sizeBytes: 20 }),
      game("unmeasured"),
    ]);
    const second = collectMeasuredPaths([
      game("unmeasured", undefined, { name: "Renamed", installed: false }),
      game("a", "D:/Games/Alpha", { sizeBytes: 99, lastPlayed: 123 }),
      game("b", "D:/Games/Beta", { coverArtUrl: "cover.jpg" }),
    ]);

    expect(measuredPathSignature(first)).toBe(measuredPathSignature(second));
    expect(distinctMeasuredPaths(second)).toEqual(["D:/Games/Alpha", "D:/Games/Beta"]);
  });

  it("changes when a measured root changes and can diff only the new roots", () => {
    const previous = collectMeasuredPaths([
      game("a", "D:/Games/Alpha"),
      game("b", "D:/Games/Beta"),
    ]);
    const next = collectMeasuredPaths([
      game("a", "E:/Moved/Alpha"),
      game("b", "D:/Games/Beta"),
      game("c", "F:/Games/Gamma"),
    ]);

    expect(measuredPathSignature(next)).not.toBe(measuredPathSignature(previous));
    const previousRoots = new Set(distinctMeasuredPaths(previous));
    expect(addedMeasuredPaths(previousRoots, distinctMeasuredPaths(next))).toEqual([
      "E:/Moved/Alpha",
      "F:/Games/Gamma",
    ]);
  });
});
