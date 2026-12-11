import { describe, it, expect } from "vitest";
import type { DownloadSearchResult } from "../../types/plugins";
import { recommendationScore, rankByRecommendation } from "./ranking";

function match(overrides: Partial<DownloadSearchResult>): DownloadSearchResult {
  return {
    sourceName: "Source",
    sourceId: "s",
    title: "Game",
    fileSize: "10 GB",
    uris: [],
    magnet: null,
    uploadDate: null,
    matchScore: 0.8,
    isNew: false,
    provider: "source",
    ...overrides,
  };
}

describe("recommendationScore", () => {
  it("prefers the higher match score when no other signals exist", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const high = recommendationScore(match({ matchScore: 0.9 }), { now });
    const low = recommendationScore(match({ matchScore: 0.5 }), { now });
    expect(high).toBeGreaterThan(low);
  });

  it("does not penalise results lacking reliability data versus a good source", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const unknown = recommendationScore(match({}), { now, reliability: null });
    const good = recommendationScore(match({}), { now, reliability: 1 });
    expect(unknown).toBeLessThan(good);
    expect(unknown).toBeCloseTo(0.8, 5);
  });

  it("penalises a known-bad source below an unknown one", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const unknown = recommendationScore(match({}), { now, reliability: null });
    const bad = recommendationScore(match({}), { now, reliability: 0 });
    expect(bad).toBeLessThan(unknown);
  });

  it("rewards healthy swarms and recent uploads", () => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    const plain = recommendationScore(match({}), { now });
    const healthy = recommendationScore(
      match({ seeds: 40, peers: 10, uploadDate: "2026-05-30T00:00:00Z" }),
      { now },
    );
    expect(healthy).toBeGreaterThan(plain);
  });

  it("applies a small bonus for verified results", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const base = recommendationScore(match({}), { now });
    const verified = recommendationScore(match({ verified: true }), { now });
    expect(verified).toBeGreaterThan(base);
  });

  it("does not rank by the year in the title (the backend matchScore already carries it)", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const right = recommendationScore(
      match({ title: "Elden Ring (2022)", seeds: 90 }),
      { now },
    );
    const wrong = recommendationScore(
      match({ title: "Elden Ring (2019) Trainer", seeds: 90 }),
      { now },
    );
    expect(right).toBe(wrong);
    // Same signals either way: match 0.6 * 0.8, swarm saturates at 1 for
    // 90 seeds ((90 * 0.8) / 25 > 1), renormalised over 0.6 + 0.12 = 0.72.
    expect(right).toBeCloseTo((0.6 * 0.8 + 0.12 * 1) / 0.72, 10);
  });

  it("rewards recent uploads independently of swarm health", () => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    const plain = recommendationScore(match({}), { now });
    const recent = recommendationScore(
      match({ uploadDate: "2026-05-30T00:00:00Z" }),
      { now },
    );
    expect(recent).toBeGreaterThan(plain);
  });
});

describe("rankByRecommendation", () => {
  it("orders best-first and keeps ties stable by match score", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const a = match({ title: "A", matchScore: 0.4 });
    const b = match({ title: "B", matchScore: 0.9 });
    const c = match({ title: "C", matchScore: 0.9, seeds: 30 });
    const ranked = rankByRecommendation([a, b, c], () => ({ now }));
    expect(ranked.map((m) => m.title)).toEqual(["C", "B", "A"]);
  });

  it("lets the larger swarm win regardless of the year in the title", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const smallSwarm = match({
      title: "Elden Ring (2022) FitGirl",
      matchScore: 0.95,
      seeds: 8,
    });
    const largeSwarm = match({
      title: "Elden Ring (2019) chiptuneOST",
      matchScore: 0.95,
      seeds: 400,
      peers: 120,
    });
    const ranked = rankByRecommendation(
      [largeSwarm, smallSwarm],
      () => ({ now }),
    );
    expect(ranked[0].title).toContain("(2019)");
    // Both matchScores are 0.95, so the swarm term decides: small swarm is
    // (8 * 0.8) / 25 = 0.256 while the large swarm saturates at 1, giving
    // (0.6 * 0.95 + 0.12 * 0.256) / 0.72 ≈ 0.834 vs
    // (0.6 * 0.95 + 0.12 * 1) / 0.72 ≈ 0.958.
    expect(recommendationScore(largeSwarm, { now })).toBeGreaterThan(
      recommendationScore(smallSwarm, { now }),
    );
  });
});
