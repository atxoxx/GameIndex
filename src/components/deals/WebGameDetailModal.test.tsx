import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import type { WebGameDetail, WebGameSummary } from "../../types/webgames";
import WebGameDetailModal from "./WebGameDetailModal";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../../context/SteamGridDbContext", () => ({ useSteamGridArt: () => null }));
vi.mock("../../context/SettingsContext", () => ({ useAnimatedMediaEnabled: () => false }));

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

const SUMMARY: WebGameSummary = {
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
};

const DETAIL: WebGameDetail = {
  ...SUMMARY,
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

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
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

describe("WebGameDetailModal", () => {
  it("loads the portal detail and renders the modal sections", async () => {
    render(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);

    expect(invokeMock).toHaveBeenCalledWith("fetch_webgame_detail", {
      source: "gx",
      id: "abc",
    });
    expect(await screen.findByText("Long description")).toBeInTheDocument();
    expect(screen.getByText("Cozy")).toBeInTheDocument();
    expect(screen.getByText("webgames.about")).toBeInTheDocument();
  });

  it("starts the shared player from the footer and remembers the game", async () => {
    render(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);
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
    expect(prefsMock.rememberWebGamePlayed).toHaveBeenCalledWith(SUMMARY);
  });

  it("opens the portal page from the footer", async () => {
    const onOpenUrl = vi.fn();
    render(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={onOpenUrl} />);
    await screen.findByText("Long description");

    fireEvent.click(screen.getByRole("button", { name: "webgames.openPortal" }));

    expect(onOpenUrl).toHaveBeenCalledWith(SUMMARY.url);
  });

  it("toggles the favourite from the footer", async () => {
    render(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);
    await screen.findByText("Long description");

    fireEvent.click(screen.getByRole("button", { name: "ports.favourite.add" }));

    expect(prefsMock.toggle).toHaveBeenCalledTimes(1);
  });

  it("opens the full page and closes the modal", async () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter initialEntries={["/deals"]}>
        <WebGameDetailModal game={SUMMARY} onClose={onClose} onOpenUrl={vi.fn()} />
        <LocationProbe />
      </MemoryRouter>,
    );
    await screen.findByText("Long description");

    fireEvent.click(screen.getByRole("button", { name: "webgames.openPage" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent("/webgames/gx/abc"),
    );
  });

  it("renders navigation chevrons only when a handler is given", async () => {
    const onNavigate = vi.fn();
    const { rerender } = render(
      <WebGameDetailModal
        game={SUMMARY}
        onClose={vi.fn()}
        onOpenUrl={vi.fn()}
        onNavigate={onNavigate}
        canNavigate={{ prev: false, next: true }}
      />,
    );
    await screen.findByText("Long description");

    expect(screen.getByRole("button", { name: "webgames.prevGame" })).toBeDisabled();
    const next = screen.getByRole("button", { name: "webgames.nextGame" });
    expect(next).toBeEnabled();
    fireEvent.click(next);
    expect(onNavigate).toHaveBeenCalledWith(1);

    rerender(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "webgames.prevGame" })).toBeNull();
    expect(screen.queryByRole("button", { name: "webgames.nextGame" })).toBeNull();
  });

  it("shows the friendly failure state for a rate-limited portal", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "fetch_webgame_detail") {
        return Promise.reject(new Error("gx.games rate-limited the detail request"));
      }
      return Promise.resolve(null);
    });

    render(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);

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

  it("opens screenshots in the shared lightbox with arrow navigation", async () => {
    render(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);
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

  it("sanitizes portal description HTML before rendering", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "fetch_webgame_detail") {
        return Promise.resolve({
          ...DETAIL,
          descriptionHtml:
            '<p>Safe copy</p><script>window.evil = true</script><img src="javascript:alert(1)" onerror="alert(1)">',
        });
      }
      return Promise.resolve(null);
    });

    const { container } = render(
      <WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />,
    );

    expect(await screen.findByText("Safe copy")).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
  });
});
