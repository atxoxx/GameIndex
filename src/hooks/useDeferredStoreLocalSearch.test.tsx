import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { flushSync } from "react-dom";
import { useState } from "react";
import type { StoreGameSummary } from "../types/game";
import { useDeferredStoreLocalSearch } from "./useDeferredStoreLocalSearch";

vi.mock("../utils/storeSearch", () => ({
  localSearchGames: vi.fn((_games: StoreGameSummary[], query: string) =>
    query ? ([{ id: 1, name: query }] as StoreGameSummary[]) : []
  ),
}));

import { localSearchGames } from "../utils/storeSearch";

const rows = [{ id: 1, name: "Elden Ring" }] as StoreGameSummary[];

describe("deferred Store local search", () => {
  it("commits raw input before running the local relevance pass", async () => {
    const mockedLocalSearch = vi.mocked(localSearchGames);
    mockedLocalSearch.mockClear();

    const { result } = renderHook(() => {
      const [query, setQuery] = useState("");
      return {
        query,
        setQuery,
        results: useDeferredStoreLocalSearch(rows, query),
      };
    });

    flushSync(() => {
      result.current.setQuery("elden");
    });

    expect(result.current.query).toBe("elden");
    expect(mockedLocalSearch).not.toHaveBeenCalled();
    expect(result.current.results).toEqual([]);

    await waitFor(() => {
      expect(mockedLocalSearch).toHaveBeenCalledWith(rows, "elden");
      expect(result.current.results[0]?.name).toBe("elden");
    });
  });
});
