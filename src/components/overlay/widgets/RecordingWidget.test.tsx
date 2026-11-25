import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import RecordingWidget from "./RecordingWidget";
import { useOverlay } from "../../../context/OverlayContext";
import { useLanguage } from "../../../context/LanguageContext";
import { makeOverlayValue } from "../overlayTestValue";

vi.mock("../../../context/OverlayContext", () => ({ useOverlay: vi.fn() }));
vi.mock("../../../context/LanguageContext", () => ({ useLanguage: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));

const mockOverlay = vi.mocked(useOverlay);
const mockLanguage = vi.mocked(useLanguage);
const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;

/** Held open so background probes never resolve into a state update mid-assert. */
function pending(): Promise<never> {
  return new Promise<never>(() => {});
}

describe("RecordingWidget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) =>
      command === "capture_get_clip_thumbnail" ||
      command === "capture_clip_info"
        ? pending()
        : Promise.resolve(undefined),
    );
    mockLanguage.mockReturnValue({
      t: (key: string) => key,
    } as unknown as ReturnType<typeof useLanguage>);
  });

  it("explains that video capture is Windows-only when unsupported", () => {
    mockOverlay.mockReturnValue(makeOverlayValue({ captureSupported: false }));
    render(<RecordingWidget />);
    expect(
      screen.getByText("overlay.recording.unsupported"),
    ).toBeInTheDocument();
  });

  it("starts a recording from the record button", () => {
    const startRecording = vi.fn().mockResolvedValue(undefined);
    mockOverlay.mockReturnValue(
      makeOverlayValue({ captureSupported: true, startRecording }),
    );
    render(<RecordingWidget />);

    fireEvent.click(screen.getByText("overlay.recording.start"));
    expect(startRecording).toHaveBeenCalledTimes(1);
  });

  it("lists recent clips with a delete action", () => {
    mockOverlay.mockReturnValue(
      makeOverlayValue({
        captureSupported: true,
        recentClips: ["C:\\Videos\\Captures\\Game\\Replay_1.mp4"],
      }),
    );
    render(<RecordingWidget />);

    expect(screen.getByText("Replay_1.mp4")).toBeInTheDocument();
    expect(
      screen.getByLabelText("overlay.recording.delete"),
    ).toBeInTheDocument();
  });

  it("opens a clip preview and closes it again", () => {
    mockOverlay.mockReturnValue(
      makeOverlayValue({
        captureSupported: true,
        recentClips: ["C:\\Videos\\Captures\\Game\\Record_1.mp4"],
      }),
    );
    render(<RecordingWidget />);

    fireEvent.click(screen.getByLabelText("overlay.recording.preview"));
    const dialog = screen.getByRole("dialog", { name: "overlay.recording.preview" });
    expect(dialog).toBeInTheDocument();
    // The panel header under the portal is a window drag region; the lightbox
    // must opt out or the OS swallows clicks on its chrome.
    expect(dialog).toHaveAttribute("data-tauri-drag-region", "false");

    fireEvent.click(screen.getByLabelText("overlay.recording.previewClose"));
    expect(
      screen.queryByRole("dialog", { name: "overlay.recording.preview" }),
    ).not.toBeInTheDocument();
  });

  it("closes on a backdrop click but not on a stage click", () => {
    mockOverlay.mockReturnValue(
      makeOverlayValue({
        captureSupported: true,
        recentClips: ["C:\\Videos\\Captures\\Game\\Record_1.mp4"],
      }),
    );
    render(<RecordingWidget />);

    fireEvent.click(screen.getByLabelText("overlay.recording.preview"));
    const dialog = screen.getByRole("dialog", { name: "overlay.recording.preview" });
    const stage = dialog.querySelector(".overlay-screenshot-lightbox__stage");
    expect(stage).not.toBeNull();

    fireEvent.click(stage as Element);
    expect(screen.getByRole("dialog", { name: "overlay.recording.preview" })).toBeInTheDocument();

    fireEvent.click(dialog);
    expect(
      screen.queryByRole("dialog", { name: "overlay.recording.preview" }),
    ).not.toBeInTheDocument();
  });

  it("requests each clip thumbnail once and falls back to the icon", async () => {
    invokeMock.mockImplementation((command: string, args?: { path?: string }) => {
      if (command === "capture_get_clip_thumbnail") {
        const path = args?.path ?? "";
        return Promise.resolve({
          path,
          thumbnail: path.endsWith("A.mp4")
            ? "data:image/jpeg;base64,AAAA"
            : null,
        });
      }
      return pending();
    });
    mockOverlay.mockReturnValue(
      makeOverlayValue({
        captureSupported: true,
        recentClips: ["C:\\Clips\\A.mp4", "C:\\Clips\\B.mp4"],
      }),
    );

    const { container, rerender } = render(<RecordingWidget />);

    await waitFor(() => {
      expect(
        container.querySelectorAll(".overlay-clip-row__thumb img"),
      ).toHaveLength(1);
    });

    const thumbnailCalls = () =>
      invokeMock.mock.calls.filter(
        ([command]) => command === "capture_get_clip_thumbnail",
      ).length;
    expect(thumbnailCalls()).toBe(2);

    // Re-rendering (and the thumbnail completion above) must not re-request.
    rerender(<RecordingWidget />);
    expect(thumbnailCalls()).toBe(2);
  });

  it("sends the selected trim window to the backend", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "capture_get_clip_thumbnail") {
        return pending();
      }
      if (command === "capture_clip_info") {
        return Promise.resolve({
          path: "C:\\Clips\\Record_1.mp4",
          durationMs: 10_000,
          width: 1920,
          height: 1080,
          sizeBytes: 8_000_000,
          createdAt: 1,
        });
      }
      if (command === "capture_trim_clip") {
        return Promise.resolve({
          filePath: "C:\\Clips\\Record_1_trimmed.mp4",
          fileName: "Record_1_trimmed.mp4",
          gameTitle: "Game",
          timestamp: 2,
          durationMs: 4_000,
          width: 1920,
          height: 1080,
          kind: "record",
        });
      }
      return Promise.resolve(undefined);
    });
    mockOverlay.mockReturnValue(
      makeOverlayValue({
        captureSupported: true,
        recentClips: ["C:\\Clips\\Record_1.mp4"],
      }),
    );

    render(<RecordingWidget />);
    fireEvent.click(screen.getByLabelText("overlay.recording.preview"));

    const start = screen.getByLabelText(
      "overlay.recording.trimStart",
    ) as HTMLInputElement;
    const end = screen.getByLabelText(
      "overlay.recording.trimEnd",
    ) as HTMLInputElement;
    await waitFor(() => expect(end).toBeEnabled());

    // 0.1 s steps and a start/end gap floor of 0.25 s.
    fireEvent.change(start, { target: { value: "1" } });
    fireEvent.change(end, { target: { value: "4" } });
    expect(Number(end.value)).toBeGreaterThan(Number(start.value));

    // Dragging the end under the start snaps it to start + 0.25 s.
    fireEvent.change(end, { target: { value: "0.5" } });
    expect(Number(end.value)).toBeCloseTo(1.25, 5);

    fireEvent.change(end, { target: { value: "4" } });
    fireEvent.click(screen.getByLabelText("overlay.recording.trimSave"));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("capture_trim_clip", {
        path: "C:\\Clips\\Record_1.mp4",
        startMs: 1000,
        endMs: 4000,
        reencode: false,
      });
    });
    expect(await screen.findByText("Record_1_trimmed.mp4")).toBeInTheDocument();
  });
});
