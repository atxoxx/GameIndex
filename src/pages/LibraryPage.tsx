import {
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  startTransition,
  useState,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { useGames } from "../context/GameContext";
import { useToast } from "../context/ToastContext";
import { useLanguage } from "../context/LanguageContext";
import { useLibraryFilters } from "../hooks/useLibraryFilters";
import { useLibraryFacetCounts } from "../hooks/useLibraryFacetCounts";
import { quickLibraryHealth, type QuickHealthSummary } from "./storage/quickHealth";
import { findDuplicates } from "./storage/health";
import { useOsFileDrop } from "../hooks/useOsFileDrop";
import { commonParentDir, isImportableExecutablePath } from "../utils/exeDrop";
import { loadPinnedIds, savePinnedIds } from "../components/sidebar/utils";
import type { ExeInfo } from "../components/ImportModal";
import { useShelves } from "../context/ShelfContext";
import { usePersistedState } from "../hooks/usePersistedState";
import { rulesFromFilters } from "../hooks/shelfRules";
import {
  LIBRARY_DENSITIES,
  gameNameFromPath,
  type Game,
  type LibraryDensity,
  type PlayStatus,
} from "../types/game";
import type { ShelfRules } from "../types/shelf";
import { usePrefetchOnIntent } from "../utils/preload";
import {
  preloadEditGameModal,
  preloadFolderScanModal,
  preloadImportModal,
  preloadLibraryExportModal,
  preloadLibraryFilterPopover,
  preloadShelfBuilderModal,
} from "../utils/preloads";
import { EXECUTABLE_DIALOG_FILTERS } from "../utils/executableTypes";
import PageWidget from "../components/PageWidget";
import LibraryHeader from "../components/library/LibraryHeader";
import LibraryStatBand from "../components/library/LibraryStatBand";
import LibraryResumeStrip from "../components/library/LibraryResumeStrip";
import LibraryHealthBanner from "../components/library/LibraryHealthBanner";
import LibraryCommandBar from "../components/library/LibraryCommandBar";
import LibraryScopeBar, { type LibraryScope } from "../components/library/LibraryScopeBar";
import LibraryFilterChips from "../components/library/LibraryFilterChips";
import LibraryVirtualGrid from "../components/library/LibraryVirtualGrid";
import LibraryGameCard from "../components/library/LibraryGameCard";
import LibraryEmptyState from "../components/library/LibraryEmptyState";
import LibraryFilteredEmpty from "../components/library/LibraryFilteredEmpty";
import LibraryBulkBar from "../components/library/LibraryBulkBar";
import GameContextMenu from "../components/game/GameContextMenu";
import AsyncSurface from "../components/AsyncSurface";
import { ConfirmModal } from "../components/ui/ConfirmModal";
import type { LibraryGroupBy } from "../components/library/LibraryGroupMenu";
// Dialogs the library opens on demand. Edit Game alone drags in the full
// per-game editor (154 KB), so none of these should be part of the chunk
// that has to parse before the grid can paint.
const LibraryFilterPopover = lazy(
  () => import("../components/library/LibraryFilterPopover"),
);
const LibraryExportModal = lazy(
  () => import("../components/library/LibraryExportModal"),
);
const EditGameModal = lazy(() =>
  import("../components/game/EditGameModal").then((m) => ({
    default: m.EditGameModal,
  })),
);
const ShelfBuilderModal = lazy(() =>
  import("../components/shelves/ShelfBuilderModal").then((m) => ({
    default: m.ShelfBuilderModal,
  })),
);
// Unified add-game flow (same ImportModal + duplicate check + metadata picker
// the sidebar uses) and the folder-scan flow behind it.
const ImportModal = lazy(() => import("../components/ImportModal"));
const FolderScanProgressModal = lazy(
  () => import("../components/library/FolderScanProgressModal")
);
import "../library.css";
import "../styles/page-library.css";

const LIBRARY_DENSITY_KEY = "gamelib:library:density:v1";
const LIBRARY_GROUP_KEY = "gamelib:library:groupBy:v1";
const LIBRARY_GROUPS: readonly LibraryGroupBy[] = [
  "none",
  "platform",
  "playStatus",
  "genre",
  "releaseYear",
  "alphabetical",
];

/**
 * Remembers a dismissed health nudge. The issue total and library size are
 * enough to tell "the same picture" from "something changed": a fixed total
 * with a library that barely moved stays quiet, while new duplicates,
 * imported rows or merged fixes bring the banner back.
 */
interface HealthDismissal {
  total: number;
  games: number;
}

const HEALTH_DISMISSED_KEY = "gamelib.library-health.dismissed.v1";

const NO_HEALTH_ISSUES: QuickHealthSummary = {
  total: 0,
  duplicates: 0,
  metadata: 0,
  sizes: 0,
  backlog: 0,
};

function readHealthDismissal(): HealthDismissal | null {
  try {
    const raw = localStorage.getItem(HEALTH_DISMISSED_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { total, games } = parsed as Record<string, unknown>;
    if (typeof total !== "number" || typeof games !== "number") return null;
    return { total, games };
  } catch {
    return null;
  }
}

function writeHealthDismissal(dismissal: HealthDismissal): void {
  try {
    localStorage.setItem(HEALTH_DISMISSED_KEY, JSON.stringify(dismissal));
  } catch {
    /* localStorage can be unavailable; dismissal is a nicety, not state. */
  }
}

/** Whether a stored dismissal still describes the current library. Treat a
 *  small library-size drift as noise so adding one game does not undo a
 *  dismissal the user just made. */
function dismissalCovers(
  dismissal: HealthDismissal | null,
  total: number,
  gameCount: number
): boolean {
  if (!dismissal) return false;
  if (dismissal.total !== total) return false;
  const drift = Math.abs(gameCount - dismissal.games);
  const tolerance = Math.max(1, Math.round(dismissal.games * 0.05));
  return drift <= tolerance;
}

/**
 * LibraryPage — the desktop library workspace.
 *
 * Order follows how people use a library: a quiet header, the numbers, the
 * sessions they were just playing, then a sticky command bar (scopes, search,
 * filters, sort, grouping, density) over the grid. Filters open in a drawer so
 * the artwork keeps the full width.
 */
export default function LibraryPage() {
  const navigate = useNavigate();
  const {
    games,
    gamesHydrated,
    setSelectedGameId,
    runningGameIds,
    launchGame,
    forceCloseGame,
    removeGame,
    updateGames,
    importLocalGames,
    removeGames,
    enrichGameMetadata,
  } = useGames();
  const { showToast } = useToast();
  const { t } = useLanguage();

  const {
    activeShelfId,
    getShelf,
    shelfGames,
    shelfCount,
    shelves,
    setActiveShelf,
    completedAtOf,
  } = useShelves();

  const {
    filters,
    filteredGames: baseFilteredGames,
    availableGenres,
    setSearch,
    setGenres,
    setPlatforms,
    setYearRange,
    setRatingMin,
    setStatus,
    setSource,
    setPlayStatus,
    setVrOnly,
    setRecompOnly,
    setShowHidden,
    setHiddenOnly,
    setSort,
    sortDirection,
    toggleSortDirection,
    setFavoriteOnly,
    removeFavoriteOnly,
    captureShelfSnapshot,
    restoreShelfSnapshot,
    clearShelfSnapshot,
    removeGenre,
    removePlatform,
    removeYear,
    removeRating,
    removeStatus,
    removePlayStatus,
    removeSearch,
    removeSource,
    removeVrOnly,
    removeRecompOnly,
    removeShowHidden,
    reset,
  } = useLibraryFilters(games, { completedAtOf });

  const activeShelf = activeShelfId ? (getShelf(activeShelfId) ?? null) : null;
  const orderedShelves = useMemo(
    () => [...shelves].sort((a, b) => a.position - b.position),
    [shelves]
  );
  const activeShelfIds = useMemo(
    () => (activeShelf ? new Set(shelfGames(activeShelf.id).map((game) => game.id)) : null),
    [activeShelf, shelfGames]
  );

  // Duplicates facet (Library-local): reuses the Storage health detector.
  const [duplicatesOnly, setDuplicatesOnly] = useState<boolean>(() => {
    try {
      return localStorage.getItem("gamelib:library:duplicatesOnly:v1") === "true";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("gamelib:library:duplicatesOnly:v1", String(duplicatesOnly));
    } catch {
      /* ignore */
    }
  }, [duplicatesOnly]);
  const duplicateIds = useMemo(() => {
    const ids = new Set<string>();
    if (!gamesHydrated) return ids;
    try {
      for (const group of findDuplicates(games)) {
        for (const g of group.games) ids.add(g.id);
      }
    } catch {
      /* detector is best-effort */
    }
    return ids;
  }, [games, gamesHydrated]);

  const filteredGames = useMemo(() => {
    const shelfFiltered = activeShelfIds
      ? baseFilteredGames.filter((game) => activeShelfIds.has(game.id))
      : baseFilteredGames;
    const dupFiltered = duplicatesOnly
      ? shelfFiltered.filter((game) => duplicateIds.has(game.id))
      : shelfFiltered;
    // Shared sort direction: "desc" reverses the natural order (same
    // semantics the sidebar uses, now from one context state).
    return sortDirection === "desc" ? [...dupFiltered].reverse() : dupFiltered;
  }, [baseFilteredGames, activeShelfIds, duplicatesOnly, duplicateIds, sortDirection]);

  const counts = useLibraryFacetCounts(games);

  /** Library browsing surfaces (rails, resume strip) never include hidden rows. */
  const visibleGames = useMemo(() => games.filter((game) => !game.hidden), [games]);

  // ── Health nudge ─────────────────────────────────────────────────────────
  // Only the pure detectors run here; stale paths and artwork still require
  // the Storage scan. Deferring the game list keeps a large import from
  // delaying the first grid paint.
  const deferredGames = useDeferredValue(visibleGames);
  const healthSummary = useMemo(
    () => (gamesHydrated ? quickLibraryHealth(deferredGames) : NO_HEALTH_ISSUES),
    [gamesHydrated, deferredGames]
  );
  const [healthDismissal, setHealthDismissal] = useState<HealthDismissal | null>(
    readHealthDismissal
  );
  const showHealthBanner =
    healthSummary.total > 0 &&
    !dismissalCovers(healthDismissal, healthSummary.total, games.length);

  const reviewHealth = useCallback(() => navigate("/storage?tab=health"), [navigate]);
  const dismissHealth = useCallback(() => {
    const dismissal = { total: healthSummary.total, games: games.length };
    setHealthDismissal(dismissal);
    writeHealthDismissal(dismissal);
  }, [healthSummary.total, games.length]);

  const [density, setDensity] = usePersistedState<LibraryDensity>(
    LIBRARY_DENSITY_KEY,
    "cozy",
    LIBRARY_DENSITIES
  );
  const [groupBy, setGroupBy] = usePersistedState<LibraryGroupBy>(
    LIBRARY_GROUP_KEY,
    "none",
    LIBRARY_GROUPS
  );

  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeFilters = useCallback(() => setFiltersOpen(false), []);
  const [exportOpen, setExportOpen] = useState(false);
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedGameIds, setSelectedGameIds] = useState<Set<string>>(new Set());
  const [contextMenu, setContextMenu] = useState<{ game: Game; x: number; y: number } | null>(null);
  const [editGame, setEditGame] = useState<Game | null>(null);
  const [removeConfirmGame, setRemoveConfirmGame] = useState<Game | null>(null);
  const [bulkRemoveConfirmOpen, setBulkRemoveConfirmOpen] = useState(false);
  const [shelfBuilderOpen, setShelfBuilderOpen] = useState(false);
  const [shelfRules, setShelfRules] = useState<ShelfRules | undefined>(undefined);
  const [exportSelectedOnly, setExportSelectedOnly] = useState(false);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => loadPinnedIds());
  const lastClickedIndexRef = useRef<number | null>(null);
  // Unified add-game flow state (mirrors the sidebar's).
  const [showImportModal, setShowImportModal] = useState(false);
  const [showScanProgressModal, setShowScanProgressModal] = useState(false);
  const [scanFolderPaths, setScanFolderPaths] = useState<string[]>([]);
  const [scannedExes, setScannedExes] = useState<ExeInfo[]>([]);
  const [importRootPath, setImportRootPath] = useState<string>("");

  useEffect(() => {
    const reload = () => setPinnedIds(loadPinnedIds());
    const onPinnedChanged = () => reload();
    const onStorage = (e: StorageEvent) => {
      if (e.key === "gamelib.sidebar.pinned_ids:v1") reload();
    };
    window.addEventListener("gamelib:pinned-changed", onPinnedChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("gamelib:pinned-changed", onPinnedChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const togglePinGame = useCallback(
    (game: Game) => {
      const next = new Set(pinnedIds);
      if (next.has(game.id)) next.delete(game.id);
      else next.add(game.id);
      setPinnedIds(next);
      savePinnedIds(next);
      window.dispatchEvent(new CustomEvent("gamelib:pinned-changed"));
    },
    [pinnedIds]
  );

  // Export and Save-as-shelf are child-component buttons, so intent is read on
  // the wrappers that hold exactly those action clusters. The editor's triggers
  // are in the grid/context menu; the context-menu opener below warms it.
  const exportIntent = usePrefetchOnIntent(preloadLibraryExportModal);
  const shelfIntent = usePrefetchOnIntent(preloadShelfBuilderModal);
  const filterIntent = usePrefetchOnIntent(preloadLibraryFilterPopover);
  // Edit Game is warmed on hover/focus and when the card context menu opens
  // (see handleGameContextMenu), not on an idle timer: the first game-page
  // click should not race a heavy 186 KB editor chunk parse.

  const isLibraryEmpty = games.length === 0;
  /** The stat band reports the whole library, hidden entries included. */
  const installedAll = useMemo(
    () => games.reduce((count, game) => count + (game.installed ? 1 : 0), 0),
    [games]
  );

  const activeFilterCount =
    (filters.genres.length > 0 ? 1 : 0) +
    (filters.platforms.length > 0 || filters.source !== "all" ? 1 : 0) +
    (filters.yearMin != null || filters.yearMax != null ? 1 : 0) +
    (filters.ratingMin != null ? 1 : 0) +
    (filters.status !== "all" ? 1 : 0) +
    (filters.playStatus !== "all" ? 1 : 0) +
    (filters.vrOnly ? 1 : 0) +
    (filters.recompOnly ? 1 : 0) +
    (filters.showHidden ? 1 : 0);

  // ── Navigation ───────────────────────────────────────────────────────────
  const handleCardClick = useCallback(
    (game: Game) => {
      try {
        sessionStorage.setItem("gamelib:return-to-library", "library");
      } catch {
        /* ignore */
      }
      startTransition(() => {
        setSelectedGameId(game.id);
        navigate(`/library/${game.id}`);
      });
    },
    [navigate, setSelectedGameId]
  );

  // Modifier-aware card activation: Ctrl/Cmd toggles, Shift ranges from the
  // last clicked card — same selection model as the sidebar, without needing
  // the bulk-mode toggle first. In bulk mode a plain click toggles.
  const handleCardActivate = useCallback(
    (event: React.MouseEvent | React.KeyboardEvent, game: Game) => {
      const idx = filteredGames.findIndex((g) => g.id === game.id);
      const toggleOne = () =>
        setSelectedGameIds((prev) => {
          const next = new Set(prev);
          if (next.has(game.id)) next.delete(game.id);
          else next.add(game.id);
          return next;
        });
      if ("ctrlKey" in event && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setBulkMode(true);
        lastClickedIndexRef.current = idx === -1 ? null : idx;
        toggleOne();
        return;
      }
      if (
        "shiftKey" in event &&
        event.shiftKey &&
        lastClickedIndexRef.current !== null &&
        idx !== -1
      ) {
        event.preventDefault();
        setBulkMode(true);
        const from = lastClickedIndexRef.current;
        const [lo, hi] = from < idx ? [from, idx] : [idx, from];
        setSelectedGameIds((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) {
            const g = filteredGames[i];
            if (g) next.add(g.id);
          }
          return next;
        });
        return;
      }
      if (bulkMode) {
        lastClickedIndexRef.current = idx === -1 ? null : idx;
        toggleOne();
        return;
      }
      handleCardClick(game);
    },
    [bulkMode, filteredGames, handleCardClick]
  );

  const handleGameContextMenu = useCallback((event: React.MouseEvent, game: Game) => {
    event.preventDefault();
    event.stopPropagation();
    // Opening the card menu is the first half of "Edit game" (its primary
    // item), so parse the editor while the pointer travels to the entry.
    preloadEditGameModal();
    setContextMenu({ game, x: event.clientX, y: event.clientY });
  }, []);

  const handleLaunch = useCallback(
    (game: Game) => {
      setContextMenu(null);
      launchGame(game);
    },
    [launchGame]
  );

  const handleLaunchAdmin = useCallback(
    (game: Game) => {
      setContextMenu(null);
      launchGame({ ...game, runAsAdmin: true });
    },
    [launchGame]
  );

  const handleForceClose = useCallback(
    (game: Game) => {
      setContextMenu(null);
      forceCloseGame(game);
    },
    [forceCloseGame]
  );

  const handleEditGame = useCallback((game: Game) => {
    setContextMenu(null);
    setEditGame(game);
  }, []);

  const handleViewDetails = useCallback(
    (game: Game) => {
      setContextMenu(null);
      handleCardClick(game);
    },
    [handleCardClick]
  );

  const handleRemove = useCallback((game: Game) => {
    setContextMenu(null);
    setRemoveConfirmGame(game);
  }, []);

  const handleConfirmRemove = useCallback(() => {
    if (!removeConfirmGame) return;
    removeGame(removeConfirmGame.id);
    showToast(t("library.removedFromLibrary", { name: removeConfirmGame.name }), "info");
    setRemoveConfirmGame(null);
  }, [removeConfirmGame, removeGame, showToast, t]);

  // ── Page actions — unified add-game flow (same as the sidebar: duplicate
  // check + ImportModal metadata picker, never a bare import). ─────────────
  const existingPathsSet = useMemo(
    () => new Set(games.map((g) => (g.path || "").toLowerCase())),
    [games]
  );
  const importExistingPaths = useMemo(() => games.map((g) => g.path), [games]);

  const handleQuickImport = useCallback(async () => {
    preloadImportModal();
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
        setScannedExes([
          { path: filePath, size: 0, modifiedAt: Math.round(Date.now() / 1000) },
        ]);
        setImportRootPath(filePath.replace(/[\\/][^\\/]*$/, ""));
        setShowImportModal(true);
      }
    } catch (error) {
      console.error("Quick import failed:", error);
      showToast(t("library.importFailed", { error: String(error) }), "error");
    }
  }, [games, showToast, t]);

  const handleScanFolderFlow = useCallback(async () => {
    preloadFolderScanModal();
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
    } catch (error) {
      console.error("Failed to select folders for scan:", error);
    }
  }, [t]);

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

  const handleConfirmImport = useCallback(
    async (
      imports: { path: string; metadata: import("../types/game").GameMetadataResult | null }[],
      errors?: { name: string; message: string }[]
    ) => {
      setShowImportModal(false);
      await importLocalGames(imports);
      if (errors && errors.length > 0) {
        showToast(
          t("import.importPartial", { ok: imports.length, failed: errors.length }),
          "error"
        );
      }
    },
    [importLocalGames, showToast, t]
  );

  const handleFileDropPaths = useCallback(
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
  const isFileDragOver = useOsFileDrop(handleFileDropPaths, {
    enabled: !showImportModal && !showScanProgressModal,
  });

  // ── URL params on mount: ?genre= / ?platform= seed filters, ?add=true ──
  const [searchParams] = useSearchParams();
  const urlParamsAppliedRef = useRef(false);
  useEffect(() => {
    if (urlParamsAppliedRef.current) return;
    urlParamsAppliedRef.current = true;
    const genre = searchParams.get("genre");
    if (genre) setGenres([genre]);
    const platform = searchParams.get("platform");
    if (platform) setPlatforms([platform]);
    if (searchParams.get("add") === "true") {
      void handleQuickImport();
    }
    // Mount-only seeding; later param changes are the user's own navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleBrowseStore = useCallback(() => navigate("/store"), [navigate]);

  /** Ticking "Show hidden" in the filter drawer always leaves the Hidden view. */
  const handleShowHiddenChange = useCallback(
    (next: boolean) => {
      setHiddenOnly(false);
      setShowHidden(next);
    },
    [setHiddenOnly, setShowHidden]
  );

  // ── Scopes / shelves ─────────────────────────────────────────────────────
  const applyScope = useCallback(
    (scope: LibraryScope) => {
      if (activeShelfId) {
        // Leaving via a scope tab deactivates the shelf: restore the exact
        // pre-activation filter snapshot instead of keeping shelf mutations.
        restoreShelfSnapshot(activeShelfId);
        setActiveShelf(null);
      }

      // The Hidden view is its own browsing mode: start from a clean filter
      // set so it always shows every hidden game, and toggle back to the
      // normal library when the active tab is pressed again.
      if (scope === "hidden") {
        const entering = !filters.hiddenOnly;
        reset();
        if (entering) setHiddenOnly(true);
        return;
      }
      if (filters.hiddenOnly) setHiddenOnly(false);

      if (scope === "all") {
        setStatus("all");
        setPlayStatus("all");
        return;
      }
      if (scope === "installed") {
        setPlayStatus("all");
        setStatus(filters.status === "installed" ? "all" : "installed");
        return;
      }
      setStatus("all");
      setPlayStatus(filters.playStatus === scope ? "all" : scope);
    },
    [
      activeShelfId,
      filters.hiddenOnly,
      filters.playStatus,
      filters.status,
      reset,
      setActiveShelf,
      restoreShelfSnapshot,
      setHiddenOnly,
      setPlayStatus,
      setStatus,
    ]
  );

  // Stable so LibraryStatBand's memoised `items` holds across unrelated
  // LibraryPage renders (an inline arrow rebuilt it on every keystroke).
  const handleToggleInstalled = useCallback(
    () => applyScope("installed"),
    [applyScope]
  );

  const handleSelectShelf = useCallback(
    (id: string) => {
      if (activeShelfId === id) {
        restoreShelfSnapshot(id);
        setActiveShelf(null);
        return;
      }
      // Merge semantics: capture the exact pre-activation filters, keep them
      // intact (shelf membership AND-s in via `shelfGames`), only the shelf's
      // sort is applied on top. Deactivating restores the snapshot verbatim.
      captureShelfSnapshot(id);
      const shelf = getShelf(id);
      if (shelf) setSort(shelf.sort);
      setActiveShelf(id);
    },
    [activeShelfId, getShelf, setActiveShelf, setSort, captureShelfSnapshot, restoreShelfSnapshot]
  );

  const openShelfBuilder = useCallback(() => {
    setShelfRules(rulesFromFilters(filters));
    setShelfBuilderOpen(true);
  }, [filters]);

  /** Clear every narrowing input, including the applied shelf. */
  const resetAll = useCallback(() => {
    clearShelfSnapshot();
    setDuplicatesOnly(false);
    reset();
    setActiveShelf(null);
  }, [reset, setActiveShelf, clearShelfSnapshot]);

  // Clear bulk selection whenever filters/search/sort/group change.
  useEffect(() => {
    setSelectedGameIds(new Set());
    lastClickedIndexRef.current = null;
    // filterResetKey is computed below from the same inputs; groupBy included.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, groupBy, duplicatesOnly]);

  // ── Bulk selection ───────────────────────────────────────────────────────
  const toggleSelectGame = useCallback((game: Game) => {
    setSelectedGameIds((previous) => {
      const next = new Set(previous);
      if (next.has(game.id)) next.delete(game.id);
      else next.add(game.id);
      return next;
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    setSelectedGameIds(new Set(filteredGames.map((game) => game.id)));
  }, [filteredGames]);

  const clearSelection = useCallback(() => setSelectedGameIds(new Set()), []);

  const handleBulkSetPlayStatus = useCallback(
    (status: PlayStatus) => {
      if (selectedGameIds.size === 0) return;
      updateGames(selectedGameIds, { playStatus: status });
      showToast(t("library.bulk.updatedStatus", { count: selectedGameIds.size }), "success");
      clearSelection();
      setBulkMode(false);
    },
    [selectedGameIds, updateGames, showToast, t, clearSelection]
  );

  const handleBulkFavorite = useCallback(() => {
    if (selectedGameIds.size === 0) return;
    const count = selectedGameIds.size;
    updateGames(selectedGameIds, { favorite: true });
    showToast(t("library.bulk.addedToFavourites", { count }), "success");
    clearSelection();
    setBulkMode(false);
  }, [selectedGameIds, updateGames, showToast, t, clearSelection]);

  const handleBulkHide = useCallback(() => {
    if (selectedGameIds.size === 0) return;
    const count = selectedGameIds.size;
    updateGames(selectedGameIds, { hidden: true });
    showToast(t("library.bulk.hidGames", { count }), "info");
    clearSelection();
    setBulkMode(false);
  }, [selectedGameIds, updateGames, showToast, t, clearSelection]);

  const handleBulkPin = useCallback(() => {
    if (selectedGameIds.size === 0) return;
    const next = new Set(pinnedIds);
    for (const id of selectedGameIds) next.add(id);
    setPinnedIds(next);
    savePinnedIds(next);
    window.dispatchEvent(new CustomEvent("gamelib:pinned-changed"));
    showToast(t("library.bulk.pinnedGames", { count: selectedGameIds.size }), "success");
    clearSelection();
    setBulkMode(false);
  }, [selectedGameIds, pinnedIds, showToast, t, clearSelection]);

  const handleBulkRefreshMetadata = useCallback(() => {
    if (selectedGameIds.size === 0) return;
    const byId = new Map(games.map((g) => [g.id, g]));
    for (const id of selectedGameIds) {
      const game = byId.get(id);
      if (game) {
        void enrichGameMetadata(game.id, game.name, game.steamAppId).catch((err) =>
          console.warn("Bulk metadata refresh failed:", err)
        );
      }
    }
    showToast(t("library.bulk.refreshingMetadataFor", { count: selectedGameIds.size }), "info");
    clearSelection();
    setBulkMode(false);
  }, [selectedGameIds, games, enrichGameMetadata, showToast, t, clearSelection]);

  const handleBulkExport = useCallback(() => {
    setExportSelectedOnly(true);
    setExportOpen(true);
  }, []);

  const handleConfirmBulkRemove = useCallback(() => {
    setBulkRemoveConfirmOpen(false);
    if (selectedGameIds.size === 0) return;
    const count = selectedGameIds.size;
    removeGames((game) => selectedGameIds.has(game.id));
    showToast(t("library.bulk.removedGames", { count }), "info");
    clearSelection();
    setBulkMode(false);
  }, [selectedGameIds, removeGames, showToast, t, clearSelection]);

  // ── Grid ─────────────────────────────────────────────────────────────────
  const runningSet = useMemo(() => new Set(runningGameIds), [runningGameIds]);

  const renderCard = useCallback(
    (game: Game) => (
      <LibraryGameCard
        key={game.id}
        game={game}
        density={density}
        isRunning={runningSet.has(game.id)}
        onClick={() => handleCardClick(game)}
        onActivateWithModifiers={handleCardActivate}
        onContextMenu={(event) => handleGameContextMenu(event, game)}
        onLaunch={handleLaunch}
        selectable={bulkMode}
        selected={selectedGameIds.has(game.id)}
        onToggleSelect={toggleSelectGame}
      />
    ),
    [
      density,
      runningSet,
      bulkMode,
      selectedGameIds,
      handleCardClick,
      handleCardActivate,
      handleGameContextMenu,
      handleLaunch,
      toggleSelectGame,
    ]
  );

  // Grid arrow-key navigation between visible [data-game-card] elements.
  const handleGridKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && bulkMode) {
        event.preventDefault();
        selectAllVisible();
        return;
      }
      if (event.key === "Delete" && bulkMode && selectedGameIds.size > 0) {
        event.preventDefault();
        setBulkRemoveConfirmOpen(true);
        return;
      }
      const cardEl = (event.target as HTMLElement).closest<HTMLElement>("[data-game-card]");
      if (!cardEl) return;
      if (
        event.key !== "ArrowLeft" &&
        event.key !== "ArrowRight" &&
        event.key !== "ArrowUp" &&
        event.key !== "ArrowDown" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }
      const cards = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>("[data-game-card]")
      );
      const idx = cards.indexOf(cardEl);
      if (idx === -1) return;
      const tops = cards.map((c) => Math.round(c.getBoundingClientRect().top));
      const sameRow = cards
        .map((_, i) => i)
        .filter((i) => tops[i] === tops[idx]);
      const cols = Math.max(1, sameRow.length);
      let target = idx;
      if (event.key === "ArrowRight") target = idx + 1;
      else if (event.key === "ArrowLeft") target = idx - 1;
      else if (event.key === "ArrowDown") target = idx + cols;
      else if (event.key === "ArrowUp") target = idx - cols;
      else if (event.key === "Home") target = sameRow[0] ?? idx;
      else if (event.key === "End") target = sameRow[sameRow.length - 1] ?? idx;
      target = Math.max(0, Math.min(cards.length - 1, target));
      event.preventDefault();
      const el = cards[target];
      const focusable =
        el.querySelector<HTMLElement>("button.lib-card-name-link") ?? el;
      focusable.focus();
    },
    [bulkMode, selectedGameIds.size, selectAllVisible]
  );

  const filterResetKey = useMemo(
    () =>
      JSON.stringify([
        filters.search,
        filters.genres,
        filters.platforms,
        filters.yearMin,
        filters.yearMax,
        filters.ratingMin,
        filters.status,
        filters.source,
        filters.playStatus,
        filters.vrOnly,
        filters.recompOnly,
        filters.showHidden,
        filters.hiddenOnly,
        // NOTE: sort/sortDirection deliberately excluded — changing sort
        // must not reset grid scroll. Group changes still reset.
        groupBy,
        activeShelfId,
        duplicatesOnly,
      ]),
    [filters, groupBy, activeShelfId, duplicatesOnly]
  );

  const narrowingCount =
    (filters.search.length > 0 ? 1 : 0) +
    (filters.genres.length > 0 ? 1 : 0) +
    (filters.platforms.length > 0 ? 1 : 0) +
    (filters.source !== "all" ? 1 : 0) +
    (filters.yearMin != null || filters.yearMax != null ? 1 : 0) +
    (filters.ratingMin != null ? 1 : 0) +
    (filters.status !== "all" ? 1 : 0) +
    (filters.playStatus !== "all" ? 1 : 0) +
    (filters.vrOnly ? 1 : 0) +
    (filters.recompOnly ? 1 : 0) +
    (filters.showHidden ? 1 : 0) +
    (filters.favoriteOnly ? 1 : 0) +
    (duplicatesOnly ? 1 : 0) +
    (activeShelfId ? 1 : 0);

  // `/` and Ctrl+F focus the library search (guarded while typing elsewhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const isSearch = target?.id === "library-search-input";
      const isSlash = e.key === "/";
      const isCtrlF = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f";
      if (!isSlash && !isCtrlF) return;
      if (typing && !isSearch) return;
      if (isSlash && isSearch) return; // let the slash type into search
      e.preventDefault();
      const input = document.getElementById(
        "library-search-input"
      ) as HTMLInputElement | null;
      input?.focus();
      input?.select?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Loading gate: never flash the welcome-empty state before hydration
  // (mirrors GameDetailWindow's gamesHydrated gate).
  if (!gamesHydrated) {
    return (
      <div className="lib-page library-page" role="status" aria-busy="true">
        <div className="lib-empty lib-empty--loading">
          <p>{t("library.loading")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`lib-page library-page${bulkMode ? " is-bulk-mode" : ""}`}>
      <PageWidget page="library" widget="libHeader">
        <div className="ui-item-libHeader" {...exportIntent}>
          <LibraryHeader
            total={games.length}
            bulkMode={bulkMode}
            onToggleBulkMode={() => {
              setBulkMode(!bulkMode);
              clearSelection();
            }}
            onImport={handleQuickImport}
            onScanFolder={() => void handleScanFolderFlow()}
            onBrowseStore={handleBrowseStore}
            onExport={() => {
              setExportSelectedOnly(false);
              setExportOpen(true);
            }}
          />
        </div>
      </PageWidget>

      {!isLibraryEmpty && (
        <PageWidget page="library" widget="libKpis">
          <div className="ui-complete-only ui-item-libKpis">
            <LibraryStatBand
              games={games}
              installedCount={installedAll}
              onToggleInstalled={handleToggleInstalled}
            />
          </div>
        </PageWidget>
      )}

      {!isLibraryEmpty && !filters.hiddenOnly && (
        <PageWidget page="library" widget="libResume">
          <div className="ui-complete-only ui-item-libResume">
            <LibraryResumeStrip
              games={visibleGames}
              runningIds={runningGameIds}
              onOpen={handleCardClick}
              onLaunch={handleLaunch}
            />
          </div>
        </PageWidget>
      )}

      {isLibraryEmpty ? (
        <LibraryEmptyState onScanFolder={() => void handleScanFolderFlow()} />
      ) : (
        <>
          {showHealthBanner && (
            <LibraryHealthBanner
              summary={healthSummary}
              onReview={reviewHealth}
              onDismiss={dismissHealth}
            />
          )}

          <PageWidget page="library" widget="libToolbar">
            <div className="ui-item-libToolbar" {...filterIntent}>
              <LibraryCommandBar
                scopeBar={
                  <LibraryScopeBar
                    total={counts.total}
                    installed={counts.installed}
                    playStatusCounts={counts.playStatus}
                    status={filters.status}
                    playStatus={filters.playStatus}
                    hiddenCount={counts.hidden}
                    hiddenOnly={filters.hiddenOnly}
                    shelves={orderedShelves}
                    activeShelf={activeShelf}
                    shelfCount={shelfCount}
                    onSelectScope={applyScope}
                    onSelectShelf={handleSelectShelf}
                    onCreateShelf={() => {
                      setShelfRules(undefined);
                      setShelfBuilderOpen(true);
                    }}
                    onSaveCurrentView={openShelfBuilder}
                  />
                }
                search={filters.search}
                onSearchChange={setSearch}
                activeFilterCount={activeFilterCount}
                filtersOpen={filtersOpen}
                onToggleFilters={() => setFiltersOpen((open) => !open)}
                filtersButtonRef={filtersButtonRef}
                sort={filters.sort}
                onSortChange={setSort}
                sortDirection={sortDirection}
                onToggleSortDirection={toggleSortDirection}
                groupBy={groupBy}
                onGroupByChange={setGroupBy}
                density={density}
                onDensityChange={setDensity}
              />
            </div>
          </PageWidget>

          <PageWidget page="library" widget="libFilterChips">
            <div className="ui-item-libFilterChips" {...shelfIntent}>
              <LibraryFilterChips
                filters={filters}
                resultCount={filteredGames.length}
                activeShelf={activeShelf}
                onRemoveSearch={removeSearch}
                onRemoveGenre={removeGenre}
                onRemovePlatform={removePlatform}
                onRemoveYear={removeYear}
                onRemoveRating={removeRating}
                onRemoveStatus={removeStatus}
                onRemovePlayStatus={removePlayStatus}
                onRemoveSource={removeSource}
                onRemoveVrOnly={removeVrOnly}
                onRemoveRecompOnly={removeRecompOnly}
                onRemoveShowHidden={removeShowHidden}
                onRemoveFavoriteOnly={removeFavoriteOnly}
                duplicatesOnly={duplicatesOnly}
                onRemoveDuplicatesOnly={() => setDuplicatesOnly(false)}
                onClearShelf={() => {
                  restoreShelfSnapshot(activeShelfId ?? undefined);
                  setActiveShelf(null);
                }}
                onSaveAsShelf={openShelfBuilder}
                onResetAll={resetAll}
              />
            </div>
          </PageWidget>

          <PageWidget page="library" widget="libGrid">
            <div className="lib-main ui-item-libGrid" onKeyDown={handleGridKeyDown}>
              {narrowingCount > 0 && (
                <div className="library-chips library-chips--inline" role="group" aria-label={t("library.activeFiltersAria")}>
                  <span className="library-chips-count">
                    {t("library.filterCount", { count: narrowingCount })} —
                  </span>
                  <button type="button" className="library-chips-action" onClick={resetAll}>
                    {t("wishlist.clearAll")}
                  </button>
                </div>
              )}
              {filteredGames.length === 0 ? (
                <LibraryFilteredEmpty
                  onReset={resetAll}
                  title={filters.hiddenOnly ? t("library.hidden.emptyTitle") : undefined}
                  subtitle={filters.hiddenOnly ? t("library.hidden.emptySubtitle") : undefined}
                  resetLabel={filters.hiddenOnly ? t("library.hidden.backToLibrary") : undefined}
                />
              ) : (
                <LibraryVirtualGrid
                  items={filteredGames}
                  density={density}
                  isBigScreen={false}
                  groupBy={groupBy}
                  resetKey={filterResetKey}
                  renderItem={renderCard}
                  sort={filters.sort}
                  sortDirection={sortDirection}
                  onSortColumn={(s) => {
                    if (s === filters.sort) toggleSortDirection();
                    else setSort(s);
                  }}
                />
              )}
            </div>
          </PageWidget>
        </>
      )}

      {filtersOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <LibraryFilterPopover
            open={filtersOpen}
            onClose={closeFilters}
            anchorRef={filtersButtonRef}
            filters={filters}
            availableGenres={availableGenres}
            counts={counts}
            resultCount={filteredGames.length}
            onGenresChange={setGenres}
            onPlatformsChange={setPlatforms}
            onYearRangeChange={setYearRange}
            onRatingMinChange={setRatingMin}
            onStatusChange={setStatus}
            onPlayStatusChange={setPlayStatus}
            onSourceChange={setSource}
            onVrOnlyChange={setVrOnly}
            onRecompOnlyChange={setRecompOnly}
            onShowHiddenChange={handleShowHiddenChange}
            onFavoriteOnlyChange={setFavoriteOnly}
            duplicatesOnly={duplicatesOnly}
            onDuplicatesOnlyChange={setDuplicatesOnly}
            onReset={resetAll}
            onSaveAsShelf={openShelfBuilder}
          />
        </AsyncSurface>
      )}

      {bulkMode && (
        <LibraryBulkBar
          selectedCount={selectedGameIds.size}
          totalCount={filteredGames.length}
          onSelectAll={selectAllVisible}
          onClear={clearSelection}
          onSetPlayStatus={handleBulkSetPlayStatus}
          onRemoveSelected={() => setBulkRemoveConfirmOpen(true)}
          onExit={() => {
            setBulkMode(false);
            clearSelection();
          }}
          onFavoriteSelected={handleBulkFavorite}
          onHideSelected={handleBulkHide}
          onPinSelected={handleBulkPin}
          onRefreshMetadataSelected={handleBulkRefreshMetadata}
          onExportSelected={handleBulkExport}
        />
      )}

      {contextMenu && (
        <GameContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          game={contextMenu.game}
          isRunning={runningSet.has(contextMenu.game.id)}
          onClose={() => setContextMenu(null)}
          onLaunch={() => handleLaunch(contextMenu.game)}
          onLaunchAdmin={() => handleLaunchAdmin(contextMenu.game)}
          onLaunchExe={(executable) => {
            setContextMenu(null);
            launchGame(contextMenu.game, executable);
          }}
          onForceClose={() => handleForceClose(contextMenu.game)}
          onViewDetails={() => handleViewDetails(contextMenu.game)}
          onEdit={() => handleEditGame(contextMenu.game)}
          isPinned={pinnedIds.has(contextMenu.game.id)}
          onTogglePin={() => {
            togglePinGame(contextMenu.game);
            setContextMenu(null);
          }}
          onShowDuplicates={
            duplicateIds.has(contextMenu.game.id)
              ? () => {
                  setContextMenu(null);
                  setDuplicatesOnly(true);
                }
              : undefined
          }
          onRemove={() => handleRemove(contextMenu.game)}
        />
      )}

      {editGame && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <EditGameModal game={editGame} onClose={() => setEditGame(null)} />
        </AsyncSurface>
      )}

      {exportOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <LibraryExportModal
            games={games}
            filteredGames={
              exportSelectedOnly
                ? games.flatMap((g) => (selectedGameIds.has(g.id) ? [g] : []))
                : filteredGames
            }
            onClose={() => setExportOpen(false)}
          />
        </AsyncSurface>
      )}

      {isFileDragOver && (
        <div className="exe-drop-overlay" aria-hidden="true">
          <div className="exe-drop-card">
            <span className="exe-drop-title">{t("sidebar.dropExeHint")}</span>
          </div>
        </div>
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

      {shelfBuilderOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <ShelfBuilderModal
            open={shelfBuilderOpen}
            shelf={null}
            initialRules={shelfRules}
            onClose={() => {
              setShelfBuilderOpen(false);
              setShelfRules(undefined);
            }}
          />
        </AsyncSurface>
      )}

      <ConfirmModal
        open={removeConfirmGame !== null}
        title={t("game.removeConfirmTitle", { name: removeConfirmGame?.name ?? "" })}
        message={t("gamePage.removeConfirmBody")}
        confirmLabel={t("common.remove")}
        cancelLabel={t("common.cancel")}
        onConfirm={handleConfirmRemove}
        onCancel={() => setRemoveConfirmGame(null)}
      />

      <ConfirmModal
        open={bulkRemoveConfirmOpen}
        title={t("library.bulkRemoveConfirmTitle", { count: selectedGameIds.size })}
        message={t("library.bulkRemoveConfirmBody", { count: selectedGameIds.size })}
        confirmLabel={t("common.remove")}
        cancelLabel={t("common.cancel")}
        onConfirm={handleConfirmBulkRemove}
        onCancel={() => setBulkRemoveConfirmOpen(false)}
      />
    </div>
  );
}
