import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GameGalleryTab } from "./GameGalleryTab";
import type { GalleryController } from "../../../pages/community/gallery/useGallery";
import type { Game } from "../../../types/game";

vi.mock("../../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../../ui", () => ({
  Button: ({ children }: { children?: React.ReactNode }) => <button>{children}</button>,
  ConfirmModal: () => null,
}));
vi.mock("../../../pages/community/gallery/MediaWall", () => ({
  MediaWall: ({ media }: { media: Array<{ path: string }> }) => (
    <div data-testid="media-wall">{media.map((item) => item.path).join("|")}</div>
  ),
}));
vi.mock("../../../pages/community/gallery/CaptureLightbox", () => ({
  CaptureLightbox: () => null,
}));

const game: Game = {
  id: "game-1",
  name: "Elden Ring",
  path: "",
  platform: "Steam",
  installed: true,
  playTime: "0h",
  addedAt: 1,
};

function galleryValue(): GalleryController {
  return {
    totalCaptures: 2,
    allGroups: [
      {
        key: "steam-1",
        gameName: "Elden Ring",
        folderPath: "C:/Captures/Elden Ring",
        screenshots: [],
        source: "steam",
      },
      {
        key: "gameindex-clips",
        gameName: "Elden Ring",
        folderPath: "",
        screenshots: [],
        source: "gameindex",
      },
    ],
    visibleMedia: [
      { media: { path: "C:/Captures/Elden Ring/one.png", modifiedAt: 1 }, label: "Elden Ring" },
      { media: { path: "C:/Clips/Elden.mp4", modifiedAt: 2 }, label: "Elden Ring" },
    ],
    albums: [],
    favorites: new Set(),
    search: "",
    sourceFilter: null,
    favoritesOnly: false,
    mediaKind: "all",
    filtersActive: false,
    isDetecting: false,
    isScanning: false,
    setSearch: vi.fn(),
    setSourceFilter: vi.fn(),
    setFavoritesOnly: vi.fn(),
    setMediaKind: vi.fn(),
    clearFilters: vi.fn(),
    detect: vi.fn(),
    ensureDetected: vi.fn(),
    deleteMedia: vi.fn(),
    toggleFavorite: vi.fn(),
  } as unknown as GalleryController;
}

describe("GameGalleryTab", () => {
  it("shows the game's flat capture wall and count", () => {
    render(<GameGalleryTab game={game} gallery={galleryValue()} />);

    expect(screen.getAllByText("game.tab.gallery").length).toBeGreaterThan(0);
    expect(screen.getByText("profile.captureCount")).toBeInTheDocument();
    expect(screen.getByTestId("media-wall")).toHaveTextContent(
      "C:/Captures/Elden Ring/one.png|C:/Clips/Elden.mp4",
    );
  });
});
