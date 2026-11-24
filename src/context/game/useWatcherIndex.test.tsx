import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import { useWatcherIndex } from "./useWatcherIndex";

const { listenMock, syncWatcherIndexMock, autoDetectMock, showToastMock, tMock } = vi.hoisted(() => {
  return {
    listenMock: vi.fn(async (_event: string, _callback: (event: { payload: unknown }) => void) => {
      return () => {};
    }),
    syncWatcherIndexMock: vi.fn(),
    autoDetectMock: vi.fn(() => true),
    showToastMock: vi.fn(),
    tMock: vi.fn((key: string) => key),
  };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("./watcherIndexSync", () => ({ syncWatcherIndex: syncWatcherIndexMock }));
vi.mock("./steamAutoDetect", () => ({ isSteamAutoDetectEnabled: autoDetectMock }));

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "steam-1",
    name: "Steam Game",
    path: "C:/games/steam.exe",
    platform: "Steam",
    installed: false,
    playTime: "0h",
    addedAt: 1,
    steamAppId: 42,
    ...overrides,
  };
}

function setup(initial: Game[]) {
  let games = initial;
  const gamesRef = { current: games };
  const untrackedGameIdsRef = { current: new Set<string>() };
  const setGames = vi.fn((update: React.SetStateAction<Game[]>) => {
    games = typeof update === "function" ? update(games) : update;
    gamesRef.current = games;
  });
  const removeGamesRef: { current: ((predicate: (game: Game) => boolean) => void) | null } = {
    current: vi.fn(),
  };
  const hook = renderHook(() =>
    useWatcherIndex({
      gamesRef,
      untrackedGameIdsRef,
      setGames,
      showToast: showToastMock,
      t: tMock,
      removeGamesRef,
    }),
  );
  return { ...hook, gamesRef, setGames, removeGamesRef };
}

beforeEach(() => {
  vi.useFakeTimers();
  listenMock.mockClear();
  syncWatcherIndexMock.mockReset();
  autoDetectMock.mockReturnValue(true);
  showToastMock.mockReset();
  tMock.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useWatcherIndex live refresh", () => {
  it("refreshes the index immediately for an install event before shell reveal", async () => {
    const { gamesRef } = setup([makeGame()]);
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      // Access the captured callback through the mocked listen registration.
      const callback = listenMock.mock.calls[0][1];
      callback({ payload: { appId: 42, installed: true, exePath: "C:/games/new.exe" } });
    });

    expect(gamesRef.current[0]).toMatchObject({
      installed: true,
      path: "C:/games/new.exe",
    });
    expect(syncWatcherIndexMock).toHaveBeenCalledTimes(1);
    expect(syncWatcherIndexMock).toHaveBeenCalledWith(gamesRef.current, new Set());
    expect(showToastMock).toHaveBeenCalledWith("game.installedToast", "success");
  });

  it("keeps uninstall removal and its debounced index refresh before reveal", async () => {
    const game = makeGame({ installed: true });
    const { result, removeGamesRef } = setup([game]);
    await act(async () => {
      await Promise.resolve();
    });
    removeGamesRef.current = vi.fn(() => result.current.scheduleWatcherIndexRebuild());

    act(() => {
      const callback = listenMock.mock.calls[0][1];
      callback({ payload: { appId: 42, installed: false } });
    });

    expect(removeGamesRef.current).toHaveBeenCalledTimes(1);
    const predicate = vi.mocked(removeGamesRef.current!).mock.calls[0][0];
    expect(predicate(game)).toBe(true);
    expect(predicate(makeGame({ id: "other", steamAppId: 7 }))).toBe(false);
    expect(showToastMock).toHaveBeenCalledWith("game.uninstalledToast", "info");
    expect(syncWatcherIndexMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(syncWatcherIndexMock).toHaveBeenCalledTimes(1);
  });
});
