import { describe, expect, it } from "vitest";
import { RendererRecoveryGuard, recoveryBlocker } from "./rendererRecovery";

describe("RendererRecoveryGuard", () => {
  it("allows a first recovery and then respects the cooldown", () => {
    const guard = new RendererRecoveryGuard({
      cooldownMs: 10_000,
      maxAttempts: 2,
      windowMs: 60_000,
    });
    expect(guard.canRecover(1_000)).toBe(true);
    guard.record(1_000);
    expect(guard.used).toBe(1);

    expect(guard.canRecover(5_000)).toBe(false);
    expect(guard.canRecover(11_000)).toBe(true);
  });

  it("never recovers more than maxAttempts inside the window", () => {
    const guard = new RendererRecoveryGuard({
      cooldownMs: 1_000,
      maxAttempts: 1,
      windowMs: 5_000,
    });
    expect(guard.canRecover(0)).toBe(true);
    guard.record(0);

    // Cooldown has passed but the attempt budget is exhausted.
    expect(guard.canRecover(2_000)).toBe(false);
    // After the sliding window forgets the attempt, recovery is allowed again.
    expect(guard.canRecover(6_000)).toBe(true);
  });

  it("defaults to two attempts inside the window", () => {
    const guard = new RendererRecoveryGuard();
    expect(guard.canRecover(0)).toBe(true);
    guard.record(0);
    // Cooldown elapsed, budget still open.
    expect(guard.canRecover(60_000)).toBe(true);
    guard.record(60_000);
    // Both attempts used: a crash loop must not turn into a reload loop.
    expect(guard.canRecover(120_000)).toBe(false);
  });
});

describe("recoveryBlocker", () => {
  it("permits recovery when the app is not quitting", () => {
    expect(recoveryBlocker({ quitting: false })).toBeNull();
  });

  it("refuses while the app is quitting", () => {
    expect(recoveryBlocker({ quitting: true })).toMatch(/quitting/);
  });
});
