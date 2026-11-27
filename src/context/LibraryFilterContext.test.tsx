import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { Game } from "../types/game";
import { filterGames, sortGames } from "../hooks/libraryFilters";
import { useLibraryFilters } from "../hooks/useLibraryFilters";
import { LibraryFilterProvider } from "./LibraryFilterContext";

const h = vi.hoisted(() => ({ games: [] as Game[] }));

vi.mock("./GameContext", () => ({
  useOptionalGames: () => ({ games: h.games }),
}));

vi.mock("../hooks/libraryFilters", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/libraryFilters")>();
  return { ...actual, filterGames: vi.fn(actual.filterGames), sortGames: vi.fn(actual.sortGames) };
});

function Probe({ games, label }: { games: Game[]; label: string }) {
  const { filteredGames, setSearch } = useLibraryFilters(games);
  return (
    <div>
      <button type="button" onClick={() => setSearch("alpha")}>search</button>
      <span data-testid={label}>{filteredGames.map((game) => game.id).join(",")}</span>
    </div>
  );
}

function SharedProbe() {
  const { filteredGames } = useLibraryFilters(h.games);
  return <span data-testid="shared">{filteredGames.map((game) => game.id).join(",")}</span>;
}

const games: Game[] = [
  { id: "a", name: "Alpha", path: "A.exe", platform: "Steam", genres: ["Action"], installed: true, playTime: "0h", addedAt: 1 },
  { id: "b", name: "Beta", path: "B.exe", platform: "GOG", genres: ["RPG"], installed: true, playTime: "0h", addedAt: 2 },
];

describe("shared library projection", () => {
  beforeEach(() => {
    h.games = games;
    localStorage.clear();
    vi.mocked(filterGames).mockClear();
    vi.mocked(sortGames).mockClear();
  });

  it("runs one full filter pass for multiple consumers", async () => {
    render(
      <LibraryFilterProvider>
        <Probe games={games} label="sidebar" />
        <Probe games={games} label="library" />
      </LibraryFilterProvider>,
    );

    await waitFor(() => expect(filterGames).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("sidebar")).toHaveTextContent("a,b");
    expect(screen.getByTestId("library")).toHaveTextContent("a,b");

    screen.getAllByRole("button", { name: "search" })[0].click();
    await waitFor(() => expect(filterGames).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("sidebar")).toHaveTextContent("a");
    expect(screen.getByTestId("library")).toHaveTextContent("a");
  });

  it("reuses the projection when only detail arrays change", async () => {
    const view = render(
      <LibraryFilterProvider>
        <SharedProbe />
      </LibraryFilterProvider>,
    );
    await waitFor(() => expect(filterGames).toHaveBeenCalledTimes(1));
    expect(sortGames).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("shared")).toHaveTextContent("a,b");

    h.games = games.map((game) =>
      game.id === "a" ? { ...game, screenshots: ["new-heavy"] } : game,
    );
    view.rerender(
      <LibraryFilterProvider>
        <SharedProbe />
      </LibraryFilterProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("shared")).toHaveTextContent("a,b"));
    expect(filterGames).toHaveBeenCalledTimes(1);
    expect(sortGames).toHaveBeenCalledTimes(1);
  });

  it("keeps a local fallback for a caller with a different source array", async () => {
    const subset = [games[1]];
    render(
      <LibraryFilterProvider>
        <Probe games={subset} label="subset" />
      </LibraryFilterProvider>,
    );

    await waitFor(() => expect(filterGames).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("subset")).toHaveTextContent("b");
  });
});
