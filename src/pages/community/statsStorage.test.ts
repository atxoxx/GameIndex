import { beforeEach, describe, expect, it } from "vitest";
import {
  loadCaptureCount,
  saveCustomFolders,
  saveScreenshotCache,
} from "./statsStorage";
import type { CustomFolder, ScreenshotGroup } from "./statsTypes";

const screenshotGroup: ScreenshotGroup = {
  key: "steam-1",
  gameName: "Cached Game",
  folderPath: "C:/captures",
  screenshots: [
    { path: "C:/captures/one.png", modifiedAt: 1 },
    { path: "C:/captures/two.png", modifiedAt: 2 },
  ],
};

const customFolder: CustomFolder = {
  id: "custom-1",
  name: "Custom",
  folderPath: "D:/captures",
  media: [{ path: "D:/captures/three.png", modifiedAt: 3 }],
};

describe("lightweight profile capture counts", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists counts independently of the media cache payloads", () => {
    saveScreenshotCache([screenshotGroup]);
    saveCustomFolders([customFolder]);

    // A profile count read must not parse either full cache. Corrupting the
    // payloads here makes an accidental full-cache read produce the wrong total.
    localStorage.setItem("gamelib.community.screenshot_cache", "not-json");
    localStorage.setItem("gamelib.community.custom_folders", "not-json");

    expect(loadCaptureCount()).toBe(3);
  });

  it("updates one source without losing the other", () => {
    saveScreenshotCache([screenshotGroup]);
    saveCustomFolders([customFolder]);

    saveScreenshotCache([]);
    expect(loadCaptureCount()).toBe(1);

    saveCustomFolders([]);
    expect(loadCaptureCount()).toBe(0);
  });

  it("falls back to zero for a corrupt count entry", () => {
    localStorage.setItem("gamelib.community.capture_counts", "not-json");
    expect(loadCaptureCount()).toBe(0);
  });
});
