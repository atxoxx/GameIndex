import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PortSourceId, PortSourceProject } from "../../../../src/types/port";

const mocks = vi.hoisted(() => ({
  cacheDir: { current: "" },
  emit: vi.fn(),
  gameport: vi.fn(),
  recompfyi: vi.fn(),
  unbaked: vi.fn(),
  decomps: vi.fn(),
  pcgamingwiki: vi.fn(),
}));

vi.mock("../../lib/paths", () => ({
  cachePath: (...parts: string[]) => [mocks.cacheDir.current, ...parts].join("/"),
}));

vi.mock("../../ipc", () => ({ emit: mocks.emit }));

vi.mock("./sources/gameport", () => ({ fetchGameportProjects: mocks.gameport }));
vi.mock("./sources/recompfyi", () => ({ fetchRecompfyiProjects: mocks.recompfyi }));
vi.mock("./sources/unbaked", () => ({ fetchUnbakedProjects: mocks.unbaked }));
vi.mock("./sources/decomps", () => ({ fetchDecompsProjects: mocks.decomps }));
vi.mock("./sources/pcgamingwiki", () => ({ fetchPcgamingwikiProjects: mocks.pcgamingwiki }));

const FETCHERS: Array<[PortSourceId, typeof mocks.gameport]> = [
  ["gameport", mocks.gameport],
  ["recompfyi", mocks.recompfyi],
  ["unbaked", mocks.unbaked],
  ["decomps", mocks.decomps],
  ["pcgamingwiki", mocks.pcgamingwiki],
];

function project(source: PortSourceId, game: string): PortSourceProject {
  return {
    source,
    sourceUrl: `https://example.com/${source}/${game}`,
    game,
    platform: "PC",
    portName: `${game} port`,
    origin: "Recompilation",
    status: "Playable",
    languages: "C",
    notes: "",
    links: [],
    stars: 1,
    targets: ["Windows"],
    communityRating: null,
    realRating: null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Fresh module instance so the module-level sync state starts empty. */
async function loadSync() {
  vi.resetModules();
  return import("./sync");
}

describe("refreshPortsCatalog source subset", () => {
  beforeEach(() => {
    mocks.cacheDir.current = fs.mkdtempSync(path.join(os.tmpdir(), "ports-sync-"));
    for (const [, fetcher] of FETCHERS) fetcher.mockReset();
    mocks.emit.mockReset();
  });

  it("fetches every source on a full refresh", async () => {
    for (const [id, fetcher] of FETCHERS) {
      fetcher.mockResolvedValue([project(id, `${id} game`)]);
    }
    const sync = await loadSync();

    const catalog = await sync.refreshPortsCatalog(true);

    for (const [, fetcher] of FETCHERS) expect(fetcher).toHaveBeenCalledTimes(1);
    expect(catalog.projects).toHaveLength(5);
    expect(catalog.sources.map((source) => source.ok)).toEqual([true, true, true, true, true]);
  });

  it("retries only the requested source and reuses the other cached snapshots", async () => {
    for (const [id, fetcher] of FETCHERS) {
      fetcher.mockResolvedValue([project(id, `${id} game`)]);
    }
    const sync = await loadSync();
    await sync.refreshPortsCatalog(true);

    for (const [, fetcher] of FETCHERS) fetcher.mockClear();
    mocks.emit.mockClear();
    mocks.decomps.mockResolvedValue([
      project("decomps", "decomps game"),
      project("decomps", "another decomps game"),
    ]);

    const catalog = await sync.refreshPortsCatalog(true, [
      "decomps",
      "decomps",
      "bogus" as PortSourceId,
    ]);

    expect(mocks.decomps).toHaveBeenCalledTimes(1);
    expect(mocks.gameport).not.toHaveBeenCalled();
    expect(mocks.recompfyi).not.toHaveBeenCalled();
    expect(mocks.unbaked).not.toHaveBeenCalled();
    expect(mocks.pcgamingwiki).not.toHaveBeenCalled();

    // The untouched sources' rows survive the retry.
    expect(catalog.projects).toHaveLength(6);
    expect(catalog.sources.map((source) => source.count)).toEqual([1, 1, 1, 2, 1]);
    expect(catalog.sources.every((source) => source.ok)).toBe(true);
    expect(catalog.stale).toBe(false);

    // Every progress payload still lists all five sources as finished.
    const done = mocks.emit.mock.calls
      .map((call) => call[1])
      .filter((event) => event.phase === "done")
      .at(-1);
    expect(done.progress.sources).toHaveLength(5);
    expect(
      (done.progress.sources as { finished: boolean; ok: boolean }[]).every(
        (source) => source.finished && source.ok,
      ),
    ).toBe(true);
  });

  it("keeps an untouched stale source unhealthy through a subset retry", async () => {
    for (const [id, fetcher] of FETCHERS) {
      fetcher.mockResolvedValue([project(id, `${id} game`)]);
    }
    const sync = await loadSync();
    await sync.refreshPortsCatalog(true);

    // A full forced run where gameport fails leaves it unhealthy and stale.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.gameport.mockRejectedValue(new Error("gameport down"));
    const failed = await sync.refreshPortsCatalog(true);
    warn.mockRestore();

    const failedGameport = failed.sources.find((source) => source.id === "gameport");
    expect(failedGameport?.ok).toBe(false);
    expect(failedGameport?.error).toBe("gameport down");
    expect(failed.stale).toBe(true);

    // Age gameport's snapshot so it is no longer fresh during the retry.
    const snapshotFile = path.join(
      mocks.cacheDir.current,
      "ports",
      "sources",
      "gameport.json",
    );
    const snapshot = JSON.parse(fs.readFileSync(snapshotFile, "utf8"));
    snapshot.fetchedAt = Date.now() - 13 * 60 * 60_000;
    fs.writeFileSync(snapshotFile, JSON.stringify(snapshot), "utf8");

    mocks.emit.mockClear();
    mocks.decomps.mockResolvedValue([project("decomps", "decomps game")]);
    const catalog = await sync.refreshPortsCatalog(true, ["decomps"]);

    // Retrying decomps must not launder gameport's health or clear stale.
    const gameport = catalog.sources.find((source) => source.id === "gameport");
    expect(gameport?.ok).toBe(false);
    expect(gameport?.error).toBe("gameport down");
    expect(catalog.sources.find((source) => source.id === "decomps")?.ok).toBe(true);
    expect(catalog.stale).toBe(true);

    const done = mocks.emit.mock.calls
      .map((call) => call[1])
      .filter((event) => event.phase === "done")
      .at(-1);
    const gameportProgress = done.progress.sources.find(
      (source: { id: PortSourceId }) => source.id === "gameport",
    );
    expect(gameportProgress).toMatchObject({
      finished: true,
      ok: false,
      error: "gameport down",
    });
  });

  it("treats an empty or fully unknown list as every source", async () => {
    for (const [id, fetcher] of FETCHERS) {
      fetcher.mockResolvedValue([project(id, `${id} game`)]);
    }
    const sync = await loadSync();

    await sync.refreshPortsCatalog(true, []);
    for (const [, fetcher] of FETCHERS) expect(fetcher).toHaveBeenCalledTimes(1);

    for (const [, fetcher] of FETCHERS) fetcher.mockClear();
    await sync.refreshPortsCatalog(true, ["nope" as PortSourceId]);
    for (const [, fetcher] of FETCHERS) expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("queues a retry that the active sync does not cover instead of dropping it", async () => {
    const slowGameport = deferred<PortSourceProject[]>();
    mocks.gameport.mockReturnValue(slowGameport.promise);
    mocks.decomps.mockResolvedValue([project("decomps", "decomps game")]);

    const sync = await loadSync();

    const active = sync.refreshPortsCatalog(true, ["gameport"]);
    await Promise.resolve();

    const retry = sync.refreshPortsCatalog(true, ["decomps"]);
    expect(mocks.decomps).not.toHaveBeenCalled();

    slowGameport.resolve([project("gameport", "gameport game")]);
    await active;
    const catalog = await retry;

    expect(mocks.decomps).toHaveBeenCalledTimes(1);
    expect(catalog.projects).toHaveLength(2);
    expect(catalog.sources.map((source) => source.id)).toEqual([
      "gameport",
      "recompfyi",
      "unbaked",
      "decomps",
      "pcgamingwiki",
    ]);
  });
});
