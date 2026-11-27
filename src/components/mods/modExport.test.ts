import { describe, expect, it } from "vitest";
import type { Game } from "../../types/game";
import type { GameMod } from "../../types/mods";
import {
  buildModExport,
  exportModName,
  isWorkshopPlaceholder,
  workshopItemId,
} from "./modExport";

const game = {
  id: "game-1",
  name: "Project Zomboid",
  path: "C:/Games/Zomboid.exe",
  platform: "Steam",
  installed: true,
  playTime: "0h",
  addedAt: 0,
} as Game;

function mod(overrides: Partial<GameMod> = {}): GameMod {
  return {
    id: "mod-1",
    gameId: "game-1",
    name: "examplemod",
    engine: "generic",
    kind: "folder",
    path: "C:/mods/examplemod",
    enabled: true,
    loadOrder: 0,
    updateAvailable: false,
    detectedAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("mod export", () => {
  it("reads the workshop id from notes, falling back to the folder", () => {
    expect(
      workshopItemId(mod({ engine: "workshop", notes: "workshop:123", path: "C:/x/123" })),
    ).toBe("123");
    expect(workshopItemId(mod({ engine: "workshop", path: "C:/x/456" }))).toBe("456");
    expect(workshopItemId(mod({ engine: "workshop", path: "C:/x/789.disabled" }))).toBe("789");
    expect(workshopItemId(mod({ engine: "generic", notes: "workshop:123" }))).toBeNull();
  });

  it("recognises the scanner's placeholder name", () => {
    expect(isWorkshopPlaceholder("Workshop #2377867605")).toBe(true);
    expect(isWorkshopPlaceholder("workshop #42")).toBe(true);
    expect(isWorkshopPlaceholder("Better UI")).toBe(false);
  });

  it("adds the Steam title next to the workshop id", () => {
    const row = mod({ engine: "workshop", name: "Workshop #123", notes: "workshop:123" });
    expect(exportModName(row, { "123": "Better UI" })).toBe("Better UI (Workshop #123)");
    expect(exportModName(row, {})).toBe("Workshop #123");
  });

  it("keeps names the scanner already resolved from a local manifest", () => {
    const row = mod({ engine: "workshop", name: "Real Local Name", notes: "workshop:123" });
    expect(exportModName(row, { "123": "Steam Title" })).toBe("Real Local Name");
  });

  it("writes the title into the markdown table and escapes breaks", () => {
    const mods = [
      mod({ id: "a", name: "examplemod" }),
      mod({
        id: "b",
        engine: "workshop",
        name: "Workshop #123",
        notes: "workshop:123",
        sizeBytes: 10 * 1024 * 1024,
      }),
      mod({ id: "c", name: "A | B" }),
    ];
    const text = buildModExport(game, mods, "markdown", { "123": "Better UI" });

    expect(text).toContain("| 2 | ✅ Enabled | Better UI (Workshop #123) | — | workshop | 10.0 MB |");
    expect(text).toContain("| 3 | ✅ Enabled | A \\| B | — | generic | — |");
    expect(text.split("\n")).toHaveLength(7);
  });

  it("writes the title into the plain text list", () => {
    const mods = [
      mod({
        id: "b",
        engine: "workshop",
        name: "Workshop #123",
        notes: "workshop:123",
        version: "1.2",
        enabled: false,
      }),
    ];
    const text = buildModExport(game, mods, "text", { "123": "Better UI" });

    expect(text).toContain("1. [ ] Better UI (Workshop #123) v1.2 (workshop)");
  });
});
