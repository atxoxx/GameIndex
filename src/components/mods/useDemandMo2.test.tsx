import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";

const useMo2 = vi.hoisted(() =>
  vi.fn((game: Game | null) => ({
    gameId: game?.id ?? null,
    instances: [],
  })),
);

vi.mock("../../hooks/useMo2", () => ({ useMo2 }));

import { useDemandMo2 } from "./useDemandMo2";

const game = { id: "game-1", name: "Test Game" } as Game;

describe("useDemandMo2", () => {
  it("stays idle until demand and then discovers the real game once", () => {
    useMo2.mockClear();
    const { result } = renderHook(() => useDemandMo2(game, false));

    expect(useMo2).toHaveBeenLastCalledWith(null, {});
    expect(result.current.requested).toBe(false);

    act(() => result.current.request());

    expect(useMo2).toHaveBeenLastCalledWith(game, {});
    expect(result.current.requested).toBe(true);
  });

  it("discovers immediately when a configured MO2 launch needs it", () => {
    useMo2.mockClear();
    renderHook(() => useDemandMo2(game, true));

    expect(useMo2).toHaveBeenLastCalledWith(game, {});
  });
});
