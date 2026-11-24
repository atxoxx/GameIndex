import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AchievementGameList, {
  type AchievementGameItem,
} from "./AchievementGameList";
import type { Game } from "../../types/game";

vi.mock("./GameAchievementCard", () => ({
  default: ({
    game,
    virtualKey,
    onClick,
  }: {
    game: Game;
    virtualKey?: string;
    onClick: () => void;
  }) => (
    <button data-testid={`card-${game.id}`} data-virtual-key={virtualKey} onClick={onClick}>
      {game.name}
    </button>
  ),
}));

vi.mock("./GameAchievementRow", () => ({
  default: ({
    game,
    virtualKey,
    onClick,
  }: {
    game: Game;
    virtualKey?: string;
    onClick: () => void;
  }) => (
    <button data-testid={`row-${game.id}`} data-virtual-key={virtualKey} onClick={onClick}>
      {game.name}
    </button>
  ),
}));

const EMPTY_RARITY = {
  common: 0,
  uncommon: 0,
  rare: 0,
  ultra_rare: 0,
};

function makeItems(count: number): AchievementGameItem[] {
  return Array.from({ length: count }, (_, index) => ({
    game: {
      id: `game-${index}`,
      name: `Game ${index}`,
      platform: "Steam",
      path: "",
      installed: true,
      playTime: "0h",
      addedAt: index,
    } as Game,
    total: 10,
    unlocked: index % 11,
    pct: (index % 11) * 10,
    pointsEarned: index,
    pointsTotal: 100,
    lastSynced: 1,
    source: "steam" as const,
    rarity: EMPTY_RARITY,
  }));
}

class TestResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(_callback: ResizeObserverCallback) {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AchievementGameList virtualization", () => {
  it("mounts a bounded window of a large grid", () => {
    const items = makeItems(300);
    const view = render(
      <MemoryRouter>
        <AchievementGameList items={items} viewMode="grid" resetKey="all" />
      </MemoryRouter>,
    );

    expect(view.getByTestId("card-game-0")).toBeInTheDocument();
    expect(view.queryByTestId("card-game-299")).toBeNull();
    expect(view.getAllByTestId(/^card-/).length).toBeLessThan(60);
    const outer = view.container.querySelector('[data-virtualized="true"]');
    expect(outer).not.toBeNull();
    expect(outer!.classList.contains("ach-virtual-grid")).toBe(true);
    expect(outer!.classList.contains("ach-games-cards-grid")).toBe(false);
    const row = outer!.querySelector(".ach-virtual-grid-row");
    expect(row).not.toBeNull();
    expect(row!.classList.contains("ach-games-cards-grid")).toBe(true);
  });

  it("preserves the focused card across an unchanged rerender", () => {
    const items = makeItems(120);
    const view = render(
      <MemoryRouter>
        <AchievementGameList items={items} viewMode="grid" resetKey="all" />
      </MemoryRouter>,
    );
    const first = view.getByTestId("card-game-0");
    first.focus();
    expect(document.activeElement).toBe(first);

    view.rerender(
      <MemoryRouter>
        <AchievementGameList items={items} viewMode="grid" resetKey="all" />
      </MemoryRouter>,
    );

    expect(document.activeElement).toBe(view.getByTestId("card-game-0"));
  });

  it("keeps row focus while the list stays virtualized", () => {
    const items = makeItems(120);
    const view = render(
      <MemoryRouter>
        <AchievementGameList items={items} viewMode="list" resetKey="list" />
      </MemoryRouter>,
    );
    const first = view.getByTestId("row-game-0");
    first.focus();
    expect(document.activeElement).toBe(first);

    view.rerender(
      <MemoryRouter>
        <AchievementGameList items={items} viewMode="list" resetKey="list" />
      </MemoryRouter>,
    );

    expect(document.activeElement).toBe(view.getByTestId("row-game-0"));
    expect(view.getAllByTestId(/^row-/).length).toBeLessThan(60);
  });
});
