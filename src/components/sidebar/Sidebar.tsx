import { lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { useGames } from "../../context/GameContext";
import { useToast } from "../../context/ToastContext";
import { useLibraryFilters } from "../../hooks/useLibraryFilters";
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
import { SidebarHoverPreview } from "../SidebarHoverPreview";
// Import, folder-scan and filter dialogs are heavy and only ever mounted on
// demand, so their chunks are fetched the first time one is opened instead
// of being parsed on every launch with the sidebar.
const ImportModal = lazy(() => import("../ImportModal"));
const FolderScanProgressModal = lazy(
  () => import("../library/FolderScanProgressModal"),
);
const SidebarFilterPopover = lazy(() => import("../SidebarFilterPopover"));
import SidebarShelves from "../shelves/SidebarShelves";
import SidebarHeader from "./SidebarHeader";
import SidebarImportDropdown from "./SidebarImportDropdown";
import SidebarActiveFilters from "./SidebarActiveFilters";
import SidebarSectionHeader from "./SidebarSectionHeader";
import SidebarGameItem from "./SidebarGameItem";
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
  loadSidebarSortDirection,
  saveSidebarSortDirection,
  buildSidebarAnchorSelector,
  computeSidebarStats,
  groupGames,
} from "./utils";
import type {
  SectionCollapseMap,
  SidebarDensity,
  SidebarGroupBy,
  SidebarSortDirection,
  SidebarViewOptions,
} from "./types";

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
  const { t } = useLanguage();
  const {
    games,
    selectedGameId,
    setSelectedGameId,
    removeGame,
    runningGameIds,
    launchGame,
    importLocalGames,
    updateGame,
  } = useGames();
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
    setSort,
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

  // ── Group By & Sort Direction ────────────────────────────────────
  const [groupBy, setGroupBy] = useState<SidebarGroupBy>(() => loadSidebarGroupBy());
  const [sortDirection, setSortDirection] = useState<SidebarSortDirection>(() =>
    loadSidebarSortDirection()
  );

  const handleGroupByChange = useCallback((nextGroup: SidebarGroupBy) => {
    setGroupBy(nextGroup);
    saveSidebarGroupBy(nextGroup);
  }, []);

  const handleToggleSortDirection = useCallback(() => {
    setSortDirection((prev) => {
      const next = prev === "asc" ? "desc" : "asc";
      saveSidebarSortDirection(next);
      return next;
    });
  }, []);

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

  // ── UI state ─────────────────────────────────────────────────────
  const [showImportMenu, setShowImportMenu] = useState(false);
  const [importMenuAnchor, setImportMenuAnchor] = useState<HTMLElement | null>(null);
  const [showFilterPopover, setShowFilterPopover] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ game: Game; x: number; y: number } | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showScanProgressModal, setShowScanProgressModal] = useState(false);
  const [scanFolderPaths, setScanFolderPaths] = useState<string[]>([]);
  const [scannedExes, setScannedExes] = useState<ExeInfo[]>([]);
  const [importRootPath, setImportRootPath] = useState<string>("");
  const [randomPickedGameId, setRandomPickedGameId] = useState<string | null>(null);

  const filterBtnRef = useRef<HTMLButtonElement>(null);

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
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);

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
    (filterState.recompOnly ? 1 : 0);

  const isFilteringActive =
    filterState.search.trim() !== "" ||
    advancedFilterCount > 0 ||
    (enabled && activeShelfId !== null);

  // ── Hover preview ────────────────────────────────────────────────
  const [hoveredGameId, setHoveredGameId] = useState<string | null>(null);
  const hoveredGame = useMemo(
    () => (hoveredGameId ? (games.find((g) => g.id === hoveredGameId) ?? null) : null),
    [hoveredGameId, games]
  );

  const hoverPreviewAnchor = useMemo(
    () => buildSidebarAnchorSelector(hoveredGameId),
    [hoveredGameId]
  );

  const handlePointerEnter = useCallback((g: Game) => {
    setHoveredGameId(g.id);
  }, []);

  const handlePointerLeave = useCallback((g: Game) => {
    setHoveredGameId((id) => (id === g.id ? null : id));
  }, []);

  // ── Derived lists for rendering ──────────────────────────────────
  const pinnedGames = useMemo(() => {
    return Array.from(pinnedIds)
      .map((id) => processedFilteredGames.find((g) => g.id === id))
      .filter((g): g is Game => !!g);
  }, [pinnedIds, processedFilteredGames]);

  const filteredNonPinned = useMemo(() => {
    if (pinnedIds.size === 0) return processedFilteredGames;
    return processedFilteredGames.filter((g) => !pinnedIds.has(g.id));
  }, [processedFilteredGames, pinnedIds]);

  const recentlyPlayedGames = useMemo(() => {
    if (groupBy !== "none") return [];
    return processedFilteredGames
      .filter(
        (g): g is Game & { lastPlayed: number } =>
          typeof g.lastPlayed === "number" && !pinnedIds.has(g.id)
      )
      .sort((a, b) => b.lastPlayed - a.lastPlayed)
      .slice(0, RECENTLY_PLAYED_COUNT);
  }, [processedFilteredGames, pinnedIds, groupBy]);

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
      } else if (pinnedIds.has(target.id) && collapsedSections.pinned) {
        setCollapsedSections((prev) => {
          const next = { ...prev, pinned: false };
          saveCollapsedSections(next);
          return next;
        });
      }

      requestAnimationFrame(() => {
        try {
          const el = document.querySelector<HTMLElement>(
            `[data-sidebar-game-id="${CSS.escape(target.id)}"]`
          );
          if (!el) return;
          const listEl = el.closest<HTMLElement>(".sidebar-list");
          if (listEl) {
            const listRect = listEl.getBoundingClientRect();
            const elRect = el.getBoundingClientRect();
            const offset =
              elRect.top -
              listRect.top +
              listEl.scrollTop -
              listRect.height / 2 +
              elRect.height / 2;
            listEl.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
          } else {
            el.scrollIntoView({ block: "center", behavior: "smooth" });
          }
        } catch {
          /* ignore scroll errors */
        }
      });
    },
    [processedFilteredGames, groupBy, dynamicGroups, collapsedSections, pinnedIds]
  );

  // ── Random Game Roll ("Surprise Me") ──────────────────────────────
  const handleRandomGame = useCallback(() => {
    const list = processedFilteredGames.length > 0 ? processedFilteredGames : games;
    if (list.length === 0) return;
    const randomIndex = Math.floor(Math.random() * list.length);
    const chosen = list[randomIndex];

    setRandomPickedGameId(chosen.id);
    setSelectedGameId(chosen.id);
    navigate(`/library/${chosen.id}`);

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
    } else if (pinnedIds.has(chosen.id) && collapsedSections.pinned) {
      setCollapsedSections((prev) => {
        const next = { ...prev, pinned: false };
        saveCollapsedSections(next);
        return next;
      });
    }

    try {
      const el = document.querySelector<HTMLElement>(
        `[data-sidebar-game-id="${CSS.escape(chosen.id)}"]`
      );
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch {
      /* ignore scroll error */
    }

    showToast(t("sidebar.randomGameRolled", { name: gameDisplayName(chosen) }), "success");

    setTimeout(() => {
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
    showToast,
    t,
  ]);

  // ── Overall Library Stats ─────────────────────────────────────────
  const sidebarStats = useMemo(
    () => computeSidebarStats(games, pinnedIds),
    [games, pinnedIds]
  );

  // Auto-scroll selected row into view
  useEffect(() => {
    if (!selectedGameId) return;
    const handle = setTimeout(() => {
      try {
        const el = document.querySelector<HTMLElement>(
          `[data-sidebar-game-id="${CSS.escape(selectedGameId)}"]`
        );
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch {
        /* skip */
      }
    }, 0);
    return () => clearTimeout(handle);
  }, [selectedGameId]);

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
  async function handleImportExe() {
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
  }

  async function handleImportFolder() {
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
  }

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
    setSelectedGameId(game.id);
    navigate(`/library/${game.id}`);
  }

  function handleRemoveFromContextMenu(game: Game) {
    removeGame(game.id);
    setContextMenu(null);
    showToast(t("gamePage.removed", { name: gameDisplayName(game) }), "info");
  }

  const togglePin = useCallback((game: Game) => {
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (next.has(game.id)) next.delete(game.id);
      else next.add(game.id);
      return next;
    });
  }, []);

  // ── Row click & multi-select logic ───────────────────────────────
  const combinedVisibleGames = useMemo<Game[]>(() => {
    if (groupBy !== "none") {
      return dynamicGroups.flatMap((g) => g.games);
    }
    return [...pinnedGames, ...recentlyPlayedGames, ...mainListGames];
  }, [groupBy, dynamicGroups, pinnedGames, recentlyPlayedGames, mainListGames]);

  const handleRowClick = useCallback(
    (game: Game, e: React.MouseEvent | React.KeyboardEvent) => {
      if (e.shiftKey && lastClickedId) {
        e.preventDefault();
        e.stopPropagation();
        const ids = combinedVisibleGames.map((g) => g.id);
        const fromIdx = ids.indexOf(lastClickedId);
        const toIdx = ids.indexOf(game.id);
        if (fromIdx >= 0 && toIdx >= 0) {
          const [lo, hi] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
          setBulkSelectedIds((prev) => {
            const next = new Set(prev);
            for (let i = lo; i <= hi; i++) next.add(ids[i]);
            return next;
          });
        }
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        setLastClickedId(game.id);
        setBulkSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(game.id)) next.delete(game.id);
          else next.add(game.id);
          return next;
        });
        return;
      }
      setLastClickedId(game.id);
      if (bulkSelectedIds.size > 0) setBulkSelectedIds(new Set());
      setSelectedGameId(game.id);
      navigate(`/library/${game.id}`);
    },
    [lastClickedId, combinedVisibleGames, bulkSelectedIds, setSelectedGameId, navigate]
  );

  const gameById = useMemo(() => {
    const map = new Map<string, Game>();
    for (const g of games) map.set(g.id, g);
    return map;
  }, [games]);

  const handleListClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      const rowEl = target.closest<HTMLElement>("[data-sidebar-game-id]");
      if (!rowEl) return;
      const id = rowEl.dataset.sidebarGameId;
      const game = id ? gameById.get(id) : undefined;
      if (!game) return;
      handleRowClick(game, e);
    },
    [handleRowClick, gameById]
  );

  const handleListContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      const rowEl = target.closest<HTMLElement>("[data-sidebar-game-id]");
      if (!rowEl) return;
      const id = rowEl.dataset.sidebarGameId;
      const game = id ? gameById.get(id) : undefined;
      if (!game) return;
      handleGameContextMenu(e, game);
    },
    [handleGameContextMenu, gameById]
  );

  const launchGameRef = useRef(launchGame);
  useEffect(() => {
    launchGameRef.current = launchGame;
  }, [launchGame]);

  const handleQuickPlay = useCallback((game: Game) => {
    launchGameRef.current(game);
  }, []);

  // Keyboard navigation
  const handleListKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || !target.hasAttribute("data-sidebar-game-id")) return;

      const id = target.dataset.sidebarGameId;
      const game = id ? gameById.get(id) : undefined;
      if (!game) return;

      if (e.key === "Enter") {
        e.preventDefault();
        handleRowClick(game, e);
        return;
      }

      if (e.key === " ") {
        e.preventDefault();
        setBulkSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(game.id)) next.delete(game.id);
          else next.add(game.id);
          return next;
        });
        return;
      }

      if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        togglePin(game);
        return;
      }

      if (e.key.toLowerCase() === "p") {
        e.preventDefault();
        handleQuickPlay(game);
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        const next = target.nextElementSibling as HTMLElement | null;
        if (next && next.hasAttribute("data-sidebar-game-id")) {
          next.focus();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const prev = target.previousElementSibling as HTMLElement | null;
        if (prev && prev.hasAttribute("data-sidebar-game-id")) {
          prev.focus();
        }
      }
    },
    [handleRowClick, gameById, togglePin, handleQuickPlay]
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
    const count = bulkSelectedIds.size;
    if (count === 0) return;
    bulkSelectedIds.forEach((id) => removeGame(id));
    setBulkSelectedIds(new Set());
    showToast(
      t("sidebar.removedCount", { count, plural: count !== 1 ? "s" : "" }),
      "info"
    );
  }, [bulkSelectedIds, removeGame, showToast, t]);

  const bulkSetPlayStatus = useCallback(
    (status: PlayStatus) => {
      const count = bulkSelectedIds.size;
      if (count === 0) return;
      bulkSelectedIds.forEach((id) => updateGame(id, { playStatus: status }));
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
    [bulkSelectedIds, updateGame, showToast, t]
  );

  const handleSelectAllVisible = useCallback(() => {
    if (bulkSelectedIds.size === combinedVisibleGames.length) {
      setBulkSelectedIds(new Set());
    } else {
      setBulkSelectedIds(new Set(combinedVisibleGames.map((g) => g.id)));
    }
  }, [bulkSelectedIds.size, combinedVisibleGames]);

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
        onClearSearch={() => setSearch("")}
        advancedFilterCount={advancedFilterCount}
        showFilterPopover={showFilterPopover}
        onToggleFilterPopover={() => setShowFilterPopover((v) => !v)}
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
          onClose={() => setShowImportMenu(false)}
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
            className={
              "sidebar-list" + (showAlphabetRail ? " sidebar-list--with-rail" : "")
            }
            onClick={handleListClick}
            onContextMenu={handleListContextMenu}
            onKeyDown={handleListKeyDown}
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
                  onToggleCollapse={() => toggleSectionCollapse("pinned")}
                  icon={
                    <svg
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                      style={{ width: 14, height: 14, display: "inline-block", verticalAlign: "-2px", marginRight: 4 }}
                    >
                      <path d="M12 2 9 9 2 9.5l5.5 4.5L5 22l7-4 7 4-2.5-8 5.5-4.5L15 9z" />
                    </svg>
                  }
                />
                {!collapsedSections.pinned && (
                  <div className="sidebar-pinned-list">
                    {pinnedGames.map((game) => (
                      <SidebarGameItem
                        key={`pinned-${game.id}`}
                        game={game}
                        isSelected={selectedGameId === game.id}
                        isRunning={runningGameIdSet.has(game.id)}
                        isPinned={true}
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
                    ))}
                  </div>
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
                  onToggleCollapse={() => toggleSectionCollapse("recent")}
                  icon={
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
                  }
                />
                {!collapsedSections.recent && (
                  <div className="sidebar-recent-list">
                    {recentlyPlayedGames.map((game) => (
                      <SidebarGameItem
                        key={`recent-${game.id}`}
                        game={game}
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
                    ))}
                  </div>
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
                    <div key={group.key} className="sidebar-group-section">
                      <SidebarSectionHeader
                        title={group.title}
                        count={group.count}
                        collapsible
                        isCollapsed={isCollapsed}
                        onToggleCollapse={() => toggleSectionCollapse(group.key)}
                        badgeColor={group.badgeColor}
                      />
                      {!isCollapsed && (
                        <div className="sidebar-group-list">
                          {group.games.map((game) => (
                            <SidebarGameItem
                              key={`${group.key}-${game.id}`}
                              game={game}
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
                          ))}
                        </div>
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
                  icon={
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
                  }
                />

                {mainListGames.length === 0 ? (
                  filteredNonPinned.length === 0 ? (
                    <SidebarEmptyState
                      hasZeroLibraryGames={games.length === 0}
                      isFilteringActive={isFilteringActive}
                      onImportClick={(e) => {
                        e.stopPropagation();
                        setImportMenuAnchor(e.currentTarget);
                        setShowImportMenu(true);
                      }}
                      onClearFilters={reset}
                    />
                  ) : null
                ) : (
                  mainListGames.map((game) => (
                    <SidebarGameItem
                      key={game.id}
                      game={game}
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
                  ))
                )}
              </>
            )}

            {/* Bulk Action Sticky Bar */}
            {bulkSelectedIds.size > 0 && (
              <SidebarBulkActionBar
                count={bulkSelectedIds.size}
                totalVisible={combinedVisibleGames.length}
                allPinned={
                  pinnedIds.size > 0 &&
                  Array.from(bulkSelectedIds).every((id) => pinnedIds.has(id))
                }
                allSelected={bulkSelectedIds.size === combinedVisibleGames.length}
                onSelectAll={handleSelectAllVisible}
                onPin={bulkPin}
                onUnpin={bulkUnpin}
                onSetStatus={bulkSetPlayStatus}
                onRemove={bulkRemove}
                onCancel={() => setBulkSelectedIds(new Set())}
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
          onFilterInstalled={() =>
            setStatus(filterState.status === "installed" ? "all" : "installed")
          }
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

      {/* Hover preview */}
      <SidebarHoverPreview
        game={hoveredGame}
        anchorSelector={hoverPreviewAnchor}
        active={hoveredGameId !== null}
      />
    </aside>
  );
}
