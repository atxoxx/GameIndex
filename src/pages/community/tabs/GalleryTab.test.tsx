import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { GalleryTab } from "./GalleryTab";
import { loadCaptureCount, saveScreenshotCache } from "../statsStorage";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../gallery/AlbumCover", () => ({ AlbumCover: () => null }));
vi.mock("../../../components/ui/ConfirmModal", () => ({ ConfirmModal: () => null }));

const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Gallery cached visibility", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps cached albums visible behind a small background refresh indicator", async () => {
    saveScreenshotCache([
      {
        key: "steam-1",
        gameName: "Cached Game",
        folderPath: "C:/captures",
        screenshots: [{ path: "C:/captures/one.png", modifiedAt: 1 }],
      },
    ]);
    const detection = deferred<unknown[]>();
    invokeMock.mockImplementation((command: string) =>
      command === "detect_system_screenshot_folders"
        ? Promise.resolve([])
        : detection.promise
    );

    const { container } = render(
      <GalleryTab games={[]} range="all" onCountChange={() => {}} />
    );

    expect(screen.getByText("Cached Game")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "community.detecting" })).toBeInTheDocument();
    expect(container.querySelector(".profile-gallery__skeleton")).toBeNull();
    expect(loadCaptureCount()).toBe(1);

    await act(async () => {
      detection.resolve([]);
    });
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "community.detecting" })).toBeNull()
    );
    expect(screen.getByText("Cached Game")).toBeInTheDocument();
  });
});
