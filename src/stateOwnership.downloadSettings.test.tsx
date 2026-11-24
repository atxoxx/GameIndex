import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { DownloadProvider, useDownloads } from "./context/DownloadContext";

/**
 * Regression for BUG B: every engine-affecting download setting must be
 * PULLED from the main-process owner on startup, with no conflicting PUSH
 * from localStorage. This test supplies a distinctive main snapshot and
 * asserts the renderer adopts it without ever writing those settings back
 * during boot.
 */
const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("./context/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("./context/LanguageContext", () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
vi.mock("./utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    task();
    return () => {};
  },
}));

const SNAPSHOT = {
  settings: {
    multiConnection: false,
    segmentCount: 11,
    installerOptIn: true,
    postActions: [],
  },
  scheduler: {
    enabled: true,
    windowEnabled: false,
    windowStart: "00:00",
    windowEnd: "00:00",
    days: [true, true, true, true, true, false, false],
    maxConcurrent: 7,
    autoStartQueued: false,
    pauseOutsideWindow: false,
    pauseOnGame: false,
    bandwidthRules: [],
  },
  seedAfterComplete: true,
  seedRatioLimit: 2.5,
  seedTimeLimitMinutes: 33,
  speedLimits: { downloadKbps: 777, uploadKbps: 0, disableUpload: true },
  transportUtp: true,
  debridProvider: "alldebrid",
};

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "download_get_all_settings") return SNAPSHOT;
    if (cmd === "torrent_get_all") return [];
    if (cmd === "download_history_get") return [];
    return undefined;
  });
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <DownloadProvider>{children}</DownloadProvider>
);

describe("download settings single ownership", () => {
  it("pulls every engine setting from main and pushes none of them on startup", async () => {
    const { result } = renderHook(() => useDownloads(), { wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));
    await waitFor(() => expect(result.current.debridProvider).toBe("alldebrid"));

    expect(invokeMock).toHaveBeenCalledWith("download_get_all_settings");
    expect(result.current.speedLimits).toEqual({
      downloadEnabled: true,
      downloadValue: 777,
      uploadEnabled: false,
      uploadValue: 0,
      disableUpload: true,
    });
    expect(result.current.seedAfterComplete).toBe(true);
    expect(result.current.seedLimits).toEqual({ ratio: 2.5, minutes: 33 });
    expect(result.current.transportUtp).toBe(true);
    expect(result.current.schedulerConfig.maxConcurrent).toBe(7);
    expect(result.current.downloadSettings.segmentCount).toBe(11);

    for (const cmd of [
      "torrent_set_speed_limits",
      "download_set_seed_config",
      "download_set_seed_limits",
      "download_set_debrid_config",
    ]) {
      expect(invokeMock.mock.calls.some(([name]) => name === cmd)).toBe(false);
    }
  });
});
