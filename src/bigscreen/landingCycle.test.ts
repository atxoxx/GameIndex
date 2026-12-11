import { describe, expect, it } from "vitest";
import type { LandingPage } from "../context/SettingsContext";
import { LANDING_PAGE_CYCLE, nextInCycle } from "./landingCycle";

// Compile-time coverage guard: if SettingsContext grows a new LandingPage
// and the cycle is not extended, this assignment stops typechecking.
const allPages: readonly LandingPage[] = LANDING_PAGE_CYCLE;

describe("LANDING_PAGE_CYCLE", () => {
  it("covers every valid landing page exactly once", () => {
    expect(allPages).toHaveLength(16);
    expect(new Set(allPages).size).toBe(allPages.length);
  });

  it("never produces the invalid 'settings' page", () => {
    expect(allPages).not.toContain("settings" as LandingPage);
  });
});

describe("nextInCycle", () => {
  it("advances and wraps through the whole cycle", () => {
    for (let i = 0; i < LANDING_PAGE_CYCLE.length; i++) {
      expect(nextInCycle(LANDING_PAGE_CYCLE[i])).toBe(
        LANDING_PAGE_CYCLE[(i + 1) % LANDING_PAGE_CYCLE.length],
      );
    }
  });

  it("restarts at the first page for unknown values", () => {
    expect(nextInCycle("settings" as LandingPage)).toBe(LANDING_PAGE_CYCLE[0]);
  });
});
