import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import type { WebGameDetail } from "../../types/webgames";
import WebGamePage from "./WebGamePage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const language = vi.hoisted(() => ({ t: (key: string) => key }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: language.t, language: "en" }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const copyMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => copyMock,
}));

const prefsMock = vi.hoisted(() => ({
  rememberWebGamePlayed: vi.fn(),
  toggle: vi.fn(),
}));
vi.mock("../../utils/webGamePrefs", () => ({
  rememberWebGamePlayed: prefsMock.rememberWebGamePlayed,
  useWebGameFavourite: () => ({ isFavourite: false, toggle: prefsMock.toggle }),
}));

const DETAIL: WebGameDetail = {
  source: "gx",
  id: "abc",
  slug: "test-game",
  title: "Test Game",
  author: "Studio",
  url: "https://gx.games/games/abc/test-game/",
  coverUrl: null,
  blurb: "Short pitch",
  genres: ["Puzzle"],
  rating: 4.2,
  ratingCount: 12,
  plays: 1000,
  releasedAt: "2025-01-01T00:00:00Z",
  playable: true,
  descriptionHtml: "<p>Long description</p>",
  screenshots: [
    "https://example.com/shot-1.jpg",
    "https://example.com/shot-2.jpg",
  ],
  tags: ["Cozy"],
  playUrl: null,
  embeddable: true,
};

const invokeMock = invoke as unknown as Mock;

function renderPage(path = "/webgames/gx/abc") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/webgames" element={<WebGamePage />} />
        <Route path="/webgames/:source/:id" element={<WebGamePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // jsdom has no layout engine; the lightbox scrolls its active thumbnail.
  Element.prototype.scrollIntoView = vi.fn();
  invokeMock.mockReset();
  prefsMock.rememberWebGamePlayed.mockReset();
  prefsMock.toggle.mockReset();
  copyMock.mockReset().mockResolvedValue(true);
  invokeMock.mockImplementation((command: string) => {
    if (command === "fetch_webgame_detail") return Promise.resolve(DETAIL);
    return Promise.resolve(null);
  });
});

describe("WebGamePage", () => {
  it("renders the portal detail on the full page", async () => {
    renderPage();

    expect(invokeMock).toHaveBeenCalledWith("fetch_webgame_detail", {
      source: "gx",
      id: "abc",
    });
    expect(await screen.findByText("Long description")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Test Game" })).toBeInTheDocument();
    expect(screen.getByText("Cozy")).toBeInTheDocument();
  });

  it("starts the player and remembers the game", async () => {
    renderPage();
    await screen.findByText("Long description");

    fireEvent.click(screen.getByRole("button", { name: "webgames.play" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("open_webgame_player", {
        source: "gx",
        gameId: "abc",
        title: "Test Game",
        pageUrl: "https://gx.games/games/abc/test-game/",
      }),
    );
    expect(prefsMock.rememberWebGamePlayed).toHaveBeenCalledTimes(1);
    expect(prefsMock.rememberWebGamePlayed).toHaveBeenCalledWith(
      expect.objectContaining({ source: "gx", id: "abc", title: "Test Game" }),
    );
    expect(prefsMock.rememberWebGamePlayed.mock.calls[0][0]).not.toHaveProperty(
      "descriptionHtml",
    );
  });

  it("toggles the favourite from the hero actions", async () => {
    renderPage();
    await screen.findByText("Long description");

    fireEvent.click(screen.getByRole("button", { name: "ports.favourite.add" }));

    expect(prefsMock.toggle).toHaveBeenCalledTimes(1);
  });

  it("shows the friendly failure state with diagnostics and retry", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "fetch_webgame_detail") {
        return Promise.reject(new Error("gx.games rate-limited the detail request"));
      }
      return Promise.resolve(null);
    });

    renderPage();

    expect(await screen.findByText("webgames.errorTitle")).toBeInTheDocument();
    expect(screen.getByText("webgames.rateLimited")).toBeInTheDocument();
    expect(screen.getByText("gx.games rate-limited the detail request")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "ports.error.copyDetails" }));
    expect(copyMock).toHaveBeenCalledWith(
      expect.stringContaining("gx.games rate-limited the detail request"),
    );

    const callsBefore = invokeMock.mock.calls.filter(
      (call) => call[0] === "fetch_webgame_detail",
    ).length;
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await waitFor(() =>
      expect(
        invokeMock.mock.calls.filter((call) => call[0] === "fetch_webgame_detail"),
      ).toHaveLength(callsBefore + 1),
    );
  });

  it("shows the route error without diagnostics for a bad link", async () => {
    renderPage("/webgames");

    expect(await screen.findByText("webgames.errorTitle")).toBeInTheDocument();
    expect(screen.getByText("webgames.badRoute")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ports.error.copyDetails" })).toBeNull();
  });

  it("opens screenshots in the shared lightbox with arrow navigation", async () => {
    renderPage();
    await screen.findByText("Long description");

    const shots = screen.getAllByRole("button", { name: "screenshots.openAria" });
    expect(shots).toHaveLength(2);
    fireEvent.click(shots[0]);

    expect(document.querySelector(".image-lightbox")).not.toBeNull();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByText("2 / 2")).toBeInTheDocument());

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".image-lightbox")).toBeNull());
  });
});
