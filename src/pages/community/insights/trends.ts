import { computeMonthlyTrend, computeWeeklyTrend } from "../statsCalculations";
import type { GameSession } from "../statsTypes";

export type TrendHorizon = "6m" | "12m" | "8w";

export interface SelectedTrend {
  data: number[];
  labels: string[];
  color: string;
}

/** Derive only the chart horizon the user selected. */
export function deriveSelectedTrend(
  sessions: GameSession[],
  horizon: TrendHorizon,
  locale?: string,
): SelectedTrend {
  if (horizon === "8w") {
    const weekly = computeWeeklyTrend(sessions, 8);
    return {
      data: weekly.map((week) => Math.round((week.minutes / 60) * 10) / 10),
      labels: weekly.map((week) => week.label),
      color: "var(--color-success)",
    };
  }

  const months = horizon === "12m" ? 12 : 6;
  const monthly = computeMonthlyTrend(sessions, months, locale);
  return {
    data: monthly.map((month) => Math.round((month.minutes / 60) * 10) / 10),
    labels: monthly.map((month) => month.label),
    color: horizon === "12m" ? "var(--color-info)" : "var(--color-accent)",
  };
}
