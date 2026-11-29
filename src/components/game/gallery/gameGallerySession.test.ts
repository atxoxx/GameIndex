import { beforeEach, describe, expect, it } from "vitest";
import {
  hasSeenGameGallery,
  markGameGallerySeen,
} from "./gameGallerySession";

describe("game gallery session", () => {
  beforeEach(() => sessionStorage.clear());

  it("keeps a detected game visible for this renderer session", () => {
    expect(hasSeenGameGallery("game-1")).toBe(false);
    markGameGallerySeen("game-1");
    expect(hasSeenGameGallery("game-1")).toBe(true);
    expect(hasSeenGameGallery("game-2")).toBe(false);
  });

  it("does not duplicate ids", () => {
    markGameGallerySeen("game-1");
    markGameGallerySeen("game-1");
    expect(JSON.parse(sessionStorage.getItem("gamelib.gameGallery.seenGames")!)).toEqual([
      "game-1",
    ]);
  });
});
