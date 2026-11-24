import { describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import {
  remeasureAndPatchGames,
  remeasureGameSizes,
  uninstallGameFolders,
} from "./batch";

function game(id: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name: id,
    path: `D:/Games/${id}.exe`,
    installed: true,
    ...overrides,
  } as Game;
}

describe("storage remeasure batches", () => {
  it("returns one patch per successful game and reports failures separately", async () => {
    const detect = vi.fn(async (target: Game) => {
      if (target.id === "broken") throw new Error("missing");
      return { sizeBytes: target.id === "a" ? 10 : 20, rootPath: `D:/Games/${target.id}` };
    });

    const result = await remeasureGameSizes(
      [game("a"), game("broken"), game("b")],
      detect,
    );

    expect(result.measured).toBe(2);
    expect(result.patches.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(result.patches[0].patch).toMatchObject({
      sizeBytes: 10,
      sizeRootPath: "D:/Games/a",
    });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].game.id).toBe("broken");
  });

  it("applies all successful patches in a single patchGames call", async () => {
    const patchGames = vi.fn();
    const detect = vi.fn(async (target: Game) => ({
      sizeBytes: target.id.length,
      rootPath: `E:/${target.id}`,
    }));

    const result = await remeasureAndPatchGames(
      [game("a"), game("b"), game("c")],
      patchGames,
      detect,
    );

    expect(result.measured).toBe(3);
    expect(patchGames).toHaveBeenCalledOnce();
    expect(patchGames).toHaveBeenCalledWith(result.patches);
  });

  it("collects one uninstall batch while preserving per-game errors", async () => {
    const uninstall = vi.fn(async (target: Game) => {
      if (target.id === "running") throw new Error("file is busy");
      return { deletedBytes: target.id === "a" ? 10 : 20 };
    });

    const result = await uninstallGameFolders(
      [game("a"), game("running"), game("b")],
      uninstall,
    );

    expect(uninstall).toHaveBeenCalledTimes(3);
    expect(result.removedIds).toEqual(["a", "b"]);
    expect(result.freedBytes).toBe(30);
    expect(result.errors.map((entry) => entry.game.id)).toEqual(["running"]);
  });
});
