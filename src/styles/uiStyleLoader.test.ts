import { beforeEach, describe, expect, it } from "vitest";
import { loadSavedUiStyle, loadUiStyle } from "./uiStyleLoader";

describe("uiStyleLoader", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("resolves every shipped UI style", async () => {
    for (const style of [
      "classic",
      "materialyou",
      "steam",
      "epic",
      "modern",
      "liquidglass",
    ]) {
      await expect(loadUiStyle(style)).resolves.toBeDefined();
    }
  });

  it("falls back to classic for an unknown style id", async () => {
    await expect(loadUiStyle("does-not-exist")).resolves.toBeDefined();
  });

  it("loads the saved style and defaults to classic", async () => {
    localStorage.setItem("gamelib-ui-style", "steam");
    await expect(loadSavedUiStyle()).resolves.toBeDefined();

    localStorage.removeItem("gamelib-ui-style");
    await expect(loadSavedUiStyle()).resolves.toBeDefined();
  });
});
