import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const httpJson = vi.fn();
const httpText = vi.fn();

vi.mock("../../lib/http", () => ({
  httpJson: (...args: unknown[]) => httpJson(...args),
  httpText: (...args: unknown[]) => httpText(...args),
}));

vi.mock("./igdb", () => ({
  igdbCredentials: () => ({ clientId: "client-id", clientSecret: "secret" }),
  getTwitchAppToken: async () => "token",
}));

vi.mock("./cache", () => ({
  cacheGet: () => undefined,
  cacheSet: () => {},
  TTL: { twitchViewers: 120_000, mmoEstimate: 21_600_000, mmoEstimateMiss: 1_800_000 },
}));

import {
  getMmoEstimate,
  getTwitchViewers,
  mmoStatsSlug,
  normalizeGameTitle,
  parseMmoStatsCsv,
} from "./community";

beforeEach(() => {
  httpJson.mockReset();
  httpText.mockReset();
});

describe("MMO Stats provider", () => {
  beforeEach(() => {
    // The CSV fixtures are historical rows; pin "now" so their 30-day expiry
    // does not depend on the calendar day the suite runs.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("maps only verified slugs and never guesses", () => {
    expect(mmoStatsSlug("World of Warcraft")).toBe("world-of-warcraft");
    expect(mmoStatsSlug("World of Warcraft®")).toBe("world-of-warcraft");
    expect(mmoStatsSlug("OSRS")).toBe("old-school-runescape");
    expect(mmoStatsSlug("FINAL FANTASY XIV Online")).toBe("final-fantasy-xiv-online");
    expect(mmoStatsSlug("Elden Ring")).toBeNull();
    expect(normalizeGameTitle("  Path of Exile:  2 ")).toBe("path of exile 2");
  });

  it("parses the last valid CSV row and drops impossible bounds", () => {
    const row = parseMmoStatsCsv(
      [
        "day,daily_players_mid,daily_players_min,daily_players_max,confidence",
        "2026-11-20,440000,290000,680000,MEDIUM",
        "2026-11-22,450000,999999,520000,HIGH",
        "2026-11-23,410000,350000,470000,HIGH",
      ].join("\n"),
    );
    expect(row).toEqual({
      day: "2026-11-23",
      players: 410_000,
      low: 350_000,
      high: 470_000,
      confidence: "HIGH",
    });
  });

  it("treats a header-only response as an abstention", () => {
    expect(
      parseMmoStatsCsv("day,daily_players_mid,daily_players_min,daily_players_max,confidence"),
    ).toBeNull();
    expect(mmoStatsSlug("Minecraft")).toBe("minecraft");
    expect(mmoStatsSlug("Roblox")).toBe("roblox");
  });

  it("looks up an abstaining page and reports no estimate, never zero", async () => {
    httpText.mockResolvedValue({
      ok: true,
      status: 200,
      text: "day,daily_players_mid,daily_players_min,daily_players_max,confidence",
    });

    await expect(getMmoEstimate("Minecraft")).resolves.toBeNull();
    expect(httpText).toHaveBeenCalledWith(
      "https://mmostats.com/game/minecraft/data.csv",
      expect.objectContaining({ headers: { accept: "text/csv" } }),
    );
  });

  it("finds a title through the sitemap index when it is not curated", async () => {
    httpText.mockImplementation((url: string) => {
      if (url.includes("sitemap/games.xml")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          text:
            "<url><loc>https://mmostats.com/game/aion-2</loc></url>" +
            "<url><loc>https://mmostats.com/game/aion</loc></url>",
        });
      }
      if (url.includes("/game/aion-2/data.csv")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: [
            "day,daily_players_mid,daily_players_min,daily_players_max,confidence",
            "2026-11-23,1300000,810000,1900000,MEDIUM",
          ].join("\n"),
        });
      }
      return Promise.resolve({ ok: false, status: 404, text: "" });
    });

    const estimate = await getMmoEstimate("Aion 2");
    expect(estimate).toMatchObject({
      slug: "aion-2",
      players: 1_300_000,
      low: 810_000,
      high: 1_900_000,
      confidence: "MEDIUM",
    });
  });

  it("surfaces the range, confidence and source for a live row", async () => {
    httpText.mockResolvedValue({
      ok: true,
      status: 200,
      text: [
        "day,daily_players_mid,daily_players_min,daily_players_max,confidence",
        "2026-11-23,730000,419750,1581667,LOW",
      ].join("\n"),
    });

    const estimate = await getMmoEstimate("World of Warcraft");
    expect(estimate).toMatchObject({
      slug: "world-of-warcraft",
      asOf: "2026-11-23",
      players: 730_000,
      low: 419_750,
      high: 1_581_667,
      confidence: "LOW",
      sourceUrl: "https://mmostats.com/game/world-of-warcraft",
    });
    expect(httpText).toHaveBeenCalledWith(
      "https://mmostats.com/game/world-of-warcraft/data.csv",
      expect.objectContaining({ headers: { accept: "text/csv" } }),
    );
  });
});

describe("Twitch provider", () => {
  it("sums pages and dedupes streams that repeat across them", async () => {
    httpJson.mockImplementation((url: string) => {
      if (url.includes("/games?igdb_id=115")) {
        return Promise.resolve({ data: [{ id: "21779", name: "League of Legends" }] });
      }
      if (url.includes("after=page-2")) {
        return Promise.resolve({
          data: [
            { user_id: "same-user", viewer_count: 900 },
            { user_id: "third", viewer_count: 25 },
          ],
        });
      }
      return Promise.resolve({
        data: [
          { user_id: "same-user", viewer_count: 100 },
          { user_id: "second", viewer_count: 50 },
        ],
        pagination: { cursor: "page-2" },
      });
    });

    const viewers = await getTwitchViewers(115, "League of Legends");
    expect(viewers).toMatchObject({
      gameId: "21779",
      gameName: "League of Legends",
      viewers: 975,
      streams: 3,
      exact: true,
    });
    // The repeated user appears once, at the higher of its two readings.
    expect(viewers?.viewers).not.toBe(1075);
  });

  it("accepts Twitch's shortened category names only on a word boundary", async () => {
    httpJson.mockImplementation((url: string) => {
      if (url.includes("/games?name=")) {
        return Promise.resolve({ data: [{ id: "4608", name: "Rainbow Six Siege" }] });
      }
      return Promise.resolve({
        data: [{ user_id: "a", viewer_count: 12 }],
      });
    });

    const viewers = await getTwitchViewers(
      null,
      "Tom Clancy's Rainbow Six Siege",
    );
    expect(viewers).toMatchObject({ gameId: "4608", viewers: 12 });
  });

  it("returns null instead of borrowing a similar game's audience", async () => {
    httpJson.mockImplementation((url: string) => {
      if (url.includes("/games?name=")) {
        return Promise.resolve({ data: [{ id: "1", name: "The Witcher 3" }] });
      }
      return Promise.resolve({ data: [] });
    });

    await expect(getTwitchViewers(null, "The Witcher 2")).resolves.toBeNull();
  });

  it("does not give an edition the base game's viewers", async () => {
    httpJson.mockImplementation((url: string) => {
      if (url.includes("/games?name=")) {
        return Promise.resolve({ data: [{ id: "1", name: "World of Warcraft" }] });
      }
      return Promise.resolve({ data: [] });
    });

    await expect(
      getTwitchViewers(null, "World of Warcraft Classic"),
    ).resolves.toBeNull();
  });

  it("accepts the longer subtitle Twitch files a game under", async () => {
    httpJson.mockImplementation((url: string) => {
      if (url.includes("/games?name=")) {
        return Promise.resolve({
          data: [{ id: "2", name: "The Witcher 3: Wild Hunt" }],
        });
      }
      return Promise.resolve({
        data: [{ user_id: "a", viewer_count: 321 }],
      });
    });

    const viewers = await getTwitchViewers(null, "The Witcher 3");
    expect(viewers).toMatchObject({ gameId: "2", viewers: 321 });
  });

  it("maps CS2 to Twitch's Counter-Strike category", async () => {
    httpJson.mockImplementation((url: string) => {
      if (url.includes("/games?name=Counter-Strike%202")) {
        return Promise.resolve({ data: [] });
      }
      if (url.includes("/games?name=Counter-Strike")) {
        return Promise.resolve({
          data: [{ id: "32399", name: "Counter-Strike" }],
        });
      }
      return Promise.resolve({
        data: [
          { user_id: "a", viewer_count: 25_000 },
          { user_id: "b", viewer_count: 21_958 },
        ],
      });
    });

    const viewers = await getTwitchViewers(null, "Counter-Strike 2");
    expect(viewers).toMatchObject({
      gameId: "32399",
      gameName: "Counter-Strike",
      viewers: 46_958,
    });
  });
});
