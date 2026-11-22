import { beforeEach, describe, expect, it } from "vitest";

import {
  mapDbSession,
  mapDbSessionsCached,
  resetSessionMapCacheForTest,
  type DbSessionRecord,
} from "./activitySessions";

function makeRecord(overrides: Partial<DbSessionRecord> = {}): DbSessionRecord {
  return {
    id: 1,
    gameId: "game-1",
    gameName: "Hades",
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_600_000,
    elapsedSeconds: 600,
    avgFps: 90,
    avgCpu: 20,
    avgGpu: 40,
    avgRam: 30,
    metricsJson: JSON.stringify({
      avgFps: 90,
      avgCpuUsage: 20,
      avgGpuUsage: 40,
      avgRamUsage: 30,
      avgCpuTemp: 50,
      avgGpuTemp: 60,
      minFps: 80,
      maxFps: 100,
      resolution: "1080p",
      samples: [],
    }),
    ...overrides,
  };
}

describe("mapDbSession", () => {
  it("maps a finished row and parses its metrics", () => {
    const session = mapDbSession(makeRecord());
    expect(session).toMatchObject({
      id: "1",
      gameId: "game-1",
      gameName: "Hades",
      durationMin: 10,
    });
    expect(session?.metrics?.avgFps).toBe(90);
  });

  it("drops sub-minute sessions", () => {
    expect(mapDbSession(makeRecord({ elapsedSeconds: 59 }))).toBeNull();
  });

  it("reconstructs metrics from the average columns when the JSON is corrupt", () => {
    const session = mapDbSession(makeRecord({ metricsJson: "{not json" }));
    expect(session?.metrics?.avgFps).toBe(90);
  });
});

describe("mapDbSessionsCached", () => {
  beforeEach(() => {
    resetSessionMapCacheForTest();
  });

  it("reuses the same object for unchanged rows across reloads", () => {
    const first = mapDbSessionsCached([makeRecord({ id: 1 }), makeRecord({ id: 2 })]);
    const second = mapDbSessionsCached([makeRecord({ id: 1 }), makeRecord({ id: 2 })]);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
  });

  it("re-maps only the row that changed and keeps the rest stable", () => {
    const first = mapDbSessionsCached([makeRecord({ id: 1 }), makeRecord({ id: 2 })]);
    const second = mapDbSessionsCached([
      makeRecord({ id: 1 }),
      makeRecord({ id: 2, elapsedSeconds: 900 }),
    ]);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(second[1].durationMin).toBe(15);
  });

  it("re-maps a re-linked session instead of serving the old game id", () => {
    const first = mapDbSessionsCached([makeRecord({ id: 7, gameId: "old-id" })]);
    const second = mapDbSessionsCached([
      makeRecord({ id: 7, gameId: "new-id", gameName: "Hades II" }),
    ]);
    expect(second[0]).not.toBe(first[0]);
    expect(second[0].gameId).toBe("new-id");
    expect(second[0].gameName).toBe("Hades II");
  });

  it("drops removed rows from the cache", () => {
    mapDbSessionsCached([makeRecord({ id: 1 }), makeRecord({ id: 2 })]);
    const remaining = mapDbSessionsCached([makeRecord({ id: 2 })]);
    expect(remaining).toHaveLength(1);
    // Re-adding the removed row must produce a fresh mapping, not a stale one.
    const readded = mapDbSessionsCached([makeRecord({ id: 1 })]);
    expect(readded[0]).not.toBe(undefined);
    expect(mapDbSessionsCached([makeRecord({ id: 1 })])[0]).toBe(readded[0]);
  });
});
