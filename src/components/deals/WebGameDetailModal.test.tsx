import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  screenshots: ["https://example.com/shot.jpg"],
  tags: ["Cozy"],
  playUrl: null,
  embeddable: true,
};

const invokeMock = invoke as unknown as Mock;

beforeEach(() => {
  invokeMock.mockReset();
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

  it("starts the shared player from the footer", async () => {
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
  });

  it("opens the portal page from the footer", async () => {
    const onOpenUrl = vi.fn();
    render(<WebGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={onOpenUrl} />);
    await screen.findByText("Long description");

    fireEvent.click(screen.getByRole("button", { name: "webgames.openPortal" }));

    expect(onOpenUrl).toHaveBeenCalledWith(SUMMARY.url);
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
