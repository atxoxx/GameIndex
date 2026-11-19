import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import type { ItchGameSummary } from "../../types/itch";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const GAME: ItchGameSummary = {
  id: "1234",
  slug: "author/game",
  url: "https://author.itch.io/game",
  title: "Game",
  author: "author",
  authorUrl: null,
  coverUrl: null,
  blurb: null,
  price: null,
  originalPrice: null,
  discountPercent: 0,
  onSale: false,
  genre: null,
  platforms: [],
  playableInBrowser: false,
};

const invokeMock = invoke as unknown as Mock;

/**
 * The feed is module-cached, so each case gets a fresh module registry to prove
 * a remount (opening an itch.io game and coming back) reuses the loaded pages.
 */
async function loadHook() {
  const module = await import("./useItchFeed");
  return module.useItchFeed;
}

describe("useItchFeed", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    invokeMock.mockReset();
  });

  it("restores the loaded feed on remount without refetching page 1", async () => {
    invokeMock.mockResolvedValue({
      games: [GAME],
      hasMore: true,
      nextOffset: 2,
      total: 1,
      page: 1,
    });
    const useItchFeed = await loadHook();

    const first = renderHook(() => useItchFeed(true, "failed"));
    await waitFor(() => expect(first.result.current.games).toHaveLength(1));
    expect(invokeMock).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = renderHook(() => useItchFeed(true, "failed"));

    // The grid is back on the first paint: same games, no skeleton.
    expect(second.result.current.games).toHaveLength(1);
    expect(second.result.current.loading).toBe(false);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
  });

  it("loads page 1 again after an explicit reload", async () => {
    invokeMock.mockResolvedValue({
      games: [GAME],
      hasMore: false,
      nextOffset: 2,
      total: 1,
      page: 1,
    });
    const useItchFeed = await loadHook();

    const first = renderHook(() => useItchFeed(true, "failed"));
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    first.unmount();

    const second = renderHook(() => useItchFeed(true, "failed"));
    expect(second.result.current.games).toHaveLength(1);

    second.result.current.reload();

    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
  });
});
