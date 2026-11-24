import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Game } from "../types/game";
import { normalizeTitle } from "../utils/gameTitle";

const titleIndex = {
  byTitle: new Map<string, Game>([
    [
      normalizeTitle("Hades"),
      { id: "hades", name: "Hades" } as Game,
    ],
  ]),
  byId: new Map<string, Game>(),
};

const useLibraryTitleIndex = vi.hoisted(() => vi.fn());

vi.mock("../context/GameContext", () => ({ useLibraryTitleIndex }));

import { useOwnedTitles } from "./useOwnedTitles";

describe("useOwnedTitles", () => {
  it("uses the shared title index without rebuilding a library set", () => {
    useLibraryTitleIndex.mockReturnValue(titleIndex);
    const { result, rerender } = renderHook(() => useOwnedTitles());
    const firstLookup = result.current;

    expect(firstLookup("HADES")).toBe(true);
    expect(firstLookup("Hades II")).toBe(false);

    rerender();
    expect(result.current).toBe(firstLookup);
    expect(useLibraryTitleIndex).toHaveBeenCalled();
  });
});
