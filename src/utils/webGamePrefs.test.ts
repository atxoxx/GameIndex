import { beforeEach, describe, expect, it } from "vitest";

import type { WebGameSummary } from "../types/webgames";
import {
  clearWebGameSearches,
  getMostRecentWebGame,
  isFavouriteWebGame,
  rememberWebGamePlayed,
  rememberWebGameSearch,
  resetWebGamePrefsForTests,
  useRecentWebGameSearches,
  useRecentWebGames,
} from "./webGamePrefs";
import { isFavouritePort } from "../pages/ports/portPrefs";
import { renderHook } from "@testing-library/react";

function game(id: string, source: WebGameSummary["source"] = "gx"): WebGameSummary {
  return {
    source,
    id,
    slug: id,
    title: `Game ${id}`,
    author: null,
    url: `https://example.com/${id}`,
    coverUrl: null,
    blurb: null,
    genres: [],
    rating: null,
    ratingCount: null,
    plays: null,
    releasedAt: null,
    playMode: "framed",
    playable: true,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetWebGamePrefsForTests();
});

describe("web-game preferences", () => {
  it("keeps web-game favourites separate from Ports favourites", () => {
    expect(isFavouriteWebGame("gx", "alpha")).toBe(false);
    expect(isFavouritePort("gx")).toBe(false);
  });

  it("records recently played games once, newest first", () => {
    rememberWebGamePlayed(game("alpha"));
    rememberWebGamePlayed(game("beta"));
    rememberWebGamePlayed(game("alpha"));

    const { result } = renderHook(() => useRecentWebGames());
    expect(result.current.map((entry) => entry.game.id)).toEqual(["alpha", "beta"]);
    expect(getMostRecentWebGame()?.id).toBe("alpha");
    expect(getMostRecentWebGame("gx")?.id).toBe("alpha");
    expect(getMostRecentWebGame("newgrounds")).toBeNull();
  });

  it("keeps recent searches per portal and clears them", () => {
    rememberWebGameSearch("gx", "puzzle");
    rememberWebGameSearch("gx", "Puzzle");
    rememberWebGameSearch("gx", "racing");
    rememberWebGameSearch("all", "cozy");

    const gx = renderHook(() => useRecentWebGameSearches("gx"));
    expect(gx.result.current).toEqual(["racing", "Puzzle"]);

    clearWebGameSearches("gx");
    const cleared = renderHook(() => useRecentWebGameSearches("gx"));
    expect(cleared.result.current).toEqual([]);
    expect(renderHook(() => useRecentWebGameSearches("all")).result.current).toEqual(["cozy"]);
  });
});
