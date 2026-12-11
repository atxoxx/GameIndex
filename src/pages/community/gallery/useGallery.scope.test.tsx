import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGallery } from "./useGallery";
import {
  saveCustomFolders,
  saveScreenshotCache,
} from "../statsStorage";
import type { Game } from "../../../types/game";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

// In game scope the shared screenshot/custom cache now loads after a
// deferred idle window (2s + idle) so parsing it never blocks first paint;
// only the clip registry loads immediately, so without this the scoped
// merge stalls at the clip alone. Run the deferred load immediately here
// (same pattern as GamePage.test.tsx) while keeping the other idle
// helpers real.
vi.mock("../../../utils/idle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../utils/idle")>();
  return {
    ...actual,
    deferAfterDelayToIdle: (task: () => void) => {
      task();
      return () => {};
    },
  };
});
import { invoke } from "@tauri-apps/api/core";

const mockedInvoke = vi.mocked(invoke);

const game: Game = {
  id: "game-1",
  name: "Elden Ring",
  path: "",
  platform: "Steam",
  installed: true,
  playTime: "0h",
  addedAt: 1,
  steamAppId: 1245620,
};

describe("useGallery game scope", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockedInvoke.mockImplementation(async (command: string) => {
      if (command === "reels_get_snapshot") {
        return {
          clips: [
            {
              id: "clip-1",
              path: "C:/Clips/Elden.mp4",
              gameId: "game-1",
              gameName: "Elden Ring",
              title: "Elden",
              favorite: false,
              createdAt: 1_700_000_000_000,
              addedAt: 1_700_000_000_000,
            },
            {
              id: "clip-2",
              path: "C:/Clips/Hades.mp4",
              gameId: "game-2",
              gameName: "Hades II",
              title: "Hades",
              favorite: false,
              createdAt: 1_700_000_000_000,
              addedAt: 1_700_000_000_000,
            },
          ],
          reels: [],
        };
      }
      return [];
    });

    saveScreenshotCache([
      {
        key: "steam-1245620",
        appId: 1245620,
        gameName: "Elden Ring",
        folderPath: "C:/Steam/Elden Ring",
        screenshots: [{ path: "C:/Steam/Elden Ring/one.png", modifiedAt: 1_700_000_000 }],
        source: "steam",
      },
      {
        key: "steam-999",
        appId: 999,
        gameName: "Hades II",
        folderPath: "C:/Steam/Hades II",
        screenshots: [{ path: "C:/Steam/Hades II/two.png", modifiedAt: 1_700_000_000 }],
        source: "steam",
      },
    ]);
    saveCustomFolders([
      {
        id: "custom-1",
        name: "ELDEN RING",
        folderPath: "D:/Captures/Elden Ring",
        media: [{ path: "D:/Captures/Elden Ring/three.png", modifiedAt: 1_700_000_000 }],
      },
      {
        id: "custom-2",
        name: "Desktop",
        folderPath: "D:/Captures/Desktop",
        media: [{ path: "D:/Captures/Desktop/four.png", modifiedAt: 1_700_000_000 }],
      },
    ]);
  });

  it("merges matching folders, a name-matched custom folder, and clips", async () => {
    const { result } = renderHook(() =>
      useGallery([game], "all", () => {}, {
        scope: {
          gameId: game.id,
          gameName: game.name,
          displayName: game.name,
          steamAppId: game.steamAppId,
        },
        refreshCustomFolders: false,
        probeDelayMs: 0,
      }),
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.totalCaptures).toBe(3));

    expect(result.current.visibleMedia.map((item) => item.media.path).sort()).toEqual([
      "C:/Clips/Elden.mp4",
      "C:/Steam/Elden Ring/one.png",
      "D:/Captures/Elden Ring/three.png",
    ]);
    expect(result.current.allGroups.some((group) => group.source === "gameindex")).toBe(
      true,
    );
  });

  it("does not scan every screenshot folder unless asked", async () => {
    renderHook(() =>
      useGallery([game], "all", () => {}, {
        scope: {
          gameId: game.id,
          gameName: game.name,
          displayName: game.name,
          steamAppId: game.steamAppId,
        },
        refreshCustomFolders: false,
        probeDelayMs: 0,
        autoDetect: false,
      }),
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockedInvoke).not.toHaveBeenCalledWith(
      "detect_steam_screenshot_folders",
    );
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      "detect_system_screenshot_folders",
    );
  });

  it("deletes recordings through the clip registry", async () => {
    const { result } = renderHook(() =>
      useGallery([game], "all", () => {}, {
        scope: {
          gameId: game.id,
          gameName: game.name,
          displayName: game.name,
          steamAppId: game.steamAppId,
        },
        refreshCustomFolders: false,
        probeDelayMs: 0,
      }),
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.totalCaptures).toBe(3));

    let deleted = false;
    await act(async () => {
      deleted = await result.current.deleteMedia({
        path: "C:/Clips/Elden.mp4",
        modifiedAt: 1_700_000_000,
      });
    });

    expect(deleted).toBe(true);
    expect(mockedInvoke).toHaveBeenCalledWith("capture_delete_clip", {
      path: "C:/Clips/Elden.mp4",
    });
    expect(result.current.totalCaptures).toBe(2);
  });
});
