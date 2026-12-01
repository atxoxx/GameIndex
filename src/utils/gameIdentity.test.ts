import { describe, expect, it } from "vitest";
import {
  libraryGameKeys,
  ownsSharedGame,
  sharedGameCanonicalKey,
  sharedGameIdentityKeys,
} from "./gameIdentity";
import type { Game } from "../types/game";

function game(overrides: Partial<Game> = {}): Game {
  return {
    id: "game-1",
    name: "Hades",
    path: "",
    platform: "Steam",
    installed: true,
    playTime: "10h",
    addedAt: 0,
    ...overrides,
  };
}

describe("game identity", () => {
  it("keys a game by local id, normalized name and Steam app id", () => {
    expect(
      sharedGameIdentityKeys({ id: "game-1", name: " Hades ", steamAppId: 1145360 }),
    ).toEqual(["id:game-1", "name:hades", "steam:1145360"]);
  });

  it("prefers the Steam id for the canonical key", () => {
    expect(sharedGameCanonicalKey({ name: "Hades", steamAppId: 1 })).toBe("steam:1");
    expect(sharedGameCanonicalKey({ name: " Hades " })).toBe("name:hades");
  });

  it("matches the same title across two devices with different local ids", () => {
    const mine = libraryGameKeys([game({ id: "game-local-a" })]);
    expect(ownsSharedGame({ id: "game-local-b", name: "hades" }, mine)).toBe(true);
    expect(ownsSharedGame({ id: "x", name: "Balatro" }, mine)).toBe(false);
  });

  it("matches by Steam app id when the names differ", () => {
    const mine = libraryGameKeys([game({ name: "Hades", steamAppId: 1145360 })]);
    expect(
      ownsSharedGame({ id: "peer-9", name: "Hades (PC)", steamAppId: 1145360 }, mine),
    ).toBe(true);
  });
});
