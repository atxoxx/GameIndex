import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (file: string) => `giasset://local/${file}`,
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

import { useMediaFallbackSrc } from "./useMediaFallbackSrc";

const CAPTURE = "C:/captures/shot.png";

beforeEach(() => {
  mocks.invoke.mockReset();
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: vi.fn(() => "blob:thumb"),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useMediaFallbackSrc thumbnail option", () => {
  it("shows the bounded derivative without touching the original", async () => {
    mocks.invoke.mockResolvedValue("C:/userData/capture-thumbs/abc.png");

    const { result } = renderHook(() => useMediaFallbackSrc(CAPTURE, { thumbnail: true }));

    await waitFor(() =>
      expect(result.current.src).toBe("giasset://local/C:/userData/capture-thumbs/abc.png"),
    );
    expect(mocks.invoke).toHaveBeenCalledWith("media_thumbnail_path", {
      filePath: CAPTURE,
    });
  });

  it("falls back to the original when no derivative can be built", async () => {
    mocks.invoke.mockResolvedValue(null);

    const { result } = renderHook(() => useMediaFallbackSrc(CAPTURE, { thumbnail: true }));

    await waitFor(() => expect(result.current.src).toBe(`giasset://local/${CAPTURE}`));
  });

  it("falls back to the original when the derivative request fails", async () => {
    mocks.invoke.mockRejectedValue(new Error("no"));

    const { result } = renderHook(() => useMediaFallbackSrc(CAPTURE, { thumbnail: true }));

    await waitFor(() => expect(result.current.src).toBe(`giasset://local/${CAPTURE}`));
  });

  it("retries the original if the derivative cannot be loaded, then uses bytes", async () => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "media_thumbnail_path") return Promise.resolve("C:/thumbs/abc.png");
      if (command === "read_media_file") return Promise.resolve(new ArrayBuffer(4));
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useMediaFallbackSrc(CAPTURE, { thumbnail: true }));
    await waitFor(() => expect(result.current.src).toBe("giasset://local/C:/thumbs/abc.png"));

    // A broken derivative first shows the original capture…
    act(() => result.current.handleError());
    expect(result.current.src).toBe(`giasset://local/${CAPTURE}`);

    // …and only a failing original pays for the Blob round-trip.
    act(() => result.current.handleError());
    await waitFor(() => expect(result.current.src).toBe("blob:thumb"));
    expect(mocks.invoke).toHaveBeenCalledWith("read_media_file", { filePath: CAPTURE });
  });

  it("does not ask for a derivative for videos", async () => {
    const { result } = renderHook(() =>
      useMediaFallbackSrc("C:/captures/clip.mp4", { thumbnail: true }),
    );

    expect(result.current.src).toBe("giasset://local/C:/captures/clip.mp4");
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("keeps the lightbox path on the original", async () => {
    const { result } = renderHook(() => useMediaFallbackSrc(CAPTURE));

    expect(result.current.src).toBe(`giasset://local/${CAPTURE}`);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
