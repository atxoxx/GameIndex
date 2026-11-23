import { describe, expect, it } from "vitest";

import {
  WEB_GAME_RATE_LIMIT_COOLDOWN_MS,
  isWebGameRateLimitError,
  webGameErrorInfo,
  webGameRetrySeconds,
} from "./webGameErrors";

describe("web-game error parsing", () => {
  it("detects the portal rate-limit wording and starts a cooldown", () => {
    const now = 1_000_000;
    const info = webGameErrorInfo("429 Too Many Requests: rate-limited by portal", "fallback", now);
    expect(info.rateLimited).toBe(true);
    expect(info.retryAt).toBe(now + WEB_GAME_RATE_LIMIT_COOLDOWN_MS);
    expect(info.message).toContain("rate-limited");
  });

  it("accepts rate limit with and without the hyphen", () => {
    expect(isWebGameRateLimitError("rate limit exceeded")).toBe(true);
    expect(isWebGameRateLimitError("Rate-Limit hit")).toBe(true);
    expect(isWebGameRateLimitError("ratelimit")).toBe(true);
    expect(isWebGameRateLimitError("connection refused")).toBe(false);
  });

  it("keeps non-rate-limit failures on the generic path", () => {
    const info = webGameErrorInfo(new Error("socket hang up"), "fallback");
    expect(info.rateLimited).toBe(false);
    expect(info.retryAt).toBeNull();
    expect(info.message).toBe("socket hang up");
  });

  it("falls back when the thrown value has no message", () => {
    expect(webGameErrorInfo({}, "Could not load").message).toBe("Could not load");
  });

  it("counts the cooldown down in whole seconds and clamps at zero", () => {
    const now = 5_000;
    expect(webGameRetrySeconds(now + 60_000, now)).toBe(60);
    expect(webGameRetrySeconds(now + 1, now)).toBe(1);
    expect(webGameRetrySeconds(now - 10, now)).toBe(0);
    expect(webGameRetrySeconds(null, now)).toBe(0);
    expect(webGameRetrySeconds(Number.NaN, now)).toBe(0);
  });
});
