import { describe, it, expect, afterEach, vi } from "vitest";
import {
  MINIMIZE_ON_LAUNCH_KEY,
  SPLASH_ENABLED_KEY,
  isMinimizeOnLaunchEnabled,
  isSplashEnabled,
} from "./SplashContext";

describe("isSplashEnabled", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("defaults to enabled when nothing is stored", () => {
    expect(isSplashEnabled()).toBe(true);
  });

  it("is disabled only when explicitly stored as false", () => {
    localStorage.setItem(SPLASH_ENABLED_KEY, "false");
    expect(isSplashEnabled()).toBe(false);
  });

  it("stays enabled for any other stored value", () => {
    localStorage.setItem(SPLASH_ENABLED_KEY, "true");
    expect(isSplashEnabled()).toBe(true);
  });

  it("falls back to enabled when storage access throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage blocked");
      },
    });
    expect(isSplashEnabled()).toBe(true);
  });
});

describe("isMinimizeOnLaunchEnabled", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("defaults to inline (false) when nothing is stored", () => {
    expect(isMinimizeOnLaunchEnabled()).toBe(false);
  });

  it("is enabled only for the exact stored true value", () => {
    localStorage.setItem(MINIMIZE_ON_LAUNCH_KEY, "true");
    expect(isMinimizeOnLaunchEnabled()).toBe(true);
    localStorage.setItem(MINIMIZE_ON_LAUNCH_KEY, "1");
    expect(isMinimizeOnLaunchEnabled()).toBe(false);
  });

  it("falls back to inline when storage access throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage blocked");
      },
    });
    expect(isMinimizeOnLaunchEnabled()).toBe(false);
  });
});
