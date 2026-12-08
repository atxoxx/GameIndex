import {
  lazy,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  startTransition,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { useGames } from "../context/GameContext";
import { useToast } from "../context/ToastContext";
import { useLanguage } from "../context/LanguageContext";
import { useLibraryFilters } from "../hooks/useLibraryFilters";
import { useLibraryFacetCounts } from "../hooks/useLibraryFacetCounts";
import { quickLibraryHealth, type QuickHealthSummary } from "./storage/quickHealth";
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
import { useIdlePrefetch, usePrefetchOnIntent } from "../utils/preload";
import {
  preloadEditGameModal,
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
  const filteredGames = useMemo(
    () =>
      activeShelfIds
        ? baseFilteredGames.filter((game) => activeShelfIds.has(game.id))
        : baseFilteredGames,
    [baseFilteredGames, activeShelfIds]
  );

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

  // Export and Save-as-shelf are child-component buttons, so intent is read on
  // the wrappers that hold exactly those action clusters. The editor's triggers
  // are in the grid/context menu; the context-menu opener below warms it.
  const exportIntent = usePrefetchOnIntent(preloadLibraryExportModal);
  const shelfIntent = usePrefetchOnIntent(preloadShelfBuilderModal);
  const filterIntent = usePrefetchOnIntent(preloadLibraryFilterPopover);
  // Edit Game is the most-used heavy dialog on this page: warm it once the grid
  // has had its idle beat, without waiting for a right-click.
  useIdlePrefetch(preloadEditGameModal, 3000);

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
      startTransition(() => {
        setSelectedGameId(game.id);
        navigate(`/library/${game.id}`);
      });
    },
    [navigate, setSelectedGameId]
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

  // ── Page actions ─────────────────────────────────────────────────────────
  const handleQuickImport = useCallback(async () => {
    try {
      const filePath = await open({
        multiple: false,
        directory: false,
        title: t("library.importDialogTitle"),
        filters: EXECUTABLE_DIALOG_FILTERS,
      });
      if (filePath && typeof filePath === "string") {
        await importLocalGames([{ path: filePath, metadata: null }]);
        showToast(t("library.importedName", { name: gameNameFromPath(filePath) }), "success");
      }
    } catch (error) {
      console.error("Quick import failed:", error);
      showToast(t("library.importFailed", { error: String(error) }), "error");
    }
  }, [importLocalGames, showToast, t]);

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
      if (activeShelfId) setActiveShelf(null);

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
        setActiveShelf(null);
        return;
      }
      const shelf = getShelf(id);
      reset();
      if (shelf) setSort(shelf.sort);
      setActiveShelf(id);
    },
    [activeShelfId, getShelf, reset, setActiveShelf, setSort]
  );

  const openShelfBuilder = useCallback(() => {
    setShelfRules(rulesFromFilters(filters));
    setShelfBuilderOpen(true);
  }, [filters]);

  /** Clear every narrowing input, including the applied shelf. */
  const resetAll = useCallback(() => {
    reset();
    setActiveShelf(null);
  }, [reset, setActiveShelf]);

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
      handleGameContextMenu,
      handleLaunch,
      toggleSelectGame,
    ]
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
        filters.sort,
        groupBy,
        activeShelfId,
      ]),
    [filters, groupBy, activeShelfId]
  );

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
            onBrowseStore={handleBrowseStore}
            onExport={() => setExportOpen(true)}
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
        <LibraryEmptyState />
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
                onClearShelf={() => setActiveShelf(null)}
                onSaveAsShelf={openShelfBuilder}
                onResetAll={resetAll}
              />
            </div>
          </PageWidget>

          <PageWidget page="library" widget="libGrid">
            <div className="lib-main ui-item-libGrid">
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
            filteredGames={filteredGames}
            onClose={() => setExportOpen(false)}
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
