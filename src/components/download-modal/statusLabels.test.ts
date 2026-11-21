import { describe, expect, it } from "vitest";
import {
  HIGH_MATCH_SCORE,
  STRONG_MATCH_SCORE,
  cacheStatusLabelKey,
  formatMatchPercent,
  isHighConfidence,
  isStrongMatch,
  isWeakMatch,
  matchTier,
  matchTierLabelKey,
} from "./statusLabels";

describe("match confidence", () => {
  it("buckets scores into the three shared tiers", () => {
    expect(matchTier(1)).toBe("high");
    expect(matchTier(HIGH_MATCH_SCORE)).toBe("high");
    expect(matchTier(0.79)).toBe("partial");
    expect(matchTier(STRONG_MATCH_SCORE)).toBe("partial");
    expect(matchTier(0.39)).toBe("low");
    expect(matchTier(Number.NaN)).toBe("low");
  });

  it("maps each tier to the same label key everywhere", () => {
    expect(matchTierLabelKey(0.9)).toBe("downloadModal.matchHigh");
    expect(matchTierLabelKey(0.6)).toBe("downloadModal.matchPartial");
    expect(matchTierLabelKey(0.1)).toBe("downloadModal.matchPossible");
  });

  it("treats the same score as high confidence in every caller", () => {
    expect(isHighConfidence(HIGH_MATCH_SCORE)).toBe(true);
    expect(isHighConfidence(HIGH_MATCH_SCORE - 0.01)).toBe(false);
  });

  it("keeps plugin results even below the strong cutoff", () => {
    expect(isStrongMatch({ matchScore: 0.2 })).toBe(false);
    expect(isStrongMatch({ matchScore: 0.2, provider: "plugin" })).toBe(true);
    expect(isWeakMatch({ matchScore: 0.2 })).toBe(true);
    expect(isWeakMatch({ matchScore: 0.2, provider: "plugin" })).toBe(false);
  });

  it("formats and clamps percentages", () => {
    expect(formatMatchPercent(0.87)).toBe("87%");
    expect(formatMatchPercent(1.4)).toBe("100%");
    expect(formatMatchPercent(-1)).toBe("0%");
    expect(formatMatchPercent(Number.NaN)).toBe("0%");
  });
});

describe("cache wording", () => {
  it("shares the long sentence keys", () => {
    expect(cacheStatusLabelKey("cached")).toBe("downloadModal.cacheCached");
    expect(cacheStatusLabelKey("uncached")).toBe("downloadModal.cacheUncached");
    expect(cacheStatusLabelKey("checking")).toBe("downloadModal.cacheChecking");
    expect(cacheStatusLabelKey("error")).toBe("downloadModal.cacheError");
    expect(cacheStatusLabelKey("idle")).toBe("downloadModal.cacheError");
  });

  it("shares the short badge keys", () => {
    expect(cacheStatusLabelKey("cached", "short")).toBe("downloadModal.rowCacheCached");
    expect(cacheStatusLabelKey("uncached", "short")).toBe("downloadModal.rowCacheUncached");
    expect(cacheStatusLabelKey("checking", "short")).toBe("downloadModal.rowCacheChecking");
  });
});
