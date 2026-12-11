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

// ConfirmModal needs the Big Screen GamepadProvider for focus registration;
// the page test only needs the age gate and its callbacks.
vi.mock("../../components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components/ui")>();
  return {
    ...actual,
    ConfirmModal: ({
      open,
      title,
      message,
      confirmLabel,
      onConfirm,
      onCancel,
    }: {
      open: boolean;
      title: string;
      message?: string;
      confirmLabel: string;
      onConfirm: () => void;
      onCancel: () => void;
    }) =>
      open ? (
        <div>
          <h2>{title}</h2>
          {message && <p>{message}</p>}
          <button type="button" onClick={onConfirm}>
            {confirmLabel}
          </button>
          <button type="button" onClick={onCancel}>
            cancel
          </button>
        </div>
      ) : null,
  };
});

const copyMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => copyMock,
}));

// Stateful stand-in for the real external stores in webGamePrefs: the page
// reads `useWebGameFavourites().isFavourite/toggle(summary)` and
// `useWebGameHidden()`, so the mock starts empty and flips on toggle
// (a static stub would pass the call-count assertion but never flip the
// favourite button's add/remove label).
const prefsMock = vi.hoisted(() => {
  const store = {
    entries: [] as { key: string; summary: unknown }[],
    keys: new Set<string>(),
    hiddenKeys: new Set<string>(),
    listeners: new Set<() => void>(),
  };
  const emit = () => {
    for (const listener of [...store.listeners]) listener();
  };
  const toggle = vi.fn((summary?: unknown) => {
    const game = summary as { source?: string; id?: string } | undefined;
    if (!game?.source || !game?.id) return false;
    const key = `${game.source}:${game.id}`;
    const isFavourite = !store.keys.has(key);
    store.keys = new Set(store.keys);
    if (isFavourite) {
      store.keys.add(key);
      store.entries = [{ key, summary }, ...store.entries];
    } else {
      store.keys.delete(key);
      store.entries = store.entries.filter((entry) => entry.key !== key);
    }
    emit();
    return isFavourite;
  });
  const hide = vi.fn((key: string) => {
    if (store.hiddenKeys.has(key)) return;
    store.hiddenKeys = new Set([...store.hiddenKeys, key]);
    emit();
  });
  const unhide = vi.fn((key: string) => {
    if (!store.hiddenKeys.has(key)) return;
    store.hiddenKeys = new Set(
      [...store.hiddenKeys].filter((hidden) => hidden !== key),
    );
    emit();
  });
  const clearHidden = vi.fn(() => {
    if (store.hiddenKeys.size === 0) return;
    store.hiddenKeys = new Set();
    emit();
  });
  const reset = () => {
    store.entries = [];
    store.keys = new Set<string>();
    store.hiddenKeys = new Set<string>();
    // mockClear (not mockReset) so toggle keeps its flipping implementation.
    toggle.mockClear();
    hide.mockClear();
    unhide.mockClear();
    clearHidden.mockClear();
    emit();
  };
  return {
    rememberWebGamePlayed: vi.fn(),
    toggle,
    hide,
    unhide,
    clearHidden,
    store,
    reset,
  };
});
vi.mock("../../utils/webGamePrefs", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    prefsMock.store.listeners.add(listener);
    return () => {
      prefsMock.store.listeners.delete(listener);
    };
  };
  return {
    rememberWebGamePlayed: prefsMock.rememberWebGamePlayed,
    useRecentWebGames: () => [],
    webGameKey: (source: string, id: string) => `${source}:${id}`,
    useWebGameFavourites: () => {
      const entries = useSyncExternalStore(
        subscribe,
        () => prefsMock.store.entries,
        () => prefsMock.store.entries,
      );
      return {
        entries,
        keys: prefsMock.store.keys,
        toggle: prefsMock.toggle,
        isFavourite: (key: string) =>
          entries.some((entry) => entry.key === key),
      };
    },
    useWebGameFavourite: (source: string, id: string) => {
      const entries = useSyncExternalStore(
        subscribe,
        () => prefsMock.store.entries,
        () => prefsMock.store.entries,
      );
      const key = `${source}:${id}`;
      return {
        isFavourite: entries.some((entry) => entry.key === key),
        toggle: prefsMock.toggle,
      };
    },
    useWebGameHidden: () => {
      const hiddenKeys = useSyncExternalStore(
        subscribe,
        () => prefsMock.store.hiddenKeys,
        () => prefsMock.store.hiddenKeys,
      );
      return {
        hiddenKeys,
        hide: prefsMock.hide,
        unhide: prefsMock.unhide,
        clearHidden: prefsMock.clearHidden,
      };
    },
    hideWebGame: prefsMock.hide,
    unhideWebGame: prefsMock.unhide,
    clearHiddenWebGames: prefsMock.clearHidden,
  };
});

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
  playMode: "framed",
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

const SPAWN_DETAIL: WebGameDetail = {
  source: "spawn",
  id: "spawn-1",
  slug: "spawn-game",
  title: "Spawn Game",
  author: "studio",
  url: "https://spawn.co/@studio/spawn-game",
  coverUrl: null,
  blurb: "Spawn pitch",
  genres: ["action"],
  rating: null,
  ratingCount: null,
  plays: 500,
  likes: 42,
  minAge: 18,
  releasedAt: "2025-01-01T00:00:00Z",
  playMode: "top-level",
  playable: true,
  descriptionHtml: "<p>Spawn description</p>",
  screenshots: [],
  tags: ["action"],
  playUrl: "https://spawn.co/@studio/spawn-game/play",
  embeddable: false,
};

const invokeMock = invoke as unknown as Mock;

function renderPage(path = "/webgames/gx/abc", state?: unknown) {
  const entry = state ? { pathname: path, state } : path;
  return render(
    <MemoryRouter initialEntries={[entry]}>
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
  prefsMock.reset();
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

  it("uses the route page URL hint for Spawn and plays the resolved /play URL", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "fetch_webgame_detail") return Promise.resolve(SPAWN_DETAIL);
      return Promise.resolve(null);
    });

    renderPage("/webgames/spawn/spawn-1", {
      webGameUrl: "https://spawn.co/@studio/spawn-game",
    });

    await screen.findByText("Spawn description");
    expect(invokeMock).toHaveBeenCalledWith("fetch_webgame_detail", {
      source: "spawn",
      id: "spawn-1",
      pageUrl: "https://spawn.co/@studio/spawn-game",
    });
    expect(screen.getByText(/42/)).toBeInTheDocument();
    expect(screen.getByText("webgames.adultBadge")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "webgames.play" }));
    expect(await screen.findByText("webgames.adultConfirmTitle")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "webgames.adultConfirmAction" }),
    );

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("open_webgame_player", {
        source: "spawn",
        gameId: "spawn-1",
        title: "Spawn Game",
        pageUrl: "https://spawn.co/@studio/spawn-game",
        playUrl: SPAWN_DETAIL.playUrl,
      }),
    );
  });

  it("toggles the favourite from the hero actions", async () => {
    renderPage();
    await screen.findByText("Long description");

    fireEvent.click(screen.getByRole("button", { name: "ports.favourite.add" }));

    expect(prefsMock.toggle).toHaveBeenCalledTimes(1);
    expect(prefsMock.toggle).toHaveBeenCalledWith(
      expect.objectContaining({ source: "gx", id: "abc", title: "Test Game" }),
    );
    // The mock store flips, so the hero button reflects the new state.
    const remove = screen.getByRole("button", { name: "ports.favourite.remove" });
    expect(remove).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(remove);
    expect(prefsMock.toggle).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", { name: "ports.favourite.add" }),
    ).toHaveAttribute("aria-pressed", "false");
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
