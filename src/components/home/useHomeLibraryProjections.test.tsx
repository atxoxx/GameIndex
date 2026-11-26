import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Game } from "../../types/game";
import { useHomeLibraryProjections } from "./useHomeLibraryProjections";

function game(id: string, addedAt: number): Game {
  return {
    id,
    name: id,
    path: `${id}.exe`,
    platform: "PC",
    installed: true,
    playTime: "0h",
    addedAt,
  };
}

describe("useHomeLibraryProjections", () => {
  it("preserves projection identity when an unrelated game changes", async () => {
    const games = Array.from({ length: 14 }, (_, index) => game(`game-${index}`, index));
    const { result, rerender } = renderHook(
      ({ source }) => useHomeLibraryProjections(source, []),
      { initialProps: { source: games } },
    );
    const initial = result.current;
    const changed = games.map((item, index) =>
      index === 1 ? { ...item, name: "renamed" } : item,
    );

    rerender({ source: changed });
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.stats).toBe(initial.stats);
    expect(result.current.spotlightDeck).toBe(initial.spotlightDeck);
    expect(result.current.collage).toBe(initial.collage);
    expect(result.current.continuePlaying).toBe(initial.continuePlaying);
    expect(result.current.recentlyAdded).toBe(initial.recentlyAdded);
    expect(result.current.quickLaunch).toBe(initial.quickLaunch);
  });
});
