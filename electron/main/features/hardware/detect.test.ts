// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The host probe is triggered by the game Overview's system-requirements card
 * on the first game page of a session. It must never run the helper
 * synchronously on the main process thread (an `execFileSync` PowerShell/CIM
 * query froze the whole window), and concurrent callers must share one probe.
 *
 * `execFile` is mocked so the test exercises the detector's contract, not the
 * host's actual hardware.
 */
const { execFileMock } = vi.hoisted(() => ({ execFileMock: vi.fn() }));

vi.mock("node:child_process", () => ({
  execFile: execFileMock,
}));

import { getHardwareSummary, refreshHardware } from "./detect";

beforeEach(() => {
  execFileMock.mockReset();
  execFileMock.mockImplementation(
    (
      _command: string,
      _args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      setTimeout(() => callback(null, "[]", ""), 5);
      return {} as never;
    },
  );
  refreshHardware();
});

describe("getHardwareSummary", () => {
  it("returns a promise instead of blocking on the helper process", async () => {
    const pending = getHardwareSummary();
    // A synchronous probe would have finished (and spawned helpers) before
    // this line; an async one hands control back immediately.
    expect(pending).toBeInstanceOf(Promise);
    expect(execFileMock).toHaveBeenCalled();

    const summary = await pending;
    expect(typeof summary.cpuName).toBe("string");
    expect(typeof summary.ramGb).toBe("number");
    expect(Array.isArray(summary.gpus)).toBe(true);
  });

  it("shares one in-flight detection between concurrent callers", async () => {
    const first = getHardwareSummary();
    const second = getHardwareSummary();

    expect(second).toBe(first);
    await first;

    const callsAfterFirstProbe = execFileMock.mock.calls.length;
    await getHardwareSummary();
    expect(execFileMock.mock.calls.length).toBe(callsAfterFirstProbe);
  });

  it("runs the probe again after refreshHardware()", async () => {
    await getHardwareSummary();
    const before = execFileMock.mock.calls.length;

    refreshHardware();
    const refreshed = getHardwareSummary();
    expect(refreshed).toBeInstanceOf(Promise);
    await refreshed;

    expect(execFileMock.mock.calls.length).toBeGreaterThan(before);
  });
});
