import { afterEach, describe, expect, it, vi } from "vitest";
import {
  initialServiceHealthState,
  probeWithTimeout,
  serviceHealthReducer,
  shouldShowHealthBanner,
  type ServiceHealthState,
} from "./ServiceHealthContext";

const CHECKING: ServiceHealthState = { online: true, backend: "checking" };

afterEach(() => {
  vi.useRealTimers();
});

describe("serviceHealthReducer", () => {
  it("keeps the first silent check out of the banner", () => {
    const state = initialServiceHealthState(true);
    expect(state.backend).toBe("checking");
    expect(state.lastCheckedAt).toBeUndefined();
    expect(shouldShowHealthBanner(state)).toBe(false);
  });

  it("shows the banner when the OS reports offline", () => {
    expect(shouldShowHealthBanner({ online: false, backend: "ok" })).toBe(true);
    expect(shouldShowHealthBanner({ online: false, backend: "checking" })).toBe(true);
  });

  it("shows the banner after a failed probe and hides it after recovery", () => {
    const down = serviceHealthReducer(CHECKING, {
      type: "check-failed",
      at: 1_000,
    });
    expect(down).toEqual({ online: true, backend: "down", lastCheckedAt: 1_000 });
    expect(shouldShowHealthBanner(down)).toBe(true);

    const recovered = serviceHealthReducer(down, {
      type: "check-succeeded",
      at: 2_000,
    });
    expect(recovered).toEqual({ online: true, backend: "ok", lastCheckedAt: 2_000 });
    expect(shouldShowHealthBanner(recovered)).toBe(false);
  });

  it("keeps the banner visible with a checking state during a retry", () => {
    const down = serviceHealthReducer(CHECKING, { type: "check-failed", at: 1_000 });
    const retrying = serviceHealthReducer(down, { type: "check-started" });

    expect(retrying.backend).toBe("checking");
    expect(retrying.lastCheckedAt).toBe(1_000);
    expect(shouldShowHealthBanner(retrying)).toBe(true);

    const failedAgain = serviceHealthReducer(retrying, {
      type: "check-failed",
      at: 2_000,
    });
    expect(failedAgain.backend).toBe("down");
    expect(failedAgain.lastCheckedAt).toBe(2_000);
  });

  it("does not show the banner for a silent re-check while healthy", () => {
    const healthy: ServiceHealthState = { online: true, backend: "ok", lastCheckedAt: 1_000 };
    // Scheduled probes never dispatch `check-started`; the next result simply
    // replaces the timestamp.
    const rechecked = serviceHealthReducer(healthy, {
      type: "check-succeeded",
      at: 31_000,
    });
    expect(rechecked.backend).toBe("ok");
    expect(shouldShowHealthBanner(rechecked)).toBe(false);
  });

  it("toggles connectivity without discarding the backend status", () => {
    const healthy: ServiceHealthState = { online: true, backend: "ok", lastCheckedAt: 5 };
    const offline = serviceHealthReducer(healthy, { type: "connectivity", online: false });
    expect(offline).toEqual({ online: false, backend: "ok", lastCheckedAt: 5 });

    const backOnline = serviceHealthReducer(offline, { type: "connectivity", online: true });
    expect(backOnline).toEqual(healthy);
  });

  it("returns the same object when connectivity or checking did not change", () => {
    expect(
      serviceHealthReducer(CHECKING, { type: "connectivity", online: true }),
    ).toBe(CHECKING);
    expect(serviceHealthReducer(CHECKING, { type: "check-started" })).toBe(CHECKING);
  });
});

describe("probeWithTimeout", () => {
  it("resolves when the probe answers in time", async () => {
    await expect(
      probeWithTimeout(() => Promise.resolve("1.0.0"), 50),
    ).resolves.toBeUndefined();
  });

  it("propagates a probe rejection", async () => {
    await expect(
      probeWithTimeout(() => Promise.reject(new Error("ipc closed")), 50),
    ).rejects.toThrow("ipc closed");
  });

  it("rejects with a timeout when the probe never answers", async () => {
    vi.useFakeTimers();
    const pending = probeWithTimeout(() => new Promise<string>(() => {}), 8_000);
    const assertion = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(8_000);
    await assertion;
  });

  it("ignores a late answer after timing out", async () => {
    vi.useFakeTimers();
    let resolveProbe: (value: string) => void = () => {};
    const pending = probeWithTimeout(
      () => new Promise<string>((resolve) => { resolveProbe = resolve; }),
      1_000,
    );
    const assertion = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
    resolveProbe("late");
    await Promise.resolve();
  });
});
