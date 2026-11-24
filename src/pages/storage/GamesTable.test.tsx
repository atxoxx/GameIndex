import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { Game } from "../../types/game";
import { DEFAULT_COLUMNS } from "./utils";
import { GamesTable } from "./GamesTable";

vi.mock("../../context/GameContext", () => ({
  useGameActions: () => ({ updateGame: vi.fn() }),
}));

vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));

vi.mock("../../hooks/useSizeUnit", () => ({
  useSizeUnit: () => ({ unit: "gb" }),
}));

vi.mock("../../hooks/useGameCardArt", () => ({
  useGameCardArt: () => ({ displayUrl: null, handleError: vi.fn() }),
}));

function makeGames(count: number): Game[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `game-${index}`,
    name: `Game ${index}`,
    displayName: `Game ${index}`,
    platform: "Steam",
    installed: true,
    sizeBytes: (count - index) * 1024 ** 3,
    sizeRootPath: `D:/Games/Game ${index}`,
    sizeDetectedAt: "2026-11-20T10:00:00.000Z",
  })) as Game[];
}

function renderTable(games: Game[]) {
  return render(
    <MemoryRouter>
      <GamesTable
        games={games}
        staleMap={new Map()}
        maxBytes={200 * 1024 ** 3}
        columns={new Set(DEFAULT_COLUMNS)}
        sort={{ column: "size", direction: "desc" }}
        onSortChange={vi.fn()}
        selectMode={false}
        selected={new Set()}
        onToggleSelect={vi.fn()}
        onToggleSelectAll={vi.fn()}
        allSelected={false}
        onSizeUpdated={vi.fn()}
        onOpenFolder={vi.fn()}
        onMove={vi.fn()}
        onUninstall={vi.fn()}
        onLaunch={vi.fn()}
        emptyTitle="empty"
        emptyDescription="empty"
      />
    </MemoryRouter>,
  );
}

describe("GamesTable virtualization", () => {
  it("mounts only a bounded table window with spacer rows", () => {
    const games = makeGames(200);
    const view = renderTable(games);
    const table = view.container.querySelector(".gt");

    expect(table).not.toBeNull();
    expect(screen.getByText("Game 0")).toBeInTheDocument();
    expect(screen.queryByText("Game 199")).not.toBeInTheDocument();

    const mountedRows = view.container.querySelectorAll("tbody.gt-group");
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(60);
    expect(view.container.querySelectorAll("tbody.gt-spacer").length).toBeGreaterThan(0);
  });

  it("retains expansion and focus when rows receive fresh game objects", () => {
    const games = makeGames(120);
    const view = renderTable(games);
    const firstRow = view.container.querySelector<HTMLElement>('[data-game-id="game-0"]');
    expect(firstRow).not.toBeNull();

    const details = within(firstRow!).getByRole("button", {
      name: "storageRow.detailsAria",
    });
    details.focus();
    fireEvent.click(details);

    expect(screen.getByText("D:/Games/Game 0")).toBeInTheDocument();
    expect(document.activeElement).toBe(details);

    view.rerender(
      <MemoryRouter>
        <GamesTable
          games={games.map((game, index) =>
            index === 0 ? ({ ...game, name: "Game 0 patched" } as Game) : game,
          )}
          staleMap={new Map()}
          maxBytes={200 * 1024 ** 3}
          columns={new Set(DEFAULT_COLUMNS)}
          sort={{ column: "size", direction: "desc" }}
          onSortChange={vi.fn()}
          selectMode={false}
          selected={new Set()}
          onToggleSelect={vi.fn()}
          onToggleSelectAll={vi.fn()}
          allSelected={false}
          onSizeUpdated={vi.fn()}
          onOpenFolder={vi.fn()}
          onMove={vi.fn()}
          onUninstall={vi.fn()}
          onLaunch={vi.fn()}
          emptyTitle="empty"
          emptyDescription="empty"
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("D:/Games/Game 0")).toBeInTheDocument();
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "storageRow.detailsAria",
    );
    expect(view.container.querySelectorAll("tbody.gt-group").length).toBeLessThan(60);
  });

  it("keeps an open row menu mounted above the row window", () => {
    const games = makeGames(120);
    const view = renderTable(games);
    const firstRow = view.container.querySelector<HTMLElement>('[data-game-id="game-0"]');
    fireEvent.contextMenu(firstRow!);

    expect(screen.getByRole("menu")).toBeInTheDocument();

    view.rerender(
      <MemoryRouter>
        <GamesTable
          games={games.map((game) => ({ ...game }))}
          staleMap={new Map()}
          maxBytes={200 * 1024 ** 3}
          columns={new Set(DEFAULT_COLUMNS)}
          sort={{ column: "size", direction: "desc" }}
          onSortChange={vi.fn()}
          selectMode={false}
          selected={new Set()}
          onToggleSelect={vi.fn()}
          onToggleSelectAll={vi.fn()}
          allSelected={false}
          onSizeUpdated={vi.fn()}
          onOpenFolder={vi.fn()}
          onMove={vi.fn()}
          onUninstall={vi.fn()}
          onLaunch={vi.fn()}
          emptyTitle="empty"
          emptyDescription="empty"
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});
