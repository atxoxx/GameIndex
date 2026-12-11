import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Game } from "../../types/game";
import BigScreenActionSheet from "./BigScreenActionSheet";

vi.mock("../../hooks/GamepadProvider", () => ({
  useGamepad: () => ({
    registerAction: () => () => {},
  }),
  useGamepadActions: () => ({
    registerAction: () => () => {},
  }),
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "game-1",
    name: "Portal 2",
    path: "",
    platform: "PC",
    installed: true,
    playTime: "5h",
    addedAt: 1,
    ...overrides,
  } as Game;
}

function renderSheet(
  game: Game | null,
  overrides: Partial<{
    isRunning: boolean;
    onClose: () => void;
    onPlay: (game: Game) => void;
    onInstall: (game: Game) => void;
    onDetails: (game: Game) => void;
    onToggleFavorite: (game: Game) => void;
  }> = {},
) {
  const props = {
    isRunning: false,
    onClose: vi.fn(),
    onPlay: vi.fn(),
    onInstall: vi.fn(),
    onDetails: vi.fn(),
    onToggleFavorite: vi.fn(),
    ...overrides,
  };
  const view = render(<BigScreenActionSheet game={game} {...props} />);
  return { ...view, props };
}

describe("BigScreenActionSheet", () => {
  it("renders nothing when there is no game", () => {
    const { container } = renderSheet(null);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers Play, Details, Favorite and Cancel for an installed game", () => {
    renderSheet(makeGame({ installed: true }));

    const dialog = screen.getByRole("dialog", {
      name: "bigscreen.actionsheet.title",
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");

    expect(
      screen.getByRole("button", { name: "bigscreen.actionsheet.play" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "bigscreen.actionsheet.install" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "bigscreen.actionsheet.details" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "bigscreen.actionsheet.favorite" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "bigscreen.actionsheet.cancel" }),
    ).toBeInTheDocument();
  });

  it("offers Install instead of Play for an uninstalled game", () => {
    renderSheet(makeGame({ installed: false }));

    expect(
      screen.queryByRole("button", { name: "bigscreen.actionsheet.play" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "bigscreen.actionsheet.install" }),
    ).toBeInTheDocument();
  });

  it("labels the favorite row from the game's favorite state", () => {
    const { unmount } = renderSheet(makeGame({ favorite: true }));
    expect(
      screen.getByRole("button", { name: "bigscreen.actionsheet.unfavorite" }),
    ).toBeInTheDocument();
    unmount();

    renderSheet(makeGame({ favorite: false }));
    expect(
      screen.getByRole("button", { name: "bigscreen.actionsheet.favorite" }),
    ).toBeInTheDocument();
  });

  it("focuses the first action on open", () => {
    renderSheet(makeGame({ installed: true }));

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "bigscreen.actionsheet.play" }),
    );
  });

  it("calls the action for the current game and then closes", () => {
    const game = makeGame();
    const { props } = renderSheet(game);

    fireEvent.click(
      screen.getByRole("button", { name: "bigscreen.actionsheet.play" }),
    );

    expect(props.onPlay).toHaveBeenCalledWith(game);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("calls install for an uninstalled game", () => {
    const game = makeGame({ installed: false });
    const { props } = renderSheet(game);

    fireEvent.click(
      screen.getByRole("button", { name: "bigscreen.actionsheet.install" }),
    );

    expect(props.onInstall).toHaveBeenCalledWith(game);
  });

  it("calls details and favorite callbacks", () => {
    const game = makeGame({ favorite: true });
    const { props } = renderSheet(game);

    fireEvent.click(
      screen.getByRole("button", { name: "bigscreen.actionsheet.details" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "bigscreen.actionsheet.unfavorite" }),
    );

    expect(props.onDetails).toHaveBeenCalledWith(game);
    expect(props.onToggleFavorite).toHaveBeenCalledWith(game);
  });

  it("closes on Escape", () => {
    const { props } = renderSheet(makeGame());

    fireEvent.keyDown(document, { key: "Escape" });

    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a backdrop click", () => {
    const { props } = renderSheet(makeGame());

    const backdrop = document.querySelector(".bs-actionsheet__backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);

    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("closes from the Cancel row", () => {
    const { props } = renderSheet(makeGame());

    fireEvent.click(
      screen.getByRole("button", { name: "bigscreen.actionsheet.cancel" }),
    );

    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
