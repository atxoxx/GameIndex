import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLinuxTelemetryCache, sampleLinux } from "./linux";

/**
 * The overlay samples Linux telemetry up to four times a second. Directory
 * discovery (`readdirSync`/`statSync`) is the expensive blocking part and must
 * not repeat on every sample; the small numeric reads must still be fresh.
 */
describe("Linux telemetry caching", () => {
  let tempInput = "55000";

  beforeEach(() => {
    tempInput = "55000";
    resetLinuxTelemetryCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetLinuxTelemetryCache();
  });

  it("caches sysfs/CSV discovery but refreshes numeric sensor values", () => {
    // path.join emits "\\" on Windows even for sysfs paths, so normalise.
    const norm = (value: unknown): string => String(value).replace(/\\/g, "/");

    const readdir = vi
      .spyOn(fs, "readdirSync")
      .mockImplementation(((dir: fs.PathLike) => {
        if (norm(dir) === "/sys/class/hwmon") return ["hwmon0"];
        if (norm(dir) === "/sys/class/hwmon/hwmon0") return ["temp1_input"];
        return [];
      }) as never);
    const stat = vi
      .spyOn(fs, "statSync")
      .mockImplementation((() => ({ isDirectory: () => true })) as never);
    vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathLike) => {
      const path = norm(file);
      if (path === "/sys/class/hwmon/hwmon0/name") return "coretemp";
      if (path === "/sys/class/hwmon/hwmon0/temp1_input") return tempInput;
      if (path.endsWith("_label")) return "Tdie";
      return "";
    }) as never);
    vi.spyOn(fs, "existsSync").mockReturnValue(false);

    const first = sampleLinux("some-game");
    expect(first.cpuTempC).toBe(55);
    const discoveryCallsAfterFirst = readdir.mock.calls.length;
    expect(discoveryCallsAfterFirst).toBeGreaterThan(0);

    // A fresh sample must read the new numeric value from the same cached path
    // without re-walking any directory.
    tempInput = "66000";
    const second = sampleLinux("some-game");
    expect(second.cpuTempC).toBe(66);
    expect(readdir.mock.calls.length).toBe(discoveryCallsAfterFirst);
    expect(stat.mock.calls.length).toBe(1);
  });
});
