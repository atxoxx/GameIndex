import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import type { WebGameSource } from "../../types/webgames";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const invokeMock = invoke as unknown as Mock;

const FEED = {
  games: [
    {
      source: "gx",
      id: "abc",
      slug: "game",
      title: "Game",
      author: null,
      url: "https://gx.games/games/abc/game/",
      coverUrl: null,
      blurb: null,
      genres: [],
      rating: null,
      ratingCount: null,
      plays: null,
      releasedAt: null,
      playable: true,
    },
  ],
  total: 1,
  hasMore: true,
  nextPage: 2,
};

describe("useWebGameFeed", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    invokeMock.mockReset();
  });

  it("does not fetch until the group is opened", async () => {
    const { useWebGameFeed: hook } = await import("./useWebGameFeed");
    renderHook(() => hook("gx", false, "failed"));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("loads the selected portal and appends the next page", async () => {
    const { useWebGameFeed: hook } = await import("./useWebGameFeed");
    invokeMock.mockResolvedValue(FEED);

    const { result } = renderHook(() => hook("gx", true, "failed"));
    await waitFor(() => expect(result.current.games).toHaveLength(1));
    expect(invokeMock).toHaveBeenCalledWith("fetch_webgames", {
      source: "gx",
      query: expect.objectContaining({ sort: "top", page: 1 }),
    });

    await result.current.loadMore();
    expect(invokeMock).toHaveBeenLastCalledWith("fetch_webgames", {
      source: "gx",
      query: expect.objectContaining({ page: 2 }),
    });
  });

  it("sends refresh only on an explicit reload", async () => {
    const { useWebGameFeed: hook } = await import("./useWebGameFeed");
    invokeMock.mockResolvedValue(FEED);

    const { result } = renderHook(() => hook("spawn", true, "failed"));
    await waitFor(() => expect(result.current.games).toHaveLength(1));
    expect(invokeMock).toHaveBeenCalledWith("fetch_webgames", {
      source: "spawn",
      query: expect.objectContaining({ sort: "hot", page: 1 }),
    });
    expect(invokeMock.mock.calls[0][1].query).not.toHaveProperty("refresh");

    act(() => result.current.reload());
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("fetch_webgames", {
        source: "spawn",
        query: expect.objectContaining({ page: 1, refresh: true }),
      }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));

    await result.current.loadMore();
    expect(invokeMock).toHaveBeenLastCalledWith("fetch_webgames", {
      source: "spawn",
      query: expect.objectContaining({ page: 2 }),
    });
    expect(invokeMock.mock.calls.at(-1)?.[1].query).not.toHaveProperty("refresh");
  });

  it("switches portals without keeping the previous portal's rows", async () => {
    const { useWebGameFeed: hook } = await import("./useWebGameFeed");
    invokeMock.mockResolvedValue(FEED);

    const { result, rerender } = renderHook(
      ({ source }: { source: WebGameSource }) => hook(source, true, "failed"),
      { initialProps: { source: "gx" as WebGameSource } },
    );
    await waitFor(() => expect(result.current.games).toHaveLength(1));

    invokeMock.mockResolvedValue({ ...FEED, games: [{ ...FEED.games[0], source: "newgrounds" }] });
    rerender({ source: "newgrounds" });

    await waitFor(() => expect(result.current.games[0]?.source).toBe("newgrounds"));
  });
});
