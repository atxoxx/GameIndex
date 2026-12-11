import {
  lazy,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { Loader2, Search } from "lucide-react";
import AsyncSurface from "./AsyncSurface";
import { useGames } from "../context/GameContext";
import { useTheme } from "../context/ThemeContext";
import { useBigScreen } from "../context/BigScreenContext";
import { useHandheldMode } from "../hooks/useHandheldMode";
import { useLanguage } from "../context/LanguageContext";
import { useSettings } from "../context/SettingsContext";
import { useToast } from "../context/ToastContext";
import {
  useActiveDownloadCount,
  useDownloadActions,
  useDownloadLive,
} from "../context/DownloadContext";
import { useUpdate } from "../context/UpdateContext";
import { useWishlistContext } from "../context/WishlistContext";
import { useDensityContext } from "../context/DensityContext";
import { useAchievements } from "../context/AchievementContext";
import { SidebarCollapseContext } from "../context/SidebarCollapseContext";
import { gameDisplayName, type StoreGameSummary } from "../types/game";
import { playTabSound } from "../utils/soundEffects";
import { preloadDownloadModal } from "../utils/preloads";
import type { PaletteCategory, PaletteGroup } from "./command-palette/commandPaletteTypes";
import {
  calculateLibraryStats,
  evaluateExpression,
  getPinnedItems,
  itemHasDrawerActions,
  parseQueryFilters,
  saveRecentQuery,
} from "./command-palette/commandPaletteUtils";
import {
  createNavigationItems,
  createSystemActions,
} from "./command-palette/commandPaletteActions";
import { SCOPE_ORDER, SCOPE_PREFIXES } from "./command-palette/commandPaletteScopes";
import {
  buildSettingsEntries,
  useDocsPaletteEntries,
} from "./command-palette/commandPaletteSources";
import CommandPaletteHeader from "./command-palette/CommandPaletteHeader";
import CommandPaletteScopeBar from "./command-palette/CommandPaletteScopeBar";
import CommandPaletteFilterPills from "./command-palette/CommandPaletteFilterPills";
import CommandPaletteItemRow from "./command-palette/CommandPaletteItemRow";
import CommandPaletteFooter from "./command-palette/CommandPaletteFooter";
import CommandPalettePreview from "./command-palette/CommandPalettePreview";
import CommandPaletteActionDrawer from "./command-palette/CommandPaletteActionDrawer";
import CommandPaletteCheatSheet from "./command-palette/CommandPaletteCheatSheet";
import { useCommandPaletteItems } from "./command-palette/useCommandPaletteItems";
import { useCommandPaletteKeyboard } from "./command-palette/useCommandPaletteKeyboard";
import { useCommandPaletteStoreSearch } from "./command-palette/useCommandPaletteStoreSearch";
import "../styles/command-palette.css";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

// Opening the download flow from a palette action should not be the reason
// the palette itself carries the ~100 KB modal + 76 KB of CSS.
const DownloadModal = lazy(() => import("./DownloadModal"));

// Remember-last-session state lives at module level so a fresh mount on the
// next open can restore it (only when the cpRememberLast setting is on).
let lastPaletteState: { query: string; scope: PaletteCategory } | null = null;

/** Groups whose truncated rows can be expanded in place via "show all". */
const SHOW_ALL_CATEGORY_BY_GROUP: Partial<Record<PaletteGroup, PaletteCategory>> = {
  games: "games",
  mods: "mods",
  wishlist: "wishlist",
  downloads: "downloads",
  actions: "actions",
  navigation: "navigation",
  themes: "themes",
  settings: "settings",
  docs: "docs",
};

const GROUP_TITLE_KEYS: Record<PaletteGroup, string> = {
  pinned: "commandPalette.sectionPinned",
  queries: "commandPalette.sectionRecentQueries",
  recent: "commandPalette.sectionRecent",
  recentGames: "commandPalette.sectionRecentGames",
  suggested: "commandPalette.sectionSuggested",
  games: "commandPalette.sectionGames",
  mods: "commandPalette.sectionMods",
  wishlist: "commandPalette.sectionWishlist",
  actions: "commandPalette.sectionActions",
  navigation: "commandPalette.sectionNav",
  themes: "commandPalette.sectionThemes",
  downloads: "commandPalette.sectionDownloads",
  store: "commandPalette.sectionIgdb",
  docs: "commandPalette.sectionDocs",
  settings: "commandPalette.sectionSettings",
  utility: "commandPalette.sectionUtility",
};

export default function CommandPalette({ isOpen, onClose }: CommandPaletteProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    games,
    launchGame,
    forceCloseGame,
    runningGameIds,
    isGameUntracked,
    toggleGameTracking,
    updateGame,
  } = useGames();
  const { themes, currentTheme, setTheme } = useTheme();
  const { isBigScreen, setBigScreen } = useBigScreen();
  const { enabled: handheldEnabled, toggle: toggleHandheld } = useHandheldMode();
  const {
    uiSoundEnabled,
    setUiSoundEnabled,
    uiSoundVolume,
    setUiSoundVolume,
    commandPaletteMode,
    isSimpleUi,
    showFullLinuxUi,
    cpDefaultScope,
    cpPreviewDefault,
    cpStoreSearchEnabled,
    cpRememberLast,
    cpEnterOpensPage,
  } = useSettings();
  const { showToast } = useToast();
  const { t, language, setLanguage, languages } = useLanguage();

  // Downloads are split: commands and the badge count change rarely, while the
  // row list is the only thing a progress tick should invalidate.
  const downloadActions = useDownloadActions();
  const activeDownloadsCount = useActiveDownloadCount();
  const { downloads: liveDownloads } = useDownloadLive();
  const updateCtx = useUpdate();
  const wishlistCtx = useWishlistContext();
  const densityCtx = useDensityContext();
  const sidebarCtx = useContext(SidebarCollapseContext);
  const achievementsCtx = useAchievements();

  // Stable identities: these are props of the item hook, so a fresh closure
  // here made every arrow key / hover re-rank the whole library.
  const wishlistItems = useMemo(
    () => wishlistCtx?.wishlist ?? [],
    [wishlistCtx?.wishlist]
  );
  const isWishlisted = useCallback(
    (slug: string) => wishlistCtx?.isWishlisted(slug) ?? false,
    [wishlistCtx?.isWishlisted]
  );
  const toggleWishlist = useCallback(
    (game: StoreGameSummary) => wishlistCtx?.toggle(game),
    [wishlistCtx?.toggle]
  );

  const [rawQuery, setRawQuery] = useState(() =>
    cpRememberLast ? (lastPaletteState?.query ?? "") : ""
  );
  const [scope, setScope] = useState<PaletteCategory>(() => {
    if (cpRememberLast && lastPaletteState) return lastPaletteState.scope;
    return SCOPE_ORDER.includes(cpDefaultScope as PaletteCategory)
      ? (cpDefaultScope as PaletteCategory)
      : "all";
  });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [peekOpen, setPeekOpen] = useState<boolean | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<
    Partial<Record<PaletteGroup, boolean>>
  >({});
  const [isWide, setIsWide] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 1200
  );

  const isCompact = commandPaletteMode === "simple" || isSimpleUi;
  const defaultVisible = cpPreviewDefault && isWide;
  const effectivePreview = peekOpen ?? defaultVisible;
  const onTogglePeek = useCallback(() => {
    setPeekOpen((prev) => !(prev ?? defaultVisible));
  }, [defaultVisible]);

  useEffect(() => {
    lastPaletteState = { query: rawQuery, scope };
  }, [rawQuery, scope]);

  useEffect(() => {
    const onResize = () => setIsWide(window.innerWidth >= 1200);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const [downloadTarget, setDownloadTarget] = useState<{
    name: string;
    id?: string;
    poster?: string;
  } | null>(null);

  const [recentVersion, setRecentVersion] = useState(0);
  const [pinVersion, setPinVersion] = useState(0);
  const [actionDrawerOpen, setActionDrawerOpen] = useState(false);
  const [cheatSheetOpen, setCheatSheetOpen] = useState(false);
  const [randomGameKey, setRandomGameKey] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Hover selections must not scroll the list under the pointer. */
  const scrollSelectionIntoViewRef = useRef(true);
  const inputId = useId();
  const listId = useId();

  // Active running game (if any).
  const runningGame = useMemo(() => {
    if (runningGameIds.length === 0) return null;
    return games.find((g) => runningGameIds.includes(g.id)) ?? null;
  }, [games, runningGameIds]);

  // Random pick keyed to library length + roll counter only, so renaming or
  // favoriting a game never re-rolls the picker under the user.
  const randomGame = useMemo(() => {
    if (games.length === 0) return null;
    const installed = games.filter((g) => g.installed);
    const pool = installed.length > 0 ? installed : games;
    const idx = Math.floor(Math.random() * pool.length);
    return pool[idx] || null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [games.length, randomGameKey]);

  // The palette is mounted fresh on every open, so its initial state is
  // already the reset state. Focus before the first paint — a 40 ms timer
  // dropped the first keystrokes of anyone who typed right after the shortcut.
  useLayoutEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  // Sound and the download chunk are warm-up work: run them after the first
  // paint so they never compete with the palette's opening frame.
  useEffect(() => {
    playTabSound();
    const timer = window.setTimeout(preloadDownloadModal, 400);
    return () => window.clearTimeout(timer);
  }, []);

  // Escape backs out one layer: sub-modals, then a peeked preview, then the
  // palette. A preview that is open only because the user peeked it (it is not
  // the default-visible frame) closes first; otherwise Escape closes directly.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (actionDrawerOpen || cheatSheetOpen) return;
      if (peekOpen === true && !defaultVisible) {
        e.preventDefault();
        setPeekOpen(null);
        return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, actionDrawerOpen, cheatSheetOpen, peekOpen, defaultVisible, onClose]);

  const parsedFilters = useMemo(() => parseQueryFilters(rawQuery), [rawQuery]);
  const cleanQuery = parsedFilters.cleanQuery;
  const calcResult = useMemo(() => evaluateExpression(cleanQuery), [cleanQuery]);
  const {
    results: igdbResults,
    loading: isSearchingIgdb,
    error: storeError,
    retry,
  } = useCommandPaletteStoreSearch(
    cleanQuery,
    cpStoreSearchEnabled && (scope === "all" || scope === "store")
  );

  const handleQueryChange = (val: string) => {
    const prefixScope = SCOPE_PREFIXES[val.charAt(0)];
    const isNegationToken = /^!(?:fav|installed|unplayed|running)\b/i.test(val);
    if (prefixScope && !isNegationToken && scope !== prefixScope) {
      setScope(prefixScope);
    }
    setRawQuery(val);
    setSelectedIndex(0);
    setExpandedGroups({});
  };

  const systemActions = useMemo(() => {
    return createSystemActions({
      navigate,
      onClose,
      showToast: (msg: string, type: "success" | "error" | "info" | "warning" = "info") =>
        showToast(msg, type),
      t,
      isBigScreen,
      setBigScreen,
      isHandheld: handheldEnabled,
      toggleHandheldMode: toggleHandheld,
      uiSoundEnabled,
      setUiSoundEnabled,
      uiSoundVolume,
      setUiSoundVolume,
      isSidebarRail: sidebarCtx?.isIconRail,
      toggleSidebarRail: sidebarCtx?.toggle,
      currentDensity: densityCtx?.density,
      setDensity: densityCtx?.setDensity,
      currentLanguage: language,
      setLanguage,
      languages,
      themes,
      currentTheme,
      setTheme,
      pauseAllDownloads: downloadActions.pauseAll,
      resumeAllDownloads: downloadActions.resumeAll,
      checkForUpdates: updateCtx?.checkForUpdates,
      activeDownloadsCount,
      runningGame: runningGame ? { id: runningGame.id, name: gameDisplayName(runningGame) } : null,
      forceCloseGame: runningGame ? () => forceCloseGame(runningGame) : undefined,
      onHistoryCleared: () => setRecentVersion((v) => v + 1),
      onOpenCheatSheet: () => setCheatSheetOpen(true),
      onPickRandomGame: () => {
        setRandomGameKey((k) => k + 1);
        setRawQuery("roll");
      },
      onShowStats: () => {
        setRawQuery("stats");
      },
    });
  }, [
    navigate,
    onClose,
    showToast,
    t,
    isBigScreen,
    setBigScreen,
    handheldEnabled,
    toggleHandheld,
    uiSoundEnabled,
    setUiSoundEnabled,
    uiSoundVolume,
    setUiSoundVolume,
    sidebarCtx,
    densityCtx,
    language,
    setLanguage,
    languages,
    themes,
    currentTheme,
    setTheme,
    downloadActions,
    activeDownloadsCount,
    updateCtx,
    runningGame,
    forceCloseGame,
  ]);

  const navRoutes = useMemo(() => createNavigationItems(navigate, onClose, t), [navigate, onClose, t]);
  const settingsEntries = useMemo(
    () => buildSettingsEntries(t, showFullLinuxUi),
    [t, showFullLinuxUi]
  );
  const pins = useMemo(() => getPinnedItems(), [pinVersion]);
  const docsEnabled = useMemo(
    () =>
      scope === "docs" ||
      (scope === "all" && cleanQuery.trim().length >= 3) ||
      pins.some((pin) => pin.id.startsWith("doc-")),
    [scope, cleanQuery, pins]
  );
  const docsEntries = useDocsPaletteEntries(t, language, docsEnabled);
  const libraryStats = useMemo(() => calculateLibraryStats(games), [games]);

  // Frequencies behind the header's suggestion chips: top 8 of each facet,
  // deduped case-insensitively while keeping the first-seen display casing.
  const suggestionContext = useMemo(() => {
    const topValues = (values: Iterable<string | undefined>) => {
      const counts = new Map<string, { display: string; count: number }>();
      for (const raw of values) {
        const display = raw?.trim() ?? "";
        if (!display) continue;
        const key = display.toLowerCase();
        const existing = counts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key, { display, count: 1 });
        }
      }
      return [...counts.values()]
        .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
        .slice(0, 8)
        .map((entry) => entry.display);
    };
    return {
      genres: topValues(games.flatMap((g) => g.genres ?? [])),
      developers: topValues(games.map((g) => g.developer)),
      publishers: topValues(games.map((g) => g.publisher)),
      platforms: topValues(games.map((g) => g.platform)),
    };
  }, [games]);

  // Scoring every game/setting/doc on each keystroke made the palette feel
  // sticky on large libraries. Defer the whole query snapshot (not just the
  // string) so the urgent render keeps its previous inputs and does not
  // re-rank a second time while the user is still typing.
  const querySnapshot = useMemo(
    () => ({ rawQuery, cleanQuery, parsedFilters }),
    [rawQuery, cleanQuery, parsedFilters]
  );
  const deferredQuery = useDeferredValue(querySnapshot);
  const deferredCalcResult = useDeferredValue(calcResult);

  const { items, scopeCounts } = useCommandPaletteItems({
    rawQuery: deferredQuery.rawQuery,
    cleanQuery: deferredQuery.cleanQuery,
    scope,
    parsedFilters: deferredQuery.parsedFilters,
    calcResult: deferredCalcResult,
    randomGame,
    setRandomGameKey,
    libraryStats,
    runningGame,
    runningGameIds,
    games,
    systemActions,
    navRoutes,
    settingsEntries,
    docsEntries,
    downloads: liveDownloads,
    igdbResults,
    wishlistItems,
    isWishlisted,
    toggleWishlist,
    achievementsCache: achievementsCtx?.summaries,
    t,
    onClose,
    navigate,
    launchGame,
    forceCloseGame,
    showToast: (msg, type) => showToast(msg, type ?? "info"),
    updateGame,
    isGameUntracked,
    setDownloadTarget,
    setRawQuery,
    resumeDownload: downloadActions.resumeDownload,
    pauseDownload: downloadActions.pauseDownload,
    recentVersion,
    setRecentVersion,
    pinVersion,
    setPinVersion,
    expandedGroups,
    currentPath: location.pathname,
  });

  const executeItem = useCallback(
    (index: number) => {
      const item = items[index];
      if (!item) return;
      if (cleanQuery.trim().length >= 2 && !item.recentQuery) {
        saveRecentQuery(cleanQuery);
      }
      item.onSelect();
    },
    [items, cleanQuery]
  );

  const executeSecondaryItem = useCallback(
    (index: number) => {
      const item = items[index];
      if (!item) return;
      if (cleanQuery.trim().length >= 2 && !item.recentQuery) {
        saveRecentQuery(cleanQuery);
      }
      if (item.onSecondarySelect) {
        item.onSecondarySelect();
      } else {
        item.onSelect();
      }
    },
    [items, cleanQuery]
  );

  const handleRowActivate = useCallback(
    (index: number) => {
      setSelectedIndex(index);
      executeItem(index);
    },
    [executeItem]
  );

  const handleRowHover = useCallback((index: number) => {
    // Pointer movement selects the row under the cursor but must not scroll
    // the list, otherwise it jumps away from the pointer.
    scrollSelectionIntoViewRef.current = false;
    setSelectedIndex(index);
  }, []);

  // One count per rendered section; the list is capped by the item hook, so
  // this stays a cheap single pass.
  const groupCounts = useMemo(() => {
    const counts = new Map<PaletteGroup, number>();
    for (const item of items) {
      const group: PaletteGroup =
        item.group ?? (item.category === "all" ? "utility" : item.category);
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  const { handleInputKeyDown, handleListKeyDown } = useCommandPaletteKeyboard({
    items,
    selectedIndex,
    setSelectedIndex,
    scope,
    setScope,
    rawQuery,
    onTogglePeek,
    setActionDrawerOpen,
    setCheatSheetOpen,
    setRandomGameKey,
    showToast: (msg, type) => showToast(msg, type ?? "info"),
    t,
    listRef,
    inputRef,
    onExecute: executeItem,
    onSecondaryExecute: executeSecondaryItem,
    enterOpensPage: cpEnterOpensPage,
    scrollOnSelectRef: scrollSelectionIntoViewRef,
  });

  const currentSelectedItem = items[selectedIndex] || null;
  // The preview is a large image + metadata panel; let it trail a fast
  // selection walk instead of decoding a new hero on every arrow press.
  const previewItem = useDeferredValue(currentSelectedItem);

  if (!isOpen) return null;

  const activeDescendantId = currentSelectedItem ? `${listId}-opt-${selectedIndex}` : undefined;
  const showPreview = !isCompact && effectivePreview;
  const canPeek = !isCompact;
  const isSearching = rawQuery.trim().length > 0;
  let currentGroup: string | null = null;

  return createPortal(
    <>
      <div
        className="cp-backdrop"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label={t("commandPalette.title")}
      >
        <div
          className={`cp-panel${showPreview ? " with-preview" : ""}${isCompact ? " is-compact" : ""}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="cp-main">
            <CommandPaletteHeader
              inputId={inputId}
              inputRef={inputRef}
              rawQuery={rawQuery}
              onQueryChange={handleQueryChange}
              onKeyDown={handleInputKeyDown}
              scope={scope}
              onClearScope={() => setScope("all")}
              onClearQuery={() => {
                setRawQuery("");
                inputRef.current?.focus();
              }}
              isSearchingIgdb={isSearchingIgdb}
              onOpenCheatSheet={() => setCheatSheetOpen(true)}
              t={t}
              listId={listId}
              activeDescendantId={activeDescendantId}
              itemCount={items.length}
              compact={isCompact}
              suggestionContext={suggestionContext}
            />

            {!isCompact && (
              <CommandPaletteScopeBar
                scope={scope}
                onSelectScope={(next) => {
                  setScope(next);
                  setSelectedIndex(0);
                  setExpandedGroups({});
                  inputRef.current?.focus();
                }}
                scopeCounts={scopeCounts}
                t={t}
              />
            )}

            <CommandPaletteFilterPills
              rawQuery={rawQuery}
              parsedFilters={parsedFilters}
              onSetRawQuery={(next) => {
                setRawQuery(next);
                setSelectedIndex(0);
                setExpandedGroups({});
              }}
              t={t}
            />

            {storeError &&
              cleanQuery.trim().length >= 2 &&
              (scope === "all" || scope === "store") && (
                <div className="cp-filters">
                  <span>{t("commandPalette.storeSearchFailed")}</span>
                  <button type="button" className="cp-empty-action" onClick={retry}>
                    {t("common.retry")}
                  </button>
                </div>
              )}

            <div
              ref={listRef}
              id={listId}
              className="cp-list"
              role="listbox"
              aria-label={t("commandPalette.resultsLabel")}
              tabIndex={0}
              onKeyDown={handleListKeyDown}
            >
              {items.length === 0 ? (
                <div className="cp-empty">
                  {isSearchingIgdb ? (
                    <Loader2 size={22} className="cp-spinner" aria-hidden="true" />
                  ) : (
                    <Search size={22} aria-hidden="true" />
                  )}
                  <span className="cp-empty-title">
                    {isSearching ? t("commandPalette.noResults") : t("commandPalette.emptyScopeTitle")}
                  </span>
                  <span className="cp-empty-hint">
                    {isSearching ? t("commandPalette.noResultsHint") : t("commandPalette.emptyScopeHint")}
                  </span>
                  <div className="cp-empty-actions">
                    {scope !== "games" && (
                      <button
                        type="button"
                        className="cp-empty-action"
                        onClick={() => {
                          setScope("games");
                          setSelectedIndex(0);
                        }}
                      >
                        {t("commandPalette.emptySuggestGames")}
                      </button>
                    )}
                    {scope !== "store" && (
                      <button
                        type="button"
                        className="cp-empty-action"
                        onClick={() => {
                          setScope("store");
                          setSelectedIndex(0);
                        }}
                      >
                        {t("commandPalette.emptySuggestStore")}
                      </button>
                    )}
                    {scope !== "docs" && (
                      <button
                        type="button"
                        className="cp-empty-action"
                        onClick={() => {
                          setScope("docs");
                          setSelectedIndex(0);
                        }}
                      >
                        {t("commandPalette.emptySuggestDocs")}
                      </button>
                    )}
                    {rawQuery.length > 0 && (
                      <button
                        type="button"
                        className="cp-empty-action"
                        onClick={() => {
                          setRawQuery("");
                          setScope("all");
                          setSelectedIndex(0);
                          inputRef.current?.focus();
                        }}
                      >
                        {t("commandPalette.emptySuggestClear")}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                items.map((item, index) => {
                  const group: PaletteGroup =
                    item.group ?? (item.category === "all" ? "utility" : item.category);
                  const showGroup = group !== currentGroup;
                  currentGroup = group;
                  const isSelected = index === selectedIndex;
                  const nextItem = items[index + 1];
                  const nextGroup: PaletteGroup | null = nextItem
                    ? (nextItem.group ??
                      (nextItem.category === "all" ? "utility" : nextItem.category))
                    : null;
                  const isLastInGroup = nextGroup !== group;
                  const renderedInGroup = groupCounts.get(group) ?? 0;
                  const showAllCategory = SHOW_ALL_CATEGORY_BY_GROUP[group];
                  const isStoreOverflow =
                    group === "store" &&
                    scopeCounts.store > renderedInGroup &&
                    scope !== "store";
                  const totalInGroup = isStoreOverflow
                    ? scopeCounts.store
                    : showAllCategory
                      ? scopeCounts[showAllCategory]
                      : 0;
                  const showAllResults =
                    isLastInGroup &&
                    !expandedGroups[group] &&
                    (isStoreOverflow ||
                      (showAllCategory !== undefined && totalInGroup > renderedInGroup));

                  return (
                    <div key={item.id} className="cp-group-block">
                      {showGroup && (
                        <div className="cp-group">
                          <span>{t(GROUP_TITLE_KEYS[group])}</span>
                          <span className="cp-group-count" aria-hidden="true">
                            {groupCounts.get(group) ?? 0}
                          </span>
                          {group === "store" && isSearchingIgdb && (
                            <span className="cp-group-status">
                              <Loader2 size={11} className="cp-spinner" aria-hidden="true" />
                              {t("commandPalette.searchingIgdb")}
                            </span>
                          )}
                        </div>
                      )}

                      <CommandPaletteItemRow
                        item={item}
                        index={index}
                        isSelected={isSelected}
                        cleanQuery={deferredQuery.cleanQuery}
                        optionId={`${listId}-opt-${index}`}
                        onActivate={handleRowActivate}
                        onHover={handleRowHover}
                      />
                      {showAllResults && (
                        <div style={{ padding: "var(--space-2xs) var(--space-sm)" }}>
                          <button
                            type="button"
                            className="cp-empty-action"
                            onClick={() => {
                              if (group === "store") {
                                setScope("store");
                                setSelectedIndex(0);
                                inputRef.current?.focus();
                              } else {
                                setExpandedGroups((prev) => ({ ...prev, [group]: true }));
                              }
                            }}
                          >
                            {t("commandPalette.showAllResults", { count: totalInGroup })}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <CommandPaletteFooter
              selectedItem={currentSelectedItem}
              itemCount={items.length}
              canPeek={canPeek}
              t={t}
            />
          </div>

          {showPreview && (
            <CommandPalettePreview
              item={previewItem}
              t={t}
              locale={language}
              isWishlisted={isWishlisted}
              toggleWishlist={toggleWishlist}
              onOpenDownloadModal={(target) => setDownloadTarget(target)}
              onOpenActionDrawer={() => setActionDrawerOpen(true)}
              onClose={onClose}
              navigate={navigate}
              canClosePeek={!defaultVisible}
            />
          )}
        </div>
      </div>

      <CommandPaletteActionDrawer
        item={currentSelectedItem}
        isOpen={actionDrawerOpen && itemHasDrawerActions(currentSelectedItem)}
        onClose={() => {
          setActionDrawerOpen(false);
          inputRef.current?.focus();
        }}
        t={t}
        showToast={(msg, type) => showToast(msg, type ?? "info")}
        navigate={navigate}
        launchGame={launchGame}
        isGameUntracked={isGameUntracked}
        toggleGameTracking={toggleGameTracking}
        toggleFavorite={(id) => {
          const g = games.find((x) => x.id === id);
          if (g) updateGame(g.id, { favorite: !g.favorite });
        }}
        isWishlisted={isWishlisted}
        toggleWishlist={toggleWishlist}
        onOpenDownloadModal={(target) => setDownloadTarget(target)}
      />

      <CommandPaletteCheatSheet
        isOpen={cheatSheetOpen}
        onClose={() => {
          setCheatSheetOpen(false);
          inputRef.current?.focus();
        }}
        onApplyQuery={(query) => {
          handleQueryChange(query);
          inputRef.current?.focus();
        }}
        t={t}
      />

      {downloadTarget && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <DownloadModal
            gameName={downloadTarget.name}
            gameId={downloadTarget.id}
            gamePoster={downloadTarget.poster}
            onClose={() => setDownloadTarget(null)}
          />
        </AsyncSurface>
      )}
    </>,
    document.body
  );
}
