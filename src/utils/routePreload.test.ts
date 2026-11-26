import { beforeEach, describe, expect, it, vi } from "vitest";

const chunkState = vi.hoisted(() => ({
  failGame: false,
  gameLoads: 0,
  libraryLoads: 0,
  storeLoads: 0,
  storeDetailLoads: 0,
}));

vi.mock("../pages/GamePage", () => {
  chunkState.gameLoads += 1;
  if (chunkState.failGame) throw new Error("stale game chunk");
  return { default: () => null };
});
vi.mock("../pages/LibraryPage", () => {
  chunkState.libraryLoads += 1;
  return { default: () => null };
});
vi.mock("../pages/StorePage", () => {
  chunkState.storeLoads += 1;
  return { default: () => null };
});
vi.mock("../pages/StoreGameDetail", () => {
  chunkState.storeDetailLoads += 1;
  return { default: () => null };
});

let preload!: typeof import("./routePreload");

beforeEach(async () => {
  vi.resetModules();
  chunkState.failGame = false;
  chunkState.gameLoads = 0;
  chunkState.libraryLoads = 0;
  chunkState.storeLoads = 0;
  chunkState.storeDetailLoads = 0;
  preload = await import("./routePreload");
});

describe("route chunk resolution", () => {
  it("resolves static and dynamic routes from pathname only", () => {
    expect(preload.resolveRouteChunkKey("/library?genre=action#top")).toBe("/library");
    expect(preload.resolveRouteChunkKey("library/hades?tab=notes#reviews")).toBe(
      "/game-detail",
    );
    expect(preload.resolveRouteChunkKey("/store")).toBe("/store");
    expect(preload.resolveRouteChunkKey("/store/elden-ring?tab=news")).toBe(
      "/store-detail",
    );
    expect(preload.resolveRouteChunkKey("/settings/appearance")).toBe("/settings");
    expect(preload.resolveRouteChunkKey("/emulators/rpgmaker")).toBe("/emulators");
    expect(preload.resolveRouteChunkKey("/itch/author/game")).toBe("/itch");
    expect(preload.resolveRouteChunkKey("/webgames/source/id")).toBe("/webgames");
    expect(preload.resolveRouteChunkKey("/mods/discover")).toBe("/mods/discover");
    expect(preload.resolveRouteChunkKey("/game-detail")).toBe("/game-detail");
    expect(preload.resolveRouteChunkKey("/store-detail")).toBe("/store-detail");
  });

  it("does not guess a parent chunk for unknown or differently-shaped routes", () => {
    expect(preload.resolveRouteChunkKey("/unknown")).toBeNull();
    expect(preload.resolveRouteChunkKey("/library/a/b")).toBeNull();
    expect(preload.resolveRouteChunkKey("/store/")).toBe("/store");
  });
});

describe("route preloading", () => {
  it("deduplicates dynamic detail URLs by their actual chunk", async () => {
    const first = preload.preloadRoute("/library/hades?tab=notes");
    const second = preload.preloadRoute("/library/hades-ii#reviews");

    expect(second).toBe(first);
    await first;
    expect(chunkState.gameLoads).toBe(1);
    expect(chunkState.libraryLoads).toBe(0);
  });

  it("loads store details instead of the store index", async () => {
    await preload.preloadRoute("/store/elden-ring?tab=news");

    expect(chunkState.storeDetailLoads).toBe(1);
    expect(chunkState.storeLoads).toBe(0);
  });

  it("clears a failed import so later intent can retry", async () => {
    vi.doMock("../pages/GamePage", () => {
      chunkState.gameLoads += 1;
      throw new Error("stale game chunk");
    });
    const failed = preload.preloadRoute("/library/hades");
    await expect(failed).rejects.toThrow();

    vi.doMock("../pages/GamePage", () => {
      chunkState.gameLoads += 1;
      return { default: () => null };
    });
    const retried = preload.preloadRoute("/library/hades-ii");
    await expect(retried).resolves.toBeDefined();
    expect(chunkState.gameLoads).toBe(2);
  });

  it("ignores routes without a known chunk", () => {
    expect(preload.preloadRoute("/unknown")).toBeNull();
    expect(chunkState.gameLoads).toBe(0);
    expect(chunkState.libraryLoads).toBe(0);
  });
});
