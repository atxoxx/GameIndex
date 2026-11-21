import { describe, expect, it } from "vitest";
import type { TorrentDownload } from "../../types/download";
import {
  buildDownloadedIndex,
  infoHashFromUri,
  matchesGameName,
  normalizeName,
} from "./downloaded";

function completed(overrides: Partial<TorrentDownload> = {}): TorrentDownload {
  return {
    id: "d1",
    kind: "torrent",
    name: "Elden Ring (2022) [FitGirl Repack]",
    sourceUri: "magnet:?xt=urn:btih:abc123",
    savePath: "D:/Games/Elden Ring",
    downloaded: 100,
    totalSize: 100,
    progress: 1,
    downloadSpeed: 0,
    uploadSpeed: 0,
    peers: 0,
    seeds: 0,
    status: { kind: "completed" },
    gameId: null,
    sourceName: "Source",
    addedAt: 1,
    files: [],
    ...overrides,
  } as TorrentDownload;
}

const release = {
  title: "Elden Ring [FitGirl Repack]",
  matchTitle: "Elden Ring",
  infohash: undefined as string | undefined,
};

describe("infoHashFromUri", () => {
  it("reads the hash from a magnet link", () => {
    expect(infoHashFromUri("magnet:?xt=urn:btih:ABC123DEF&dn=Game")).toBe("abc123def");
  });

  it("accepts a base32 hash and ignores unrelated links", () => {
    expect(
      infoHashFromUri("magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"),
    ).toBe("abcdefghijklmnopqrstuvwxyz234567");
    expect(infoHashFromUri("https://example.com/download.torrent")).toBeNull();
    expect(infoHashFromUri(null)).toBeNull();
  });
});

describe("matchesGameName", () => {
  it("ignores years, groups and edition noise", () => {
    expect(matchesGameName("Elden Ring (2022) [FitGirl Repack]", "Elden Ring")).toBe(true);
    expect(matchesGameName("ELDEN.RING.v1.10-CODEX", "Elden Ring")).toBe(true);
    expect(matchesGameName("Elden Ring Game of the Year Edition", "Elden Ring")).toBe(true);
  });

  it("does not treat a sequel as the same game", () => {
    expect(matchesGameName("Elden Ring 2 (2026)", "Elden Ring")).toBe(false);
    expect(matchesGameName("Elden Ring II", "Elden Ring")).toBe(false);
  });

  it("rejects unrelated names", () => {
    expect(matchesGameName("Dark Souls III", "Elden Ring")).toBe(false);
    expect(matchesGameName("Elden", "Elden Ring")).toBe(false);
    expect(matchesGameName("Elden Ring", "")).toBe(false);
  });
});

describe("normalizeName", () => {
  it("flattens punctuation and case", () => {
    expect(normalizeName("Elden-Ring_2022!")).toBe("elden ring 2022");
  });
});

describe("buildDownloadedIndex", () => {
  it("recognises the game by its library id", () => {
    const index = buildDownloadedIndex([completed({ gameId: "g1" })], { gameId: "g1" });
    expect(index.has(release)).toBe(true);
  });

  it("recognises the game by name when the download has no game id", () => {
    const index = buildDownloadedIndex([completed()], { gameName: "Elden Ring" });
    expect(index.has(release)).toBe(true);
  });

  it("does not mark a sequel as already downloaded", () => {
    const index = buildDownloadedIndex(
      [completed({ name: "Elden Ring 2 (2026) [RUNE]" })],
      { gameName: "Elden Ring" },
    );
    expect(index.has(release)).toBe(false);
  });

  it("matches the exact torrent by info hash regardless of title", () => {
    const index = buildDownloadedIndex([completed({ name: "Unknown" })]);
    expect(index.has({ ...release, title: "Completely different", infohash: "ABC123" })).toBe(true);
    expect(index.has({ ...release, infohash: "ffff" })).toBe(false);
  });

  it("falls back to an exact normalised title", () => {
    const index = buildDownloadedIndex([completed({ name: "Elden.Ring-FitGirl" })]);
    expect(
      index.has({ title: "elden ring fitgirl", matchTitle: undefined, infohash: undefined }),
    ).toBe(true);
    expect(
      index.has({ title: "Elden Ring Something Else", matchTitle: undefined, infohash: undefined }),
    ).toBe(false);
  });

  it("reports nothing for an empty history", () => {
    expect(buildDownloadedIndex([]).has(release)).toBe(false);
  });
});
