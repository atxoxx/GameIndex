import { beforeEach, describe, expect, it } from "vitest";

import {
  computeNewPortKeys,
  isFavouritePort,
  markPortsSeen,
  readFavouritePorts,
  toggleFavouritePort,
} from "./portPrefs";

beforeEach(() => {
  localStorage.clear();
});

describe("port favourites", () => {
  it("toggles one key and reflects it in reads", () => {
    expect(isFavouritePort("banjo-kazooie")).toBe(false);

    expect(toggleFavouritePort("banjo-kazooie")).toBe(true);
    expect(isFavouritePort("banjo-kazooie")).toBe(true);
    expect(readFavouritePorts().has("banjo-kazooie")).toBe(true);

    expect(toggleFavouritePort("banjo-kazooie")).toBe(false);
    expect(isFavouritePort("banjo-kazooie")).toBe(false);
  });
});

describe("new since last visit", () => {
  it("treats the first visit as a baseline instead of badging everything", () => {
    expect(computeNewPortKeys(["a", "b"]).size).toBe(0);
  });

  it("reports only keys added after the previous visit", () => {
    markPortsSeen(["a", "b"]);
    expect([...computeNewPortKeys(["a", "b"])]).toEqual([]);
    expect([...computeNewPortKeys(["a", "b", "c"])]).toEqual(["c"]);
  });
});
