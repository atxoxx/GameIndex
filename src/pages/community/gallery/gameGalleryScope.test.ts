import { describe, expect, it } from "vitest";
import {
  captureGroupMatchesScope,
  clipMatchesScope,
  clipToMedia,
  type GameCaptureScope,
} from "./gameGalleryScope";
import type { Clip } from "../../../types/reels";
import type { ScreenshotGroup } from "../statsTypes";

const scope: GameCaptureScope = {
  gameId: "game-1",
  gameName: "Elden Ring",
  displayName: "ELDEN RING",
  steamAppId: 1245620,
};

function group(patch: Partial<ScreenshotGroup> = {}): ScreenshotGroup {
  return {
    key: "group",
    gameName: "Elden Ring",
    folderPath: "C:/Captures/Elden Ring",
    screenshots: [],
    ...patch,
  };
}

function clip(patch: Partial<Clip> = {}): Clip {
  return {
    id: "clip-1",
    path: "C:/Clips/Record.mp4",
    title: "Record",
    favorite: false,
    createdAt: 1_700_000_000_000,
    addedAt: 1_700_000_000_000,
    ...patch,
  };
}

describe("game capture scope", () => {
  it("matches groups by Steam app id, game id, or normalized name", () => {
    expect(captureGroupMatchesScope(group({ appId: 1245620 }), scope)).toBe(true);
    expect(captureGroupMatchesScope(group({ gameId: "game-1" }), scope)).toBe(true);
    expect(
      captureGroupMatchesScope(
        group({ gameName: "  elden   ring ", appId: undefined }),
        scope,
      ),
    ).toBe(true);
    expect(captureGroupMatchesScope(group({ gameName: "Hades II" }), scope)).toBe(false);
  });

  it("matches custom folders by their folder name", () => {
    expect(
      captureGroupMatchesScope(
        group({ key: "custom-1", gameName: "ELDEN RING", customFolderId: "1" }),
        scope,
      ),
    ).toBe(true);
    expect(
      captureGroupMatchesScope(
        group({ key: "custom-2", gameName: "Desktop", customFolderId: "2" }),
        scope,
      ),
    ).toBe(false);
  });

  it("matches recorded clips by game id or game name", () => {
    expect(clipMatchesScope(clip({ gameId: "game-1" }), scope)).toBe(true);
    expect(clipMatchesScope(clip({ gameName: "Elden Ring" }), scope)).toBe(true);
    expect(clipMatchesScope(clip({ gameName: "Hades II" }), scope)).toBe(false);
    expect(clipMatchesScope(clip({ gameId: undefined, gameName: undefined }), scope)).toBe(
      false,
    );
  });

  it("converts clip milliseconds to gallery seconds", () => {
    expect(clipToMedia(clip()).modifiedAt).toBe(1_700_000_000);
  });
});
