import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeTitle } from "../utils/gameTitle";
import type { Game } from "../types/game";
import type { TorrentDownload } from "../types/download";
import { useDownloadCoverArt } from "./useDownloadCoverArt";

interface TitleIndex {
  byTitle: ReadonlyMap<string, Game>;
  byId: ReadonlyMap<string, Game>;
}

let titleIndex: TitleIndex = { byTitle: new Map(), byId: new Map() };

vi.mock("../context/GameContext", () => ({
  useLibraryTitleIndex: () => titleIndex,
  useGameById: (id: string) => titleIndex.byId.get(id),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function game(id: string, name: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name,
    installed: true,
    coverArtUrl: "https://cdn.example/cover.jpg",
    ...overrides,
  } as Game;
}

function download(overrides: Partial<TorrentDownload> = {}): TorrentDownload {
  return {
    id: "dl_1",
    kind: "torrent",
    name: "S.T.A.L.K.E.R. 2 [FitGirl Repack]",
    sourceUri: "magnet:?xt=urn:btih:aaaa",
    savePath: "D:/Downloads",
    downloaded: 0,
    totalSize: 100,
    progress: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    peers: 0,
    seeds: 0,
    status: { kind: "queued" },
    gameId: null,
    sourceName: "Example",
    addedAt: 1,
    files: [],
    ...overrides,
  };
}

describe("useDownloadCoverArt", () => {
  beforeEach(() => {
    const matched = game("stalker", "S.T.A.L.K.E.R. 2");
    titleIndex = {
      byTitle: new Map([[normalizeTitle(matched.name), matched]]),
      byId: new Map([[matched.id, matched]]),
    };
  });

  it("resolves through the shared title index and reuses it across row renders", () => {
    const get = vi.spyOn(titleIndex.byTitle, "get");
    const { result, rerender } = renderHook(
      ({ item }: { item: TorrentDownload }) => useDownloadCoverArt(item),
      { initialProps: { item: download() } },
    );

    expect(result.current.matchedGame?.id).toBe("stalker");
    expect(result.current.coverArtUrl).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(1);

    rerender({ item: download({ downloaded: 50, progress: 0.5 }) });
    expect(get).toHaveBeenCalledTimes(1);
    expect(result.current.matchedGame?.id).toBe("stalker");
  });

  it("uses the game id path without a title lookup", () => {
    const get = vi.spyOn(titleIndex.byTitle, "get");
    const { result } = renderHook(() =>
      useDownloadCoverArt(download({ gameId: "stalker", name: "Unrelated Release" })),
    );

    expect(result.current.matchedGame?.id).toBe("stalker");
    expect(get).not.toHaveBeenCalled();
  });
});
