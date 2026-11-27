import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import { usePersistence } from "./usePersistence";

const { invokeMock, syncWatcherIndexMock, revealTasks, afterShellRevealedMock } = vi.hoisted(() => {
  const revealTasks: Array<() => void> = [];
  return {
    invokeMock: vi.fn(),
    syncWatcherIndexMock: vi.fn(),
    revealTasks,
    afterShellRevealedMock: vi.fn((task: () => void) => {
      revealTasks.push(task);
      return () => {
        const index = revealTasks.indexOf(task);
        if (index >= 0) revealTasks.splice(index, 1);
      };
    }),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../utils/reveal", () => ({ afterShellRevealed: afterShellRevealedMock }));
vi.mock("../../utils/idle", () => ({
  deferToIdle: (task: () => void) => {
    task();
    return () => {};
  },
}));
vi.mock("./librarySummaryBoot", () => ({ getPrimedLibrarySummary: () => null }));
vi.mock("./watcherIndexSync", () => ({ syncWatcherIndex: syncWatcherIndexMock }));

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "a",
    name: "Alpha",
    path: "C:/games/alpha.exe",
    platform: "Local",
    installed: true,
    playTime: "0h",
    addedAt: 1,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let loadedGames: Game[];

function installInvoke() {
  invokeMock.mockImplementation(async (command: string, args?: unknown) => {
    switch (command) {
      case "load_games_summary":
        return loadedGames;
      case "save_games_subset":
        return (args as { games: Game[] }).games.length;
      case "patch_games_batch": {
        const patches = (args as { patches: unknown[] }).patches;
        return { written: patches.length, deleted: 0 };
      }
      case "delete_games":
        return null;
      default:
        return null;
    }
  });
}

function renderPersistence(
  initialGames: Game[],
  detailIds: Set<string> = new Set(),
  explicitRemovals: Set<string> = new Set(),
  onLoaded = vi.fn(),
) {
  return renderHook(() => {
    const [games, setGames] = useState(initialGames);
    const gamesRef = useRef(games);
    gamesRef.current = games;
    const untrackedGameIdsRef = useRef<Set<string>>(new Set());
    usePersistence({
      games,
      setGames,
      gamesRef,
      untrackedGameIdsRef,
      isDetailLoaded: (id) => detailIds.has(id),
      onLoaded,
      peekExplicitRemovals: () => explicitRemovals,
      acknowledgeExplicitRemovals: (ids) => {
        for (const id of ids) explicitRemovals.delete(id);
      },
    });
    return { games, setGames };
  });
}

async function settleLoad() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  loadedGames = [];
  revealTasks.length = 0;
  invokeMock.mockReset();
  syncWatcherIndexMock.mockReset();
  afterShellRevealedMock.mockClear();
  installInvoke();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePersistence targeted writes", () => {
  it("batches every changed summary row while keeping detail and delete paths separate", async () => {
    const a = makeGame({ id: "a" });
    const b = makeGame({ id: "b", name: "Beta" });
    const c = makeGame({ id: "c", name: "Gamma", screenshots: ["heavy"] });
    const d = makeGame({ id: "d", name: "Delete me" });
    loadedGames = [a, b, c, d];
    const onLoaded = vi.fn();
    const { result } = renderPersistence(loadedGames, new Set(["c"]), new Set(["d"]), onLoaded);
    await settleLoad();
    expect(onLoaded).toHaveBeenCalledTimes(1);
    invokeMock.mockClear();

    act(() => {
      result.current.setGames([
        { ...a, favorite: true },
        { ...b, installed: false },
        { ...c, description: "Updated detail" },
      ]);
    });
    await advance(300);

    expect(invokeMock.mock.calls.filter(([command]) => command === "patch_game")).toHaveLength(0);
    expect(invokeMock.mock.calls.filter(([command]) => command === "save_games")).toHaveLength(0);
    expect(invokeMock).toHaveBeenCalledWith("save_games_subset", {
      games: [{ ...c, description: "Updated detail" }],
    });
    expect(invokeMock).toHaveBeenCalledWith("patch_games_batch", {
      patches: [
        { id: "a", patch: { ...a, favorite: true } },
        { id: "b", patch: { ...b, installed: false } },
      ],
    });
    expect(invokeMock).toHaveBeenCalledWith("delete_games", { ids: ["d"] });
  });

  it("does not write a cold detail promotion back to SQLite", async () => {
    const a = makeGame();
    loadedGames = [a];
    const detailIds = new Set<string>();
    const { result } = renderPersistence(loadedGames, detailIds);
    await settleLoad();
    invokeMock.mockClear();

    detailIds.add("a");
    act(() => {
      result.current.setGames([
        { ...a, screenshots: ["heavy-1"], videos: ["heavy-2"], similarGames: [] },
      ]);
    });
    await advance(300);

    expect(invokeMock.mock.calls.filter(([command]) =>
      command === "save_games_subset" || command === "patch_games_batch",
    )).toHaveLength(0);

    // The in-memory baseline still advances, so a later real edit is saved.
    act(() => {
      result.current.setGames([
        { ...a, screenshots: ["heavy-1"], videos: ["heavy-2"], similarGames: [], favorite: true },
      ]);
    });
    await advance(300);
    expect(invokeMock).toHaveBeenCalledWith("save_games_subset", {
      games: [{ ...a, screenshots: ["heavy-1"], videos: ["heavy-2"], similarGames: [], favorite: true }],
    });
  });

  it("serializes leading-window saves and retries the latest snapshot after a failure", async () => {
    const a = makeGame({ id: "a" });
    const b = makeGame({ id: "b", name: "Beta" });
    loadedGames = [a, b];
    const batches: Array<ReturnType<typeof deferred<{ written: number; deleted: number }>>> = [];
    invokeMock.mockImplementation((command: string, args?: unknown) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "patch_games_batch") {
        const batch = deferred<{ written: number; deleted: number }>();
        batches.push(batch);
        return batch.promise;
      }
      if (command === "save_games_subset") {
        return Promise.resolve((args as { games: Game[] }).games.length);
      }
      return Promise.resolve(null);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderPersistence(loadedGames);
    await settleLoad();

    act(() => {
      result.current.setGames([{ ...a, name: "First" }, b]);
    });
    await advance(300);
    expect(batches).toHaveLength(1);

    // A second mutation inside the in-flight window must not start a parallel
    // write. It marks the save dirty so the latest snapshot follows the first.
    act(() => {
      result.current.setGames([
        { ...a, name: "Second" },
        { ...b, name: "Beta updated" },
      ]);
    });
    await advance(300);
    expect(batches).toHaveLength(1);

    await act(async () => {
      batches[0].reject(new Error("disk busy"));
      await batches[0].promise.catch(() => undefined);
      await Promise.resolve();
    });
    expect(batches).toHaveLength(1);
    await advance(999);
    expect(batches).toHaveLength(1);
    await advance(1);
    expect(batches).toHaveLength(2);
    expect(batches[1].promise).toBeDefined();
    expect(invokeMock).toHaveBeenLastCalledWith("patch_games_batch", {
      patches: [
        { id: "a", patch: { ...a, name: "Second" } },
        { id: "b", patch: { ...b, name: "Beta updated" } },
      ],
    });

    await act(async () => {
      batches[1].resolve({ written: 2, deleted: 0 });
      await batches[1].promise;
      await Promise.resolve();
    });
    await advance(1_000);
    expect(batches).toHaveLength(2);
    error.mockRestore();
  });

  it("waits for sibling writes before retrying a partially failed save window", async () => {
    const a = makeGame({ id: "a" });
    const b = makeGame({ id: "b", name: "Beta", screenshots: ["heavy"] });
    loadedGames = [a, b];
    const subsets: Array<ReturnType<typeof deferred<number>>> = [];
    const batches: Array<ReturnType<typeof deferred<{ written: number; deleted: number }>>> = [];
    invokeMock.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "save_games_subset") {
        const subset = deferred<number>();
        subsets.push(subset);
        return subset.promise;
      }
      if (command === "patch_games_batch") {
        const batch = deferred<{ written: number; deleted: number }>();
        batches.push(batch);
        return batch.promise;
      }
      return Promise.resolve(null);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderPersistence(loadedGames, new Set(["b"]));
    await settleLoad();

    act(() => {
      result.current.setGames([
        { ...a, name: "First" },
        { ...b, description: "Detail first" },
      ]);
    });
    await advance(300);
    expect(subsets).toHaveLength(1);
    expect(batches).toHaveLength(1);

    act(() => {
      result.current.setGames([
        { ...a, name: "Second" },
        { ...b, description: "Detail second" },
      ]);
    });
    await advance(300);

    await act(async () => {
      batches[0].reject(new Error("patch failed"));
      await batches[0].promise.catch(() => undefined);
      await Promise.resolve();
    });
    // The rejected batch must not open the next save window while the detail
    // subset from the same window is still running.
    expect(subsets).toHaveLength(1);
    expect(batches).toHaveLength(1);

    await act(async () => {
      subsets[0].resolve(1);
      await subsets[0].promise;
      await Promise.resolve();
    });
    expect(subsets).toHaveLength(1);
    expect(batches).toHaveLength(1);
    await advance(1_000);
    expect(subsets).toHaveLength(2);
    expect(batches).toHaveLength(2);

    await act(async () => {
      subsets[1].resolve(1);
      batches[1].resolve({ written: 1, deleted: 0 });
      await Promise.all([subsets[1].promise, batches[1].promise]);
    });
    error.mockRestore();
  });

  it("retains an explicit deletion when a sibling upsert succeeds but delete fails", async () => {
    const a = makeGame({ id: "a" });
    const b = makeGame({ id: "b", name: "Beta" });
    loadedGames = [a, b];
    const explicitRemovals = new Set(["b"]);
    let patchAttempts = 0;
    let deleteAttempts = 0;
    invokeMock.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "patch_games_batch") {
        patchAttempts += 1;
        return Promise.resolve({ written: 1, deleted: 0 });
      }
      if (command === "delete_games") {
        deleteAttempts += 1;
        return deleteAttempts === 1
          ? Promise.reject(new Error("delete failed"))
          : Promise.resolve(null);
      }
      return Promise.resolve(null);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderPersistence(loadedGames, new Set(), explicitRemovals);
    await settleLoad();

    act(() => {
      result.current.setGames([{ ...a, name: "Edited" }]);
    });
    await advance(300);
    expect(patchAttempts).toBe(1);
    expect(deleteAttempts).toBe(1);
    expect(explicitRemovals.has("b")).toBe(true);

    await advance(999);
    expect(deleteAttempts).toBe(1);
    await advance(1);
    expect(patchAttempts).toBe(2);
    expect(deleteAttempts).toBe(2);
    expect(explicitRemovals.has("b")).toBe(false);
    error.mockRestore();
  });

  it("retries a failed deletion with backoff even without a later mutation", async () => {
    const a = makeGame({ id: "a" });
    const b = makeGame({ id: "b", name: "Beta" });
    loadedGames = [a, b];
    const explicitRemovals = new Set(["b"]);
    let deleteAttempts = 0;
    invokeMock.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "delete_games") {
        deleteAttempts += 1;
        if (deleteAttempts === 1) return Promise.reject(new Error("delete failed once"));
        if (deleteAttempts === 2) return Promise.reject(new Error("delete failed twice"));
        return Promise.resolve(null);
      }
      return Promise.resolve(null);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderPersistence(loadedGames, new Set(), explicitRemovals);
    await settleLoad();

    act(() => {
      result.current.setGames([a]);
    });
    await advance(300);
    expect(deleteAttempts).toBe(1);
    await advance(999);
    expect(deleteAttempts).toBe(1);
    await advance(1);
    expect(deleteAttempts).toBe(2);
    expect(explicitRemovals.has("b")).toBe(true);

    // Second failure doubles the delay: 1s → 2s.
    await advance(1_999);
    expect(deleteAttempts).toBe(2);
    await advance(1);
    expect(deleteAttempts).toBe(3);
    expect(explicitRemovals.has("b")).toBe(false);
    error.mockRestore();
  });

  it("does not replay a successful delete when its sibling upsert needs retry", async () => {
    const a = makeGame({ id: "a" });
    const b = makeGame({ id: "b", name: "Beta" });
    loadedGames = [a, b];
    const explicitRemovals = new Set(["b"]);
    let patchAttempts = 0;
    let deleteAttempts = 0;
    invokeMock.mockImplementation((command: string) => {
      if (command === "load_games_summary") return Promise.resolve(loadedGames);
      if (command === "patch_games_batch") {
        patchAttempts += 1;
        return patchAttempts === 1
          ? Promise.reject(new Error("patch failed"))
          : Promise.resolve({ written: 1, deleted: 0 });
      }
      if (command === "delete_games") {
        deleteAttempts += 1;
        return Promise.resolve(null);
      }
      return Promise.resolve(null);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderPersistence(loadedGames, new Set(), explicitRemovals);
    await settleLoad();

    act(() => {
      result.current.setGames([{ ...a, name: "Edited" }]);
    });
    await advance(300);
    expect(patchAttempts).toBe(1);
    expect(deleteAttempts).toBe(1);
    expect(explicitRemovals.has("b")).toBe(false);

    await advance(1_000);
    expect(patchAttempts).toBe(2);
    expect(deleteAttempts).toBe(1);
    expect(warn).not.toHaveBeenCalled();
    error.mockRestore();
    warn.mockRestore();
  });

  it("defers the initial watcher index until reveal and reads the latest library", async () => {
    const a = makeGame({ id: "a" });
    loadedGames = [a];
    const { result } = renderPersistence(loadedGames);
    await settleLoad();

    expect(syncWatcherIndexMock).not.toHaveBeenCalled();
    expect(revealTasks).toHaveLength(1);

    act(() => {
      result.current.setGames([{ ...a, path: "C:/games/moved.exe" }]);
    });
    await act(async () => {
      revealTasks[0]();
    });

    expect(syncWatcherIndexMock).toHaveBeenCalledTimes(1);
    expect(syncWatcherIndexMock).toHaveBeenCalledWith(
      [{ ...a, path: "C:/games/moved.exe" }],
      new Set(),
    );
  });

  it("cancels a pending initial watcher push when the provider unmounts", async () => {
    loadedGames = [makeGame()];
    const { unmount } = renderPersistence(loadedGames);
    await settleLoad();
    expect(revealTasks).toHaveLength(1);

    unmount();
    expect(revealTasks).toHaveLength(0);
    expect(syncWatcherIndexMock).not.toHaveBeenCalled();
  });
});
