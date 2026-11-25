import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import RecordingWidget from "./RecordingWidget";
import { useOverlay } from "../../../context/OverlayContext";
import { useLanguage } from "../../../context/LanguageContext";
import { makeOverlayValue } from "../overlayTestValue";

vi.mock("../../../context/OverlayContext", () => ({ useOverlay: vi.fn() }));
vi.mock("../../../context/LanguageContext", () => ({ useLanguage: vi.fn() }));

const mockOverlay = vi.mocked(useOverlay);
const mockLanguage = vi.mocked(useLanguage);

describe("RecordingWidget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
