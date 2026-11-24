import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import type { ReactNode } from "react";
import BigScreenStore from "./BigScreenStore";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("../../context/WishlistContext", () => ({
  useWishlistContext: () => ({ wishlist: [] }),
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../../context/BigScreenPrefsContext", () => ({
  useActivePreset: () => ({ id: "gameindex", library: "grid" }),
}));
vi.mock("../../hooks/useFocusable", () => ({
  useFocusable: () => ({}),
}));
vi.mock("../../hooks/useGameBackdropArt", () => ({
  useGameBackdropArt: () => ({ staticUrl: null, animatedUrl: null }),
}));
vi.mock("./BigScreenStoreRail", () => ({ default: () => null }));
vi.mock("../bigscreen/BigScreenDashboardBackdrop", () => ({
  default: () => null,
}));
vi.mock("../bigscreen/BigScreenPill", () => ({
  default: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../bigscreen/selection/BigScreenSelectionPreview", () => ({
  default: () => null,
}));
vi.mock("../bigscreen/selection/useFocusedGame", () => ({
  useFocusedGame: () => ({ item: null, railId: null, focusedId: null }),
}));

function RouteButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate("/store")}>
      go store
    </button>
  );
}

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

describe("BigScreenStore route traffic", () => {
  it("does not fetch store categories on the Wishlist route", async () => {
    invokeMock.mockResolvedValue([]);
    render(
      <MemoryRouter initialEntries={["/wishlist"]}>
        <BigScreenStore />
        <RouteButton />
      </MemoryRouter>,
    );

    expect(screen.getByText("nav.wishlist")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("go store"));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(4));
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual([
      "fetch_store_games",
      "fetch_store_games",
      "fetch_store_games",
      "fetch_store_games",
    ]);
  });
});
