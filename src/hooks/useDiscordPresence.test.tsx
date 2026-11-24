import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Game } from "../types/game";
import type { TorrentDownload } from "../types/download";
import type { DiscordPresenceSettings } from "../context/SettingsContext";
import { useDiscordPresence } from "./useDiscordPresence";

const { emitMock, listenMock, playingBuilder, state } = vi.hoisted(() => ({
  emitMock: vi.fn().mockResolvedValue(undefined),
  listenMock: vi.fn(async () => () => {}),
  playingBuilder: vi.fn((game: unknown, id: string) => ({
    state: "playing",
    details: (game as { name?: string } | undefined)?.name ?? id,
    statusDisplay: "details",
  })),
  state: {
    pathname: "/home",
    game: undefined as Game | undefined,
    running: [] as string[],
    counts: { total: 0, installed: 0 },
    wishlistCount: 0,
    downloads: [] as TorrentDownload[],
    activity: null,
    bigScreen: false,
    settings: {
      discordRichPresence: true,
      discordShowBrowsing: true,
      discordShowDownloads: true,
      discordShowArt: true,
      discordShowPlaytime: true,
      discordShowWebsiteButton: true,
      discordShowStoreButton: true,
      discordShowAchievements: true,
      discordShowExtraDetails: true,
      discordStatusDisplay: "details",
    } as DiscordPresenceSettings,
    achievement: null,
  },
}));

vi.mock("@tauri-apps/api/event", () => ({ emit: emitMock, listen: listenMock }));
vi.mock("react-router-dom", () => ({ useLocation: () => ({ pathname: state.pathname }) }));
vi.mock("../context/GameContext", () => ({
  useLibraryCounts: () => state.counts,
  useRunningIds: () => state.running,
  useGameById: () => state.game,
}));
vi.mock("../context/PresenceContext", () => ({
  usePresence: () => ({
    storePlatforms: [],
    modsGameName: null,
    storeGameName: null,
    storeGameArt: null,
    activity: state.activity,
  }),
}));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params
        ? `${key}(${Object.entries(params)
            .map(([name, value]) => `${name}=${value}`)
            .join(",")})`
        : key,
  }),
}));
vi.mock("../context/SettingsContext", () => ({
  useDiscordSettings: () => state.settings,
}));
vi.mock("../context/DownloadContext", () => ({
  usePresenceDownloads: () => state.downloads,
}));
vi.mock("../context/WishlistContext", () => ({
  useWishlistCount: () => state.wishlistCount,
}));
vi.mock("../context/AchievementContext", () => ({
  useAchievementOverview: () => ({
    getAchievementSummary: () => state.achievement,
  }),
}));
vi.mock("../context/BigScreenContext", () => ({
  useBigScreen: () => ({ isBigScreen: state.bigScreen }),
}));
vi.mock("../context/game/discordPlayingPresence", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../context/game/discordPlayingPresence")>();
  return { ...actual, buildPlayingPresence: playingBuilder };
});

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "hk",
    name: "Hollow Knight",
    path: "C:/games/hk.exe",
    platform: "Local",
    installed: true,
    playTime: "0h",
    addedAt: 1,
    ...overrides,
  };
}

function makeDownload(overrides: Partial<TorrentDownload> = {}): TorrentDownload {
  return {
    id: "dl-1",
    kind: "torrent",
    name: "Some Game",
    sourceUri: "magnet:?xt=urn:btih:abc",
    savePath: "C:/Downloads",
    downloaded: 420,
    totalSize: 1000,
    progress: 0.42,
    downloadSpeed: 1_000_000,
    uploadSpeed: 0,
    peers: 5,
    seeds: 2,
    status: { kind: "downloading" },
    gameId: null,
    sourceName: "Source",
    addedAt: 1_700_000_000,
    files: [],
    ...overrides,
  };
}

function resetState() {
  state.pathname = "/home";
  state.game = undefined;
  state.running = [];
  state.counts = { total: 0, installed: 0 };
  state.wishlistCount = 0;
  state.downloads = [];
  state.activity = null;
  state.bigScreen = false;
  state.settings = {
    ...state.settings,
    discordRichPresence: true,
    discordShowBrowsing: true,
    discordShowDownloads: true,
    discordShowArt: true,
    discordShowPlaytime: true,
    discordShowWebsiteButton: true,
    discordShowStoreButton: true,
    discordShowAchievements: true,
    discordShowExtraDetails: true,
    discordStatusDisplay: "details",
  };
  state.achievement = null;
}

beforeEach(() => {
  resetState();
  emitMock.mockClear();
  listenMock.mockClear();
  playingBuilder.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useDiscordPresence narrow subscriptions", () => {
  it("builds playing presence from the running title without re-emitting unchanged payloads", async () => {
    const game = makeGame();
    state.game = game;
    state.running = ["hk"];
    const view = renderHook(() => useDiscordPresence());

    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        "discord-presence-update",
        expect.objectContaining({ state: "playing", details: "Hollow Knight" }),
      ),
    );
    const sent = emitMock.mock.calls.length;
    expect(playingBuilder).toHaveBeenCalledWith(
      game,
      "hk",
      "Hollow Knight",
      expect.any(Object),
      expect.any(Function),
    );

    state.counts = { total: 714, installed: 300 };
    state.wishlistCount = 42;
    view.rerender();

    expect(emitMock).toHaveBeenCalledTimes(sent);
  });

  it("uses count-only library data for browsing and resolves the route game narrowly", async () => {
    const game = makeGame();
    state.pathname = "/library/hk";
    state.game = game;
    state.counts = { total: 714, installed: 300 };

    renderHook(() => useDiscordPresence());

    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        "discord-presence-update",
        expect.objectContaining({
          state: "browsing",
          details: "discordPresence.browsingGamePage(game=Hollow Knight)",
          statusDisplay: "details",
        }),
      ),
    );
  });

  it("uses the home/library counts without a library array", async () => {
    state.pathname = "/home";
    state.counts = { total: 714, installed: 300 };

    renderHook(() => useDiscordPresence());

    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        "discord-presence-update",
        expect.objectContaining({
          details: "discordPresence.browsingAppCount(count=714)",
        }),
      ),
    );
  });

  it("keeps the 15-second download throttle on progress-only updates", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    state.pathname = "/downloads";
    state.downloads = [makeDownload()];
    const view = renderHook(() => useDiscordPresence());

    expect(emitMock).toHaveBeenCalledWith(
      "discord-presence-update",
      expect.objectContaining({ state: "downloading" }),
    );
    const firstEmitCount = emitMock.mock.calls.length;

    vi.advanceTimersByTime(5_000);
    state.downloads = [makeDownload({ progress: 0.5, downloaded: 500 })];
    view.rerender();
    expect(emitMock).toHaveBeenCalledTimes(firstEmitCount);

    vi.advanceTimersByTime(11_000);
    state.downloads = [makeDownload({ progress: 0.6, downloaded: 600 })];
    view.rerender();
    expect(emitMock.mock.calls.length).toBeGreaterThan(firstEmitCount);
  });

  it("still emits stopped when rich presence is disabled", async () => {
    state.settings.discordRichPresence = false;

    renderHook(() => useDiscordPresence());

    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith("discord-presence-update", {
        state: "stopped",
      }),
    );
  });
});
