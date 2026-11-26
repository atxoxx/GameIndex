import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  httpJson: vi.fn(),
  httpText: vi.fn(),
  primitiveRows: [] as { game_id: number; value: number }[],
  games: [] as Record<string, unknown>[],
  bodies: [] as string[],
}));

vi.mock("../../lib/secrets", () => ({
  getSecret: (name: string) => (name.includes("SECRET") ? "secret" : "client"),
}));

vi.mock("../../lib/http", () => ({
  httpJson: mocks.httpJson,
  httpText: mocks.httpText,
}));

vi.mock("./cache", () => ({
  cached: <T>(_namespace: string, _key: string, _ttl: number, load: () => Promise<T>) =>
    load(),
  cacheGet: () => undefined,
  cacheSet: vi.fn(),
  cacheDelete: vi.fn(),
  TTL: { igdb: 1 },
}));

import { fetchIgdbStoreGames, fetchSpotlightGames } from "./igdb";

const GAME_TYPE_CLAUSE = "game_type = (0,4,8,9,10,11)";

function rawGame(
  id: number,
  name: string,
  releaseDate: number | null,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    summary: null,
    first_release_date: releaseDate,
    rating: 85,
    aggregated_rating: 85,
    cover: { url: "//images.test/t_thumb.jpg" },
    artworks: [],
    genres: [],
    platforms: [],
    total_rating_count: 500,
    hypes: 0,
    websites: [],
    game_type: 0,
    ...overrides,
  };
}

function parseIds(body: string): number[] {
  const match = body.match(/where id = \(([^)]+)\)/);
  return match ? match[1].split(",").map((value) => Number(value)) : [];
}

beforeEach(() => {
  mocks.httpJson.mockReset();
  mocks.httpText.mockReset();
  mocks.bodies = [];
  mocks.primitiveRows = [];
  mocks.games = [];

  mocks.httpText.mockResolvedValue({
    ok: true,
    status: 200,
    text: JSON.stringify({ access_token: "token", expires_in: 3600 }),
  });

  mocks.httpJson.mockImplementation(async (url: string, init: { body: string }) => {
    const endpoint = String(url).split("/v4/")[1];
    const body = String(init.body);
    mocks.bodies.push(body);
    if (endpoint === "popularity_types") {
      return [
        { id: 1, name: "Visits" },
        { id: 2, name: "Want to Play" },
        { id: 10, name: "Most Wishlisted Upcoming" },
        { id: 34, name: "24hr Hours Watched" },
      ];
    }
    if (endpoint === "popularity_primitives") {
      return mocks.primitiveRows;
    }
    if (endpoint === "games") {
      const ids = parseIds(body);
      return ids.length
        ? mocks.games.filter((game) => ids.includes(Number(game.id)))
        : mocks.games;
    }
    throw new Error(`unexpected endpoint ${endpoint}`);
  });
});

describe("store PopScore ranking", () => {
  it("orders Most Followed by the Want to Play primitive, not deprecated follows", async () => {
    mocks.primitiveRows = [
      { game_id: 3, value: 0.5 },
      { game_id: 1, value: 0.3 },
      { game_id: 2, value: 0.2 },
    ];
    mocks.games = [rawGame(1, "First", 1_600_000_000), rawGame(2, "Second", 1_600_000_000), rawGame(3, "Third", 1_600_000_000)];

    const result = await fetchIgdbStoreGames({ sort: "follows", limit: 3 });

    expect(result.map((game) => game.name)).toEqual(["Third", "First", "Second"]);
    const primitiveQuery = mocks.bodies.find((body) => body.includes("popularity_type = 2"));
    expect(primitiveQuery).toBeDefined();
    expect(mocks.bodies.some((body) => body.includes(GAME_TYPE_CLAUSE))).toBe(true);
    expect(mocks.bodies.every((body) => !body.includes("follows desc"))).toBe(true);
  });

  it("pages through the ranked list without duplicating rows", async () => {
    mocks.primitiveRows = [
      { game_id: 5, value: 0.5 },
      { game_id: 4, value: 0.4 },
      { game_id: 3, value: 0.3 },
      { game_id: 2, value: 0.2 },
    ];
    mocks.games = [2, 3, 4, 5].map((id) => rawGame(id, `Game ${id}`, 1_600_000_000));

    const first = await fetchIgdbStoreGames({ sort: "popularity", limit: 2, offset: 0 });
    const second = await fetchIgdbStoreGames({ sort: "popularity", limit: 2, offset: 2 });

    expect(first.map((game) => game.id)).toEqual([5, 4]);
    expect(second.map((game) => game.id)).toEqual([3, 2]);
  });

  it("drops already-released games from Coming Soon", async () => {
    const now = Math.floor(Date.now() / 1000);
    mocks.primitiveRows = [
      { game_id: 1, value: 0.5 },
      { game_id: 2, value: 0.4 },
      { game_id: 3, value: 0.3 },
    ];
    mocks.games = [
      rawGame(1, "Already Out", now - 86_400 * 10),
      rawGame(2, "Next Year", now + 86_400 * 365),
      rawGame(3, "TBA", null),
    ];

    const result = await fetchSpotlightGames("coming_soon", 2);

    expect(result.map((game) => game.id)).toEqual([2, 3]);
    expect(mocks.bodies.some((body) => body.includes("popularity_type = 10"))).toBe(true);
  });

  it("filters catalogue sorting to whole games rather than editions", async () => {
    mocks.games = [rawGame(1, "Base Game", 1_600_000_000)];

    await fetchIgdbStoreGames({ sort: "rating", limit: 1 });

    expect(mocks.bodies.some((body) => body.includes(GAME_TYPE_CLAUSE))).toBe(true);
    expect(mocks.bodies.some((body) => body.includes("total_rating_count > 100"))).toBe(true);
  });

  it("keeps real trends and drops ratings-less Twitch noise", async () => {
    const now = Math.floor(Date.now() / 1000);
    mocks.primitiveRows = [
      { game_id: 1, value: 0.5 }, // released, no ratings → noise
      { game_id: 2, value: 0.4 }, // upcoming with hype → keep
      { game_id: 3, value: 0.3 }, // released with ratings → keep
    ];
    mocks.games = [
      rawGame(1, "Noise", now - 86_400, { total_rating_count: 0 }),
      rawGame(2, "Hype", now + 86_400, { total_rating_count: 0, hypes: 50 }),
      rawGame(3, "Real", now - 86_400, { total_rating_count: 10 }),
    ];

    const result = await fetchIgdbStoreGames({ sort: "trending", limit: 2 });

    expect(result.map((game) => game.id)).toEqual([2, 3]);
  });
});
