import { describe, expect, it } from "vitest";
import type { GameMod } from "../../types/mods";
import {
  exportModName,
  isWorkshopPlaceholder,
  modDisplayName,
  workshopItemId,
} from "./modNames";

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

describe("mod names", () => {
  it("reads the workshop id from notes, falling back to the folder", () => {
    expect(
      workshopItemId(mod({ engine: "workshop", notes: "workshop:123", path: "C:/x/123" })),
    ).toBe("123");
    expect(workshopItemId(mod({ engine: "workshop", path: "C:/x/456" }))).toBe("456");
    expect(workshopItemId(mod({ engine: "workshop", path: "C:/x/789.disabled" }))).toBe("789");
    expect(workshopItemId(mod({ engine: "workshop", path: "C:/x/789/" }))).toBe("789");
    expect(workshopItemId(mod({ engine: "generic", notes: "workshop:123" }))).toBeNull();
  });

  it("recognises the scanner's placeholder name", () => {
    expect(isWorkshopPlaceholder("Workshop #2377867605")).toBe(true);
    expect(isWorkshopPlaceholder("workshop #42")).toBe(true);
    expect(isWorkshopPlaceholder("Better UI")).toBe(false);
  });

  it("prefers the Steam title in the app, keeping the placeholder as fallback", () => {
    const row = mod({ engine: "workshop", name: "Workshop #123", notes: "workshop:123" });
    expect(modDisplayName(row, { "123": "Better UI" })).toBe("Better UI");
    expect(modDisplayName(row, {})).toBe("Workshop #123");
  });

  it("keeps names the scanner already resolved from a local manifest", () => {
    const row = mod({ engine: "workshop", name: "Real Local Name", notes: "workshop:123" });
    expect(modDisplayName(row, { "123": "Steam Title" })).toBe("Real Local Name");
    expect(exportModName(row, { "123": "Steam Title" })).toBe("Real Local Name");
  });

  it("adds the workshop id next to the title in exports", () => {
    const row = mod({ engine: "workshop", name: "Workshop #123", notes: "workshop:123" });
    expect(exportModName(row, { "123": "Better UI" })).toBe("Better UI (Workshop #123)");
    expect(exportModName(row, {})).toBe("Workshop #123");
  });
});
