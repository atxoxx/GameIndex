import { describe, expect, it } from "vitest";
import type { Game } from "../types/game";
import {
  applyLinkedStorePatch,
  completenessScore,
  hasCompatibleYears,
  isSameStoreTitle,
  mergeStoreFields,
  normalizedTitleKey,
  pickSameTitleCandidate,
} from "./storeIdentity";

function game(partial: Partial<Game> = {}): Game {
  return {
    id: "g1",
    name: "Hades",
    path: "",
    platform: "Local",
    installed: false,
    playTime: "0h",
    addedAt: 0,
    ...partial,
  };
}

describe("normalizedTitleKey", () => {
  it("lowercases and reduces punctuation to single words", () => {
    expect(normalizedTitleKey("Portal 2")).toBe("portal-2");
    expect(normalizedTitleKey("  Portal   2! ")).toBe("portal-2");
    expect(normalizedTitleKey("Baldur's Gate 3")).toBe("baldurs-gate-3");
  });

  it("keeps digits and edition words so sequels and editions stay distinct", () => {
    expect(normalizedTitleKey("Portal")).not.toBe(normalizedTitleKey("Portal 2"));
    expect(normalizedTitleKey("Hades")).not.toBe(normalizedTitleKey("Hades Deluxe Edition"));
    expect(normalizedTitleKey("DOOM (2016)")).toBe("doom-2016");
    expect(normalizedTitleKey("DOOM")).not.toBe(normalizedTitleKey("DOOM (2016)"));
  });

  it("returns an empty key for an empty name", () => {
    expect(normalizedTitleKey("")).toBe("");
    expect(normalizedTitleKey("   ")).toBe("");
  });
});

describe("hasCompatibleYears", () => {
  it("accepts equal years across different date formats", () => {
    expect(hasCompatibleYears(game({ releaseDate: "2020-09-17" }), game({ releaseDate: "September 17, 2020" }))).toBe(true);
  });

  it("rejects two different release years", () => {
    expect(hasCompatibleYears(game({ releaseDate: "2020-09-17" }), game({ releaseDate: "2018-12-06" }))).toBe(false);
  });

  it("allows a match when either year is missing or unparseable", () => {
    expect(hasCompatibleYears(game(), game({ releaseDate: "2020-09-17" }))).toBe(true);
    expect(hasCompatibleYears(game({ releaseDate: "TBA" }), game({ releaseDate: "2020-09-17" }))).toBe(true);
    expect(hasCompatibleYears(game(), game())).toBe(true);
  });
});

describe("isSameStoreTitle", () => {
  it("matches the same title through case and punctuation", () => {
    expect(isSameStoreTitle(game({ name: "Portal 2" }), game({ name: "portal  2!" }))).toBe(true);
    expect(isSameStoreTitle(game({ name: "Baldur's Gate 3" }), game({ name: "Baldurs Gate 3" }))).toBe(true);
  });

  it("never merges sequels or editions", () => {
    expect(isSameStoreTitle(game({ name: "Portal" }), game({ name: "Portal 2" }))).toBe(false);
    expect(isSameStoreTitle(game({ name: "Hades" }), game({ name: "Hades Deluxe Edition" }))).toBe(false);
  });

  it("requires compatible years when both sides carry one", () => {
    expect(
      isSameStoreTitle(
        game({ name: "DOOM", releaseDate: "2016-05-13" }),
        game({ name: "DOOM", releaseDate: "1993-12-10" }),
      ),
    ).toBe(false);
    expect(
      isSameStoreTitle(
        game({ name: "DOOM", releaseDate: "2016-05-13" }),
        game({ name: "DOOM" }),
      ),
    ).toBe(true);
  });

  it("never links an emulator or ROM row", () => {
    expect(isSameStoreTitle(game({ name: "Hades" }), game({ name: "Hades", romPath: "C:/roms/hades.iso" }))).toBe(false);
    expect(isSameStoreTitle(game({ name: "Hades", emulatorId: "snes" }), game({ name: "Hades" }))).toBe(false);
  });

  it("never matches two unnamed rows", () => {
    expect(isSameStoreTitle(game({ name: "" }), game({ name: "" }))).toBe(false);
  });
});

describe("mergeStoreFields", () => {
  it("fills missing store ids from the first source that has them", () => {
    const keep = game({ id: "keep" });
    const steam = game({ id: "steam", steamAppId: 1145360 });
    const epic = game({
      id: "epic",
      epicNamespace: "namespace",
      epicCatalogItemId: "catalog",
    });
    const gog = game({ id: "gog", gogGameId: "1207658925" });

    const patch = mergeStoreFields(keep, [steam, epic, gog]);

    expect(patch.steamAppId).toBe(1145360);
    expect(patch.epicNamespace).toBe("namespace");
    expect(patch.epicCatalogItemId).toBe("catalog");
    expect(patch.gogGameId).toBe("1207658925");
  });

  it("never overwrites an id the kept row already has", () => {
    const keep = game({ id: "keep", steamAppId: 1, gogGameId: "kept" });
    const patch = mergeStoreFields(keep, [
      game({ id: "other", steamAppId: 2, gogGameId: "other" }),
    ]);

    expect(patch.steamAppId).toBeUndefined();
    expect(patch.gogGameId).toBeUndefined();
  });

  it("never invents store ids that no input carries", () => {
    expect(mergeStoreFields(game({ id: "keep" }), [game({ id: "other" })])).toEqual({});
  });

  it("moves Epic's namespace and catalog item as a pair", () => {
    const patch = mergeStoreFields(game({ id: "keep" }), [
      game({ id: "partial", epicNamespace: "namespace-only" }),
      game({ id: "full", epicNamespace: "namespace", epicCatalogItemId: "catalog" }),
    ]);

    expect(patch.epicNamespace).toBe("namespace");
    expect(patch.epicCatalogItemId).toBe("catalog");
  });

  it("takes install state, path and size from an installed source", () => {
    const keep = game({ id: "keep", installed: false });
    const installed = game({
      id: "installed",
      installed: true,
      path: "C:/Games/Hades/Hades.exe",
      detectedExe: "C:/Games/Hades/Hades.exe",
      sizeBytes: 1024,
      sizeRootPath: "C:/Games/Hades",
      sizeDetectedAt: "2026-01-01T00:00:00.000Z",
    });

    const patch = mergeStoreFields(keep, [installed]);

    expect(patch.installed).toBe(true);
    expect(patch.path).toBe("C:/Games/Hades/Hades.exe");
    expect(patch.detectedExe).toBe("C:/Games/Hades/Hades.exe");
    expect(patch.sizeBytes).toBe(1024);
    expect(patch.sizeRootPath).toBe("C:/Games/Hades");
    expect(patch.sizeDetectedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("never downgrades an installed kept row", () => {
    const keep = game({
      id: "keep",
      installed: true,
      path: "C:/Games/Kept/kept.exe",
      sizeBytes: 2048,
    });
    const patch = mergeStoreFields(keep, [
      game({ id: "other", installed: true, path: "C:/Games/Other/other.exe", sizeBytes: 4096 }),
    ]);

    expect(patch.installed).toBeUndefined();
    expect(patch.path).toBeUndefined();
    expect(patch.sizeBytes).toBeUndefined();
  });

  it("fills artwork and metadata gaps but keeps what the kept row has", () => {
    const keep = game({
      id: "keep",
      coverArtUrl: "keep-cover",
      description: "keep-description",
    });
    const source = game({
      id: "source",
      coverArtUrl: "source-cover",
      bannerUrl: "source-banner",
      logoUrl: "source-logo",
      iconUrl: "source-icon",
      description: "source-description",
      developer: "source-dev",
      publisher: "source-pub",
      releaseDate: "2020-09-17",
    });

    const patch = mergeStoreFields(keep, [source]);

    expect(patch.coverArtUrl).toBeUndefined();
    expect(patch.description).toBeUndefined();
    expect(patch.bannerUrl).toBe("source-banner");
    expect(patch.logoUrl).toBe("source-logo");
    expect(patch.iconUrl).toBe("source-icon");
    expect(patch.developer).toBe("source-dev");
    expect(patch.publisher).toBe("source-pub");
    expect(patch.releaseDate).toBe("2020-09-17");
  });

  it("unions genres and tags without case-only repeats", () => {
    const keep = game({ id: "keep", genres: ["Action", "RPG"] });
    const tagged = {
      ...game({ id: "tagged" }),
      tags: ["Roguelike", "action"],
    } as Game & { tags: string[] };

    const patch = mergeStoreFields(keep, [
      game({ id: "genre-source", genres: ["rpg", "Roguelike"] }),
      tagged,
    ]);

    expect(patch.genres).toEqual(["Action", "RPG", "Roguelike"]);
    expect((patch as Game & { tags?: string[] }).tags).toEqual(["Roguelike", "action"]);
  });

  it("takes the newest lastPlayed and the longer store playtimes", () => {
    const keep = game({ id: "keep", lastPlayed: 100, steamPlaytime: 60 });
    const source = game({
      id: "source",
      lastPlayed: 200,
      steamPlaytime: 30,
      gogPlaytime: 45,
    });

    const patch = mergeStoreFields(keep, [source]);

    expect(patch.lastPlayed).toBe(200);
    expect(patch.steamPlaytime).toBeUndefined();
    expect(patch.gogPlaytime).toBe(45);
  });

  it("keeps the formatted playtime unless the kept row has none", () => {
    const keepPlayed = game({ id: "played", playTime: "5h" });
    expect(mergeStoreFields(keepPlayed, [game({ id: "o", playTime: "9h" })]).playTime).toBeUndefined();

    const keepEmpty = game({ id: "empty", playTime: "0h" });
    expect(mergeStoreFields(keepEmpty, [game({ id: "o", playTime: "3h 15m" })]).playTime).toBe("3h 15m");
  });

  it("takes familySharedBy only when the kept row has none", () => {
    const empty = game({ id: "empty" });
    expect(
      mergeStoreFields(empty, [game({ id: "o", familySharedBy: "76561198000000000" })]).familySharedBy,
    ).toBe("76561198000000000");

    const owned = game({ id: "owned", familySharedBy: "me" });
    expect(
      mergeStoreFields(owned, [game({ id: "o", familySharedBy: "them" })]).familySharedBy,
    ).toBeUndefined();
  });

  it("never moves notes, rating or other user fields", () => {
    const keep = game({ id: "keep", notes: "mine", rating: 5 });
    const patch = mergeStoreFields(keep, [
      game({ id: "other", notes: "theirs", rating: 1 }),
    ]);

    expect(patch.notes).toBeUndefined();
    expect(patch.rating).toBeUndefined();
  });
});

describe("applyLinkedStorePatch", () => {
  it("keeps an installed candidate installed when the new store is not installed", () => {
    const keep = game({
      id: "keep",
      installed: true,
      path: "C:/GOG/Hades/Hades.exe",
      sizeBytes: 1024,
      sizeRootPath: "C:/GOG/Hades",
      gogGameId: "1207658925",
    });

    const patch = applyLinkedStorePatch(
      keep,
      {},
      { installed: false, epicNamespace: "namespace", epicCatalogItemId: "catalog" },
    );

    expect(patch.installed).toBeUndefined();
    expect(patch.path).toBeUndefined();
    expect(patch.sizeBytes).toBeUndefined();
    expect(patch.sizeRootPath).toBeUndefined();
    expect(patch.epicNamespace).toBe("namespace");
    expect(patch.epicCatalogItemId).toBe("catalog");
  });

  it("lets the new store flip an uninstalled candidate to installed", () => {
    const keep = game({ id: "keep", installed: false });

    const patch = applyLinkedStorePatch(keep, {}, { installed: true, path: "C:/Epic/Hades/Hades.exe" });

    expect(patch.installed).toBe(true);
    expect(patch.path).toBe("C:/Epic/Hades/Hades.exe");
  });

  it("keeps the merge fields when it drops a downgrade", () => {
    const keep = game({ id: "keep", installed: true });

    const patch = applyLinkedStorePatch(keep, { steamAppId: 1145360 }, { installed: false });

    expect(patch.steamAppId).toBe(1145360);
    expect(patch.installed).toBeUndefined();
  });

  it("does not change the store-id-matched patch shape for installed rows", () => {
    const keep = game({ id: "keep", installed: true });

    const patch = applyLinkedStorePatch(keep, {}, { installed: true, lastPlayed: 123 });

    expect(patch.installed).toBe(true);
    expect(patch.lastPlayed).toBe(123);
  });
});

describe("completenessScore", () => {
  it("ranks installed, illustrated and played rows above bare ones", () => {
    const bare = game({ id: "bare" });
    const rich = game({
      id: "rich",
      installed: true,
      coverArtUrl: "cover",
      description: "desc",
      lastPlayed: 1,
      sizeBytes: 10,
    });

    expect(completenessScore(rich)).toBeGreaterThan(completenessScore(bare));
  });
});

describe("pickSameTitleCandidate", () => {
  it("picks the most complete same-title row", () => {
    const bare = game({ id: "bare", name: "Hades" });
    const rich = game({
      id: "rich",
      name: "Hades",
      installed: true,
      coverArtUrl: "cover",
      lastPlayed: 1,
    });
    const other = game({ id: "other", name: "Hades II" });

    const candidate = pickSameTitleCandidate(
      [bare, other, rich],
      game({ id: "incoming", name: "Hades" }),
      () => false,
    );

    expect(candidate?.id).toBe("rich");
  });

  it("ignores rows that already carry the store id", () => {
    const linked = game({ id: "linked", name: "Hades", gogGameId: "123" });
    const unlinked = game({ id: "unlinked", name: "Hades" });

    const candidate = pickSameTitleCandidate(
      [linked, unlinked],
      game({ id: "incoming", name: "Hades" }),
      (row) => Boolean(row.gogGameId),
    );

    expect(candidate?.id).toBe("unlinked");
  });

  it("ignores different titles, sequels, ROM rows and the incoming row itself", () => {
    const incoming = game({ id: "incoming", name: "Hades", releaseDate: "2020-09-17" });
    const candidates = [
      incoming,
      game({ id: "sequel", name: "Hades II" }),
      game({ id: "rom", name: "Hades", romPath: "C:/roms/hades.iso" }),
      game({ id: "wrong-year", name: "Hades", releaseDate: "1998-01-01" }),
    ];

    expect(pickSameTitleCandidate(candidates, incoming, () => false)).toBeNull();
  });

  it("breaks ties deterministically by id", () => {
    const a = game({ id: "a", name: "Hades" });
    const b = game({ id: "b", name: "Hades" });

    expect(pickSameTitleCandidate([b, a], game({ id: "incoming", name: "Hades" }), () => false)?.id).toBe("a");
    expect(pickSameTitleCandidate([a, b], game({ id: "incoming", name: "Hades" }), () => false)?.id).toBe("a");
  });
});
