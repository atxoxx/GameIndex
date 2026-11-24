import { describe, expect, it } from "vitest";
import type { GameMod } from "../../types/mods";
import { buildModOrderIndex, modOrderPosition } from "./modOrder";

const mod = (id: string): GameMod => ({
  id,
  gameId: "game",
  name: id,
  engine: "generic",
  kind: "folder",
  path: id,
  enabled: true,
  loadOrder: 0,
  updateAvailable: false,
  detectedAt: 0,
  updatedAt: 0,
});

describe("mod order index", () => {
  it("builds positions once and reports 1-based order", () => {
    const index = buildModOrderIndex([mod("a"), mod("b"), mod("c")]);

    expect(modOrderPosition(index, "a")).toBe(1);
    expect(modOrderPosition(index, "c")).toBe(3);
    expect(modOrderPosition(index, "missing")).toBeNull();
  });
});
