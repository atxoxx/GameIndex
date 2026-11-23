import { beforeEach, describe, expect, it } from "vitest";

import { isFavouritePort, toggleFavouritePort } from "../portPrefs";
import {
  computeNewVrModKeys,
  isFavouriteVrMod,
  markVrModsSeen,
  toggleFavouriteVrMod,
} from "./vrModPrefs";

beforeEach(() => {
  localStorage.clear();
});

describe("VR mod preferences", () => {
  it("keeps VR favourites separate from Ports favourites", () => {
    expect(toggleFavouritePort("shared-key")).toBe(true);
    expect(isFavouritePort("shared-key")).toBe(true);
    expect(isFavouriteVrMod("shared-key")).toBe(false);

    expect(toggleFavouriteVrMod("vr-only")).toBe(true);
    expect(isFavouriteVrMod("vr-only")).toBe(true);
    expect(isFavouritePort("vr-only")).toBe(false);
  });

  it("treats the first visit as a baseline for new badges", () => {
    expect(computeNewVrModKeys(["a", "b"]).size).toBe(0);
    markVrModsSeen(["a"]);
    expect([...computeNewVrModKeys(["a", "b"])]).toEqual(["b"]);
  });
});
