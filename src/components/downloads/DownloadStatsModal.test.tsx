import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DownloadHistory } from "../../types/download";
import { formatBytesPerSecond } from "../../types/download";
import DownloadStatsModal from "./DownloadStatsModal";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../../hooks/useSizeUnit", () => ({
  useSizeUnit: () => ({ unit: "bytes", setUnit: vi.fn() }),
}));
vi.mock("../../hooks/useSpeedUnit", () => ({
  useSpeedUnit: () => ({ unit: "bytes", setUnit: vi.fn() }),
}));
// The reset confirmation pulls in the gamepad focus tree; the table under
// test never opens it.
vi.mock("../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui")>();
  return { ...actual, ConfirmModal: () => null };
});

function historyRow(overrides: Partial<DownloadHistory> = {}): DownloadHistory {
  return {
    id: 1,
    downloadId: "dl-1",
    kind: "torrent",
    name: "Completed mod pack",
    sourceName: "Steam Workshop",
    savePath: "D:/Downloads",
    downloaded: 100 * 1024 * 1024,
    totalSize: 100 * 1024 * 1024,
    status: { kind: "completed" },
    debridCached: null,
    autoExtract: null,
    extracted: null,
    addedAt: 1_700_000_000,
    completedAt: 1_700_000_600,
    peakSpeed: 12 * 1024 * 1024,
    averageSpeed: 5 * 1024 * 1024,
    peers: 12,
    seeds: 30,
    ...overrides,
  };
}

function renderModal(history: DownloadHistory[], historyLoading = false) {
  return render(
    <DownloadStatsModal
      open
      onClose={() => {}}
      downloads={[]}
      history={history}
      historyLoading={historyLoading}
      onResetStats={() => {}}
    />,
  );
}

describe("DownloadStatsModal diagnostics", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(cleanup);

  it("keeps average speed, progress and swarm size for history rows", () => {
    renderModal([historyRow()]);

    fireEvent.click(screen.getByText("downloadStats.tabDiagnostics"));

    const expectedAverage = formatBytesPerSecond(5 * 1024 * 1024, "bytes");
    expect(screen.getByText(expectedAverage)).toBeInTheDocument();
    expect(screen.getByText("12 / 30")).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(screen.getByText("downloadStats.historyTag")).toBeInTheDocument();

    // The history row is not missing from the table: one body row plus the header.
    expect(document.querySelectorAll(".dsm-table tbody tr")).toHaveLength(1);
  });

  it("falls back to peak speed for older history rows without an average", () => {
    renderModal([historyRow({ averageSpeed: undefined })]);

    fireEvent.click(screen.getByText("downloadStats.tabDiagnostics"));

    const expectedFallback = formatBytesPerSecond(12 * 1024 * 1024, "bytes");
    expect(screen.getByText(expectedFallback)).toBeInTheDocument();
  });

  it("shows a loading row instead of an empty table while history reloads", () => {
    renderModal([], true);

    fireEvent.click(screen.getByText("downloadStats.tabDiagnostics"));

    expect(screen.getByText("downloadStats.loadingHistory")).toBeInTheDocument();
    expect(screen.queryByText("downloadStats.noMatches")).toBeNull();
  });
});
