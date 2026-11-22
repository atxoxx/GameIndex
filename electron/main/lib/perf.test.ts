import { describe, expect, it } from "vitest";
import {
  SLOW_COMMAND_THRESHOLD_MS,
  formatSlowCommand,
  isSlowCommand,
  perfDiagnosticsEnabled,
} from "./perf";

describe("slow-command diagnostics", () => {
  it("treats the threshold and anything above it as slow", () => {
    expect(isSlowCommand(SLOW_COMMAND_THRESHOLD_MS - 0.1)).toBe(false);
    expect(isSlowCommand(SLOW_COMMAND_THRESHOLD_MS)).toBe(true);
    expect(isSlowCommand(1200)).toBe(true);
    expect(isSlowCommand(Number.NaN)).toBe(false);
  });

  it("formats a success report with the command and rounded milliseconds", () => {
    expect(formatSlowCommand({ cmd: "load_games", ms: 123.456, ok: true })).toBe(
      '[perf] "load_games" took 123.5 ms on the main process',
    );
  });

  it("marks a failing handler without hiding the timing", () => {
    expect(formatSlowCommand({ cmd: "measure_path_size", ms: 60, ok: false })).toBe(
      '[perf] "measure_path_size" took 60.0 ms on the main process before failing',
    );
  });

  it("warns in a dev build and stays quiet in a packaged one", () => {
    expect(perfDiagnosticsEnabled({}, false)).toBe(true);
    expect(perfDiagnosticsEnabled({}, true)).toBe(false);
  });

  it("lets a packaged build opt in through GAMEINDEX_PERF=1", () => {
    expect(perfDiagnosticsEnabled({ GAMEINDEX_PERF: "1" }, true)).toBe(true);
    expect(perfDiagnosticsEnabled({ GAMEINDEX_PERF: "0" }, true)).toBe(false);
  });
});
