import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendBandwidthSample,
  parseStoredBandwidthSamples,
  type BandwidthPoint,
} from "./bandwidthHistoryStore";

function point(ts: number, down: number, up = 0): BandwidthPoint {
  return { ts, time: "12:00:00", down, up };
}

describe("parseStoredBandwidthSamples", () => {
  it("returns an empty list for missing or malformed payloads", () => {
    expect(parseStoredBandwidthSamples(null)).toEqual([]);
    expect(parseStoredBandwidthSamples("not json")).toEqual([]);
    expect(parseStoredBandwidthSamples('{"down":5}')).toEqual([]);
    expect(parseStoredBandwidthSamples('[{"ts":1}]')).toEqual([]);
  });

  it("keeps well-formed samples and drops bad entries", () => {
    const raw = JSON.stringify([point(1, 10), { ts: "x" }, null]);
    expect(parseStoredBandwidthSamples(raw)).toEqual([point(1, 10)]);
  });
});

describe("appendBandwidthSample", () => {
  it("appends active traffic and trims to the cap", () => {
    const samples = [point(1, 1), point(2, 2)];
    expect(appendBandwidthSample(samples, point(3, 3), 3).map((s) => s.ts)).toEqual([1, 2, 3]);
    expect(appendBandwidthSample(samples, point(3, 3), 2).map((s) => s.ts)).toEqual([2, 3]);
  });

  it("skips a repeated idle sample but keeps the first zero", () => {
    const idle = point(1, 0);
    const afterZero = appendBandwidthSample([idle], point(2, 0));
    expect(afterZero).toEqual([idle]);
    expect(appendBandwidthSample([], idle)).toEqual([idle]);
    expect(appendBandwidthSample([idle], point(2, 5))).toHaveLength(2);
  });
});

/**
 * The sampler is module-level, so each sampling test imports a fresh copy after
 * resetting the module registry. It is driven by a 1 Hz interval, so these use
 * fake timers and assert only what the chart can observe: the sample window.
 */
async function loadStoreFresh() {
  vi.resetModules();
  return import("./bandwidthHistoryStore");
}

describe("bandwidthHistoryStore sampling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  it("stops sampling once a transfer has been idle for a tick", async () => {
    const store = await loadStoreFresh();
    store.startBandwidthSampling();
    store.setBandwidthSpeeds(0, 0);

    // First tick appends the zero point, second tick sees an idle duplicate and
    // suspends the sampler.
    vi.advanceTimersByTime(1000);
    expect(store.getBandwidthSamples()).toHaveLength(1);
    vi.advanceTimersByTime(1000);

    // No further wake-ups: five seconds later the window has not grown.
    vi.advanceTimersByTime(5000);
    expect(store.getBandwidthSamples()).toHaveLength(1);
  });

  it("resumes as soon as a transfer reports bytes again", async () => {
    const store = await loadStoreFresh();
    store.startBandwidthSampling();
    store.setBandwidthSpeeds(0, 0);
    vi.advanceTimersByTime(2000);
    const idleLength = store.getBandwidthSamples().length;

    store.setBandwidthSpeeds(1024, 0);
    vi.advanceTimersByTime(1000);

    const samples = store.getBandwidthSamples();
    expect(samples.length).toBe(idleLength + 1);
    expect(samples[samples.length - 1].down).toBe(1024);
  });
});
