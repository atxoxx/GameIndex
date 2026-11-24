import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import { useStalePaths } from "./useStalePaths";

const invoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

function game(id: string, sizeRootPath: string, overrides: Partial<Game> = {}): Game {
  return {
    id,
    name: id,
    installed: true,
    sizeRootPath,
    ...overrides,
  } as Game;
}

describe("useStalePaths", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((_command: string, args: { paths: string[] }) =>
      Promise.resolve(args.paths.map((path) => path !== "D:/missing")),
    );
  });

  it("probes only changed measured paths and re-probes all on refreshAll", async () => {
    const initial = [
      game("a", "D:/Games/Alpha"),
      game("b", "D:/missing"),
    ];
    const { result, rerender } = renderHook(({ games }) => useStalePaths(games), {
      initialProps: { games: initial },
    });

    await waitFor(() => expect(result.current.staleMap.size).toBe(2));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenLastCalledWith("check_paths_exist", {
      paths: ["D:/Games/Alpha", "D:/missing"],
    });
    expect(result.current.staleMap.get("b")).toBe(true);

    // Unrelated library patches keep the measured-path signature stable.
    rerender({
      games: initial.map((entry) => ({ ...entry, sizeBytes: 42, lastPlayed: 99 })),
    });
    await act(async () => {});
    expect(invoke).toHaveBeenCalledTimes(1);

    // A new measured root is the only path probed.
    const withNewRoot = [...initial, game("c", "E:/Games/Gamma")];
    rerender({ games: withNewRoot });
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(invoke).toHaveBeenLastCalledWith("check_paths_exist", {
      paths: ["E:/Games/Gamma"],
    });

    // Removing a root prunes its result without another filesystem probe.
    rerender({ games: withNewRoot.filter((entry) => entry.id !== "b") });
    await waitFor(() => expect(result.current.staleMap.has("b")).toBe(false));
    expect(invoke).toHaveBeenCalledTimes(2);

    // Manual refresh deliberately checks every surviving root again.
    act(() => result.current.refreshAll());
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
    expect(invoke).toHaveBeenLastCalledWith("check_paths_exist", {
      paths: ["D:/Games/Alpha", "E:/Games/Gamma"],
    });
  });

  it("retries a root whose probe was cancelled by a signature change", async () => {
    let resolveFirst!: (value: boolean[]) => void;
    invoke.mockImplementationOnce(
      () => new Promise<boolean[]>((resolve) => (resolveFirst = resolve)),
    );

    const initial = [game("a", "D:/Games/Alpha")];
    const { result, rerender } = renderHook(({ games }) => useStalePaths(games), {
      initialProps: { games: initial },
    });
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));

    rerender({ games: [...initial, game("b", "E:/Games/Beta")] });
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(invoke.mock.calls[1][1]).toEqual({
      paths: ["D:/Games/Alpha", "E:/Games/Beta"],
    });

    await act(async () => resolveFirst([true]));
    await waitFor(() => expect(result.current.staleMap.size).toBe(2));
  });
});
