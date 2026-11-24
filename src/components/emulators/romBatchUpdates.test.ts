import { describe, expect, it } from "vitest";
import type { Game } from "../../types/game";
import { buildRomSizePatches, mergeScannedRomRows } from "./romBatchUpdates";

function game(id: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name: id,
    platform: "PlayStation",
    path: `/roms/${id}.bin`,
    installed: true,
    playTime: "0h",
    addedAt: 1,
    ...overrides,
  } as Game;
}

describe("ROM batch updates", () => {
  it("merges scanned rows through one id map and preserves unscanned fields", () => {
    const existing = [game("a", { favorite: true, sizeBytes: 1 }), game("b")];
    const scanned = [game("a", { sizeBytes: 99 }), game("c", { sizeBytes: 3 })];

    const rows = mergeScannedRomRows(existing, scanned);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: "a", favorite: true, sizeBytes: 99 });
    expect(rows[1].id).toBe("c");
  });

  it("patches only changed size fields for recalculated ROMs", () => {
    const existing = [
      game("a", { sizeBytes: 10, modsSizeBytes: 2 }),
      game("b", { sizeBytes: 20 }),
      game("c", { sizeBytes: 30 }),
    ];
    const updated = [
      game("a", { sizeBytes: 11, modsSizeBytes: 2, name: "renamed" }),
      game("b", { sizeBytes: 20 }),
      game("d", { sizeBytes: 40 }),
    ];

    expect(buildRomSizePatches(existing, updated)).toEqual([
      { id: "a", patch: { sizeBytes: 11 } },
      { id: "d", patch: { sizeBytes: 40 } },
    ]);
  });
});
