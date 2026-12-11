import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  showAdvanced: true,
  showToast: vi.fn(),
  t: (key: string) => key,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: h.listen }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: h.t }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: h.showToast }),
}));
vi.mock("./SettingsUiContext", () => ({
  useSettingsUi: () => ({ showAdvanced: h.showAdvanced }),
}));

import { DEFAULT_OVERLAY_SETTINGS } from "../../context/OverlayContext";
import OverlayTab from "./OverlayTab";

const ESSENTIAL_SECTIONS = [
  "settings.overlay.sectionQuickStart",
  "settings.overlay.sectionAppearance",
  "settings.overlay.sectionWidgets",
  "settings.overlay.sectionCaptureBasics",
];

// The former standalone accessibility section no longer exists (its
// reduce-effects / high-contrast / text-scale controls now live in the
// Appearance section); behavior + capture-advanced are the advanced
// sections hidden from the essentials view.
const ADVANCED_SECTIONS = [
  "settings.overlay.sectionBehavior",
  "settings.overlay.sectionCaptureAdvanced",
];

describe("OverlayTab information architecture", () => {
  beforeEach(() => {
    h.showAdvanced = true;
    h.showToast.mockReset();
    h.listen.mockReset().mockResolvedValue(() => {});
    h.invoke.mockReset().mockImplementation(async (command: string) => {
      switch (command) {
        case "overlay_get_settings":
          return { ...DEFAULT_OVERLAY_SETTINGS, enabled: true };
        case "capture_list_audio_devices":
          return { output: [], input: [] };
        case "capture_get_engine":
          return {
            supported: false,
            backend: null,
            ffmpeg: null,
            ffprobe: null,
            version: null,
            reason: null,
            source: null,
            configuredPath: null,
            managedDir: null,
            canInstall: false,
            platform: "windows",
            installing: false,
            captureExclusion: false,
            systemAudio: false,
            hardwareEncoder: null,
            updateAvailable: false,
          };
        case "overlay_capabilities":
          return null;
        case "overlay_native_blur_supported":
          return false;
        default:
          return null;
      }
    });
  });

  afterEach(() => cleanup());

  it("shows the guided setup sections and preserves advanced sections", async () => {
    render(<OverlayTab />);

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "settings.overlay.sectionQuickStart" }),
      ).toBeInTheDocument(),
    );

    for (const name of [...ESSENTIAL_SECTIONS, ...ADVANCED_SECTIONS]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    expect(document.querySelectorAll("#overlay-general")).toHaveLength(1);
    expect(document.querySelectorAll("#overlay-appearance")).toHaveLength(1);
    expect(document.querySelectorAll("#overlay-widgets")).toHaveLength(1);
    expect(document.querySelectorAll("#overlay-capture")).toHaveLength(1);
    expect(document.getElementById("setting-overlay-enabled")).not.toBeNull();
    expect(document.getElementById("setting-overlay-hotkey")).not.toBeNull();
    expect(document.getElementById("setting-screenshot-hotkey")).not.toBeNull();
    expect(document.getElementById("setting-video-hotkey")).not.toBeNull();
    expect(screen.getByText("settings.overlay.statusEnabled")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "settings.overlay.enable" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "overlay.metric.fps" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("settings.overlay.screenshotFolder"),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("settings.overlay.videoFolder"),
    ).toBeInTheDocument();
  });

  it("keeps detailed tuning out of the first-run essentials view", async () => {
    h.showAdvanced = false;
    render(<OverlayTab />);

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "settings.overlay.sectionQuickStart" }),
      ).toBeInTheDocument(),
    );

    for (const name of ESSENTIAL_SECTIONS) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    for (const name of ADVANCED_SECTIONS) {
      expect(screen.queryByRole("heading", { name })).not.toBeInTheDocument();
    }
  });

  it("persists the five-second fade toggle and chosen faded opacity", async () => {
    render(<OverlayTab />);

    const fadeToggle = await screen.findByRole("checkbox", {
      name: "settings.overlay.tickerAutoDim",
    });
    const opacity = screen.getByLabelText("settings.overlay.tickerAutoDimOpacity");
    expect(fadeToggle).not.toBeChecked();
    expect((opacity as HTMLInputElement).value).toBe("0.45");

    fireEvent.click(fadeToggle);
    fireEvent.change(opacity, { target: { value: "0.3" } });

    await waitFor(() =>
      expect(h.invoke).toHaveBeenCalledWith("overlay_save_settings", {
        settings: expect.objectContaining({
          tickerAutoDimSeconds: 5,
          tickerAutoDimOpacity: 0.3,
        }),
      }),
    );
  });
});
