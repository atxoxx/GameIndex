/**
 * Metadata cache: per-key disk layout, deferred writes and legacy migration.
 *
 * The cache module registers no Electron listener, but resolves its directory
 * through `app.getPath("userData")`; the mock points that at a fresh temp dir
 * per test. `vi.resetModules()` plus a re-import simulates an app restart
 * because module-level memory is the only thing a restart loses.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { holder } = vi.hoisted(() => ({ holder: { userData: "" } }));

vi.mock("electron", () => ({
  app: {
    on: vi.fn(),
    getPath: () => holder.userData,
  },
}));

type CacheModule = typeof import("./cache");

let cache: CacheModule | null = null;
let tempDir = "";

async function loadCache(): Promise<CacheModule> {
  vi.resetModules();
  cache = await import("./cache");
  return cache;
}

function metadataDir(): string {
  return path.join(tempDir, "cache", "metadata");
}

function entryFiles(namespace: string): string[] {
  try {
    return fs
      .readdirSync(path.join(metadataDir(), namespace))
      .filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetModules();
  cache = null;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-metadata-cache-"));
  holder.userData = tempDir;
});

afterEach(() => {
  try {
    cache?.flushCacheSync();
  } catch {
    /* cleanup is best effort */
  }
  cache = null;
  vi.resetModules();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("metadata cache", () => {
  it("serves a value from memory without writing on cacheSet", async () => {
    const mod = await loadCache();
    mod.cacheSet("steam", "players:730", { players: 123 });

    expect(mod.cacheGet("steam", "players:730", 60_000)).toEqual({ players: 123 });
    // Writes are deferred: no directory/file yet, so cacheSet did no disk I/O.
    expect(fs.existsSync(path.join(metadataDir(), "steam"))).toBe(false);
  });

  it("persists one file per key and reads it after a simulated restart", async () => {
    const mod = await loadCache();
    mod.cacheSet("steam", "players:730", { players: 123 });
    mod.cacheSet("steam", "appdetails:730", { name: "Counter-Strike" });
    mod.flushCacheSync();

    expect(entryFiles("steam")).toHaveLength(2);

    const restarted = await loadCache();
    expect(restarted.cacheGet("steam", "players:730", 60_000)).toEqual({ players: 123 });
    expect(restarted.cacheGet("steam", "appdetails:730", 60_000)).toEqual({
      name: "Counter-Strike",
    });
  });

  it("expires entries in memory and on disk by TTL", async () => {
    const mod = await loadCache();
    mod.cacheSet("steam", "players:730", 42);

    // A zero TTL makes the just-written entry already too old.
    expect(mod.cacheGet("steam", "players:730", 0)).toBeUndefined();

    mod.cacheSet("steam", "players:730", 42);
    mod.flushCacheSync();
    const restarted = await loadCache();
    expect(restarted.cacheGet("steam", "players:730", 0)).toBeUndefined();
  });

  it("caches a null negative but reports an absent key as a miss", async () => {
    const mod = await loadCache();
    mod.cacheSet("sgdb", "assets:portal", null);

    expect(mod.cacheGet("sgdb", "assets:portal", 60_000)).toBeNull();
    expect(mod.cacheGet("sgdb", "assets:absent", 60_000)).toBeUndefined();
  });

  it("migrates the legacy namespace file into per-key files", async () => {
    fs.mkdirSync(metadataDir(), { recursive: true });
    const legacy = path.join(metadataDir(), "steam.json");
    const now = Date.now();
    fs.writeFileSync(
      legacy,
      JSON.stringify({
        "players:730": { updatedAt: now, value: 123 },
        "appdetails:730": { updatedAt: now, value: { name: "Counter-Strike" } },
        // An entry that was half-written must not poison the rest.
        "players:broken": { updatedAt: "not-a-number", value: 1 },
      }),
      "utf8",
    );

    const mod = await loadCache();
    expect(mod.cacheGet("steam", "players:730", 60_000)).toBe(123);
    expect(mod.cacheGet("steam", "appdetails:730", 60_000)).toEqual({
      name: "Counter-Strike",
    });
    expect(mod.cacheGet("steam", "players:broken", 60_000)).toBeUndefined();

    // The old file is retired immediately so the next launch does not reparse it.
    expect(fs.existsSync(legacy)).toBe(false);

    mod.flushCacheSync();
    expect(entryFiles("steam")).toHaveLength(2);
    // The claimed legacy file is only removed once the split reached disk.
    expect(fs.existsSync(`${legacy}.migrating`)).toBe(false);

    const restarted = await loadCache();
    expect(restarted.cacheGet("steam", "players:730", 60_000)).toBe(123);
  });

  it("finishes a migration that crashed after claiming the legacy file", async () => {
    fs.mkdirSync(metadataDir(), { recursive: true });
    const staging = path.join(metadataDir(), "steam.json.migrating");
    fs.writeFileSync(
      staging,
      JSON.stringify({ "players:730": { updatedAt: Date.now(), value: 321 } }),
      "utf8",
    );

    const mod = await loadCache();
    expect(mod.cacheGet("steam", "players:730", 60_000)).toBe(321);

    mod.flushCacheSync();
    expect(entryFiles("steam")).toHaveLength(1);
    expect(fs.existsSync(staging)).toBe(false);

    const restarted = await loadCache();
    expect(restarted.cacheGet("steam", "players:730", 60_000)).toBe(321);
  });

  it("drops a corrupt legacy file without throwing", async () => {
    fs.mkdirSync(metadataDir(), { recursive: true });
    const legacy = path.join(metadataDir(), "steam.json");
    fs.writeFileSync(legacy, '{"players:730": {"updatedAt": 1,', "utf8");

    const mod = await loadCache();
    expect(mod.cacheGet("steam", "players:730", 60_000)).toBeUndefined();
    expect(fs.existsSync(legacy)).toBe(false);
  });

  it("deletes a legacy entry before the namespace was otherwise touched", async () => {
    fs.mkdirSync(metadataDir(), { recursive: true });
    const legacy = path.join(metadataDir(), "steam.json");
    fs.writeFileSync(
      legacy,
      JSON.stringify({ "players:730": { updatedAt: Date.now(), value: 123 } }),
      "utf8",
    );

    const mod = await loadCache();
    mod.cacheDelete("steam", "players:730");
    // Migration must not reseed the deleted key into memory.
    expect(mod.cacheGet("steam", "players:730", 60_000)).toBeUndefined();

    mod.flushCacheSync();
    expect(entryFiles("steam")).toHaveLength(0);

    const restarted = await loadCache();
    expect(restarted.cacheGet("steam", "players:730", 60_000)).toBeUndefined();
  });

  it("removes a deleted entry immediately and from disk after a flush", async () => {
    const mod = await loadCache();
    mod.cacheSet("ports", "readme:sonic", { text: "hello" });
    mod.flushCacheSync();
    expect(entryFiles("ports")).toHaveLength(1);

    mod.cacheDelete("ports", "readme:sonic");
    // The pending delete must also mask the file that is still on disk.
    expect(mod.cacheGet("ports", "readme:sonic", 60_000)).toBeUndefined();

    mod.flushCacheSync();
    expect(entryFiles("ports")).toHaveLength(0);

    const restarted = await loadCache();
    expect(restarted.cacheGet("ports", "readme:sonic", 60_000)).toBeUndefined();
  });

  it("coalesces repeated writes to the same key", async () => {
    const mod = await loadCache();
    mod.cacheSet("price", "portal", { price: 1 });
    mod.cacheSet("price", "portal", { price: 2 });
    mod.cacheSet("price", "portal", { price: 3 });
    mod.flushCacheSync();

    expect(entryFiles("price")).toHaveLength(1);
    const restarted = await loadCache();
    expect(restarted.cacheGet("price", "portal", 60_000)).toEqual({ price: 3 });
  });

  it("shares one promise for concurrent misses and caches the result", async () => {
    const mod = await loadCache();
    const pending = deferred<{ players: number }>();
    const loader = vi.fn(() => pending.promise);

    const first = mod.cached("steam", "players:730", 60_000, loader);
    const second = mod.cached("steam", "players:730", 60_000, loader);

    expect(first).toBe(second);
    await Promise.resolve();
    expect(loader).toHaveBeenCalledOnce();

    pending.resolve({ players: 123 });
    await expect(first).resolves.toEqual({ players: 123 });
    await expect(second).resolves.toEqual({ players: 123 });
    await expect(mod.cached("steam", "players:730", 60_000, loader)).resolves.toEqual({
      players: 123,
    });
    expect(loader).toHaveBeenCalledOnce();
  });

  it("keeps concurrent flights distinct by namespace, key and TTL", async () => {
    const mod = await loadCache();
    const flights = [
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
    ];
    const loaders = flights.map((flight) => vi.fn(() => flight.promise));

    const first = mod.cached("steam", "same", 60_000, loaders[0]);
    const second = mod.cached("steam", "same", 120_000, loaders[1]);
    const third = mod.cached("igdb", "same", 60_000, loaders[2]);
    const fourth = mod.cached("steam", "other", 60_000, loaders[3]);
    await Promise.resolve();

    expect(loaders.every((loader) => loader.mock.calls.length === 1)).toBe(true);
    flights.forEach((flight, index) => flight.resolve(`value-${index}`));
    await expect(Promise.all([first, second, third, fourth])).resolves.toEqual([
      "value-0",
      "value-1",
      "value-2",
      "value-3",
    ]);
  });

  it("rejects every waiter and clears a failed flight so it can retry", async () => {
    const mod = await loadCache();
    const pending = deferred<string>();
    const failure = new Error("provider unavailable");
    const loader = vi
      .fn<() => Promise<string>>()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce("retried");

    const first = mod.cached("steam", "players:730", 60_000, loader);
    const second = mod.cached("steam", "players:730", 60_000, loader);
    const settled = Promise.allSettled([first, second]);
    pending.reject(failure);

    await expect(settled).resolves.toEqual([
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure },
    ]);
    expect(mod.cacheGet("steam", "players:730", 60_000)).toBeUndefined();
    await expect(mod.cached("steam", "players:730", 60_000, loader)).resolves.toBe("retried");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("starts a fresh flight after invalidation and does not re-cache the stale result", async () => {
    const mod = await loadCache();
    const stale = deferred<string>();
    const fresh = deferred<string>();
    const staleLoader = vi.fn(() => stale.promise);
    const freshLoader = vi.fn(() => fresh.promise);

    const first = mod.cached("ports", "cover:hades", 60_000, staleLoader);
    await Promise.resolve();
    expect(staleLoader).toHaveBeenCalledOnce();

    mod.cacheDelete("ports", "cover:hades");
    const second = mod.cached("ports", "cover:hades", 60_000, freshLoader);
    expect(second).not.toBe(first);
    await Promise.resolve();
    expect(freshLoader).toHaveBeenCalledOnce();

    stale.resolve("stale");
    await expect(first).resolves.toBe("stale");
    expect(mod.cacheGet("ports", "cover:hades", 60_000)).toBeUndefined();

    fresh.resolve("fresh");
    await expect(second).resolves.toBe("fresh");
    expect(mod.cacheGet("ports", "cover:hades", 60_000)).toBe("fresh");
  });

  it("keeps keys distinct when a naive URI encoding would collide", async () => {
    const mod = await loadCache();
    // encodeURIComponent("a:b") === "a%3Ab", so these differ only by encoding.
    mod.cacheSet("maps", "a:b", "colon");
    mod.cacheSet("maps", "a%3Ab", "percent");
    // Separator differences must not collide either.
    mod.cacheSet("maps", "a/b", "slash");
    mod.cacheSet("maps", "a|b", "pipe");
    mod.flushCacheSync();

    expect(entryFiles("maps")).toHaveLength(4);

    const restarted = await loadCache();
    expect(restarted.cacheGet("maps", "a:b", 60_000)).toBe("colon");
    expect(restarted.cacheGet("maps", "a%3Ab", 60_000)).toBe("percent");
    expect(restarted.cacheGet("maps", "a/b", 60_000)).toBe("slash");
    expect(restarted.cacheGet("maps", "a|b", 60_000)).toBe("pipe");
  });
});
