import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import EmulatorRomGridView from "./EmulatorRomGridView";
import EmulatorRomTableView from "./EmulatorRomTableView";
import type { Game } from "../../types/game";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));

class TestResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(_callback: ResizeObserverCallback) {}
}

function makeGames(count: number): Game[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `rom-${index}`,
    name: `ROM ${index}`,
    platform: "PlayStation",
    path: `C:/roms/${index}.bin`,
    romPath: `C:/roms/${index}.bin`,
    installed: true,
    playTime: "0h",
    addedAt: index,
    sizeBytes: 1024 + index,
    coverArtUrl: index === 0 ? "cover.jpg" : undefined,
    iconUrl: index === 0 ? "icon.png" : undefined,
  } as Game));
}

const noop = () => {};

function commonProps(games: Game[]) {
  return {
    games,
    selectedGameIds: new Set([games[0].id]),
    runningGameIds: [games[0].id],
    totalSizeBytes: 1234,
    originalIndexById: new Map(games.map((game, index) => [game.id, index])),
    resetKey: "all",
    onToggleSelect: noop,
    onToggleSelectAll: noop,
    onLaunch: noop,
    onOpenLocation: noop,
    onRename: noop,
    onDelete: noop,
    onInspect: noop,
  };
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Emulator ROM virtualization", () => {
  it("bounds grid mounts while retaining selection, running state and original index", () => {
    const games = makeGames(300);
    const view = render(
      <EmulatorRomGridView
        {...commonProps(games)}
        accentColor="#fff"
        glyph="🎮"
        discCounts={{ "rom-0": 2 }}
      />,
    );
    const cards = view.container.querySelectorAll(".emu-rom-card");
    expect(cards.length).toBeLessThan(60);
    expect(cards.length).toBeGreaterThan(0);
    expect(view.container.querySelector('[data-virtualized="true"]')).not.toBeNull();

    const first = view.container.querySelector<HTMLElement>('[data-rom-index="0"]');
    expect(first).not.toBeNull();
    expect(first!.classList.contains("is-selected")).toBe(true);
    expect(first!.classList.contains("is-running")).toBe(true);
    expect(first!.querySelector(".emu-rom-disc-pill")).not.toBeNull();
    expect(view.container.querySelector('[data-rom-index="299"]')).toBeNull();
  });

  it("bounds table rows and keeps checkbox focus and original indexes", () => {
    const games = makeGames(300);
    const props = commonProps(games);
    const view = render(<EmulatorRomTableView {...props} />);
    const rows = () => [...view.container.querySelectorAll<HTMLElement>(".emu-game-row:not(.emu-game-row-head)")];
    expect(rows().length).toBeLessThan(60);
    expect(rows().length).toBeGreaterThan(0);
    expect(rows()[0].dataset.romIndex).toBe("0");
    expect(rows()[0].classList.contains("is-running")).toBe(true);

    const checkbox = rows()[0].querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    checkbox.focus();
    view.rerender(<EmulatorRomTableView {...props} />);
    expect(document.activeElement).toBe(
      view.container.querySelector<HTMLInputElement>(".emu-game-row:not(.emu-game-row-head) input[type=checkbox]"),
    );
  });
});
