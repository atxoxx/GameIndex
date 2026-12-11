import { lazy, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, startTransition, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import {
  useGameActions,
  useGames,
  useRunningIds,
  useSelectedGameId,
} from "../../context/GameContext";
import { useToast } from "../../context/ToastContext";
import { useLibraryFilters } from "../../hooks/useLibraryFilters";
import { getRecentlyPlayedGames } from "../../hooks/libraryFilters";
import { ConfirmModal } from "../ui/ConfirmModal";
import { useOsFileDrop } from "../../hooks/useOsFileDrop";
import { commonParentDir, isImportableExecutablePath } from "../../utils/exeDrop";
import { EXECUTABLE_DIALOG_FILTERS } from "../../utils/executableTypes";
import {
  preloadFolderScanModal,
  preloadImportModal,
  preloadSidebarFilterPopover,
} from "../../utils/preloads";
import { useSidebarCollapse } from "../../context/SidebarCollapseContext";
import { useSidebarSectionVisible } from "../../context/SettingsContext";
import { useLanguage } from "../../context/LanguageContext";
import { useShelves } from "../../context/ShelfContext";
import {
  gameDisplayName,
  gameNameFromPath,
  PLAY_STATUS_DETAILS,
  type Game,
  type GameMetadataResult,
  type PlayStatus,
} from "../../types/game";
import type { ExeInfo } from "../ImportModal";
import AsyncSurface from "../AsyncSurface";
import {
  SidebarHoverPreview,
  buildSidebarAnchorSelector,
} from "../SidebarHoverPreview";
// Import, folder-scan and filter dialogs are heavy and only ever mounted on
// demand, so their chunks are fetched the first time one is opened instead
// of being parsed on every launch with the sidebar.
const ImportModal = lazy(() => import("../ImportModal"));
const FolderScanProgressModal = lazy(
  () => import("../library/FolderScanProgressModal"),
);
const SidebarFilterPopover = lazy(() => import("../SidebarFilterPopover"));
const EditGameModal = lazy(() =>
  import("../game/EditGameModal").then((m) => ({ default: m.EditGameModal }))
);
import SidebarShelves from "../shelves/SidebarShelves";
import SidebarHeader from "./SidebarHeader";
import SidebarImportDropdown from "./SidebarImportDropdown";
import SidebarActiveFilters from "./SidebarActiveFilters";
import SidebarSectionHeader from "./SidebarSectionHeader";
import SidebarGameItem from "./SidebarGameItem";
import SidebarGameRows from "./SidebarGameRows";
import GameContextMenu from "../game/GameContextMenu";
import SidebarBulkActionBar from "./SidebarBulkActionBar";
import SidebarEmptyState from "./SidebarEmptyState";
import SidebarResizeHandle from "./SidebarResizeHandle";
import SidebarStatsFooter from "./SidebarStatsFooter";
import SidebarAlphabetScrubber from "./SidebarAlphabetScrubber";
import {
  RECENTLY_PLAYED_COUNT,
  loadPinnedIds,
  savePinnedIds,
  loadCollapsedSections,
  saveCollapsedSections,
  loadSidebarViewOptions,
  saveSidebarViewOptions,
  loadSidebarGroupBy,
  saveSidebarGroupBy,
  computeSidebarStats,
  groupGames,
} from "./utils";
import type {
  SectionCollapseMap,
  SidebarDensity,
  SidebarGroupBy,
  SidebarViewOptions,
} from "./types";

// Static section-header glyphs, hoisted so the memoized headers keep a stable
// `icon` prop across the sidebar's frequent re-renders (hover, selection).
const PINNED_SECTION_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    style={{ width: 14, height: 14, display: "inline-block", verticalAlign: "-2px", marginRight: 4 }}
  >
    <path d="M12 2 9 9 2 9.5l5.5 4.5L5 22l7-4 7 4-2.5-8 5.5-4.5L15 9z" />
  </svg>
);

const RECENT_SECTION_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ width: 14, height: 14, display: "inline-block", verticalAlign: "-2px", marginRight: 4 }}
  >
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

const GAMES_SECTION_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ width: 14, height: 14, display: "inline-block", verticalAlign: "-2px", marginRight: 4 }}
  >
    <rect x="2" y="6" width="20" height="12" rx="2" />
    <path d="M6 12h4m-2-2v4m7-2h.01m3 0h.01" />
  </svg>
);

interface SidebarRowDescriptor {
  key: string;
  game: Game;
  sectionKey: string;
  sectionIndex: number;
}

interface SidebarRevealRequest {
  gameId: string;
  behavior: ScrollBehavior;
  align: "center" | "nearest";
  nonce: number;
}

/**
 * Sidebar
 * ───────
 * Main left sidebar game list component.
 * High-performance container coordinating:
 *   • Dynamic grouping modes (Platform, Status, Genre, Alphabetical, Installed, Decade).
 *   • Display density modes (Compact, Standard, Detailed).
 *   • Interactive drag resizing (220px - 520px).
 *   • Random game discovery ("Surprise Me / Roll").
 *   • Alphabetical fast scrubber rail.
 *   • Mini-stats footer.
 *   • Context menu with power tools.
 *   • Sticky floating bulk action bar.
 */
export default function Sidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useLanguage();
  // The list still needs the library projection for filtering/grouping. All
  // action, selection and running-state reads use their narrow surfaces so
  // those updates do not subscribe the sidebar to the wide context value.
  const { games } = useGames();
  const deferredGames = useDeferredValue(games);
  const selectedGameId = useSelectedGameId();
  const runningGameIds = useRunningIds();
  const {
    setSelectedGameId,
    removeGame,
    removeGames,
    patchGames,
    launchGame,
    importLocalGames,
  } = useGameActions();
  const { showToast } = useToast();

  // Full filter system for the sidebar game list
  const {
    filters: filterState,
    filteredGames: baseFilteredGames,
    availableGenres,
    availablePlatforms,
    setSearch,
    setGenres,
    setPlatforms,
    setYearRange,
    setRatingMin,
    setStatus,
    setPlayStatus,
    setVrOnly,
    setRecompOnly,
    setShowHidden,
    setHiddenOnly,
    setSort,
    sortDirection,
    toggleSortDirection,
    setFavoriteOnly,
    removeGenre,
    removePlatform,
    removeYear,
    removeRating,
    removeStatus,
    removePlayStatus,
    removeSource,
    removeVrOnly,
    removeRecompOnly,
    reset,
  } = useLibraryFilters(games);

  /** Ticking "Show hidden" always leaves the dedicated Hidden view. */
  const handleShowHiddenChange = useCallback(
    (next: boolean) => {
      setHiddenOnly(false);
      setShowHidden(next);
    },
    [setHiddenOnly, setShowHidden]
  );

  const handleClearSearch = useCallback(() => setSearch(""), [setSearch]);

  // ── Icon-rail & Resizing Context ──────────────────────────────────
  const { isIconRail, toggle: toggleIconRail } = useSidebarCollapse();

  // ── Active shelf membership ───────────────────────────────────────
  // When a shelf is applied its facet rules already flow through the shared
  // filter state; the membership set additionally enforces the rules the
  // filter facets can't express (numeric/date/mode), so the sidebar list
  // matches the shelf exactly.
  const { activeShelfId, enabled, getShelf, shelfGames } = useShelves();
  const activeShelf = enabled && activeShelfId ? getShelf(activeShelfId) : undefined;
  const activeShelfIds = useMemo(() => {
    if (!activeShelf) return null;
    return new Set(shelfGames(activeShelf.id).map((g) => g.id));
  }, [activeShelf, shelfGames]);

  // ── Layout Studio → Global → Sidebar elements ─────────────────────
  // Hidden sections are unmounted (not just CSS-hidden) so their effects
  // and DOM are fully removed.
  const searchVisible = useSidebarSectionVisible("search");
  const activeFiltersVisible = useSidebarSectionVisible("activeFilters");
  const gameListVisible = useSidebarSectionVisible("gameList");
  const alphabetRailVisible = useSidebarSectionVisible("alphabetRail");
  const statsFooterVisible = useSidebarSectionVisible("statsFooter");

  // ── Pinned games state ───────────────────────────────────────────
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => loadPinnedIds());

  useEffect(() => {
    savePinnedIds(pinnedIds);
  }, [pinnedIds]);

  // Library pin actions (bulk/context menu/hero) write the same storage set
  // and broadcast this event; reload so both surfaces stay coherent.
  useEffect(() => {
    const reload = () => setPinnedIds(loadPinnedIds());
    const onStorage = (e: StorageEvent) => {
      if (e.key === "gamelib.sidebar.pinned_ids:v1") reload();
    };
    window.addEventListener("gamelib:pinned-changed", reload);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("gamelib:pinned-changed", reload);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // ── Group By ─────────────────────────────────────────────────────
  // Sort direction is the single shared state in LibraryFilterContext
  // (sortDirection/toggleSortDirection above), used by both this sidebar
  // and the Library sort menu — no sidebar-only reverse flag anymore.
  const [groupBy, setGroupBy] = useState<SidebarGroupBy>(() => loadSidebarGroupBy());

  const handleGroupByChange = useCallback((nextGroup: SidebarGroupBy) => {
    setGroupBy(nextGroup);
    saveSidebarGroupBy(nextGroup);
  }, []);

  const handleToggleSortDirection = toggleSortDirection;

  // ── View Options & Display Density ───────────────────────────────
  const [viewOptions, setViewOptions] = useState<SidebarViewOptions>(() =>
    loadSidebarViewOptions()
  );

  const handleToggleViewOption = useCallback((key: keyof SidebarViewOptions) => {
    setViewOptions((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveSidebarViewOptions(next);
      return next;
    });
  }, []);

  const handleDensityChange = useCallback((nextDensity: SidebarDensity) => {
    setViewOptions((prev) => {
      const next = { ...prev, density: nextDensity };
      saveSidebarViewOptions(next);
      return next;
    });
  }, []);

  // ── Section collapse state ───────────────────────────────────────
  const [collapsedSections, setCollapsedSections] = useState<SectionCollapseMap>(() =>
    loadCollapsedSections()
  );

  const toggleSectionCollapse = useCallback((sectionKey: string) => {
    setCollapsedSections((prev) => {
      const next = { ...prev, [sectionKey]: !prev[sectionKey] };
      saveCollapsedSections(next);
      return next;
    });
  }, []);

  // Stable per-section toggle callbacks (cached by key) so the memoized
  // section headers don't receive a fresh onToggleCollapse on every render.
  const sectionToggleCacheRef = useRef(new Map<string, () => void>());
  const toggleForSection = useCallback(
    (sectionKey: string) => {
      const cache = sectionToggleCacheRef.current;
      let toggle = cache.get(sectionKey);
      if (!toggle) {
        toggle = () => toggleSectionCollapse(sectionKey);
        cache.set(sectionKey, toggle);
      }
      return toggle;
    },
    [toggleSectionCollapse],
  );

  // ── UI state ─────────────────────────────────────────────────────
  const [showImportMenu, setShowImportMenu] = useState(false);
  const [importMenuAnchor, setImportMenuAnchor] = useState<HTMLElement | null>(null);
  const [showFilterPopover, setShowFilterPopover] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ game: Game; x: number; y: number } | null>(null);
  const [editGame, setEditGame] = useState<Game | null>(null);
  const [removeConfirmGame, setRemoveConfirmGame] = useState<Game | null>(null);
  const [bulkRemoveConfirmOpen, setBulkRemoveConfirmOpen] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showScanProgressModal, setShowScanProgressModal] = useState(false);
  const [scanFolderPaths, setScanFolderPaths] = useState<string[]>([]);
  const [scannedExes, setScannedExes] = useState<ExeInfo[]>([]);
  const [importRootPath, setImportRootPath] = useState<string>("");
  const [randomPickedGameId, setRandomPickedGameId] = useState<string | null>(null);
  const randomHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (randomHighlightTimerRef.current !== null) {
        clearTimeout(randomHighlightTimerRef.current);
        randomHighlightTimerRef.current = null;
      }
    },
    [],
  );

  const filterBtnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [pendingFocusKey, setPendingFocusKey] = useState<string | null>(null);
  const pendingFocusKeyRef = useRef<string | null>(null);
  const lastFocusedRowKeyRef = useRef<string | null>(null);
  const previousListLayoutKeyRef = useRef<string | null>(null);
  const [revealRequest, setRevealRequest] = useState<SidebarRevealRequest | null>(null);

  const handleToggleFilterPopover = useCallback(() => setShowFilterPopover((v) => !v), []);
  const closeImportMenu = useCallback(() => setShowImportMenu(false), []);
  const handleImportMenuClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    setImportMenuAnchor(e.currentTarget);
    setShowImportMenu(true);
  }, []);

  // The import, filter and scan dialogs are lazy chunks. Their triggers live in
  // memoized children (and the import menus portal into <body>), so this rail
  // root delegates intent to the chunks instead of threading props through
  // every child: hover/focus/touch warms the chunk before the click lands.
  const warmSidebarChunk = useCallback((e: React.SyntheticEvent) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest(".sidebar-filter-btn")) {
      preloadSidebarFilterPopover();
      return;
    }
    if (
      target.closest(".sbn-overflow-btn") ||
      target.closest(".sidebar-empty-cta:not(.sidebar-empty-cta--ghost)")
    ) {
      preloadImportModal();
    }
  }, []);

  // ── Multi-select state ───────────────────────────────────────────
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<string>>(new Set());
  const [lastClickedRowKey, setLastClickedRowKey] = useState<string | null>(null);

  const existingPathsSet = useMemo(
    () => new Set(games.map((g) => (g.path || "").toLowerCase())),
    [games]
  );

  // Avoid O(n) scans over running ids while rendering every sidebar row.
  const runningGameIdSet = useMemo(() => new Set(runningGameIds), [runningGameIds]);

  // Stable array for the import modal; avoids remapping on every render.
  const importExistingPaths = useMemo(() => games.map((g) => g.path), [games]);

  useEffect(() => {
    if (bulkSelectedIds.size === 0) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setBulkSelectedIds(new Set());
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bulkSelectedIds.size]);

  // `/` and Ctrl+F focus a library search while on library surfaces
  // (guarded while typing in any other input).
  useEffect(() => {
    if (!location.pathname.startsWith("/library")) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const isSearch =
        target?.id === "sidebar-search-input" ||
        target?.id === "library-search-input";
      const isSlash = e.key === "/";
      const isCtrlF = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f";
      if (!isSlash && !isCtrlF) return;
      if (typing && !isSearch) return;
      if (isSlash && isSearch) return;
      e.preventDefault();
      const input = (document.getElementById("library-search-input") ??
        document.getElementById(
          "sidebar-search-input"
        )) as HTMLInputElement | null;
      input?.focus();
      input?.select?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [location.pathname]);

  // ── Filtered Games Pipeline with Sort Direction ──────────────────
  const processedFilteredGames = useMemo(() => {
    let list = baseFilteredGames;
    if (activeShelfIds) list = list.filter((g) => activeShelfIds.has(g.id));
    if (sortDirection !== "desc") return list;
    return [...list].reverse();
  }, [baseFilteredGames, activeShelfIds, sortDirection]);

  // Advanced filter count
  const advancedFilterCount =
    (filterState.status !== "all" ? 1 : 0) +
    (filterState.genres.length > 0 ? 1 : 0) +
    (filterState.platforms.length > 0 ? 1 : 0) +
    (filterState.yearMin != null || filterState.yearMax != null ? 1 : 0) +
    (filterState.ratingMin != null ? 1 : 0) +
    (filterState.playStatus !== "all" ? 1 : 0) +
    (filterState.vrOnly ? 1 : 0) +
    (filterState.recompOnly ? 1 : 0) +
    (filterState.showHidden ? 1 : 0);

  const isFilteringActive =
    filterState.search.trim() !== "" ||
    advancedFilterCount > 0 ||
    (enabled && activeShelfId !== null);

  // ── Hover preview ────────────────────────────────────────────────
  const [hoveredRowKey, setHoveredRowKey] = useState<string | null>(null);

  const hoverPreviewAnchor = useMemo(
    () => buildSidebarAnchorSelector(hoveredRowKey),
    [hoveredRowKey]
  );

  const handlePointerEnter = useCallback((_game: Game, rowKey: string) => {
    setHoveredRowKey(rowKey);
  }, []);

  const handlePointerLeave = useCallback((_game: Game, rowKey: string) => {
    setHoveredRowKey((current) => (current === rowKey ? null : current));
  }, []);

  // ── Derived lists for rendering ──────────────────────────────────
  const processedGamesById = useMemo(
    () => new Map(processedFilteredGames.map((game) => [game.id, game])),
    [processedFilteredGames],
  );
  const pinnedGames = useMemo(() => {
    return Array.from(pinnedIds)
      .map((id) => processedGamesById.get(id))
      .filter((g): g is Game => !!g);
  }, [pinnedIds, processedGamesById]);

  const filteredNonPinned = useMemo(() => {
    if (pinnedIds.size === 0) return processedFilteredGames;
    return processedFilteredGames.filter((g) => !pinnedIds.has(g.id));
  }, [processedFilteredGames, pinnedIds]);

  const recentlyPlayedGames = useMemo(() => {
    if (groupBy !== "none") return [];
    // Shared recently-played definition (14 days); sidebar keeps its 5-cap.
    return getRecentlyPlayedGames(processedFilteredGames, {
      limit: RECENTLY_PLAYED_COUNT,
      excludeIds: pinnedIds,
    });
  }, [processedFilteredGames, pinnedIds, groupBy]);

  // Clear bulk selection whenever filters/search/sort/group change.
  useEffect(() => {
    setBulkSelectedIds(new Set());
    setLastClickedRowKey(null);
    // filterState identity changes on any facet/sort/search change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterState, groupBy]);

  const mainListGames = useMemo(() => {
    if (groupBy !== "none") return filteredNonPinned;
    if (recentlyPlayedGames.length === 0) return filteredNonPinned;
    const recentIds = new Set(recentlyPlayedGames.map((g) => g.id));
    return filteredNonPinned.filter((g) => !recentIds.has(g.id));
  }, [filteredNonPinned, recentlyPlayedGames, groupBy]);

  // Dynamic grouped sections when groupBy is active
  const dynamicGroups = useMemo(() => {
    if (groupBy === "none") return [];
    return groupGames(filteredNonPinned, groupBy, t);
  }, [filteredNonPinned, groupBy, t]);

  // Logical row order spans every section but contains game rows only. Window
  // ranges are section-local; keyboard navigation and selection use this order
  // so headers, spacers and unmounted rows never become sibling-based targets.
  const logicalRows = useMemo<SidebarRowDescriptor[]>(() => {
    const rows: SidebarRowDescriptor[] = [];
    const appendSection = (games: Game[], sectionKey: string) => {
      games.forEach((game, sectionIndex) => {
        rows.push({ key: `${sectionKey}:${game.id}`, game, sectionKey, sectionIndex });
      });
    };

    if (groupBy === "none") {
      if (!collapsedSections.pinned) appendSection(pinnedGames, "pinned");
      if (!collapsedSections.recent) appendSection(recentlyPlayedGames, "recent");
      appendSection(mainListGames, "main");
    } else {
      for (const group of dynamicGroups) {
        if (!collapsedSections[group.key]) {
          appendSection(group.games, `group:${group.key}`);
        }
      }
    }
    return rows;
  }, [
    groupBy,
    collapsedSections,
    pinnedGames,
    recentlyPlayedGames,
    mainListGames,
    dynamicGroups,
  ]);

  const rowByKey = useMemo(
    () => new Map(logicalRows.map((row) => [row.key, row])),
    [logicalRows]
  );
  const rowByKeyRef = useRef(rowByKey);
  rowByKeyRef.current = rowByKey;
  // Only a user-driven filter/group/collapse change can remount the focused
  // row. Ordinary library patches also rebuild `logicalRows`, but must never
  // pull focus or scroll back into the sidebar.
  const listLayoutKey = useMemo(
    () =>
      JSON.stringify({
        groupBy,
        collapsedSections,
        filters: filterState,
        shelf: activeShelfId,
      }),
    [groupBy, collapsedSections, filterState, activeShelfId]
  );
  const rowIndexByKey = useMemo(
    () => new Map(logicalRows.map((row, index) => [row.key, index])),
    [logicalRows]
  );
  const firstRowKeyByGameId = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of logicalRows) {
      if (!map.has(row.game.id)) map.set(row.game.id, row.key);
    }
    return map;
  }, [logicalRows]);
  const hoveredGame = useMemo(
    () => (hoveredRowKey ? rowByKey.get(hoveredRowKey)?.game ?? null : null),
    [hoveredRowKey, rowByKey]
  );

  useEffect(() => {
    if (hoveredRowKey && !rowByKey.has(hoveredRowKey)) setHoveredRowKey(null);
  }, [hoveredRowKey, rowByKey]);

  // Expand / Collapse All Groups
  const handleExpandAllGroups = useCallback(() => {
    setCollapsedSections((prev) => {
      const next = { ...prev };
      for (const g of dynamicGroups) next[g.key] = false;
      saveCollapsedSections(next);
      return next;
    });
  }, [dynamicGroups]);

  const handleCollapseAllGroups = useCallback(() => {
    setCollapsedSections((prev) => {
      const next = { ...prev };
      for (const g of dynamicGroups) next[g.key] = true;
      saveCollapsedSections(next);
      return next;
    });
  }, [dynamicGroups]);

  // ── Alphabet Scrubber Available Letters ──────────────────────────
  const availableLetters = useMemo(() => {
    const set = new Set<string>();
    for (const g of processedFilteredGames) {
      const first = gameDisplayName(g).trim().charAt(0).toUpperCase();
      set.add(/^[A-Z]$/.test(first) ? first : "#");
    }
    return Array.from(set).sort((a, b) => {
      if (a === "#") return -1;
      if (b === "#") return 1;
      return a.localeCompare(b);
    });
  }, [processedFilteredGames]);

  // The alphabet rail (and the list gutter reserved for it) only appear
  // when the section is enabled, the list is on screen, the sidebar is
  // expanded, and there are enough distinct letters to be worth indexing.
  const showAlphabetRail =
    gameListVisible &&
    alphabetRailVisible &&
    !isIconRail &&
    availableLetters.length > 3;

  const handleFocusTargetMounted = useCallback((rowKey: string, element: HTMLElement) => {
    if (pendingFocusKeyRef.current !== rowKey || !element.isConnected) return;
    pendingFocusKeyRef.current = null;
    setPendingFocusKey(null);
    lastFocusedRowKeyRef.current = rowKey;
    // Rows are no longer focusable containers; focus the name button inside.
    const focusable =
      element.querySelector<HTMLElement>("button.sidebar-game-name__button") ?? element;
    focusable.focus({ preventScroll: true });
  }, []);

  const revealRow = useCallback(
    (
      row: SidebarRowDescriptor,
      behavior: ScrollBehavior,
      align: "center" | "nearest",
      restoreFocus: boolean,
    ): boolean => {
      const list = listRef.current;
      if (!list) return false;
      const mounted = Array.from(
        list.querySelectorAll<HTMLElement>("[data-sidebar-row-key]"),
      ).find((element) => element.dataset.sidebarRowKey === row.key);

      if (mounted) {
        const listRect = list.getBoundingClientRect();
        const rowRect = mounted.getBoundingClientRect();
        const rowTop =
          list.scrollTop + rowRect.top - listRect.top + list.clientTop;
        let targetTop = list.scrollTop;
        if (align === "center") {
          targetTop = rowTop - list.clientHeight / 2 + rowRect.height / 2;
        } else if (rowTop < list.scrollTop) {
          targetTop = rowTop;
        } else if (rowTop + rowRect.height > list.scrollTop + list.clientHeight) {
          targetTop = rowTop + rowRect.height - list.clientHeight;
        }
        if (targetTop !== list.scrollTop) {
          list.scrollTo({ top: Math.max(0, targetTop), behavior });
        }
        if (restoreFocus) handleFocusTargetMounted(row.key, mounted);
        return true;
      }

      // The target is outside its section's mounted window. Measure a painted
      // row in that same section and jump the shared scroll owner to the
      // logical row index; the section's window sensor mounts it next frame.
      const rowsElement = Array.from(
        list.querySelectorAll<HTMLElement>("[data-sidebar-rows-key]"),
      ).find((element) => element.dataset.sidebarRowsKey === row.sectionKey);
      const sample = rowsElement?.querySelector<HTMLElement>("[data-sidebar-row-key]");
      if (!rowsElement || !sample) return false;
      const sampleRect = sample.getBoundingClientRect();
      const rowHeight = sampleRect.height;
      const marginBottom = Number.parseFloat(getComputedStyle(sample).marginBottom) || 0;
      const stride = rowHeight + marginBottom;
      if (stride <= 0) return false;

      const listRect = list.getBoundingClientRect();
      const rowsRect = rowsElement.getBoundingClientRect();
      const rowTop =
        list.scrollTop +
        rowsRect.top -
        listRect.top +
        list.clientTop +
        row.sectionIndex * stride;
      const targetTop =
        align === "center"
          ? rowTop - list.clientHeight / 2 + rowHeight / 2
          : rowTop + rowHeight > list.scrollTop + list.clientHeight
            ? rowTop + rowHeight - list.clientHeight
            : rowTop;
      list.scrollTo({ top: Math.max(0, targetTop), behavior });
      return true;
    },
    [handleFocusTargetMounted],
  );

  const requestGameReveal = useCallback(
    (
      gameId: string,
      behavior: ScrollBehavior = "smooth",
      align: "center" | "nearest" = "center",
    ) => {
      setRevealRequest((prev) => ({ gameId, behavior, align, nonce: (prev?.nonce ?? 0) + 1 }));
    },
    [],
  );

  // Auto-scroll selected row into view, including rows outside the mounted
  // section window. Selection changes are the only trigger; ordinary library
  // patches must not yank the viewport back while the user is scrolling. This
  // runs before an explicit reveal request so a random roll's centered jump
  // wins over the generic nearest-edge selection scroll in the same render.
  useLayoutEffect(() => {
    if (!selectedGameId) return;
    if (!processedFilteredGames.some((game) => game.id === selectedGameId)) return;
    requestGameReveal(selectedGameId, "smooth", "nearest");
  }, [selectedGameId]);

  useLayoutEffect(() => {
    if (!revealRequest) return;
    const rowKey = firstRowKeyByGameId.get(revealRequest.gameId);
    const row = rowKey ? rowByKey.get(rowKey) : undefined;
    if (!row) return;
    if (revealRow(row, revealRequest.behavior, revealRequest.align, false)) {
      setRevealRequest(null);
    }
  }, [revealRequest, firstRowKeyByGameId, rowByKey, revealRow]);

  const focusLogicalRow = useCallback(
    (row: SidebarRowDescriptor) => {
      pendingFocusKeyRef.current = row.key;
      setPendingFocusKey(row.key);
      revealRow(row, "smooth", "nearest", true);
    },
    [revealRow],
  );
  const focusLogicalRowRef = useRef(focusLogicalRow);
  focusLogicalRowRef.current = focusLogicalRow;

  // If a filter/group/collapse change removes the focused row, restore that
  // logical row when it still exists. Do not react to ordinary library
  // patches: a background enrichment while focus rests on the page must not
  // steal focus or smooth-scroll the sidebar back to its last row.
  useLayoutEffect(() => {
    const previous = previousListLayoutKeyRef.current;
    previousListLayoutKeyRef.current = listLayoutKey;
    if (previous === null || previous === listLayoutKey) return;
    if (pendingFocusKeyRef.current) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const focusedKey = lastFocusedRowKeyRef.current;
    const row = focusedKey ? rowByKeyRef.current.get(focusedKey) : undefined;
    if (row) focusLogicalRowRef.current(row);
  }, [listLayoutKey]);

  const handleSelectLetter = useCallback(
    (letter: string) => {
      const target = processedFilteredGames.find((g) => {
        const first = gameDisplayName(g).trim().charAt(0).toUpperCase();
        return letter === "#" ? !/^[A-Z]$/.test(first) : first === letter;
      });
      if (!target) return;

      // If the target is inside a collapsed group or pinned section, expand it
      if (groupBy !== "none") {
        const containingGroup = dynamicGroups.find((g) =>
          g.games.some((gm) => gm.id === target.id)
        );
        if (containingGroup && collapsedSections[containingGroup.key]) {
          setCollapsedSections((prev) => {
            const next = { ...prev, [containingGroup.key]: false };
            saveCollapsedSections(next);
            return next;
          });
        }
      } else {
        if (pinnedIds.has(target.id) && collapsedSections.pinned) {
          setCollapsedSections((prev) => {
            const next = { ...prev, pinned: false };
            saveCollapsedSections(next);
            return next;
          });
        } else if (
          recentlyPlayedGames.some((game) => game.id === target.id) &&
          collapsedSections.recent
        ) {
          setCollapsedSections((prev) => {
            const next = { ...prev, recent: false };
            saveCollapsedSections(next);
            return next;
          });
        }
      }

      requestGameReveal(target.id, "smooth", "center");
    },
    [
      processedFilteredGames,
      groupBy,
      dynamicGroups,
      collapsedSections,
      pinnedIds,
      recentlyPlayedGames,
      requestGameReveal,
    ]
  );

  // ── Random Game Roll ("Surprise Me") ──────────────────────────────
  const handleRandomGame = useCallback(() => {
    const list = processedFilteredGames.length > 0 ? processedFilteredGames : games;
    if (list.length === 0) return;
    const randomIndex = Math.floor(Math.random() * list.length);
    const chosen = list[randomIndex];

    setRandomPickedGameId(chosen.id);
    try {
      sessionStorage.setItem("gamelib:return-to-library", "library");
    } catch {
      /* ignore */
    }
    startTransition(() => {
      setSelectedGameId(chosen.id);
      navigate(`/library/${chosen.id}`);
    });

    // If grouping is enabled, ensure the section containing this game is expanded
    if (groupBy !== "none") {
      const containingGroup = dynamicGroups.find((g) =>
        g.games.some((gm) => gm.id === chosen.id)
      );
      if (containingGroup && collapsedSections[containingGroup.key]) {
        setCollapsedSections((prev) => {
          const next = { ...prev, [containingGroup.key]: false };
          saveCollapsedSections(next);
          return next;
        });
      }
    } else {
      if (pinnedIds.has(chosen.id) && collapsedSections.pinned) {
        setCollapsedSections((prev) => {
          const next = { ...prev, pinned: false };
          saveCollapsedSections(next);
          return next;
        });
      } else if (
        recentlyPlayedGames.some((game) => game.id === chosen.id) &&
        collapsedSections.recent
      ) {
        setCollapsedSections((prev) => {
          const next = { ...prev, recent: false };
          saveCollapsedSections(next);
          return next;
        });
      }
    }

    requestGameReveal(chosen.id, "smooth", "center");

    showToast(t("sidebar.randomGameRolled", { name: gameDisplayName(chosen) }), "success");

    if (randomHighlightTimerRef.current !== null) {
      clearTimeout(randomHighlightTimerRef.current);
    }
    randomHighlightTimerRef.current = setTimeout(() => {
      randomHighlightTimerRef.current = null;
      setRandomPickedGameId((cur) => (cur === chosen.id ? null : cur));
    }, 2800);
  }, [
    processedFilteredGames,
    games,
    setSelectedGameId,
    navigate,
    groupBy,
    dynamicGroups,
    collapsedSections,
    pinnedIds,
    recentlyPlayedGames,
    showToast,
    t,
    requestGameReveal,
  ]);

  // ── Overall Library Stats ─────────────────────────────────────────
  const sidebarStats = useMemo(
    () => computeSidebarStats(deferredGames, pinnedIds),
    [deferredGames, pinnedIds]
  );

  const handleFilterInstalledToggle = useCallback(() => {
    setStatus(filterState.status === "installed" ? "all" : "installed");
  }, [filterState.status, setStatus]);

  useLayoutEffect(() => {
    if (pendingFocusKey && !rowByKey.has(pendingFocusKey)) {
      pendingFocusKeyRef.current = null;
      setPendingFocusKey(null);
    }
  }, [pendingFocusKey, rowByKey]);

  // Dismiss dropdowns / menus on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const target = e.target as Element | null;
      if (target && target.closest("[data-game-context-menu]")) {
        return;
      }
      setShowImportMenu(false);
      setContextMenu(null);
    }
    if (showImportMenu || contextMenu) {
      document.addEventListener("click", handleClick);
    }
    return () => document.removeEventListener("click", handleClick);
  }, [showImportMenu, contextMenu]);

  // ── Import handlers ──────────────────────────────────────────────
  const handleImportExe = useCallback(async () => {
    preloadImportModal();
    setShowImportMenu(false);
    try {
      const filePath = await open({
        multiple: false,
        directory: false,
        title: t("sidebar.selectGameExe"),
        filters: EXECUTABLE_DIALOG_FILTERS,
      });
      if (filePath && typeof filePath === "string") {
        const existing = games.find(
          (g) => (g.path || "").toLowerCase().trim() === filePath.toLowerCase().trim()
        );
        if (existing) {
          showToast(
            t("sidebar.alreadyInLibrary", { name: gameNameFromPath(filePath) }),
            "info"
          );
          return;
        }
        setScannedExes([{ path: filePath, size: 0, modifiedAt: Math.round(Date.now() / 1000) }]);
        setImportRootPath(filePath.replace(/[\\/][^\\/]*$/, ""));
        setShowImportModal(true);
      }
    } catch (err) {
      console.error("Failed to import exe:", err);
    }
  }, [games, showToast, t]);

  const handleImportFolder = useCallback(async () => {
    preloadFolderScanModal();
    setShowImportMenu(false);
    try {
      const selected = await open({
        multiple: true,
        directory: true,
        title: t("sidebar.selectFolderScan"),
      });
      const paths: string[] = Array.isArray(selected)
        ? selected
        : typeof selected === "string"
        ? [selected]
        : [];
      if (paths.length > 0) {
        setScanFolderPaths(paths);
        setShowScanProgressModal(true);
      }
    } catch (err) {
      console.error("Failed to select folders for scan:", err);
    }
  }, [t]);

  // ── Drop-to-import (OS file explorer) ────────────────────────────
  const handleFileDrop = useCallback(
    (paths: string[]) => {
      preloadImportModal();
      const executables = paths.filter(isImportableExecutablePath);
      if (executables.length === 0) {
        showToast(t("sidebar.dropInvalidFile"), "error");
        return;
      }

      const fresh = executables.filter(
        (path) => !existingPathsSet.has(path.toLowerCase().trim())
      );
      if (fresh.length === 0) {
        showToast(t("sidebar.allExesInLibrary"), "info");
        return;
      }

      const modifiedAt = Math.round(Date.now() / 1000);
      setScannedExes(fresh.map((path) => ({ path, size: 0, modifiedAt })));
      setImportRootPath(commonParentDir(fresh));
      setShowImportModal(true);
    },
    [existingPathsSet, showToast, t]
  );

  // An already-open import modal keeps ownership of the dropped files it is
  // showing, so a second drop is ignored until it closes.
  const isFileDragOver = useOsFileDrop(handleFileDrop, {
    enabled: !showImportModal && !showScanProgressModal,
  });

  const handleScanComplete = useCallback(
    (exes: ExeInfo[], rootPath: string) => {
      setShowScanProgressModal(false);
      if (exes.length === 0) {
        showToast(t("sidebar.noExesFound"), "info");
        return;
      }
      setScannedExes(exes);
      setImportRootPath(rootPath);
      setShowImportModal(true);
    },
    [showToast, t]
  );

  async function handleConfirmImport(
    imports: { path: string; metadata: GameMetadataResult | null }[],
    errors?: { name: string; message: string }[]
  ) {
    setShowImportModal(false);
    await importLocalGames(imports);
    if (errors && errors.length > 0) {
      showToast(
        t("import.importPartial", { ok: imports.length, failed: errors.length }),
        "error"
      );
    }
  }

  // ── Context menu handlers ────────────────────────────────────────
  const handleGameContextMenu = useCallback((e: React.MouseEvent, game: Game) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ game, x: e.clientX, y: e.clientY });
  }, []);

  function handleLaunchFromContextMenu(game: Game) {
    setContextMenu(null);
    launchGame(game);
  }

  function handleLaunchAdminFromContextMenu(game: Game) {
    setContextMenu(null);
    launchGame({ ...game, runAsAdmin: true });
  }

  function handleViewDetailsFromContextMenu(game: Game) {
    setContextMenu(null);
    try {
      sessionStorage.setItem("gamelib:return-to-library", "library");
    } catch {
      /* ignore */
    }
    setSelectedGameId(game.id);
    navigate(`/library/${game.id}`);
  }

  // Single remove goes through the same ConfirmModal as the Library page.
  function handleRemoveFromContextMenu(game: Game) {
    setContextMenu(null);
    setRemoveConfirmGame(game);
  }

  const handleConfirmRemove = useCallback(() => {
    if (!removeConfirmGame) return;
    removeGame(removeConfirmGame.id);
    showToast(
      t("gamePage.removed", { name: gameDisplayName(removeConfirmGame) }),
      "info"
    );
    setRemoveConfirmGame(null);
  }, [removeConfirmGame, removeGame, showToast, t]);

  const togglePin = useCallback((game: Game) => {
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (next.has(game.id)) next.delete(game.id);
      else next.add(game.id);
      return next;
    });
  }, []);

  // ── Row click & multi-select logic ───────────────────────────────
  const visibleGameIds = useMemo(
    () => new Set(logicalRows.map((row) => row.game.id)),
    [logicalRows]
  );

  const handleRowClick = useCallback(
    (row: SidebarRowDescriptor, e: React.MouseEvent | React.KeyboardEvent) => {
      if (e.shiftKey && lastClickedRowKey) {
        e.preventDefault();
        e.stopPropagation();
        const fromIdx = rowIndexByKey.get(lastClickedRowKey);
        const toIdx = rowIndexByKey.get(row.key);
        if (fromIdx !== undefined && toIdx !== undefined) {
          const [lo, hi] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
          setBulkSelectedIds((prev) => {
            const next = new Set(prev);
            for (let i = lo; i <= hi; i++) next.add(logicalRows[i].game.id);
            return next;
          });
        }
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        setLastClickedRowKey(row.key);
        setBulkSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(row.game.id)) next.delete(row.game.id);
          else next.add(row.game.id);
          return next;
        });
        return;
      }
      setLastClickedRowKey(row.key);
      if (bulkSelectedIds.size > 0) setBulkSelectedIds(new Set());
      try {
        sessionStorage.setItem("gamelib:return-to-library", "library");
      } catch {
        /* ignore */
      }
      startTransition(() => {
        setSelectedGameId(row.game.id);
        navigate(`/library/${row.game.id}`);
      });
    },
    [
      lastClickedRowKey,
      rowIndexByKey,
      logicalRows,
      bulkSelectedIds,
      setSelectedGameId,
      navigate,
    ]
  );

  const handleListClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const rowEl = target.closest<HTMLElement>("[data-sidebar-row-key]");
      const row = rowEl?.dataset.sidebarRowKey
        ? rowByKey.get(rowEl.dataset.sidebarRowKey)
        : undefined;
      if (row) handleRowClick(row, e);
    },
    [handleRowClick, rowByKey]
  );

  const handleListContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const rowEl = target.closest<HTMLElement>("[data-sidebar-row-key]");
      const row = rowEl?.dataset.sidebarRowKey
        ? rowByKey.get(rowEl.dataset.sidebarRowKey)
        : undefined;
      if (row) handleGameContextMenu(e, row.game);
    },
    [handleGameContextMenu, rowByKey]
  );

  const handleQuickPlay = useCallback(
    (game: Game) => {
      void launchGame(game);
    },
    [launchGame]
  );

  const handleListFocusCapture = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const rowKey = target.closest<HTMLElement>("[data-sidebar-row-key]")?.dataset.sidebarRowKey;
    if (rowKey) lastFocusedRowKeyRef.current = rowKey;
  }, []);

  // Keyboard navigation uses the complete logical row order. A target beyond
  // the current window is scrolled into range and focused after it mounts.
  const handleListKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      const rowEl = target.closest<HTMLElement>("[data-sidebar-row-key]");
      if (!rowEl) return;
      const rowKey = rowEl.dataset.sidebarRowKey;
      const row = rowKey ? rowByKey.get(rowKey) : undefined;
      if (!row) return;

      // Inner action buttons (pin/play) handle their own Enter/Space; arrow
      // navigation still works from anywhere inside the row. The row's name
      // is a real button now, so Enter/Space on it reaches here.
      const innerButton = target.closest("button");
      const isNameButton = innerButton?.classList.contains("sidebar-game-name__button");
      if (innerButton && !isNameButton && e.key !== "ArrowDown" && e.key !== "ArrowUp") {
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        handleRowClick(row, e);
        return;
      }

      if (e.key === " ") {
        e.preventDefault();
        setLastClickedRowKey(row.key);
        setBulkSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(row.game.id)) next.delete(row.game.id);
          else next.add(row.game.id);
          return next;
        });
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        togglePin(row.game);
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        handleQuickPlay(row.game);
        return;
      }

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const index = rowIndexByKey.get(row.key);
        if (index === undefined) return;
        const nextIndex = index + (e.key === "ArrowDown" ? 1 : -1);
        const next = logicalRows[nextIndex];
        if (next) focusLogicalRow(next);
      }
    },
    [handleRowClick, rowByKey, togglePin, handleQuickPlay, rowIndexByKey, logicalRows, focusLogicalRow]
  );

  // ── Bulk actions ─────────────────────────────────────────────────
  const bulkPin = useCallback(() => {
    const ids = Array.from(bulkSelectedIds);
    setPinnedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
    setBulkSelectedIds(new Set());
  }, [bulkSelectedIds]);

  const bulkUnpin = useCallback(() => {
    const ids = Array.from(bulkSelectedIds);
    setPinnedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
    setBulkSelectedIds(new Set());
  }, [bulkSelectedIds]);

  const bulkRemove = useCallback(() => {
    setBulkRemoveConfirmOpen(false);
    const count = bulkSelectedIds.size;
    if (count === 0) return;
    const selected = new Set(bulkSelectedIds);
    removeGames((game) => selected.has(game.id));
    setBulkSelectedIds(new Set());
    showToast(
      t("sidebar.removedCount", { count, plural: count !== 1 ? "s" : "" }),
      "info"
    );
  }, [bulkSelectedIds, removeGames, showToast, t]);

  const bulkSetPlayStatus = useCallback(
    (status: PlayStatus) => {
      const count = bulkSelectedIds.size;
      if (count === 0) return;
      patchGames(
        Array.from(bulkSelectedIds, (id) => ({ id, patch: { playStatus: status } }))
      );
      setBulkSelectedIds(new Set());
      const meta = PLAY_STATUS_DETAILS[status];
      showToast(
        t("sidebar.markedCount", {
          count,
          plural: count !== 1 ? "s" : "",
          status: meta ? t(meta.labelKey) : status,
        }),
        "success"
      );
    },
    [bulkSelectedIds, patchGames, showToast, t]
  );

  const handleSelectAllVisible = useCallback(() => {
    if (bulkSelectedIds.size === visibleGameIds.size) {
      setBulkSelectedIds(new Set());
    } else {
      setBulkSelectedIds(new Set(visibleGameIds));
    }
  }, [bulkSelectedIds.size, visibleGameIds]);

  const openBulkRemoveConfirm = useCallback(() => setBulkRemoveConfirmOpen(true), []);
  const cancelBulkSelection = useCallback(() => setBulkSelectedIds(new Set()), []);
  const closeRemoveConfirm = useCallback(() => setRemoveConfirmGame(null), []);
  const closeBulkRemoveConfirm = useCallback(() => setBulkRemoveConfirmOpen(false), []);

  const renderSidebarGame = useCallback(
    (game: Game, rowKey: string) => (
      <SidebarGameItem
        key={rowKey}
        game={game}
        rowKey={rowKey}
        isSelected={selectedGameId === game.id}
        isRunning={runningGameIdSet.has(game.id)}
        isPinned={pinnedIds.has(game.id)}
        bulkSelected={bulkSelectedIds.has(game.id)}
        isRandomHighlight={randomPickedGameId === game.id}
        density={viewOptions.density}
        viewOptions={viewOptions}
        searchQuery={filterState.search}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onQuickPlay={handleQuickPlay}
        onTogglePin={togglePin}
      />
    ),
    [
      selectedGameId,
      runningGameIdSet,
      pinnedIds,
      bulkSelectedIds,
      randomPickedGameId,
      viewOptions,
      filterState.search,
      handlePointerEnter,
      handlePointerLeave,
      handleQuickPlay,
      togglePin,
    ]
  );

  return (
    <aside
      className="sidebar sbn"
      onPointerOver={warmSidebarChunk}
      onPointerDown={warmSidebarChunk}
      onFocus={warmSidebarChunk}
      onTouchStart={warmSidebarChunk}
    >
      {searchVisible && <SidebarHeader
        isIconRail={isIconRail}
        onToggleIconRail={toggleIconRail}
        gameCount={games.length}
        searchQuery={filterState.search}
        onSearchChange={setSearch}
        onClearSearch={handleClearSearch}
        advancedFilterCount={advancedFilterCount}
        showFilterPopover={showFilterPopover}
        onToggleFilterPopover={handleToggleFilterPopover}
        filterButtonRef={filterBtnRef}
        onImportExe={handleImportExe}
        onImportFolder={handleImportFolder}
        onRandomGame={handleRandomGame}
        groupBy={groupBy}
        onGroupByChange={handleGroupByChange}
        sort={filterState.sort}
        onSortChange={setSort}
        sortDirection={sortDirection}
        onToggleSortDirection={handleToggleSortDirection}
        density={viewOptions.density}
        onDensityChange={handleDensityChange}
        viewOptions={viewOptions}
        onToggleViewOption={handleToggleViewOption}
        onExpandAllGroups={handleExpandAllGroups}
        onCollapseAllGroups={handleCollapseAllGroups}
        hasGroups={dynamicGroups.length > 0}
      />}

      {/* Import picker for the empty-state CTA (anchored to that button). */}
      {showImportMenu && (
        <SidebarImportDropdown
          anchorEl={importMenuAnchor}
          onClose={closeImportMenu}
          onImportExe={handleImportExe}
          onImportFolder={handleImportFolder}
        />
      )}

      {activeFiltersVisible && <SidebarActiveFilters
        filterState={filterState}
        onRemoveStatus={removeStatus}
        onRemoveSource={removeSource}
        onRemovePlayStatus={removePlayStatus}
        onRemoveVrOnly={removeVrOnly}
        onRemoveRecompOnly={removeRecompOnly}
        onRemoveGenre={removeGenre}
        onRemovePlatform={removePlatform}
        onRemoveYear={removeYear}
        onRemoveRating={removeRating}
        onReset={reset}
      />}

      <SidebarShelves isIconRail={isIconRail} />

      <hr className="sidebar-divider" />

      {/* Main scrollable game list */}
      {gameListVisible && (
        <div className="sidebar-list-region">
          <div
            ref={listRef}
            className={
              "sidebar-list" + (showAlphabetRail ? " sidebar-list--with-rail" : "")
            }
            onClick={handleListClick}
            onContextMenu={handleListContextMenu}
            onKeyDown={handleListKeyDown}
            onFocusCapture={handleListFocusCapture}
            role="listbox"
            aria-label={t("bigscreen.friends.games")}
          >
            {/* Pinned Section (shown when not grouping or when pinned games match filter) */}
            {groupBy === "none" && pinnedGames.length > 0 && (
              <>
                <SidebarSectionHeader
                  title={t("friendsPage.pinned")}
                  count={pinnedGames.length}
                  collapsible
                  isCollapsed={!!collapsedSections.pinned}
                  onToggleCollapse={toggleForSection("pinned")}
                  icon={PINNED_SECTION_ICON}
                />
                {!collapsedSections.pinned && (
                  <SidebarGameRows
                    games={pinnedGames}
                    rowKeyPrefix="pinned"
                    className="sidebar-pinned-list"
                    density={viewOptions.density}
                    layoutKey={isIconRail ? "rail" : "full"}
                    renderRow={renderSidebarGame}
                    focusTargetKey={pendingFocusKey}
                    onFocusTargetMounted={handleFocusTargetMounted}
                  />
                )}
                <hr className="sidebar-divider sidebar-divider--thin" />
              </>
            )}

            {/* Recently played section (standard view only) */}
            {groupBy === "none" && recentlyPlayedGames.length > 0 && (
              <>
                <SidebarSectionHeader
                  title={t("community.recentlyPlayed")}
                  count={recentlyPlayedGames.length}
                  collapsible
                  isCollapsed={!!collapsedSections.recent}
                  onToggleCollapse={toggleForSection("recent")}
                  icon={RECENT_SECTION_ICON}
                />
                {!collapsedSections.recent && (
                  <SidebarGameRows
                    games={recentlyPlayedGames}
                    rowKeyPrefix="recent"
                    className="sidebar-recent-list"
                    density={viewOptions.density}
                    layoutKey={isIconRail ? "rail" : "full"}
                    renderRow={renderSidebarGame}
                    focusTargetKey={pendingFocusKey}
                    onFocusTargetMounted={handleFocusTargetMounted}
                  />
                )}
                <hr className="sidebar-divider sidebar-divider--thin" />
              </>
            )}

            {/* Custom Dynamic Groups (when groupBy !== "none") */}
            {groupBy !== "none" && dynamicGroups.length > 0 && (
              <div className="sidebar-groups-container">
                {dynamicGroups.map((group) => {
                  const isCollapsed = !!collapsedSections[group.key];
                  return (
                    <div key={group.key} className="sidebar-group-section" data-sidebar-group-key={group.key}>
                      <SidebarSectionHeader
                        title={group.title}
                        count={group.count}
                        collapsible
                        isCollapsed={isCollapsed}
                        onToggleCollapse={toggleForSection(group.key)}
                        badgeColor={group.badgeColor}
                      />
                      {!isCollapsed && (
                        <SidebarGameRows
                          games={group.games}
                          rowKeyPrefix={`group:${group.key}`}
                          className="sidebar-group-list"
                          density={viewOptions.density}
                          layoutKey={isIconRail ? "rail" : "full"}
                          renderRow={renderSidebarGame}
                          focusTargetKey={pendingFocusKey}
                          onFocusTargetMounted={handleFocusTargetMounted}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Standard All Games section (when groupBy === "none") */}
            {groupBy === "none" && (
              <>
                <SidebarSectionHeader
                  title={t("bigscreen.friends.games")}
                  count={mainListGames.length}
                  resultLabel={
                    isFilteringActive
                      ? t("sidebar.resultOfTotal", {
                          count: processedFilteredGames.length,
                          total: games.length,
                        })
                      : undefined
                  }
                  icon={GAMES_SECTION_ICON}
                />

                {mainListGames.length === 0 ? (
                  filteredNonPinned.length === 0 ? (
                    <SidebarEmptyState
                      hasZeroLibraryGames={games.length === 0}
                      isFilteringActive={isFilteringActive}
                      onImportClick={handleImportMenuClick}
                      onClearFilters={reset}
                    />
                  ) : null
                ) : (
                  <SidebarGameRows
                    games={mainListGames}
                    rowKeyPrefix="main"
                    className="sidebar-main-list"
                    density={viewOptions.density}
                    layoutKey={isIconRail ? "rail" : "full"}
                    renderRow={renderSidebarGame}
                    focusTargetKey={pendingFocusKey}
                    onFocusTargetMounted={handleFocusTargetMounted}
                  />
                )}
              </>
            )}

            {/* Bulk Action Sticky Bar */}
            {bulkSelectedIds.size > 0 && (
              <SidebarBulkActionBar
                count={bulkSelectedIds.size}
                totalVisible={visibleGameIds.size}
                allPinned={
                  pinnedIds.size > 0 &&
                  Array.from(bulkSelectedIds).every((id) => pinnedIds.has(id))
                }
                allSelected={bulkSelectedIds.size === visibleGameIds.size}
                onSelectAll={handleSelectAllVisible}
                onPin={bulkPin}
                onUnpin={bulkUnpin}
                onSetStatus={bulkSetPlayStatus}
                onRemove={openBulkRemoveConfirm}
                onCancel={cancelBulkSelection}
              />
            )}
          </div>

          {/* Alphabet Scrubber Rail (when sorted alphabetically or grouped by letter) */}
          {showAlphabetRail && (
            <SidebarAlphabetScrubber
              availableLetters={availableLetters}
              onSelectLetter={handleSelectLetter}
            />
          )}
        </div>
      )}

      {/* Library Stats Footer */}
      {statsFooterVisible && !isIconRail && (
        <SidebarStatsFooter
          stats={sidebarStats}
          isFilteringActive={isFilteringActive}
          onFilterInstalled={handleFilterInstalledToggle}
        />
      )}

      {/* Drag Resize Handle */}
      <SidebarResizeHandle />

      {/* Context Menu Portal */}
      {contextMenu &&
        createPortal(
          <GameContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            game={contextMenu.game}
            isRunning={runningGameIdSet.has(contextMenu.game.id)}
            isPinned={pinnedIds.has(contextMenu.game.id)}
            onClose={() => setContextMenu(null)}
            onLaunch={() => handleLaunchFromContextMenu(contextMenu.game)}
            onLaunchAdmin={() => handleLaunchAdminFromContextMenu(contextMenu.game)}
            onLaunchExe={(exe) => {
              setContextMenu(null);
              launchGame(contextMenu.game, exe);
            }}
            onViewDetails={() => handleViewDetailsFromContextMenu(contextMenu.game)}
            onEdit={() => {
              setContextMenu(null);
              setEditGame(contextMenu.game);
            }}
            onTogglePin={() => {
              togglePin(contextMenu.game);
              setContextMenu(null);
            }}
            onRemove={() => handleRemoveFromContextMenu(contextMenu.game)}
          />,
          document.body
        )}

      {/* Modals & Popovers */}
      {isFileDragOver &&
        createPortal(
          <div className="exe-drop-overlay" aria-hidden="true">
            <div className="exe-drop-card">
              <span className="exe-drop-icon">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </span>
              <span className="exe-drop-title">{t("sidebar.dropExeHint")}</span>
            </div>
          </div>,
          document.body
        )}

      {showImportModal && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <ImportModal
            exeInfos={scannedExes}
            rootPath={importRootPath}
            existingPaths={importExistingPaths}
            onConfirm={handleConfirmImport}
            onCancel={() => setShowImportModal(false)}
          />
        </AsyncSurface>
      )}

      {showScanProgressModal && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <FolderScanProgressModal
            open={showScanProgressModal}
            folderPaths={scanFolderPaths}
            existingPaths={existingPathsSet}
            onComplete={handleScanComplete}
            onCancel={() => setShowScanProgressModal(false)}
          />
        </AsyncSurface>
      )}

      {showFilterPopover && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <SidebarFilterPopover
            anchorRef={filterBtnRef}
            status={filterState.status}
            playStatus={filterState.playStatus}
            vrOnly={filterState.vrOnly}
            recompOnly={filterState.recompOnly}
            showHidden={Boolean(filterState.showHidden || filterState.hiddenOnly)}
            favoriteOnly={!!filterState.favoriteOnly}
            onFavoriteOnlyChange={setFavoriteOnly}
            selectedGenres={filterState.genres}
            selectedPlatforms={filterState.platforms}
            yearMin={filterState.yearMin}
            yearMax={filterState.yearMax}
            ratingMin={filterState.ratingMin}
            sort={filterState.sort}
            availableGenres={availableGenres}
            availablePlatforms={availablePlatforms}
            totalGames={games.length}
            filteredCount={processedFilteredGames.length}
            onStatusChange={setStatus}
            onPlayStatusChange={setPlayStatus}
            onVrOnlyChange={setVrOnly}
            onRecompOnlyChange={setRecompOnly}
            onShowHiddenChange={handleShowHiddenChange}
            onGenresChange={setGenres}
            onPlatformsChange={setPlatforms}
            onYearRangeChange={setYearRange}
            onRatingMinChange={setRatingMin}
            onSortChange={setSort}
            onReset={reset}
            onClose={() => setShowFilterPopover(false)}
          />
        </AsyncSurface>
      )}

      {editGame && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <EditGameModal game={editGame} onClose={() => setEditGame(null)} />
        </AsyncSurface>
      )}

      <ConfirmModal
        open={removeConfirmGame !== null}
        title={t("game.removeConfirmTitle", { name: removeConfirmGame?.name ?? "" })}
        message={t("gamePage.removeConfirmBody")}
        confirmLabel={t("common.remove")}
        cancelLabel={t("common.cancel")}
        onConfirm={handleConfirmRemove}
        onCancel={closeRemoveConfirm}
      />

      <ConfirmModal
        open={bulkRemoveConfirmOpen}
        title={t("library.bulkRemoveConfirmTitle", { count: bulkSelectedIds.size })}
        message={t("library.bulkRemoveConfirmBody", { count: bulkSelectedIds.size })}
        confirmLabel={t("common.remove")}
        cancelLabel={t("common.cancel")}
        onConfirm={bulkRemove}
        onCancel={closeBulkRemoveConfirm}
      />

      {/* Hover preview */}
      <SidebarHoverPreview
        game={hoveredGame}
        anchorSelector={hoverPreviewAnchor}
        active={hoveredRowKey !== null}
      />
    </aside>
  );
}
