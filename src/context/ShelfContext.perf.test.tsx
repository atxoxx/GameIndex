import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useCallback, useState } from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ShelfProvider, useShelves } from "./ShelfContext";
import type { Game, PlayStatus } from "../types/game";
import type { Shelf, ShelfRules } from "../types/shelf";

const { invokeMock, filterSpy, gamesState } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (_cmd: string) => [] as unknown),
  filterSpy: vi.fn(),
  gamesState: { games: [] as unknown[] },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("./GameContext", () => ({
  useGames: () => ({ games: gamesState.games as Game[] }),
}));

// Spy on the expensive full-shelf scan while keeping its real implementation
// (and `gameMatchesShelfRules`) intact — the incremental path calls the latter
// directly to test whether a changed game could belong to a shelf.
vi.mock("../hooks/shelfRules", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/shelfRules")>();
  return {
    ...actual,
    filterGamesByShelf: (...args: Parameters<typeof actual.filterGamesByShelf>) => {
      filterSpy(...args);
      return actual.filterGamesByShelf(...args);
    },
  };
});

function makeGame(id: string, playStatus: PlayStatus): Game {
  return {
    id,
    name: id,
    path: `/games/${id}.exe`,
    platform: "Steam",
    installed: true,
    playTime: "0 hours",
    addedAt: 0,
    playStatus,
  };
}

function makeShelf(id: string, rules: ShelfRules): Shelf {
  return {
    id,
    name: id,
    icon: "layers",
    color: "accent",
    rules,
    sort: "alphabetical",
    pinned: false,
    position: 0,
    createdAt: 0,
    updatedAt: 0,
  };
}

const SHELVES: Shelf[] = [
  makeShelf("sa", { playStatus: "backlog" }),
  makeShelf("sb", { playStatus: "completed" }),
];

/** Written by the consumer on every render so assertions can read live results. */
const captured: {
  loading: boolean;
  counts: Record<string, number>;
  members: Record<string, string[]>;
} = { loading: true, counts: {}, members: {} };

function Consumer() {
  const { shelfGames, shelfCount, loading } = useShelves();
  captured.loading = loading;
  captured.counts = { sa: shelfCount("sa"), sb: shelfCount("sb") };
  captured.members = {
    sa: shelfGames("sa").map((g) => g.id),
    sb: shelfGames("sb").map((g) => g.id),
  };
  return null;
}

/**
 * `games` is supplied by a plain module object (so tests can swap it), which
 * React cannot observe. A state bump above the provider forces the re-render
 * that makes the provider read the new array.
 */
function Harness() {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  return (
    <ShelfProvider>
      <Consumer key={tick} />
      <button onClick={bump}>bump</button>
    </ShelfProvider>
  );
}

function setGames(games: Game[]) {
  gamesState.games = games;
  fireEvent.click(screen.getByText("bump"));
}

async function waitReady() {
  await waitFor(() => expect(captured.loading).toBe(false));
}

describe("ShelfProvider — incremental membership", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("gameindex:shelves-seeded-v1", "1");
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "shelves_list" ? SHELVES : []
    );
    filterSpy.mockClear();
    gamesState.games = [];
    captured.loading = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recomputes only the shelf a newly added game can join", async () => {
    const g1 = makeGame("g1", "backlog");
    gamesState.games = [g1];
    render(<Harness />);
    await waitReady();
    expect(captured.counts).toEqual({ sa: 1, sb: 0 });

    filterSpy.mockClear();
    // g2 is "completed": it can only affect shelf B, not shelf A.
    setGames([g1, makeGame("g2", "completed")]);

    await waitFor(() => expect(captured.counts).toEqual({ sa: 1, sb: 1 }));
    expect(filterSpy).toHaveBeenCalledTimes(1);
    expect(filterSpy.mock.calls[0][1]).toEqual(SHELVES[1].rules);
    expect(captured.members.sb).toEqual(["g2"]);
  });

  it("does not rescan any shelf when an added game matches none of them", async () => {
    const g1 = makeGame("g1", "backlog");
    gamesState.games = [g1];
    render(<Harness />);
    await waitReady();

    filterSpy.mockClear();
    setGames([g1, makeGame("g2", "on_hold")]);

    await waitFor(() => expect(captured.counts.sa).toBe(1));
    expect(captured.counts.sb).toBe(0);
    expect(filterSpy).not.toHaveBeenCalled();
  });

  it("keeps counts and members correct across edits and removals", async () => {
    const g1 = makeGame("g1", "backlog");
    gamesState.games = [g1];
    render(<Harness />);
    await waitReady();

    const g2 = makeGame("g2", "completed");
    setGames([g1, g2]);
    await waitFor(() => expect(captured.counts).toEqual({ sa: 1, sb: 1 }));

    // Edit g2 so it moves from shelf B to shelf A (same id, new object).
    setGames([g1, makeGame("g2", "backlog")]);
    await waitFor(() => expect(captured.counts).toEqual({ sa: 2, sb: 0 }));
    expect(captured.members.sa).toEqual(["g1", "g2"]);

    // Remove g1: only shelf A is affected.
    filterSpy.mockClear();
    setGames([makeGame("g2", "backlog")]);
    await waitFor(() => expect(captured.counts).toEqual({ sa: 1, sb: 0 }));
    expect(captured.members.sa).toEqual(["g2"]);
    expect(filterSpy).toHaveBeenCalledTimes(1);
    expect(filterSpy.mock.calls[0][1]).toEqual(SHELVES[0].rules);
  });
});
