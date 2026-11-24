import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeMonthlyTrend, computeWeeklyTrend } from "../statsCalculations";
import { deriveSelectedTrend } from "./trends";

vi.mock("../statsCalculations", () => ({
  computeMonthlyTrend: vi.fn(() => [{ label: "Month", minutes: 90, sessions: 1 }]),
  computeWeeklyTrend: vi.fn(() => [{ label: "Now", minutes: 30, sessions: 1 }]),
}));

const monthlyTrend = vi.mocked(computeMonthlyTrend);
const weeklyTrend = vi.mocked(computeWeeklyTrend);

describe("selected Insights trend", () => {
  beforeEach(() => {
    monthlyTrend.mockClear();
    weeklyTrend.mockClear();
  });

  it("derives only six months for the default horizon", () => {
    expect(deriveSelectedTrend([], "6m", "en")).toEqual({
      data: [1.5],
      labels: ["Month"],
      color: "var(--color-accent)",
    });
    expect(monthlyTrend).toHaveBeenCalledWith([], 6, "en");
    expect(weeklyTrend).not.toHaveBeenCalled();
  });

  it("derives only twelve months when selected", () => {
    expect(deriveSelectedTrend([], "12m", "de").data).toEqual([1.5]);
    expect(monthlyTrend).toHaveBeenCalledWith([], 12, "de");
    expect(weeklyTrend).not.toHaveBeenCalled();
  });

  it("derives only eight weeks when selected", () => {
    expect(deriveSelectedTrend([], "8w")).toEqual({
      data: [0.5],
      labels: ["Now"],
      color: "var(--color-success)",
    });
    expect(weeklyTrend).toHaveBeenCalledWith([], 8);
    expect(monthlyTrend).not.toHaveBeenCalled();
  });
});
