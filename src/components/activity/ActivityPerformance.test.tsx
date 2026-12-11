import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ActivityPerformance } from "./ActivityPerformance";
import type { Game, GameSession, SessionMetrics } from "../../types/game";

const { ensureSamplesFor } = vi.hoisted(() => ({
  ensureSamplesFor: vi.fn<(sessionIds: string[]) => Promise<void>>(),
}));

vi.mock("../../context/ActivityContext", () => ({
  useActivity: () => ({
    totalRamGb: 16,
    selectedGpu: null,
    ensureSamplesFor,
  }),
}));

vi.mock("../../context/SettingsContext", () => ({
  useSettings: () => ({ tempUnit: "c" }),
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({
    language: "en",
    t: (key: string) => key,
  }),
}));

vi.mock("../../hooks/GamepadProvider", () => ({
  useGamepad: () => ({ registerAction: () => () => {} }),
  useGamepadActions: () => ({ registerAction: () => () => {} }),
}));

const measuredRange = {
  startDate: "2026-11-01",
  endDate: "2026-11-30",
};

const unmeasuredRange = {
  startDate: "2026-12-01",
  endDate: "2026-12-31",
};

const games: Game[] = [
  {
    id: "game-1",
    name: "Test Game",
    path: "",
    platform: "Steam",
    installed: true,
    playTime: "1h",
    addedAt: 1,
  } as Game,
];

function session(id: string, metrics?: SessionMetrics): GameSession {
  return {
    id,
    gameId: "game-1",
    gameName: "Test Game",
    date: "2026-11-10T12:00:00.000Z",
    durationMin: 60,
    metrics,
  };
}

const measuredSession = session("measured", {
  avgFps: 60,
  avgCpuUsage: 40,
  avgGpuUsage: 50,
  avgRamUsage: 55,
  avgCpuTemp: 70,
  avgGpuTemp: 75,
  minFps: 45,
  maxFps: 90,
  resolution: "1920x1080",
});

function performanceView(
  sessions: GameSession[],
  range = measuredRange,
) {
  return (
    <ActivityPerformance
      sessions={sessions}
      games={games}
      startDate={range.startDate}
      endDate={range.endDate}
      sourceFilter="all"
    />
  );
}

function expectEmptyPerformance(showRangeHint = false) {
  const emptyState = screen.getByRole("status");
  expect(
    screen.getByRole("heading", { name: "activityPerf.performanceInsights" }),
  ).toBeInTheDocument();
  expect(emptyState).toHaveTextContent("activityPerf.noTelemetry");
  expect(emptyState).toHaveTextContent("activityPerf.enableMonitoringHint");
  expect(document.querySelector(".performance-insights")).toBeNull();
  expect(document.querySelector(".act-empty")).not.toBeNull();
  if (showRangeHint) {
    expect(emptyState).toHaveTextContent("activityPerf.noTelemetryInRange");
  } else {
    expect(emptyState).not.toHaveTextContent("activityPerf.noTelemetryInRange");
  }
}

function expectMeasuredPerformance(container: HTMLElement) {
  expect(container.querySelector(".performance-insights")).not.toBeNull();
  expect(document.querySelector(".act-empty")).toBeNull();
  expect(
    container.querySelector(".act-stat--hero .act-stat__value"),
  ).toHaveTextContent("60");
  expect(screen.getByText("Test Game")).toBeInTheDocument();
  expect(screen.getByText("1920x1080")).toBeInTheDocument();
}

describe("ActivityPerformance hook-order regressions", () => {
  let consoleError: MockInstance<typeof console.error>;

  beforeEach(() => {
    localStorage.clear();
    ensureSamplesFor.mockReset();
    ensureSamplesFor.mockResolvedValue(undefined);
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    const errors = consoleError.mock.calls
      .map((call) => call.map(String).join(" "))
      .join("\n");
    expect(errors).not.toMatch(
      /Rendered (more|fewer) hooks|change in the order of Hooks/i,
    );
    consoleError.mockRestore();
  });

  it("keeps hook order stable as an empty/loading session list gains telemetry", () => {
    const { container, rerender } = render(performanceView([]));

    expectEmptyPerformance();
    expect(ensureSamplesFor).toHaveBeenLastCalledWith([]);
    const emptyMarkup = container.innerHTML;

    rerender(performanceView([session("loading")]));

    expectEmptyPerformance();
    expect(container.innerHTML).toBe(emptyMarkup);
    expect(ensureSamplesFor).toHaveBeenLastCalledWith(["loading"]);

    rerender(performanceView([measuredSession]));

    expectMeasuredPerformance(container);
    expect(ensureSamplesFor).toHaveBeenLastCalledWith(["measured"]);
  });

  it("keeps hook order stable across measured, unmeasured, and measured ranges", () => {
    const { container, rerender } = render(performanceView([measuredSession]));

    expectMeasuredPerformance(container);
    expect(ensureSamplesFor).toHaveBeenLastCalledWith(["measured"]);
    const measuredMarkup = container.innerHTML;

    rerender(performanceView([measuredSession], unmeasuredRange));

    expectEmptyPerformance(true);
    expect(ensureSamplesFor).toHaveBeenLastCalledWith([]);

    rerender(performanceView([measuredSession], measuredRange));

    expectMeasuredPerformance(container);
    expect(container.innerHTML).toBe(measuredMarkup);
    expect(ensureSamplesFor).toHaveBeenLastCalledWith(["measured"]);
  });
});
