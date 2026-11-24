import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { Game } from "../../../../types/game";
import TileGrid from "./TileGrid";

vi.mock("react-router-dom", () => ({
  useLocation: () => ({ pathname: "/library" }),
}));

vi.mock("../../../../context/BigScreenContext", () => ({
  isBigScreenOverlayOpen: () => false,
}));

vi.mock("../../../../hooks/gamepad/gamepadUtils", () => ({
  scrollElementIntoViewControlled: vi.fn(),
}));

vi.mock("../../../../utils/focusMemory", () => ({
  parseFocusGameKey: () => null,
  recallFocus: () => null,
}));

vi.mock("../shared", () => ({
  GameTile: ({
    game,
    virtualKey,
    onSelect,
  }: {
    game: Game;
    virtualKey?: string;
    onSelect: (game: Game) => void;
  }) => (
    <button
      type="button"
      data-game-id={game.id}
      data-virtual-key={virtualKey}
      onClick={() => onSelect(game)}
    >
      {game.name}
    </button>
  ),
}));

function makeGames(count: number): Game[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `g${index}`,
    name: `Game ${index}`,
    path: `C:/games/${index}.exe`,
    platform: "PC",
    installed: true,
    playTime: "0h",
    addedAt: index,
  } as Game));
}

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;

function flushFrames(): void {
  const callbacks = [...frames.values()];
  frames.clear();
  act(() => {
    for (const callback of callbacks) callback(0);
  });
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 1;
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Big Screen library TileGrid", () => {
  it("advances its window from the grid's own scroll container", () => {
    const view = render(
      <TileGrid games={makeGames(300)} onSelect={vi.fn()} railId="library" />,
    );
    const container = view.container.querySelector<HTMLElement>(
      ".bigscreen-library-grid-container",
    )!;

    Object.defineProperty(container, "clientHeight", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(container, "scrollHeight", {
      configurable: true,
      value: 18_000,
    });

    expect(view.container.querySelector('[data-game-id="g30"]')).toBeNull();

    act(() => {
      container.scrollTop = 9_000;
      container.dispatchEvent(new Event("scroll"));
    });
    flushFrames();

    expect(container.scrollTop).toBe(9_000);
    expect(view.container.querySelector('[data-game-id="g150"]')).not.toBeNull();
    expect(view.container.querySelector('[data-game-id="g0"]')).toBeNull();
  });
});
