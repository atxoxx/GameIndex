import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../context/ToastContext", () => ({
  useToast: () => ({ showToast: () => {} }),
}));
vi.mock("../context/LanguageContext", async () => {
  const { translate } = await import("../i18n");
  return {
    useLanguage: () => ({
      language: "en",
      setLanguage: async () => {},
      languages: [],
      t: (key: string, vars?: Record<string, unknown>) => translate(key, "en", vars),
    }),
  };
});

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import PlayerCountBadge from "./PlayerCountBadge";
import type { SteamPlayerHistory } from "../types/game";

const invoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

// The chart measures its container; jsdom has no ResizeObserver.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", NoopResizeObserver);

const history: SteamPlayerHistory = {
  appId: 730,
  points: [
    { timestamp: 1_700_000_000_000, count: 30_000 },
    { timestamp: 1_700_086_400_000, count: 41_000 },
    { timestamp: 1_700_172_800_000, count: 55_000 },
    { timestamp: 1_700_259_200_000, count: 42_318 },
  ],
  current: 42_318,
  peakInRange: 68_412,
  peakInRangeAt: 1_700_172_800_000,
  peakAllTime: 953_426,
  peakAllTimeAt: 1_645_000_000_000,
  averageInRange: 37_806,
  previousAverageInRange: 33_755,
  sampleCount: 4,
  downsampled: false,
};

function mockHappyPath() {
  invoke.mockImplementation((command: string) => {
    switch (command) {
      case "get_steam_player_count":
        return Promise.resolve(42_318);
      case "get_steam_player_history":
        return Promise.resolve(history);
      default:
        return Promise.resolve(null);
    }
  });
}

async function openModal() {
  render(<PlayerCountBadge appId={730} gameName="Counter-Strike 2" />);
  const badge = await screen.findByRole("button", {
    name: /players currently in this game/i,
  });
  fireEvent.click(badge);
  return screen.findByRole("dialog");
}

afterEach(cleanup);

beforeEach(() => {
  invoke.mockReset();
});

describe("PlayerCountBadge / PlayerCountModal", () => {
  it("opens a floating modal with the live count, trend and 7-day sparkline", async () => {
    mockHappyPath();
    const dialog = await openModal();

    expect(within(dialog).getByRole("heading", { name: "Counter-Strike 2" })).toBeInTheDocument();
    expect(within(dialog).getByText("Overview")).toBeInTheDocument();
    expect(within(dialog).getByText("Activity")).toBeInTheDocument();
    expect(within(dialog).getByText("Community")).toBeInTheDocument();
    expect(within(dialog).getByText("42,318")).toBeInTheDocument();
    expect(within(dialog).getByText("Last 7 days")).toBeInTheDocument();

    // 37,806 average vs 33,755 previous ≈ +12%
    expect(within(dialog).getByText(/\+12%/)).toBeInTheDocument();

    // Reviews and static metadata now live on the Game page overview only.
    expect(invoke).not.toHaveBeenCalledWith(
      "get_steam_game_stats",
      expect.anything()
    );
  });

  it("switches to Activity and renders the range controls and peak band", async () => {
    mockHappyPath();
    const dialog = await openModal();

    fireEvent.click(within(dialog).getByRole("tab", { name: "Activity" }));

    expect(await within(dialog).findByText("Concurrent Steam players")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "7d" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(within(dialog).getByRole("group", { name: "Activity statistics" })).toBeInTheDocument();
    expect(within(dialog).getByText("68.4K")).toBeInTheDocument();

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "get_steam_player_history",
        expect.objectContaining({ appId: 730, rangeDays: 7 })
      )
    );
  });

  it("surfaces a retry when the history request fails", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "get_steam_player_count") return Promise.resolve(42_318);
      return Promise.reject("steamcharts is down");
    });

    const dialog = await openModal();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Activity" }));

    expect(
      await within(dialog).findByText("Player history unavailable")
    ).toBeInTheDocument();

    const retry = within(dialog).getByRole("button", { name: "Retry" });
    fireEvent.click(retry);

    await waitFor(() =>
      expect(
        invoke.mock.calls.filter(([command]) => command === "get_steam_player_history")
          .length
      ).toBeGreaterThanOrEqual(3)
    );
  });

  it("renders a static reading on Big Picture without a modal", async () => {
    mockHappyPath();
    const { container } = render(
      <PlayerCountBadge appId={730} interactive={false} />
    );

    await waitFor(() =>
      expect(container.querySelector(".steam-player-count--static")).not.toBeNull()
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows Twitch viewers and the MMO Stats estimate on the Community tab", async () => {
    invoke.mockImplementation((command: string) => {
      switch (command) {
        case "get_steam_player_count":
          return Promise.resolve(42_318);
        case "get_steam_player_history":
          return Promise.resolve(history);
        case "get_twitch_viewers":
          return Promise.resolve({
            gameId: "21779",
            gameName: "World of Warcraft",
            viewers: 123_456,
            streams: 210,
            exact: true,
            asOf: Date.now(),
            directoryUrl: "https://www.twitch.tv/directory/category/world-of-warcraft",
          });
        case "get_mmo_estimate":
          return Promise.resolve({
            slug: "world-of-warcraft",
            asOf: "2026-11-23",
            players: 730_000,
            low: 419_750,
            high: 1_581_667,
            confidence: "LOW",
            stale: false,
            sourceUrl: "https://mmostats.com/game/world-of-warcraft",
          });
        default:
          return Promise.resolve(null);
      }
    });

    const dialog = await openModal();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Community" }));

    expect(await within(dialog).findByText("Twitch viewers")).toBeInTheDocument();
    expect(within(dialog).getByText("123.5K")).toBeInTheDocument();
    expect(within(dialog).getByText("210 live channels")).toBeInTheDocument();
    expect(within(dialog).getByText(/730K/)).toBeInTheDocument();
    expect(within(dialog).getByText(/419.8K–1.6M/)).toBeInTheDocument();
    expect(within(dialog).getByText(/low confidence/)).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("get_mmo_estimate", {
      gameName: "Counter-Strike 2",
    });
  });

  it("gives a non-Steam game a Community trigger that opens on community data", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "get_twitch_viewers") {
        return Promise.resolve({
          gameId: "21779",
          gameName: "World of Warcraft",
          viewers: 98_765,
          streams: 180,
          exact: true,
          asOf: Date.now(),
          directoryUrl: "https://www.twitch.tv/directory/category/world-of-warcraft",
        });
      }
      if (command === "get_mmo_estimate") {
        return Promise.resolve({
          slug: "world-of-warcraft",
          asOf: "2026-11-23",
          players: 730_000,
          low: 419_750,
          high: 1_581_667,
          confidence: "LOW",
          stale: false,
          sourceUrl: "https://mmostats.com/game/world-of-warcraft",
        });
      }
      return Promise.resolve(null);
    });

    render(<PlayerCountBadge igdbId={115} gameName="World of Warcraft" />);
    const trigger = await screen.findByRole("button", { name: /community stats/i });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("tab", { name: "Overview" })).not.toBeInTheDocument();
    expect(await within(dialog).findByText("Twitch viewers")).toBeInTheDocument();
    expect(within(dialog).getByText("98.8K")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("get_twitch_viewers", {
      igdbId: 115,
      gameName: "World of Warcraft",
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "get_steam_player_count",
      expect.anything()
    );
  });

  it("explains the MMO Stats abstention instead of hiding the card", async () => {    invoke.mockImplementation((command: string) => {
      if (command === "get_twitch_viewers") {
        return Promise.resolve({
          gameId: "27471",
          gameName: "Minecraft",
          viewers: 21_300,
          streams: 1_469,
          exact: false,
          asOf: Date.now(),
          directoryUrl: "https://www.twitch.tv/directory/category/minecraft",
        });
      }
      return Promise.resolve(null);
    });

    render(<PlayerCountBadge igdbId={1234} gameName="Minecraft" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /community stats/i })
    );

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Twitch viewers")).toBeInTheDocument();
    expect(
      await within(dialog).findByText(
        "MMO Stats has no reliable estimate for this game."
      )
    ).toBeInTheDocument();
  });

  it("offers Community for a game that has only a title", async () => {
    invoke.mockResolvedValue(null);

    render(<PlayerCountBadge gameName="World of Warcraft" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /community stats/i })
    );

    await screen.findByRole("dialog");
    expect(invoke).toHaveBeenCalledWith("get_twitch_viewers", {
      igdbId: null,
      gameName: "World of Warcraft",
    });
    expect(invoke).toHaveBeenCalledWith("get_mmo_estimate", {
      gameName: "World of Warcraft",
    });
  });

  it("falls back to the Community trigger when Steam has no reading", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "get_steam_player_count") return Promise.resolve(null);
      return Promise.resolve(null);
    });

    render(<PlayerCountBadge appId={999} gameName="World of Warcraft" />);
    expect(
      await screen.findByRole("button", { name: /community stats/i })
    ).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("get_steam_player_count", { appId: 999 });
  });
});
