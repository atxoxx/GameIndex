import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import type { ItchGameDetail, ItchGameSummary } from "../../types/itch";
import ItchGameDetailModal from "./ItchGameDetailModal";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../../context/DownloadContext", () => ({
  useDownloads: () => ({
    defaultDownloadPath: "C:/Games",
    addDirectDownload: addDirectDownloadMock,
  }),
}));
vi.mock("../../context/SteamGridDbContext", () => ({ useSteamGridArt: () => null }));
vi.mock("../../context/SettingsContext", () => ({ useAnimatedMediaEnabled: () => false }));

const addDirectDownloadMock = vi.fn().mockResolvedValue({});

const SUMMARY: ItchGameSummary = {
  id: "123",
  slug: "author/game",
  url: "https://author.itch.io/game",
  title: "Itch Game",
  author: "author",
  authorUrl: "https://author.itch.io",
  coverUrl: null,
  blurb: null,
  price: null,
  originalPrice: null,
  discountPercent: 0,
  onSale: false,
  genre: null,
  platforms: ["Windows"],
  playableInBrowser: true,
};

const DETAIL: ItchGameDetail = {
  ...SUMMARY,
  descriptionHtml: "<p>About the game</p>",
  screenshots: ["https://example.com/shot.jpg"],
  trailerUrl: null,
  tags: ["puzzle"],
  info: [],
  uploads: [{ id: "55", name: "Windows build", size: "20 MB", platforms: ["Windows"] }],
  playUrl: "https://html-classic.itch.zone/html/1/index.html",
  purchaseUrl: null,
  rating: 4.5,
  ratingCount: 12,
  status: null,
  updated: null,
  released: "2024-05-01",
  devlogCount: 0,
  commentCount: 0,
  currency: "USD",
};

const invokeMock = invoke as unknown as Mock;

beforeEach(() => {
  invokeMock.mockReset();
  addDirectDownloadMock.mockClear();
  invokeMock.mockImplementation((command: string) => {
    if (command === "fetch_itch_game_detail") return Promise.resolve(DETAIL);
    if (command === "resolve_itch_download") {
      return Promise.resolve({
        url: "https://cdn.example.com/game.zip",
        external: false,
        fileName: "Windows build.zip",
      });
    }
    return Promise.resolve(null);
  });
});

describe("ItchGameDetailModal", () => {
  it("loads the detail and renders the itch sections", async () => {
    render(<ItchGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);

    expect(invokeMock).toHaveBeenCalledWith("fetch_itch_game_detail", {
      url: "author/game",
    });
    expect(await screen.findByText("About the game")).toBeInTheDocument();
    expect(screen.getByText("puzzle")).toBeInTheDocument();
    expect(screen.getByText("Windows build")).toBeInTheDocument();
  });

  it("plays the browser build in the itch player window", async () => {
    render(<ItchGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);
    await screen.findByText("About the game");

    fireEvent.click(screen.getByRole("button", { name: "itch.playInApp" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("open_itch_player", {
        gameId: "123",
        title: "Itch Game",
        playUrl: DETAIL.playUrl,
        pageUrl: DETAIL.url,
      }),
    );
  });

  it("queues a download with the resolved file name", async () => {
    render(<ItchGameDetailModal game={SUMMARY} onClose={vi.fn()} onOpenUrl={vi.fn()} />);
    await screen.findByText("About the game");

    fireEvent.click(screen.getByRole("button", { name: "itch.download" }));

    await waitFor(() =>
      expect(addDirectDownloadMock).toHaveBeenCalledWith(
        "https://cdn.example.com/game.zip",
        "C:/Games/Windows build.zip",
        null,
        "itch.io",
        true,
      ),
    );
  });
});
