import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import TopNav from "./TopNav";
import StoreSearchBar from "./store/StoreSearchBar";
import StoreSearchPalette from "./store/StoreSearchPalette";
import type { StoreCatalogue } from "../hooks/useStoreCatalogue";

vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../hooks/useAppVersion", () => ({ useAppVersion: () => null }));
vi.mock("../context/DownloadContext", () => ({ useActiveDownloadCount: () => 0 }));
vi.mock("../context/GameContext", () => ({
  useGameById: () => null,
  useRunningIds: () => [],
}));
vi.mock("../context/BigScreenContext", () => ({
  useBigScreen: () => ({ isBigScreen: false, setBigScreen: vi.fn() }),
}));
vi.mock("../context/SavesContext", () => ({ useSaves: () => ({ enabled: false }) }));
vi.mock("../context/SettingsContext", () => ({
  useNavbarSettings: () => ({ navbarMode: "compact", showNavbarNowPlaying: false }),
  useLayoutSettings: () => ({
    interfaceVisibility: {},
    navbarTabOrder: [],
    navbarButtonOrder: [],
  }),
}));
vi.mock("../pages/unseenCommunity", () => ({
  getUnseenCommunityItems: () => 0,
  clearUnseenCommunityItems: vi.fn(),
  subscribeUnseenCommunity: () => () => {},
}));
vi.mock("./WindowControls", () => ({ default: () => null }));
vi.mock("./notifications/NotificationCenter", () => ({ default: () => null }));
vi.mock("./tasks/TaskCenter", () => ({ default: () => null }));
vi.mock("./AsyncSurface", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./CommandPalette", () => ({
  default: () => (
    <div data-testid="global-palette" role="dialog" aria-modal="true">
      Global palette
    </div>
  ),
}));
vi.mock("./DownloadPopover", () => ({ default: () => null }));
vi.mock("../utils/preloads", () => ({
  preloadCommandPalette: vi.fn(),
  preloadDownloadPopover: vi.fn(),
}));
vi.mock("../utils/preload", () => ({
  useIdlePrefetch: () => {},
  usePrefetchOnIntent: () => ({}),
}));
vi.mock("../utils/routePreload", () => ({ preloadRoute: vi.fn() }));
vi.mock("../utils/soundEffects", () => ({ playTabSound: vi.fn() }));
vi.mock("../hooks/useSearchSuggestions", () => ({
  useSearchSuggestions: () => ({ suggestions: [], loading: false }),
}));

const catalogue = {
  searchQuery: "",
  recentSearches: [],
  clearRecentSearches: vi.fn(),
  removeRecentSearch: vi.fn(),
  setSearchQuery: vi.fn(),
  setSearchQueryImmediate: vi.fn(),
  applyExternalQuery: vi.fn(),
  onCardClick: vi.fn(),
} as unknown as StoreCatalogue;

function renderShell() {
  return render(
    <MemoryRouter initialEntries={["/store"]}>
      <TopNav />
      <StoreSearchBar value="" onChange={vi.fn()} visible />
      <StoreSearchPalette catalogue={catalogue} />
    </MemoryRouter>
  );
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("Ctrl+K ownership", () => {
  it("lets capture-phase TopNav claim the shortcut before all Store bubble handlers", async () => {
    let observedDefaultPrevented = false;
    const bubbleObserver = (event: KeyboardEvent) => {
      observedDefaultPrevented = event.defaultPrevented;
    };
    window.addEventListener("keydown", bubbleObserver);
    try {
      renderShell();
      const storeInput = screen.getByRole("combobox", { name: "store.searchPlaceholder" });

      fireEvent.keyDown(window, { key: "k", ctrlKey: true });

      expect(await screen.findByTestId("global-palette")).toBeInTheDocument();
      expect(observedDefaultPrevented).toBe(true);
      expect(storeInput).not.toHaveFocus();
      expect(document.querySelector(".store-search-palette-scrim")).toBeNull();

      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      expect(screen.queryByTestId("global-palette")).toBeNull();
    } finally {
      window.removeEventListener("keydown", bubbleObserver);
    }
  });

  it("ignores a shortcut that was already defaultPrevented", () => {
    renderShell();
    const event = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    event.preventDefault();

    fireEvent(window, event);

    expect(screen.queryByTestId("global-palette")).toBeNull();
    expect(document.querySelector(".store-search-palette-scrim")).toBeNull();
    expect(screen.getByRole("combobox")).not.toHaveFocus();
  });

  it("does not let Store handlers steal focus or open a second palette while one is active", () => {
    const activePalette = document.createElement("div");
    activePalette.className = "cp-backdrop";
    activePalette.setAttribute("role", "dialog");
    activePalette.setAttribute("aria-modal", "true");
    document.body.appendChild(activePalette);
    renderShell();

    fireEvent.keyDown(window, { key: "k", metaKey: true });

    expect(document.querySelector(".store-search-palette-scrim")).toBeNull();
    expect(screen.getByRole("combobox")).not.toHaveFocus();
  });
});
