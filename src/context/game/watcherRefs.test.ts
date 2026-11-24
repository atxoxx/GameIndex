import { describe, expect, it } from "vitest";
import type { Game } from "../../types/game";
import { toWatcherRefs } from "./watcherRefs";

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "steam-1",
    name: "Game One",
    path: "/games/one.exe",
    platform: "Steam",
    installed: true,
    playTime: "0h",
    addedAt: 1,
    steamAppId: 1,
    ...overrides,
  };
}

describe("toWatcherRefs", () => {
  it("projects watcher fields and excludes untracked games", () => {
    expect(
      toWatcherRefs(
        [
          makeGame(),
          makeGame({ id: "untracked", name: "Hidden" }),
          makeGame({
            id: "rom",
            name: "ROM",
            path: "",
            platform: "Emulator",
            installed: false,
            steamAppId: undefined,
            emulatorId: "emulator-1",
          }),
        ],
        new Set(["untracked"]),
      ),
    ).toEqual([
      {
        gameId: "steam-1",
        gameName: "Game One",
        platform: "Steam",
        exePath: "/games/one.exe",
        steamAppId: 1,
        installed: true,
        emulatorId: null,
      },
      {
        gameId: "rom",
        gameName: "ROM",
        platform: "Emulator",
        exePath: "",
        steamAppId: null,
        installed: false,
        emulatorId: "emulator-1",
      },
    ]);
  });
});
