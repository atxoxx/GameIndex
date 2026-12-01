import { describe, expect, it } from "vitest";
import type { GameMod } from "../../types/mods";
import { modDetailTarget, nexusItemId } from "./modDetailTarget";

function mod(overrides: Partial<GameMod> = {}): GameMod {
  return {
    id: "mod-1",
    gameId: "game",
    name: "Mod",
    engine: "generic",
    kind: "folder",
    path: "C:/mods/mod",
    enabled: true,
    loadOrder: 0,
    updateAvailable: false,
    detectedAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("modDetailTarget", () => {
  it("targets the published file of a workshop item", () => {
    const target = modDetailTarget(
      mod({ engine: "workshop", notes: "workshop:123", path: "C:/ws/123" }),
    );
    expect(target).toEqual({ source: "workshop", externalId: "", modId: "123" });
  });

  it("targets a Nexus mod from the persisted id and domain", () => {
    expect(
      modDetailTarget(
        mod({ nexusModId: 12604, nexusDomain: "skyrimspecialedition" }),
      ),
    ).toEqual({
      source: "nexus",
      externalId: "skyrimspecialedition",
      modId: "12604",
    });
  });

  it("falls back to the source link and the settings domain", () => {
    expect(nexusItemId(mod({ source: "nexus", sourceModId: "777" }))).toBe("777");
    expect(
      modDetailTarget(
        mod({ source: "nexus", sourceModId: "777" }),
        "fallout4",
      ),
    ).toEqual({ source: "nexus", externalId: "fallout4", modId: "777" });
  });

  it("ignores non-numeric source ids", () => {
    expect(
      nexusItemId(mod({ source: "thunderstore", sourceModId: "Some-Author-Mod" })),
    ).toBeNull();
  });

  it("returns null for local-only mods and for Nexus mods without a domain", () => {
    expect(modDetailTarget(mod())).toBeNull();
    expect(modDetailTarget(mod({ nexusModId: 12604 }))).toBeNull();
  });
});
