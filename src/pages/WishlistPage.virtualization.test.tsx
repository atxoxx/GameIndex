import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import WishlistPage from "./WishlistPage";

const state = vi.hoisted(() => {
  const now = Date.now();
  const entries = [
    {
      slug: "game-0",
      name: "Game 0",
      addedAt: now,
      firstReleaseDate: new Date(now + 25 * 3_600_000).toISOString(),
      note: "",
    },
    {
      slug: "game-1",
      name: "Game 1",
      addedAt: now - 1,
      firstReleaseDate: new Date(now + 25 * 3_600_000).toISOString(),
      note: "",
    },
    ...Array.from({ length: 198 }, (_, index) => ({
      slug: `game-${index + 2}`,
      name: `Game ${index + 2}`,
      addedAt: now - index - 2,
      firstReleaseDate: new Date(now - 86_400_000).toISOString(),
      note: "",
    })),
  ];
  return {
    now,
    entries,
    toggle: vi.fn(),
    setNote: vi.fn(),
    clear: vi.fn(),
  };
});

vi.mock("../components/store/StoreGameCard", () => ({
  default: ({ game }: { game: { name: string } }) => (
    <div data-testid="store-card">{game.name}</div>
  ),
}));

vi.mock("../context/WishlistContext", () => ({
  useWishlistContext: () => ({
    wishlist: state.entries,
    hydrated: true,
    toggle: state.toggle,
    remove: vi.fn(),
    setNote: state.setNote,
    clear: state.clear,
  }),
}));

vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({
    language: "en",
    t: (key: string, vars?: Record<string, unknown>) => {
      if (key === "wishlist.countdownDaysHours") return `${vars?.days}d ${vars?.hours}h`;
      if (key === "wishlist.countdownHoursMinutes") return `${vars?.hours}h ${vars?.minutes}m`;
      if (key === "wishlist.countdownMinutes") return `${vars?.minutes}m`;
      if (key === "wishlist.showing") return `Showing ${vars?.visible} of ${vars?.total}`;
      if (key === "wishlist.addedOn") return `Added ${vars?.date}`;
      const dict: Record<string, string> = {
        "wishlist.eyebrow": "Your Wishlist",
        "wishlist.title": "Saved to play",
        "wishlist.description": "Saved for later",
        "wishlist.clearAll": "Clear all",
        "wishlist.statsAria": "Wishlist summary",
        "wishlist.stats.saved": "Saved",
        "wishlist.stats.outNow": "Out now",
        "wishlist.stats.comingSoon": "Coming soon",
        "wishlist.stats.withNotes": "With notes",
        "wishlist.all": "All",
        "wishlist.outNow": "Out now",
        "wishlist.comingSoon": "Coming soon",
        "wishlist.searchPlaceholder": "Search wishlist",
        "wishlist.filters": "Filters",
        "wishlist.sortAria": "Sort wishlist",
        "wishlist.sortDateAdded": "Date Added",
        "wishlist.sortNameAZ": "Name",
        "wishlist.sortHighestRated": "Rating",
        "wishlist.sortReleaseDate": "Release date",
        "wishlist.shareToFriends": "Share to Friends",
        "wishlist.addNote": "Add note",
        "wishlist.saveNote": "Save note",
        "wishlist.notePlaceholder": "Write a note",
        "wishlist.noteForAria": "Note for Game",
        "wishlist.outNowLabel": "Out now",
        "common.cancel": "Cancel",
      };
      return dict[key] ?? key;
    },
  }),
}));

vi.mock("../context/SettingsContext", () => ({
  useWidgetVisible: () => true,
  usePageWidgetOrder: () => undefined,
}));

vi.mock("../hooks/useFocusable", () => ({
  useFocusable: (fn: () => void) => ({
    ref: () => {},
    tabIndex: 0,
    onClick: fn,
    onKeyDown: vi.fn(),
  }),
}));

class TestResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(_callback: ResizeObserverCallback) {}
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/wishlist"]}>
      <WishlistPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: state.now });
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  localStorage.clear();
  state.toggle.mockClear();
  state.setNote.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("WishlistPage performance behavior", () => {
  it("keeps a bounded grid and one shared minute clock", () => {
    const interval = vi.spyOn(window, "setInterval");
    renderPage();

    expect(screen.getAllByTestId("store-card").length).toBeLessThan(60);
    expect(screen.getAllByTestId("store-card").length).toBeGreaterThan(0);
    const outer = document.querySelector(".wishlist-virtual-grid");
    expect(outer).not.toBeNull();
    expect(outer!.querySelector(".wishlist-page-grid-row")).not.toBeNull();
    expect(interval.mock.calls.filter(([, delay]) => delay === 60_000)).toHaveLength(1);
    expect(screen.getAllByText("1d 1h").length).toBe(2);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getAllByText("1d 0h").length).toBe(2);
  });

  it("keeps an active note draft mounted, focused and updated when filtering removes it", async () => {
    renderPage();
    const addNote = screen.getAllByRole("button", { name: "Add note" })[0];
    fireEvent.click(addNote);

    const textarea = screen.getByPlaceholderText("Write a note") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Buy during the autumn sale" } });
    expect(textarea).toHaveValue("Buy during the autumn sale");
    expect(document.activeElement).toBe(textarea);

    await act(async () => {
      fireEvent.change(screen.getByLabelText("Search wishlist"), {
        target: { value: "No Such Game" },
      });
    });
    expect(screen.getByDisplayValue("Buy during the autumn sale")).toBeInTheDocument();
    const draft = screen.getByDisplayValue("Buy during the autumn sale") as HTMLTextAreaElement;
    expect(draft).toBe(textarea);
    expect(document.activeElement).toBe(textarea);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByDisplayValue("Buy during the autumn sale")).toBe(textarea);

    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(state.setNote).toHaveBeenCalledWith("game-0", "Buy during the autumn sale");
  });
});
