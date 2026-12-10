import {
  useCallback,
  useContext,
  useEffect,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  createContext,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import type { Game, LibrarySource, PlayStatus } from "../types/game";
import { LIBRARY_FILTERS_STORAGE_KEY } from "../types/game";
import {
  EMPTY_LIBRARY_FILTERS,
  parseStoredFilters,
  type LibraryFilters,
  type LibrarySort,
  type LibraryStatus,
} from "../hooks/libraryFilters";
import {
  canReuseLibraryProjection,
  deriveLibraryProjection,
  refreshLibraryProjectionGames,
  type LibraryProjection,
} from "../hooks/libraryProjection";
import { useOptionalGames } from "./GameContext";

/**
 * LibraryFilterContext — single source of truth for the library filter
 * state, shared live by every consumer (the app Sidebar's game list, the
 * Library page's filter rail, and the Big Screen library).
 *
 * Why a context instead of the old "each consumer runs useLibraryFilters
 * and syncs via localStorage":
 *   - Before, Sidebar and LibraryPage each held their own `useState`
 *     copy. The `storage` event only fires across browser tabs/windows,
 *     so within a single window the two instances silently diverged the
 *     moment one of them changed a facet — the other only caught up on
 *     its next mount. Filtering in the Library page left the Sidebar's
 *     list, chips and badge stale until a remount.
 *   - Now every consumer reads the same context value, so a facet change
 *     propagates to all of them in the same render. Persistence still
 *     survives restarts (localStorage), and cross-tab sync still works
 *     via the `storage` event — both now handled once, here.
 */
interface LibraryFilterContextValue {
  filters: LibraryFilters;
  setSearch: (q: string) => void;
  setGenres: (g: string[]) => void;
  setPlatforms: (p: string[]) => void;
  setYearRange: (min: number | null, max: number | null) => void;
  setRatingMin: (r: number | null) => void;
  setStatus: (s: LibraryStatus) => void;
  setSource: (s: LibrarySource) => void;
  setPlayStatus: (ps: PlayStatus | "all") => void;
  setVrOnly: (v: boolean) => void;
  setRecompOnly: (v: boolean) => void;
  setShowHidden: (v: boolean) => void;
  setHiddenOnly: (v: boolean) => void;
  setSort: (s: LibrarySort) => void;
  /** Single shared sort direction ("asc" = natural order, "desc" = reversed). */
  sortDirection: "asc" | "desc";
  setSortDirection: (d: "asc" | "desc") => void;
  toggleSortDirection: () => void;
  setFavoriteOnly: (v: boolean) => void;
  removeFavoriteOnly: () => void;
  /** Replace the whole filter set (URL-param seeding, shelf snapshot restore). */
  replaceFilters: (next: LibraryFilters) => void;
  /**
   * Shelf merge semantics: activating a shelf captures the exact
   * pre-activation filters (once per shelf id); deactivating restores them.
   * Membership itself is AND-ed by Library/Sidebar against `shelfGames`, so
   * callers must not reset/overwrite facets on activation.
   */
  captureShelfSnapshot: (shelfId: string) => void;
  restoreShelfSnapshot: (shelfId?: string) => void;
  clearShelfSnapshot: () => void;
  removeGenre: (g: string) => void;
  removePlatform: (p: string) => void;
  removeYear: () => void;
  removeRating: () => void;
  removeStatus: () => void;
  removePlayStatus: () => void;
  removeSearch: () => void;
  removeSource: () => void;
  removeVrOnly: () => void;
  removeRecompOnly: () => void;
  removeShowHidden: () => void;
  removeHiddenOnly: () => void;
  reset: () => void;
}

const LibraryFilterContext = createPersistentContext<LibraryFilterContextValue | null>("__gamelib_library_filter_context__", null);

export interface LibraryProjectionSnapshot extends LibraryProjection {
  /** Urgent source reference, used to decide whether a consumer can share it. */
  sourceGames: Game[];
  /** Filter snapshot that produced `games` and the facet lists. */
  snapshotFilters: LibraryFilters;
  /** Only heavy detail arrays changed; membership and sort order are stable. */
  detailOnlyUpdate: boolean;
}

type LibraryProjectionValue = LibraryProjectionSnapshot | null;

const LibraryProjectionContext = createContext<LibraryProjectionValue>(null);
const EMPTY_GAMES: Game[] = [];

/**
 * Owns the one deferred filter/facet derivation shared by the Sidebar, Library,
 * and Big Screen. It is nested inside the existing filter provider so provider
 * ordering and the public filter-state contract stay unchanged.
 */
function LibraryProjectionProvider({ children }: { children: ReactNode }) {
  const gameContext = useOptionalGames();
  const { filters } = useLibraryFilterState();
  const sourceGames = gameContext?.games ?? EMPTY_GAMES;
  const deferredGames = useDeferredValue(sourceGames);
  const deferredFilters = useDeferredValue(filters);
  const projectionCacheRef = useRef<{
    games: Game[];
    filters: LibraryFilters;
    projection: LibraryProjection;
  } | null>(null);
  const projectionState = useMemo(() => {
    const previous = projectionCacheRef.current;
    if (
      previous &&
      previous.filters === deferredFilters &&
      canReuseLibraryProjection(previous.games, deferredGames)
    ) {
      const refreshed = refreshLibraryProjectionGames(previous.projection, deferredGames);
      projectionCacheRef.current = {
        games: deferredGames,
        filters: deferredFilters,
        projection: refreshed,
      };
      return { projection: refreshed, detailOnlyUpdate: true };
    }
    const next = deriveLibraryProjection(deferredGames, deferredFilters);
    projectionCacheRef.current = {
      games: deferredGames,
      filters: deferredFilters,
      projection: next,
    };
    return { projection: next, detailOnlyUpdate: false };
  }, [deferredGames, deferredFilters]);
  const { projection, detailOnlyUpdate } = projectionState;
  const value = useMemo<LibraryProjectionSnapshot>(
    () => ({
      sourceGames,
      snapshotFilters: deferredFilters,
      detailOnlyUpdate,
      ...projection,
    }),
    [sourceGames, deferredFilters, detailOnlyUpdate, projection],
  );

  return (
    <LibraryProjectionContext.Provider value={value}>
      {children}
    </LibraryProjectionContext.Provider>
  );
}

/** Shared projection when the full provider tree is mounted. */
export function useOptionalLibraryProjection(): LibraryProjectionSnapshot | null {
  return useContext(LibraryProjectionContext);
}

/** Read the persisted filter state from localStorage (safe init). */
function loadInitialFilters(): LibraryFilters {
  try {
    const raw = localStorage.getItem(LIBRARY_FILTERS_STORAGE_KEY);
    if (raw) return parseStoredFilters(JSON.parse(raw));
  } catch {
    // localStorage may be unavailable or the stored value corrupt.
  }
  return EMPTY_LIBRARY_FILTERS;
}

export function LibraryFilterProvider({ children }: { children: ReactNode }) {
  const [filters, setFilters] = useState<LibraryFilters>(loadInitialFilters);
  const [shelfSnapshot, setShelfSnapshot] = useState<{
    shelfId: string;
    filters: LibraryFilters;
  } | null>(null);
  const shelfSnapshotRef = useRef(shelfSnapshot);
  shelfSnapshotRef.current = shelfSnapshot;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  // Persist filter state to localStorage on every change so choices
  // survive app restarts. Mirrors the pattern used by useViewDensity
  // and useSizeUnit.
  useEffect(() => {
    try {
      localStorage.setItem(LIBRARY_FILTERS_STORAGE_KEY, JSON.stringify(filters));
    } catch {
      // localStorage may throw in private browsing / sandboxed contexts.
    }
  }, [filters]);

  // Cross-tab sync: the `storage` event propagates writes from OTHER
  // windows/tabs (same origin). Within a single window the event doesn't
  // fire — but with the context every consumer in this window already
  // shares `filters`, so there's nothing to sync.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== LIBRARY_FILTERS_STORAGE_KEY || !e.newValue) return;
      try {
        setFilters(parseStoredFilters(JSON.parse(e.newValue)));
      } catch {
        /* stored value unreadable — keep current in-memory state */
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // ── Bulk setters (replace the whole facet) ─────────────────────────
  const setSearch = useCallback(
    (q: string) => setFilters((f) => ({ ...f, search: q })),
    []
  );
  const setGenres = useCallback(
    (g: string[]) => setFilters((f) => ({ ...f, genres: g })),
    []
  );
  const setPlatforms = useCallback(
    (p: string[]) => setFilters((f) => ({ ...f, platforms: p })),
    []
  );
  const setYearRange = useCallback(
    (min: number | null, max: number | null) =>
      setFilters((f) => ({ ...f, yearMin: min, yearMax: max })),
    []
  );
  const setRatingMin = useCallback(
    (r: number | null) => setFilters((f) => ({ ...f, ratingMin: r })),
    []
  );
  const setStatus = useCallback(
    (s: LibraryStatus) => setFilters((f) => ({ ...f, status: s })),
    []
  );
  const setSource = useCallback(
    (s: LibrarySource) => setFilters((f) => ({ ...f, source: s })),
    []
  );
  const setPlayStatus = useCallback(
    (ps: PlayStatus | "all") => setFilters((f) => ({ ...f, playStatus: ps })),
    []
  );
  const setVrOnly = useCallback(
    (v: boolean) => setFilters((f) => ({ ...f, vrOnly: v })),
    []
  );
  const setRecompOnly = useCallback(
    (v: boolean) => setFilters((f) => ({ ...f, recompOnly: v })),
    []
  );
  const setHiddenOnly = useCallback(
    (v: boolean) => setFilters((f) => ({ ...f, hiddenOnly: v })),
    []
  );
  const setShowHidden = useCallback(
    (v: boolean) => setFilters((f) => ({ ...f, showHidden: v })),
    []
  );
  const setSort = useCallback(
    (s: LibrarySort) => setFilters((f) => ({ ...f, sort: s })),
    []
  );
  const setSortDirection = useCallback(
    (d: "asc" | "desc") => setFilters((f) => ({ ...f, sortDirection: d })),
    []
  );
  const toggleSortDirection = useCallback(
    () =>
      setFilters((f) => ({
        ...f,
        sortDirection: f.sortDirection === "desc" ? "asc" : "desc",
      })),
    []
  );
  const setFavoriteOnly = useCallback(
    (v: boolean) => setFilters((f) => ({ ...f, favoriteOnly: v })),
    []
  );
  const removeFavoriteOnly = useCallback(
    () => setFilters((f) => ({ ...f, favoriteOnly: false })),
    []
  );
  const replaceFilters = useCallback(
    (next: LibraryFilters) => setFilters(next),
    []
  );
  const captureShelfSnapshot = useCallback((shelfId: string) => {
    const existing = shelfSnapshotRef.current;
    // Switching directly from one shelf to another keeps the original
    // pre-first-activation snapshot only when it is for the same shelf;
    // a different shelf starts from the filters now on screen.
    if (existing && existing.shelfId === shelfId) return;
    setShelfSnapshot({ shelfId, filters: filtersRef.current });
  }, []);
  const restoreShelfSnapshot = useCallback((shelfId?: string) => {
    const snapshot = shelfSnapshotRef.current;
    if (!snapshot) return;
    if (shelfId && snapshot.shelfId !== shelfId) return;
    setFilters(snapshot.filters);
    setShelfSnapshot(null);
  }, []);
  const clearShelfSnapshot = useCallback(() => setShelfSnapshot(null), []);

  // ── Single-value removers (used by the chips) ──────────────────────
  const removeGenre = useCallback(
    (g: string) =>
      setFilters((f) => ({ ...f, genres: f.genres.filter((x) => x !== g) })),
    []
  );
  const removePlatform = useCallback(
    (p: string) =>
      setFilters((f) => ({
        ...f,
        platforms: f.platforms.filter((x) => x !== p),
      })),
    []
  );
  const removeYear = useCallback(
    () => setFilters((f) => ({ ...f, yearMin: null, yearMax: null })),
    []
  );
  const removeRating = useCallback(
    () => setFilters((f) => ({ ...f, ratingMin: null })),
    []
  );
  const removeStatus = useCallback(
    () => setFilters((f) => ({ ...f, status: "all" })),
    []
  );
  const removePlayStatus = useCallback(
    () => setFilters((f) => ({ ...f, playStatus: "all" })),
    []
  );
  const removeSearch = useCallback(
    () => setFilters((f) => ({ ...f, search: "" })),
    []
  );
  const removeSource = useCallback(
    () => setFilters((f) => ({ ...f, source: "all" })),
    []
  );
  const removeVrOnly = useCallback(
    () => setFilters((f) => ({ ...f, vrOnly: false })),
    []
  );
  const removeRecompOnly = useCallback(
    () => setFilters((f) => ({ ...f, recompOnly: false })),
    []
  );
  const removeHiddenOnly = useCallback(
    () => setFilters((f) => ({ ...f, hiddenOnly: false })),
    []
  );
  const removeShowHidden = useCallback(
    () => setFilters((f) => ({ ...f, showHidden: false })),
    []
  );
  const reset = useCallback(() => setFilters(EMPTY_LIBRARY_FILTERS), []);

  const value = useMemo<LibraryFilterContextValue>(
    () => ({
      filters,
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
      sortDirection: filters.sortDirection === "desc" ? "desc" : "asc",
      setSortDirection,
      toggleSortDirection,
      setFavoriteOnly,
      removeFavoriteOnly,
      replaceFilters,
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
      removeHiddenOnly,
      reset,
    }),
    [
      filters,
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
      setSortDirection,
      toggleSortDirection,
      setFavoriteOnly,
      removeFavoriteOnly,
      replaceFilters,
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
      removeHiddenOnly,
      reset,
    ]
  );

  return (
    <LibraryFilterContext.Provider value={value}>
      <LibraryProjectionProvider>{children}</LibraryProjectionProvider>
    </LibraryFilterContext.Provider>
  );
}

export function useLibraryFilterState(): LibraryFilterContextValue {
  const ctx = useContext(LibraryFilterContext);
  if (!ctx) {
    throw new Error("useLibraryFilterState must be used within a LibraryFilterProvider");
  }
  return ctx;
}
