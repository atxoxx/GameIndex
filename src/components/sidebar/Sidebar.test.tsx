import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Game } from "../../types/game";
import { MemoryRouter } from "react-router-dom";
import Sidebar from "./Sidebar";

const mocks = vi.hoisted(() => ({
  games: [] as Game[],
  selectedGameId: null as string | null,
  runningIds: [] as string[],
  isIconRail: false,
  navigate: vi.fn(),
  showToast: vi.fn(),
  actions: {
    setSelectedGameId: vi.fn(),
    removeGame: vi.fn(),
    removeGames: vi.fn(),
    patchGames: vi.fn(),
    launchGame: vi.fn(),
    importLocalGames: vi.fn(),
  },
}));

vi.mock("../../context/GameContext", () => ({
  useGames: () => ({ games: mocks.games }),
  useSelectedGameId: () => mocks.selectedGameId,
  useRunningIds: () => mocks.runningIds,
  useGameActions: () => mocks.actions,
  useGameCardActions: () => ({
    updateGame: vi.fn(),
    enqueueEnrich: vi.fn(),
  }),
}));

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => mocks.navigate,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../hooks/useOsFileDrop", () => ({ useOsFileDrop: () => false }));
// ConfirmModal (rendered by Sidebar) registers focusables via useFocusable,
// which needs the GamepadProvider actions surface — stub it like
// ConfirmModal.test.tsx does.
vi.mock("../../hooks/GamepadProvider", () => {
  // Stable identity, like the real provider's useCallback([]): useFocusable
  // memoizes its ref callback on registerAction, so a fresh closure per
  // render would churn registration (and re-render) forever.
  const registerAction = () => () => {};
  return {
    useGamepad: () => ({ registerAction }),
    useGamepadActions: () => ({ registerAction }),
  };
});
vi.mock("../../utils/preloads", () => ({
  preloadFolderScanModal: vi.fn(),
  preloadImportModal: vi.fn(),
  preloadSidebarFilterPopover: vi.fn(),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: mocks.showToast }),
}));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({
    language: "en",
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  }),
}));
vi.mock("../../context/SettingsContext", () => ({
  useSidebarSectionVisible: () => true,
}));
vi.mock("../../context/ShelfContext", () => ({
  useShelves: () => ({
    activeShelfId: null,
    enabled: true,
    getShelf: () => undefined,
    shelfGames: () => [],
  }),
}));
vi.mock("../../context/SidebarCollapseContext", () => ({
  useSidebarCollapse: () => ({
    isIconRail: mocks.isIconRail,
    toggle: vi.fn(),
    sidebarWidth: 280,
    setSidebarWidth: vi.fn(),
    resetSidebarWidth: vi.fn(),
    isResizing: false,
    setIsResizing: vi.fn(),
  }),
}));
vi.mock("../../hooks/useLibraryFilters", () => {
  // Stable identity, like the real hook's memoized state: Sidebar clears
  // bulk selection in an effect keyed on the filters object, so minting a
  // fresh object per render would loop effect -> setState -> render forever.
  const filters = {
    search: "",
    status: "all",
    source: "",
    playStatus: "all",
    genres: [] as string[],
    platforms: [] as string[],
    yearMin: null,
    yearMax: null,
    ratingMin: null,
    vrOnly: false,
    recompOnly: false,
    sort: "alphabetical",
  };
  return {
  useLibraryFilters: (games: Game[]) => ({
    filters,
    filteredGames: games,
    availableGenres: [],
    availablePlatforms: [],
    setSearch: vi.fn(),
    setGenres: vi.fn(),
    setPlatforms: vi.fn(),
    setYearRange: vi.fn(),
    setRatingMin: vi.fn(),
    setStatus: vi.fn(),
    setPlayStatus: vi.fn(),
    setVrOnly: vi.fn(),
    setRecompOnly: vi.fn(),
    setSort: vi.fn(),
    removeGenre: vi.fn(),
    removePlatform: vi.fn(),
    removeYear: vi.fn(),
    removeRating: vi.fn(),
    removeStatus: vi.fn(),
    removePlayStatus: vi.fn(),
    removeSource: vi.fn(),
    removeVrOnly: vi.fn(),
    removeRecompOnly: vi.fn(),
    reset: vi.fn(),
  }),
  };
});

vi.mock("../shelves/SidebarShelves", () => ({ default: () => null }));
vi.mock("./SidebarActiveFilters", () => ({ default: () => null }));
vi.mock("./SidebarStatsFooter", () => ({ default: () => null }));
vi.mock("./SidebarEmptyState", () => ({
  default: ({ hasZeroLibraryGames }: { hasZeroLibraryGames: boolean }) => (
    <div>{hasZeroLibraryGames ? "empty-library" : "no-matches"}</div>
  ),
}));
vi.mock("./SidebarHeader", () => ({
  default: (props: {
    onRandomGame: () => void;
    groupBy: string;
    onGroupByChange: (value: string) => void;
    density: string;
    onDensityChange: (value: string) => void;
  }) => (
    <div>
      <button data-testid="random-game" onClick={props.onRandomGame}>random</button>
      <select
        aria-label="group-by"
        value={props.groupBy}
        onChange={(event) => props.onGroupByChange(event.target.value)}
      >
        <option value="none">none</option>
        <option value="genre">genre</option>
      </select>
      <button data-testid="density-detailed" onClick={() => props.onDensityChange("detailed")}>
        detailed
      </button>
      <span data-testid="header-density">{props.density}</span>
    </div>
  ),
}));
vi.mock("./SidebarSectionHeader", () => ({
  default: (props: {
    title: string;
    count: number;
    collapsible?: boolean;
    onToggleCollapse?: () => void;
  }) => (
    <div data-testid="section-header">
      <span>{props.title}</span>
      <span>{props.count}</span>
      {props.collapsible && (
        <button aria-label={`toggle ${props.title}`} onClick={props.onToggleCollapse}>
          toggle
        </button>
      )}
    </div>
  ),
}));
vi.mock("./SidebarGameItem", () => ({
  default: (props: {
    game: Game;
    rowKey?: string;
    density?: string;
    isRandomHighlight?: boolean;
    bulkSelected?: boolean;
    onPointerEnter: (game: Game, rowKey: string) => void;
    onPointerLeave: (game: Game, rowKey: string) => void;
    onQuickPlay: (game: Game) => void;
    onTogglePin?: (game: Game) => void;
  }) => {
    const rowKey = props.rowKey ?? props.game.id;
    const sectionIndex = Number(props.game.id.replace(/\D/g, "")) || 0;
    const height = props.density === "compact" ? 20 : props.density === "detailed" ? 60 : 40;
    return (
      <div
        role="button"
        tabIndex={0}
        data-sidebar-game-id={props.game.id}
        data-sidebar-row-key={rowKey}
        data-section-index={sectionIndex}
        data-density={props.density}
        className={`sidebar-game-item sidebar-game-item--${props.density}${props.isRandomHighlight ? " random-picked" : ""}${props.bulkSelected ? " bulk-selected" : ""}`}
        style={{ height, marginBottom: 2 }}
        onMouseEnter={() => props.onPointerEnter(props.game, rowKey)}
        onMouseLeave={() => props.onPointerLeave(props.game, rowKey)}
      >
        <span>{props.game.name}</span>
        <button
          aria-label={`pin ${props.game.id}`}
          onClick={(event) => {
            event.stopPropagation();
            props.onTogglePin?.(props.game);
          }}
        >
          pin
        </button>
        <button
          aria-label={`play ${props.game.id}`}
          onClick={(event) => {
            event.stopPropagation();
            props.onQuickPlay(props.game);
          }}
        >
          play
        </button>
      </div>
    );
  },
}));
vi.mock("./SidebarAlphabetScrubber", () => ({
  default: (props: { availableLetters: string[]; onSelectLetter: (letter: string) => void }) => (
    <div>
      {props.availableLetters.map((letter) => (
        <button key={letter} aria-label={`Jump to ${letter}`} onClick={() => props.onSelectLetter(letter)}>
          {letter}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../game/GameContextMenu", () => ({
  default: ({ game }: { game: Game }) => (
    <div data-testid="context-menu" data-game-id={game.id}>context</div>
  ),
}));
vi.mock("../SidebarHoverPreview", () => ({
  SidebarHoverPreview: ({ game, anchorSelector }: { game: Game | null; anchorSelector: string | null }) => (
    <div data-testid="hover-preview" data-anchor={anchorSelector ?? ""}>
      {game?.name ?? ""}
    </div>
  ),
  buildSidebarAnchorSelector: (rowKey: string | null) =>
    rowKey ? `[data-sidebar-row-key="${rowKey}"]` : null,
}));

function game(index: number, overrides: Partial<Game> = {}): Game {
  return {
    id: `g${index}`,
    name: `Game ${String(index).padStart(3, "0")}`,
    path: `C:/Games/g${index}.exe`,
    platform: "PC",
    installed: true,
    addedAt: index,
    ...overrides,
  } as Game;
}

function games(count: number): Game[] {
  return Array.from({ length: count }, (_, index) => game(index));
}

function mountedRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-sidebar-row-key]"));
}

function row(container: HTMLElement, key: string): HTMLElement | undefined {
  return mountedRows(container).find((element) => element.dataset.sidebarRowKey === key);
}

function list(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".sidebar-list")!;
}

// Sidebar calls useLocation()/useNavigate(); MemoryRouter supplies the
// location context (useNavigate stays mocked above to capture assertions).
function sidebarTree() {
  return (
    <MemoryRouter>
      <Sidebar />
    </MemoryRouter>
  );
}

function renderSidebar() {
  return render(sidebarTree());
}

function rect(height: number, top: number, width = 280): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    right: width,
    bottom: top + height,
    left: 0,
    width,
    height,
    toJSON: () => ({}),
  };
}

function installGeometry() {
  const style = document.createElement("style");
  style.textContent = ".sidebar-list { overflow-y: auto; }";
  document.head.append(style);
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("sidebar-list") ? 200 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("sidebar-list") ? 280 : 0;
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains("sidebar-list")) return rect(200, 0);
    if (this.hasAttribute("data-sidebar-row-key")) {
      const height = Number.parseFloat(this.style.height) || 40;
      const margin = Number.parseFloat(this.style.marginBottom) || 0;
      const index = Number(this.dataset.sectionIndex) || 0;
      const owner = this.closest<HTMLElement>(".sidebar-list");
      return rect(height, index * (height + margin) - (owner?.scrollTop ?? 0));
    }
    if (this.hasAttribute("data-sidebar-rows-key")) {
      const owner = this.closest<HTMLElement>(".sidebar-list");
      return rect(10_000, -(owner?.scrollTop ?? 0));
    }
    return rect(30, 0);
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    writable: true,
    value(this: HTMLElement, options?: number | ScrollToOptions) {
      const top = typeof options === "number" ? options : options?.top ?? this.scrollTop;
      this.scrollTop = top;
      this.dispatchEvent(new Event("scroll"));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.removeProperty("--sidebar-width");
  mocks.games = games(120);
  mocks.selectedGameId = null;
  mocks.runningIds = [];
  mocks.isIconRail = false;
  mocks.navigate.mockReset();
  mocks.showToast.mockReset();
  Object.values(mocks.actions).forEach((action) => action.mockReset());
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  installGeometry();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Sidebar section-preserving windowing", () => {
  it("mounts a bounded main window with measured top and bottom spacers", () => {
    const { container } = renderSidebar();
    const rows = mountedRows(container);
    const scrollList = list(container);

    expect(rows).toHaveLength(18);
    expect(rows[0]).toHaveAttribute("data-sidebar-row-key", "main:g0");
    expect(rows.at(-1)).toHaveAttribute("data-sidebar-row-key", "main:g17");
    expect(container.querySelector('[data-sidebar-spacer="top"]')).toBeNull();
    expect(container.querySelector<HTMLElement>('[data-sidebar-spacer="bottom"]')?.style.height).toBe(
      "4284px",
    );

    scrollList.scrollTop = 4200;
    fireEvent.scroll(scrollList);

    const scrolledRows = mountedRows(container);
    expect(scrolledRows[0]).toHaveAttribute("data-sidebar-row-key", "main:g94");
    expect(scrolledRows.at(-1)).toHaveAttribute("data-sidebar-row-key", "main:g111");
    expect(container.querySelector<HTMLElement>('[data-sidebar-spacer="top"]')?.style.height).toBe(
      "3948px",
    );
    expect(container.querySelector<HTMLElement>('[data-sidebar-spacer="bottom"]')?.style.height).toBe(
      "336px",
    );
  });

  it("keeps pinned/recent rows, headers and dividers in normal flow", () => {
    localStorage.setItem("gamelib.sidebar.pinned_ids:v1", JSON.stringify(["g0", "g1"]));
    mocks.games = games(120).map((item, index) =>
      index >= 2 && index <= 6 ? { ...item, lastPlayed: Date.now() - index * 60_000 } : item,
    );
    const { container } = renderSidebar();

    expect(row(container, "pinned:g0")).toBeInTheDocument();
    expect(row(container, "pinned:g1")).toBeInTheDocument();
    for (let index = 2; index <= 6; index++) {
      expect(row(container, `recent:g${index}`)).toBeInTheDocument();
    }
    expect(screen.getAllByTestId("section-header").map((header) => header.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("friendsPage.pinned"),
        expect.stringContaining("community.recentlyPlayed"),
        expect.stringContaining("bigscreen.friends.games"),
      ]),
    );
    expect(container.querySelectorAll(".sidebar-divider--thin")).toHaveLength(2);
    expect(container.querySelector('[data-sidebar-rows-key="main"]')).toHaveAttribute(
      "data-sidebar-windowed",
      "true",
    );
    expect(mountedRows(container).length).toBeLessThan(40);
  });

  it("windows each expanded group, preserves headers, and uses occurrence-stable keys", () => {
    // Genre grouping is first-genre-only now, so alternate the first genre
    // to populate both groups (even -> Action, odd -> RPG, g0 in Action).
    mocks.games = games(120).map((item, index) => ({
      ...item,
      genres: index % 2 === 0 ? ["Action", "RPG"] : ["RPG", "Action"],
    }));
    const { container } = renderSidebar();
    fireEvent.change(screen.getByLabelText("group-by"), { target: { value: "genre" } });

    expect(screen.getAllByTestId("section-header")).toHaveLength(2);
    expect(row(container, "group:Action:g0")).toBeInTheDocument();
    expect(row(container, "group:RPG:g1")).toBeInTheDocument();
    expect(container.querySelectorAll('[data-sidebar-windowed="true"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-sidebar-spacer="bottom"]')).toHaveLength(2);
    expect(mountedRows(container).length).toBeLessThan(50);

    fireEvent.click(screen.getByRole("button", { name: "toggle Action" }));
    expect(row(container, "group:Action:g0")).toBeUndefined();
    expect(screen.getByText("Action")).toBeInTheDocument();
    expect(row(container, "group:RPG:g1")).toBeInTheDocument();
  });

  it("fully mounts small sections without spacers", () => {
    mocks.games = games(40);
    const { container } = renderSidebar();

    expect(mountedRows(container)).toHaveLength(40);
    expect(container.querySelector('[data-sidebar-rows-key="main"]')).toHaveAttribute(
      "data-sidebar-windowed",
      "false",
    );
    expect(container.querySelector("[data-sidebar-spacer]")).toBeNull();
  });

  it("moves keyboard focus across a window boundary and restores it after mount", () => {
    const { container } = renderSidebar();
    const boundary = row(container, "main:g17")!;
    boundary.focus();
    expect(boundary).toHaveFocus();

    fireEvent.keyDown(boundary, { key: "ArrowDown" });

    const target = row(container, "main:g18")!;
    expect(target).toBeInTheDocument();
    expect(target).toHaveFocus();
    expect(list(container).scrollTop).toBeGreaterThan(0);

    fireEvent.keyDown(target, { key: "ArrowUp" });
    expect(row(container, "main:g17")).toHaveFocus();
  });

  it("does not reclaim focus or scroll for an ordinary background library patch", () => {
    const view = renderSidebar();
    const focusedRow = row(view.container, "main:g0")!;
    focusedRow.focus();
    expect(focusedRow).toHaveFocus();

    focusedRow.blur();
    expect(document.activeElement).toBe(document.body);
    const scrollBefore = list(view.container).scrollTop;

    mocks.games = games(120).map((item) => ({ ...item, description: "patched" }));
    view.rerender(sidebarTree());

    expect(document.activeElement).toBe(document.body);
    expect(list(view.container).scrollTop).toBe(scrollBefore);
  });

  it("uses logical indexes to cross pinned/recent headers without sibling navigation", () => {
    localStorage.setItem("gamelib.sidebar.pinned_ids:v1", JSON.stringify(["g0"]));
    mocks.games = games(30).map((item, index) =>
      index === 1 ? { ...item, lastPlayed: Date.now() } : item,
    );
    const { container } = renderSidebar();
    const pinned = row(container, "pinned:g0")!;
    pinned.focus();

    fireEvent.keyDown(pinned, { key: "ArrowDown" });
    expect(row(container, "recent:g1")).toHaveFocus();
    fireEvent.keyDown(row(container, "recent:g1")!, { key: "ArrowDown" });
    expect(row(container, "main:g2")).toHaveFocus();
  });

  it("scrolls an initially unmounted alphabet target into the window", () => {
    mocks.games = games(120).map((item, index) => ({
      ...item,
      name: `${index === 119 ? "Z" : String.fromCharCode(65 + (index % 4))} Game ${index}`,
    }));
    const { container } = renderSidebar();
    expect(row(container, "main:g119")).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Jump to Z" }));

    expect(row(container, "main:g119")).toBeInTheDocument();
    expect(list(container).scrollTop).toBeGreaterThan(0);
  });

  it("expands a collapsed recent section when the alphabet target lives there", () => {
    localStorage.setItem(
      "gamelib.sidebar.collapsed_sections:v1",
      JSON.stringify({ recent: true }),
    );
    mocks.games = games(120).map((item, index) => ({
      ...item,
      name: `${index === 119 ? "Z" : String.fromCharCode(65 + (index % 4))} Game ${index}`,
      lastPlayed: index === 119 ? Date.now() : undefined,
    }));
    const { container } = renderSidebar();
    expect(row(container, "recent:g119")).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Jump to Z" }));

    expect(row(container, "recent:g119")).toBeInTheDocument();
  });

  it("reveals and highlights an initially unmounted random roll target", () => {
    vi.mocked(Math.random).mockReturnValue(0.999);
    const { container } = renderSidebar();
    expect(row(container, "main:g119")).toBeUndefined();

    fireEvent.click(screen.getByTestId("random-game"));

    expect(mocks.actions.setSelectedGameId).toHaveBeenCalledWith("g119");
    expect(mocks.navigate).toHaveBeenCalledWith("/library/g119");
    expect(row(container, "main:g119")).toHaveClass("random-picked");
  });

  it("scrolls an initially unmounted selected row into view", () => {
    mocks.selectedGameId = "g119";
    const { container } = renderSidebar();

    expect(row(container, "main:g119")).toBeInTheDocument();
    expect(list(container).scrollTop).toBeGreaterThan(0);
  });

  it("preserves Ctrl/Shift selection, select-all, context menus and bulk actions", () => {
    const { container } = renderSidebar();
    const first = row(container, "main:g0")!;
    const third = row(container, "main:g2")!;

    fireEvent.click(first, { ctrlKey: true });
    expect(first).toHaveClass("bulk-selected");
    fireEvent.click(third, { shiftKey: true });
    expect(row(container, "main:g1")).toHaveClass("bulk-selected");
    expect(row(container, "main:g2")).toHaveClass("bulk-selected");

    fireEvent.contextMenu(third, { clientX: 20, clientY: 30 });
    expect(screen.getByTestId("context-menu")).toHaveAttribute("data-game-id", "g2");

    fireEvent.click(screen.getByTitle("sidebar.selectAll"));
    expect(screen.getByText("120 / 120")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("sidebar.removeFromLibrary"));
    // Bulk remove now asks for confirmation first.
    fireEvent.click(screen.getByRole("button", { name: "common.remove" }));
    expect(mocks.actions.removeGames).toHaveBeenCalledTimes(1);
    const predicate = mocks.actions.removeGames.mock.calls[0][0] as (item: Game) => boolean;
    expect(mocks.games.filter(predicate)).toHaveLength(120);
    expect(predicate(game(999))).toBe(false);
    expect(screen.queryByText("120 / 120")).toBeNull();

    fireEvent.click(row(container, "main:g0")!, { ctrlKey: true });
    fireEvent.click(row(container, "main:g1")!, { ctrlKey: true });
    fireEvent.change(screen.getByLabelText("sidebar.setPlayStatus"), {
      target: { value: "completed" },
    });
    expect(mocks.actions.patchGames).toHaveBeenCalledTimes(1);
    expect(mocks.actions.patchGames).toHaveBeenCalledWith([
      { id: "g0", patch: { playStatus: "completed" } },
      { id: "g1", patch: { playStatus: "completed" } },
    ]);
    expect(screen.queryByText("2 / 120")).toBeNull();
  });

  it("keeps Space selection on the delegated list root", () => {
    const { container } = renderSidebar();
    const target = row(container, "main:g4")!;
    target.focus();

    fireEvent.keyDown(target, { key: " " });
    expect(target).toHaveClass("bulk-selected");
    fireEvent.keyDown(target, { key: " " });
    expect(target).not.toHaveClass("bulk-selected");
  });

  it("remeasures real row height and margin after a density change", () => {
    const { container } = renderSidebar();
    const scrollList = list(container);
    scrollList.scrollTop = 4200;
    fireEvent.scroll(scrollList);
    expect(container.querySelector<HTMLElement>('[data-sidebar-spacer="top"]')?.style.height).toBe(
      "3948px",
    );

    fireEvent.click(screen.getByTestId("density-detailed"));

    expect(screen.getByTestId("header-density")).toHaveTextContent("detailed");
    expect(mountedRows(container).every((item) => item.dataset.density === "detailed")).toBe(true);
    expect(container.querySelector<HTMLElement>('[data-sidebar-spacer="top"]')?.style.height).toBe(
      "3782px",
    );
  });

  it("anchors hover previews to the section-qualified occurrence key", () => {
    const { container, unmount } = renderSidebar();
    fireEvent.mouseEnter(row(container, "main:g0")!);
    expect(screen.getByTestId("hover-preview")).toHaveAttribute(
      "data-anchor",
      '[data-sidebar-row-key="main:g0"]',
    );
    unmount();

    // First-genre grouping: even games land in Action (g0 first), odd in
    // RPG (g1 first), so a game appears under exactly one group key.
    mocks.games = games(120).map((item, index) => ({
      ...item,
      genres: index % 2 === 0 ? ["Action", "RPG"] : ["RPG", "Action"],
    }));
    const grouped = renderSidebar();
    fireEvent.change(screen.getByLabelText("group-by"), { target: { value: "genre" } });
    fireEvent.mouseEnter(row(grouped.container, "group:RPG:g1")!);
    expect(screen.getByTestId("hover-preview")).toHaveAttribute(
      "data-anchor",
      '[data-sidebar-row-key="group:RPG:g1"]',
    );
    expect(within(grouped.container).getAllByText("Game 000")).toHaveLength(1);
  });
});
