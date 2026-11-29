import { describe, expect, it } from "vitest";
import { extractMirrors, resolveSourceUri } from "./helpers";
import type { DisplayMatch } from "./types";

describe("mirror selection", () => {
  it("uses the selected appended torrent URI instead of falling back to a direct URI", () => {
    const match = {
      title: "Game",
      uris: ["", "https://direct.example.com/Game.zip", "https://direct.example.com/Game.zip"],
      magnet: "magnet:?xt=urn:btih:aaa",
      torrentUrl: "https://torrent.example.com/Game.torrent",
    } as DisplayMatch;

    const mirrors = extractMirrors(match);
    expect(mirrors.map((mirror) => mirror.index)).toEqual([0, 1, 2]);
    expect(resolveSourceUri(match, 2)).toBe(match.torrentUrl);
  });
});
