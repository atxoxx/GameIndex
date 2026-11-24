import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import { publishMounts } from "./mounts";
import { useDriveUsage } from "./useDriveUsage";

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

describe("useDriveUsage", () => {
  beforeEach(() => {
    publishMounts([]);
    invoke.mockReset();
    invoke.mockImplementation((_command: string, args: { paths: string[] }) =>
      Promise.resolve(
        args.paths.map((path) => ({
          path,
          mountPoint: `${path[0]}:`,
          device: "disk",
          fileSystem: "ntfs",
          total: 100,
          free: 40,
          available: 35,
        })),
      ),
    );
  });

  it("resolves only changed roots and keeps existing drive usage", async () => {
    const initial = [
      game("a", "D:/Games/Alpha"),
      game("b", "E:/Games/Beta"),
    ];
    const { result, rerender } = renderHook(({ games }) => useDriveUsage(games), {
      initialProps: { games: initial },
    });

    await waitFor(() => expect(result.current.size).toBe(2));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][1]).toEqual({
      paths: ["D:/Games/Alpha", "E:/Games/Beta"],
    });

    rerender({ games: initial.map((entry) => ({ ...entry, sizeBytes: 500 })) });
    await act(async () => {});
    expect(invoke).toHaveBeenCalledTimes(1);

    rerender({ games: [...initial, game("c", "F:/Games/Gamma")] });
    await waitFor(() => expect(result.current.size).toBe(3));
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][1]).toEqual({ paths: ["F:/Games/Gamma"] });
    expect(result.current.get("D:")).toMatchObject({ total: 100, available: 35 });
  });

  it("retries a root whose mount probe was cancelled by a signature change", async () => {
    let resolveFirst!: (value: unknown[]) => void;
    invoke.mockImplementationOnce(
      () => new Promise<unknown[]>((resolve) => (resolveFirst = resolve)),
    );

    const initial = [game("a", "D:/Games/Alpha")];
    const { result, rerender } = renderHook(({ games }) => useDriveUsage(games), {
      initialProps: { games: initial },
    });
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));

    rerender({ games: [...initial, game("b", "E:/Games/Beta")] });
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(invoke.mock.calls[1][1]).toEqual({
      paths: ["D:/Games/Alpha", "E:/Games/Beta"],
    });

    await act(async () => resolveFirst([]));
    await waitFor(() => expect(result.current.size).toBe(2));
  });
});
