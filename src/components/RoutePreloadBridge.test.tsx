import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import RoutePreloadBridge from "./RoutePreloadBridge";
import { preloadRoute } from "../utils/routePreload";

vi.mock("../utils/routePreload", () => ({ preloadRoute: vi.fn() }));

beforeEach(() => {
  vi.mocked(preloadRoute).mockClear();
});

afterEach(cleanup);

describe("RoutePreloadBridge", () => {
  it("delegates hover, focus, and press intent to the nearest route target", () => {
    render(
      <>
        <RoutePreloadBridge />
        <a href="/library/hades?tab=notes#reviews">
          <span data-testid="link-child">Hades</span>
        </a>
        <button type="button" data-route="/downloads">
          Downloads
        </button>
        <div data-game-detail-route="/store/elden-ring" data-testid="store-card">
          <span>Elden Ring</span>
        </div>
      </>,
    );

    fireEvent.pointerOver(screen.getByTestId("link-child"));
    fireEvent.focusIn(screen.getByRole("button", { name: "Downloads" }));
    fireEvent.pointerDown(screen.getByTestId("store-card"));

    expect(preloadRoute).toHaveBeenNthCalledWith(1, "/library/hades?tab=notes#reviews");
    expect(preloadRoute).toHaveBeenNthCalledWith(2, "/downloads");
    expect(preloadRoute).toHaveBeenNthCalledWith(3, "/store/elden-ring");
  });

  it("extracts HashRouter routes and preserves their query and fragment", () => {
    render(
      <>
        <RoutePreloadBridge />
        <a href="#/library/hades?tab=notes#reviews">Hades</a>
      </>,
    );

    fireEvent.pointerOver(screen.getByRole("link", { name: "Hades" }));

    expect(preloadRoute).toHaveBeenCalledWith("/library/hades?tab=notes#reviews");
  });

  it("ignores external links", () => {
    render(
      <>
        <RoutePreloadBridge />
        <a href="https://example.com/game">External</a>
      </>,
    );

    fireEvent.pointerOver(screen.getByRole("link", { name: "External" }));

    expect(preloadRoute).not.toHaveBeenCalled();
  });

  it("removes all delegated listeners on unmount", () => {
    const remove = vi.spyOn(document, "removeEventListener");
    const view = render(<RoutePreloadBridge />);

    view.unmount();

    expect(remove).toHaveBeenCalledWith("pointerover", expect.any(Function), true);
    expect(remove).toHaveBeenCalledWith("focusin", expect.any(Function), true);
    expect(remove).toHaveBeenCalledWith("pointerdown", expect.any(Function), true);
    remove.mockRestore();
  });
});
