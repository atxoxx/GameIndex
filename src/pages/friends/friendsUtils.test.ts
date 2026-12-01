import { describe, expect, it, vi } from "vitest";
import {
  coverForSharedGame,
  friendLibraryTotals,
  libraryCoverMap,
  normalizeQrColor,
} from "./friendsUtils";
import type { Game } from "../../types/game";
import type { Friend } from "./friendsTypes";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

describe("normalizeQrColor", () => {
  it("accepts hex values unchanged", () => {
    expect(normalizeQrColor("#050508", "#ffffff")).toBe("#050508");
    expect(normalizeQrColor("  #F3F5FA  ", "#000000")).toBe("#F3F5FA");
  });

  it("converts the rgb() form the theme writes onto the root element", () => {
    expect(normalizeQrColor("rgb(5, 5, 8)", "#ffffff")).toBe("#050508");
    expect(normalizeQrColor("rgba(243, 245, 250, 0.9)", "#000000")).toBe("#f3f5fa");
    expect(normalizeQrColor("rgb(15 20 30)", "#000000")).toBe("#0f141e");
  });

  it("falls back when the color is empty or unparseable", () => {
    // jsdom has no canvas, so unparseable values exercise the fallback path.
    expect(normalizeQrColor("", "black")).toBe("black");
    expect(normalizeQrColor("not-a-color", "white")).toBe("white");
  });
});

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

describe("shared game covers", () => {
  it("prefers our own copy so the list works offline", () => {
    const covers = libraryCoverMap([
      game({ coverArtUrl: "data:image/png;base64,local" }),
    ]);
    expect(
      coverForSharedGame(
        { id: "peer-id", name: "Hades", coverUrl: "https://cdn.example.com/hades.jpg" },
        covers,
      ),
    ).toBe("data:image/png;base64,local");
  });

  it("uses the peer cover when we do not own the game", () => {
    expect(
      coverForSharedGame({
        id: "peer-id",
        name: "Balatro",
        coverUrl: "https://cdn.example.com/balatro.jpg",
      }),
    ).toBe("https://cdn.example.com/balatro.jpg");
  });

  it("falls back to the Steam CDN by app id", () => {
    expect(
      coverForSharedGame({ id: "peer-id", name: "Hades", steamAppId: 1145360 }),
    ).toContain("/steam/apps/1145360/");
  });

  it("ignores non-http covers", () => {
    expect(
      coverForSharedGame({ name: "Balatro", coverUrl: "giasset://local/cover.png" }),
    ).toBeNull();
  });
});

describe("friendLibraryTotals", () => {
  const friend: Friend = {
    id: "f1",
    name: "Bob",
    avatar: "procedural",
    status: "Offline",
    addedAt: 0,
    syncId: "abc",
    libStats: { gamesCount: 12, playtimeMinutes: 900, achievementsCount: 0 },
    games: [
      {
        id: "g1",
        name: "Hades",
        playTimeMin: 600,
        achievementPercent: 50,
        achievementsUnlocked: 20,
        achievementsTotal: 40,
        genres: [],
      },
      {
        id: "g2",
        name: "Balatro",
        playTimeMin: 300,
        achievementPercent: 10,
        achievementsUnlocked: 5,
        achievementsTotal: 50,
        genres: [],
      },
    ],
  };

  it("fills a zeroed achievements total from the shared games", () => {
    expect(friendLibraryTotals(friend)).toEqual({
      gamesCount: 12,
      playtimeMinutes: 900,
      achievementsCount: 25,
    });
  });

  it("derives everything when libStats is missing", () => {
    expect(friendLibraryTotals({ ...friend, libStats: undefined })).toEqual({
      gamesCount: 2,
      playtimeMinutes: 900,
      achievementsCount: 25,
    });
  });
});
