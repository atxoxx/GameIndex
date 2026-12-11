import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (file: string) => `giasset://local/${file}`,
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

import {
  clearMediaThumbnailCache,
  useMediaFallbackSrc,
} from "./useMediaFallbackSrc";

beforeEach(() => {
  mocks.invoke.mockReset();
  clearMediaThumbnailCache();
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: vi.fn(() => "blob:thumb"),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  clearMediaThumbnailCache();
  vi.unstubAllGlobals();
});

/** Batch-first mock: `media_thumbnail_paths` answers from the map, anything
 *  else falls through to the singular result value. */
function mockBatch(map: Record<string, string | null>) {
  mocks.invoke.mockImplementation((command: string, args?: { paths?: string[] }) => {
    if (command === "media_thumbnail_paths") {
      const out: Record<string, string | null> = {};
      for (const p of args?.paths ?? []) out[p] = map[p] ?? null;
      return Promise.resolve(out);
    }
    return Promise.resolve(null);
  });
}

describe("useMediaFallbackSrc thumbnail option", () => {
  it("shows the bounded derivative without touching the original", async () => {
    const capture = "C:/captures/shot-a.png";
    mockBatch({ [capture]: "C:/userData/capture-thumbs/abc.png" });

    const { result } = renderHook(() => useMediaFallbackSrc(capture, { thumbnail: true }));

    await waitFor(() =>
      expect(result.current.src).toBe("giasset://local/C:/userData/capture-thumbs/abc.png"),
    );
    expect(mocks.invoke).toHaveBeenCalledWith("media_thumbnail_paths", {
      paths: [capture],
    });
  });

  it("falls back to the singular command when the batch invoke fails", async () => {
    const capture = "C:/captures/shot-b.png";
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "media_thumbnail_paths") return Promise.reject(new Error("unknown command"));
      if (command === "media_thumbnail_path") return Promise.resolve("C:/thumbs/b.png");
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useMediaFallbackSrc(capture, { thumbnail: true }));

    await waitFor(() =>
      expect(result.current.src).toBe("giasset://local/C:/thumbs/b.png"),
    );
    expect(mocks.invoke).toHaveBeenCalledWith("media_thumbnail_path", {
      filePath: capture,
    });
  });

  it("falls back to the original when no derivative can be built", async () => {
    const capture = "C:/captures/shot-c.png";
    mockBatch({});

    const { result } = renderHook(() => useMediaFallbackSrc(capture, { thumbnail: true }));

    await waitFor(() => expect(result.current.src).toBe(`giasset://local/${capture}`));
  });

  it("retries the original if the derivative cannot be loaded, then uses bytes", async () => {
    const capture = "C:/captures/shot-d.png";
    mocks.invoke.mockImplementation((command: string, args?: { paths?: string[] }) => {
      if (command === "media_thumbnail_paths") {
        const out: Record<string, string | null> = {};
        for (const p of args?.paths ?? []) out[p] = "C:/thumbs/d.png";
        return Promise.resolve(out);
      }
      if (command === "read_media_file") return Promise.resolve(new ArrayBuffer(4));
      return Promise.resolve(null);
    });

    const { result } = renderHook(() => useMediaFallbackSrc(capture, { thumbnail: true }));
    await waitFor(() => expect(result.current.src).toBe("giasset://local/C:/thumbs/d.png"));

    // A broken derivative first shows the original capture…
    act(() => result.current.handleError());
    expect(result.current.src).toBe(`giasset://local/${capture}`);

    // …and only a failing original pays for the Blob round-trip.
    act(() => result.current.handleError());
    await waitFor(() => expect(result.current.src).toBe("blob:thumb"));
    expect(mocks.invoke).toHaveBeenCalledWith("read_media_file", { filePath: capture });
  });

  it("streams the original for videos without a poster derivative", async () => {
    const clip = "C:/captures/clip-a.mp4";
    mockBatch({});

    const { result } = renderHook(() =>
      useMediaFallbackSrc(clip, { thumbnail: true }),
    );

    // No placeholder/failed state: the tile streams the original clip with
    // range requests + preload="metadata" so its first frame acts as the
    // poster. `failed` only lands if that original then errors (covered by
    // "never blob-falls-back for video" below).
    await waitFor(() => expect(result.current.src).toBe(`giasset://local/${clip}`));
    expect(result.current.failed).toBe(false);
  });

  it("never blob-falls-back for video", async () => {
    const clip = "C:/captures/clip-b.mp4";
    mockBatch({ [clip]: "C:/thumbs/clip-b.png" });

    const { result } = renderHook(() =>
      useMediaFallbackSrc(clip, { thumbnail: true }),
    );
    await waitFor(() => expect(result.current.src).toBe("giasset://local/C:/thumbs/clip-b.png"));

    act(() => result.current.handleError()); // derivative -> original file URL
    act(() => result.current.handleError()); // original fails -> failed, no blob read
    expect(result.current.failed).toBe(true);
    expect(mocks.invoke).not.toHaveBeenCalledWith("read_media_file", expect.anything());
  });

  it("keeps the lightbox path on the original", async () => {
    const capture = "C:/captures/shot-e.png";
    const { result } = renderHook(() => useMediaFallbackSrc(capture));

    expect(result.current.src).toBe(`giasset://local/${capture}`);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
