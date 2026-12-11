import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { WebGameSummary } from "../../types/webgames";
import WebGameCard from "./WebGameCard";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../context/SteamGridDbContext", () => ({ useSteamGridArt: () => null }));
vi.mock("../../context/SettingsContext", () => ({ useAnimatedMediaEnabled: () => false }));
vi.mock("./useWebGameCover", () => ({
  useWebGameCover: () => ({ ref: { current: null }, coverUrl: null }),
}));
vi.mock("../../utils/webGamePrefs", () => ({
  rememberWebGamePlayed: vi.fn(),
  useRecentWebGames: () => [],
  useWebGameFavourite: () => ({ isFavourite: false, toggle: vi.fn() }),
  webGameKey: (source: string, id: string) => `${source}:${id}`,
}));

function game(overrides: Partial<WebGameSummary> = {}): WebGameSummary {
  return {
    source: "spawn",
    id: "spawn-1",
    slug: "spawn-game",
    title: "Spawn Game",
    author: "Studio",
    url: "https://spawn.co/@studio/spawn-game",
    coverUrl: null,
    blurb: null,
    genres: ["action"],
    rating: null,
    ratingCount: null,
    plays: null,
    releasedAt: null,
    playMode: "top-level",
    playable: true,
    ...overrides,
  };
}

function view(item: WebGameSummary) {
  return render(
    <WebGameCard
      game={item}
      density="cozy"
      index={0}
      onOpenUrl={vi.fn()}
      onInspect={vi.fn()}
      onPlay={vi.fn()}
    />,
  );
}

describe("WebGameCard", () => {
  it("shows Spawn likes and the 18+ badge when present", () => {
    view(game({ likes: 42, minAge: 18 }));

    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("webgames.adultBadge")).toBeInTheDocument();
  });

  it("leaves the adult badge off a game below the 18+ threshold", () => {
    view(game({ likes: 7, minAge: 13 }));

    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.queryByText("webgames.adultBadge")).toBeNull();
  });

  it("routes an 18+ card play through the detail modal", () => {
    const onPlay = vi.fn();
    const onInspect = vi.fn();
    render(
      <WebGameCard
        game={game({ minAge: 18 })}
        density="cozy"
        index={0}
        onOpenUrl={vi.fn()}
        onInspect={onInspect}
        onPlay={onPlay}
      />,
    );

    fireEvent.click(screen.getByText("webgames.play"));

    expect(onInspect).toHaveBeenCalledTimes(1);
    expect(onPlay).not.toHaveBeenCalled();
  });
});
