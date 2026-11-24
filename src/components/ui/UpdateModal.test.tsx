import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  showModal: true,
  status: "available",
  setShowModal: vi.fn(),
}));

vi.mock("../../context/UpdateContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../context/UpdateContext")>();
  return {
    ...actual,
    useUpdate: () => ({
      installMode: "dev",
      showModal: h.showModal,
      setShowModal: h.setShowModal,
      status: h.status,
      updateInfo: null,
      error: null,
      progress: {
        downloaded: 0,
        total: 0,
        percent: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
      },
      checkForUpdates: vi.fn(),
      installUpdate: vi.fn(),
      applyUpdate: vi.fn(),
      cancelDownload: vi.fn(),
      skipVersion: vi.fn(),
      snoozeUpdate: vi.fn(),
    }),
  };
});
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("./ReleaseNotesView", () => ({ ReleaseNotesView: () => null }));

import { UpdateModal } from "./UpdateModal";

describe("UpdateModal Escape lifecycle", () => {
  beforeEach(() => {
    h.showModal = true;
    h.status = "available";
    h.setShowModal.mockReset();
  });

  afterEach(() => cleanup());

  it("closes a dismissible visible modal on Escape", () => {
    render(<UpdateModal />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(h.setShowModal).toHaveBeenCalledWith(false);
  });

  it("does not dismiss an in-flight download on Escape", () => {
    h.status = "downloading";
    render(<UpdateModal />);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(h.setShowModal).not.toHaveBeenCalled();
  });

  it("removes its Escape listener when unmounted", () => {
    const { unmount } = render(<UpdateModal />);
    unmount();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(h.setShowModal).not.toHaveBeenCalled();
  });
});
