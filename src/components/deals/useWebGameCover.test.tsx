import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => `giasset://local/${encodeURIComponent(path)}`,
}));

const invokeMock = invoke as unknown as Mock;

const remote = "https://cdn.example.com/cover.jpg";

describe("useWebGameCover", () => {
  beforeEach(() => {
    vi.resetModules();
    invokeMock.mockReset();
  });

  it("paints the remote cover first, then swaps to the cached local file", async () => {
    let resolveInvoke!: (value: string | null) => void;
    invokeMock.mockImplementation(
      () => new Promise<string | null>((resolve) => (resolveInvoke = resolve)),
    );
    const { useWebGameCover } = await import("./useWebGameCover");

    const { result } = renderHook(() => useWebGameCover({ coverUrl: remote }));

    expect(result.current.coverUrl).toBe(remote);
    expect(invokeMock).toHaveBeenCalledWith("cache_webgame_cover", { url: remote });

    await act(async () => {
      resolveInvoke("C:\\cache\\webgames\\cover.webp");
    });

    await waitFor(() => expect(result.current.coverUrl).toContain("giasset://local/"));
    expect(result.current.coverUrl).toBe(
      `giasset://local/${encodeURIComponent("C:\\cache\\webgames\\cover.webp")}`,
    );
  });

  it("keeps the remote cover when the cache command fails", async () => {
    invokeMock.mockRejectedValue(new Error("command not available"));
    const { useWebGameCover, requestWebGameCover } = await import("./useWebGameCover");

    const { result } = renderHook(() => useWebGameCover({ coverUrl: remote }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    expect(result.current.coverUrl).toBe(remote);

    // A rejection is not remembered: a later request retries instead of
    // pinning the failure for the rest of the session.
    invokeMock.mockResolvedValue(null);
    await requestWebGameCover(remote);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("answers a repeated URL from the LRU without another IPC call", async () => {
    invokeMock.mockResolvedValue("C:\\cache\\cover.webp");
    const { requestWebGameCover } = await import("./useWebGameCover");

    const first = await requestWebGameCover(remote);
    const second = await requestWebGameCover(remote);

    expect(first).toBe(second);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("never runs more than four cache commands at once", async () => {
    const resolvers: Array<(value: string | null) => void> = [];
    invokeMock.mockImplementation(
      () => new Promise<string | null>((resolve) => resolvers.push(resolve)),
    );
    const { requestWebGameCover } = await import("./useWebGameCover");

    const urls = ["a", "b", "c", "d", "e", "f"].map(
      (name) => `https://cdn.example.com/${name}.jpg`,
    );
    const requests = urls.map((url) => requestWebGameCover(url));

    expect(invokeMock).toHaveBeenCalledTimes(4);

    let remaining = urls.length;
    while (remaining > 0) {
      const batch = resolvers.splice(0, resolvers.length);
      remaining -= batch.length;
      await act(async () => {
        batch.forEach((resolve, index) => resolve(`C:\\cache\\${index}.webp`));
      });
    }

    const results = await Promise.all(requests);
    expect(results.every((entry) => typeof entry === "string")).toBe(true);
    expect(invokeMock).toHaveBeenCalledTimes(urls.length);
  });
});
