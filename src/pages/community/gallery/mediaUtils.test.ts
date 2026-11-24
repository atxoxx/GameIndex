import { beforeEach, describe, expect, it } from "vitest";
import { readRecentCaptures } from "./mediaUtils";
import {
  loadRecentCaptures,
  saveCustomFolders,
  saveScreenshotCache,
} from "../statsStorage";
import type { MediaFile } from "../statsTypes";

function captures(start: number, count: number, prefix: string): MediaFile[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `${prefix}-${start + index}.png`,
    modifiedAt: start + index,
  }));
}

describe("recent capture projection", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists the newest eight across both caches and serves Overview without parsing them", () => {
    saveScreenshotCache([
      {
        key: "steam-1",
        gameName: "Steam",
        folderPath: "C:/steam",
        screenshots: captures(1, 5, "steam"),
      },
    ]);
    saveCustomFolders([
      {
        id: "custom-1",
        name: "Custom",
        folderPath: "D:/custom",
        media: captures(6, 5, "custom"),
      },
    ]);

    expect(loadRecentCaptures()).toHaveLength(8);
    localStorage.setItem("gamelib.community.screenshot_cache", "not-json");
    localStorage.setItem("gamelib.community.custom_folders", "not-json");

    expect(readRecentCaptures(4).map((media) => media.path)).toEqual([
      "custom-10.png",
      "custom-9.png",
      "custom-8.png",
      "custom-7.png",
    ]);
  });

  it("migrates an older profile once, then uses the persisted projection", () => {
    localStorage.setItem(
      "gamelib.community.screenshot_cache",
      JSON.stringify([
        {
          key: "steam-1",
          gameName: "Steam",
          folderPath: "C:/steam",
          screenshots: captures(1, 2, "steam"),
        },
      ]),
    );
    localStorage.setItem(
      "gamelib.community.custom_folders",
      JSON.stringify([
        {
          id: "custom-1",
          name: "Custom",
          folderPath: "D:/custom",
          media: captures(3, 2, "custom"),
        },
      ]),
    );

    const firstRead = readRecentCaptures(4);
    expect(firstRead.map((media) => media.path)).toEqual([
      "custom-4.png",
      "custom-3.png",
      "steam-2.png",
      "steam-1.png",
    ]);
    expect(loadRecentCaptures()).toEqual(firstRead);

    localStorage.setItem("gamelib.community.screenshot_cache", "not-json");
    localStorage.setItem("gamelib.community.custom_folders", "not-json");
    expect(readRecentCaptures(4)).toEqual(firstRead);
  });

  it("treats a persisted empty projection as authoritative", () => {
    saveScreenshotCache([]);
    saveCustomFolders([]);
    localStorage.setItem(
      "gamelib.community.screenshot_cache",
      JSON.stringify([
        {
          key: "steam-1",
          gameName: "Steam",
          folderPath: "C:/steam",
          screenshots: captures(1, 1, "steam"),
        },
      ]),
    );

    expect(readRecentCaptures(4)).toEqual([]);
  });
});
