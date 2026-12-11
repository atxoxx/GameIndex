import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TorrentDownload } from "../types/download";
import DownloadPopover from "./DownloadPopover";

const { live } = vi.hoisted(() => ({
  live: {
    activeDownloads: [] as TorrentDownload[],
    completedDownloads: [] as TorrentDownload[],
  },
}));

vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../context/DownloadContext", () => ({
  useDownloadLive: () => live,
  useDownloadActions: () => ({
    pauseDownload: vi.fn(),
    resumeDownload: vi.fn(),
    removeDownload: vi.fn(),
  }),
}));
vi.mock("../context/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({
    // Mirror the real en strings that are asserted on, with {param}
    // interpolation; every other key falls back to the key itself.
    t: (key: string, params?: Record<string, string | number>) =>
      key === "downloads.downloadSpeedAria"
        ? `Download speed: ${params?.speed ?? ""}`
        : key,
    language: "en",
  }),
}));
vi.mock("../hooks/useSizeUnit", () => ({ useSizeUnit: () => ({ unit: "bytes" }) }));
vi.mock("../hooks/useSpeedUnit", () => ({ useSpeedUnit: () => ({ unit: "bytes" }) }));
vi.mock("./ui", () => ({ ConfirmModal: () => null }));

function makeDownload(overrides: Partial<TorrentDownload> = {}): TorrentDownload {
  return {
    id: "dl_1",
    kind: "torrent",
    name: "Example Torrent",
    sourceUri: "magnet:?xt=urn:btih:aaaa",
    savePath: "C:/Downloads",
    downloaded: 250,
    totalSize: 1000,
    progress: 0.25,
    downloadSpeed: 100,
    uploadSpeed: 0,
    peers: 4,
    seeds: 9,
    status: { kind: "downloading" },
    gameId: null,
    sourceName: "Example",
    addedAt: 1_700_000_000,
    files: [],
    ...overrides,
  };
}

function renderPopover() {
  const anchorRef = { current: document.createElement("button") };
  return render(<DownloadPopover open onClose={vi.fn()} anchorRef={anchorRef} />);
}

describe("DownloadPopover progress", () => {
  beforeEach(() => {
    live.activeDownloads = [makeDownload()];
    live.completedDownloads = [];
  });

  it("scales fractional progress and updates live telemetry", () => {
    const { container, rerender } = renderPopover();
    const fill = container.querySelector(".dl-progress-card-fill");

    expect(fill).toHaveStyle({ width: "25%" });
    expect(screen.getByText("25%")).toBeInTheDocument();
    expect(screen.getByLabelText("Download speed: 100 B/s")).toBeInTheDocument();

    live.activeDownloads = [
      makeDownload({ downloaded: 500, progress: 0.5, downloadSpeed: 200 }),
    ];
    rerender(<DownloadPopover open onClose={vi.fn()} anchorRef={{ current: document.createElement("button") }} />);

    expect(container.querySelector(".dl-progress-card-fill")).toHaveStyle({ width: "50%" });
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByLabelText("Download speed: 200 B/s")).toBeInTheDocument();
  });
});
