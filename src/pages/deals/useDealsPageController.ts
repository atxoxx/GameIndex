import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useSearchParams } from "react-router-dom";
import { useLanguage } from "../../context/LanguageContext";
import { usePersistedState } from "../../hooks/usePersistedState";
import { usePersistedJson } from "../../hooks/usePersistedJson";
import { useVisibleInterval } from "../../hooks/useVisibleInterval";
import { useOwnedTitles } from "../../hooks/useOwnedTitles";
import { useWishlistContext } from "../../context/WishlistContext";
import type { DealItem, GamePassGame, Giveaway, PlaytesterFeed, PlaytesterGame } from "../../types/deals";
import {
  DEALS_FILTER_KEYS,
  DEFAULT_DEAL_FILTERS,
  DEFAULT_GIVEAWAY_FILTERS,
  DEFAULT_GP_FILTERS,
  DEFAULT_PLAYTESTER_FILTERS,
  ENDING_SOON_MS,
  PLAYTESTER_PAGE_SIZE,
  SUB_TABS,
  buildDealsPayload,
  buildGamePassPayload,
  groupDealsByTitle,
  type DealGroup,
  type DealsFiltersState,
  type GamePassFiltersState,
  type GiveawaysFiltersState,
  type PlaytesterFiltersState,
  type SubTab,
} from "./dealsConstants";
import {
  endingSoonGiveaways,
  filterDealGroups,
  filterGamePassGames,
  filterGiveaways,
  filterPlaytesterGames,
  wishlistGroups,
  type DealFilterContext,
} from "./dealsFilters";
import { useItchFeed } from "./useItchFeed";
import { useWebGameFeed } from "./useWebGameFeed";
import { useAllWebGames } from "./useAllWebGames";
import { WEB_GAME_SOURCES, type WebGameSource } from "../../types/webgames";
import type { WebGamesFiltersState } from "./webgamesConstants";
import { useFavouriteWebGames, webGameKey } from "../../utils/webGamePrefs";
import type { WebGamesGroupSource } from "../../components/deals/WebGamesSourceTabs";

/** Which portal the Web games group is showing; persisted like the tab. */
const WEBGAMES_SOURCE_KEY = "gamelib.deals.webgames.source_v1";

const WEBGAMES_SOURCE_VALUES: WebGamesGroupSource[] = [
  "all",
  "itch",
  ...WEB_GAME_SOURCES,
];

/** Params the Web games group mirrors into the URL. */
const WEBGAMES_URL_FILTER_PARAMS = [
  "q",
  "sort",
  "category",
  "platform",
  "interval",
  "mp",
  "phone",
  "fav",
] as const;


interface FeedState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

export interface DealsFeed<T> extends FeedState<T> {
  reload: () => void;
}

/** Sources the page can fetch. "overview" fans out to all four. */
export type DealsSource =
  | "deals"
  | "gamepass"
  | "giveaways"
  | "playtester"
  | "itch"
  | "webgames";

function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return fallback;
}

/**
 * One feed with a signature-based cache.
 *
 * A feed refetches only when its backend payload changes (`signature`) or the
 * user asks for a reload — switching tabs back and forth keeps the card grid
 * on screen instead of flashing a skeleton. `enabled` lets the Overview tab
 * warm all four feeds at once while the source tabs stay lazy.
 */
function useSourceFeed<T>(
  signature: string,
  enabled: boolean,
  load: () => Promise<T>,
  fallbackError: string,
): DealsFeed<T> {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<FeedState<T> & { key: string | null }>({
    data: null,
    loading: false,
    error: null,
    key: null,
  });

  const requestRef = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const fallbackRef = useRef(fallbackError);
  fallbackRef.current = fallbackError;

  const key = `${signature}#${nonce}`;

  useEffect(() => {
    if (!enabled) return;
    if (state.key === key) return;

    const request = ++requestRef.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));

    void (async () => {
      try {
        const data = await loadRef.current();
        if (request !== requestRef.current) return;
        setState({ data, loading: false, error: null, key });
      } catch (err) {
        if (request !== requestRef.current) return;
        setState({
          data: null,
          loading: false,
          error: errorMessage(err, fallbackRef.current),
          key: null,
        });
      }
    })();
  }, [enabled, key, state.key]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { data: state.data, loading: state.loading, error: state.error, reload };
}

/** Managed URL keys for the web-games group; all others are preserved. */
const WEBGAMES_URL_MANAGED_PARAMS: string[] = ["tab", "source", ...WEBGAMES_URL_FILTER_PARAMS];

function hasManagedWebGamesParams(params: URLSearchParams): boolean {
  return WEBGAMES_URL_MANAGED_PARAMS.some((key) => params.has(key));
}

function readWebGamesUrlFilters(params: URLSearchParams): Partial<WebGamesFiltersState> {
  const patch: Partial<WebGamesFiltersState> = {};
  const query = params.get("q");
  if (query !== null) patch.query = query;
  const sort = params.get("sort");
  if (sort) patch.sort = sort;
  const category = params.get("category");
  if (category) patch.category = category;
  const platform = params.get("platform");
  if (platform) patch.platform = platform;
  const interval = params.get("interval");
  if (interval) patch.interval = interval;
  const multiplayer = params.get("mp");
  if (multiplayer !== null) patch.multiplayer = multiplayer === "1";
  const phone = params.get("phone");
  if (phone !== null) patch.phone = phone === "1";
  const favourite = params.get("fav");
  if (favourite !== null) patch.favouritesOnly = favourite === "1";
  return patch;
}

/**
 * Remember the `.app-main` scroll offset per web-games source.
 *
 * Switching portals is a same-route state change, so the shell's route-level
 * scroll reset never runs. Returning to a portal therefore lands where the
 * reader left it; the effect intentionally only restores on a source change so
 * it does not fight the shell's tab/route reset.
 */
function useWebGamesScrollMemory(activeTab: SubTab, source: WebGamesGroupSource): void {
  const memoryRef = useRef(new Map<string, number>());
  const previousSourceRef = useRef(source);

  useEffect(() => {
    if (activeTab !== "webgames") return;
    const main = document.querySelector<HTMLElement>(".app-main");
    if (!main) return;
    let frame = 0;
    const store = () => {
      frame = 0;
      memoryRef.current.set(source, main.scrollTop);
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(store);
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      main.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [activeTab, source]);

  useLayoutEffect(() => {
    if (activeTab !== "webgames") {
      previousSourceRef.current = source;
      return;
    }
    if (previousSourceRef.current === source) return;
    previousSourceRef.current = source;

    const target = memoryRef.current.get(source);
    if (target === undefined) return;
    const main = document.querySelector<HTMLElement>(".app-main");
    if (!main) return;

    // The new portal's grid may mount from cache instantly or after a fetch;
    // re-apply briefly until the scroller can hold the offset, and stop as
    // soon as the reader scrolls themselves.
    let frame = 0;
    const started = performance.now();
    const cancel = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
    };
    const step = () => {
      frame = 0;
      main.scrollTop = target;
      if (main.scrollHeight - main.clientHeight + 1 >= target) return;
      if (performance.now() - started > 700) return;
      frame = window.requestAnimationFrame(step);
    };
    step();

    const onIntent = () => cancel();
    window.addEventListener("wheel", onIntent, { passive: true });
    window.addEventListener("touchstart", onIntent, { passive: true });
    window.addEventListener("keydown", onIntent);
    return () => {
      cancel();
      window.removeEventListener("wheel", onIntent);
      window.removeEventListener("touchstart", onIntent);
      window.removeEventListener("keydown", onIntent);
    };
  }, [activeTab, source]);
}

/**
 * useDealsPageController - all deals page state in one place.
 *
 * Owns the persisted tab + per-tab filters, the four feeds, playtester
 * pagination, the live clock the giveaways count down against, and the
 * cross-store grouping of ITAD rows. The page itself stays a composition of
 * presentational panels.
 */
export function useDealsPageController() {
  const { t } = useLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchParamString = searchParams.toString();

  const [activeTab, setActiveTab] = usePersistedState<SubTab>(
    DEALS_FILTER_KEYS.tab,
    "overview",
    SUB_TABS,
  );

  const [webSource, setWebSource] = usePersistedState<WebGamesGroupSource>(
    WEBGAMES_SOURCE_KEY,
    "gx",
    WEBGAMES_SOURCE_VALUES,
  );

  // The itch.io tab became the Web games group. Anyone who had it selected
  // lands on the group with itch still chosen instead of on Overview.
  useEffect(() => {
    try {
      if (localStorage.getItem(DEALS_FILTER_KEYS.tab) !== '"itch"') return;
      localStorage.setItem(DEALS_FILTER_KEYS.tab, '"webgames"');
      setWebSource("itch");
      setActiveTab("webgames");
    } catch {
      // Storage unavailable: the default tab is fine.
    }
    // One-shot migration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [dealFilters, setDealFilters] = usePersistedJson<DealsFiltersState>(
    DEALS_FILTER_KEYS.deals,
    DEFAULT_DEAL_FILTERS,
  );
  const [gpFilters, setGpFilters] = usePersistedJson<GamePassFiltersState>(
    DEALS_FILTER_KEYS.gamepass,
    DEFAULT_GP_FILTERS,
  );
  const [giveawayFilters, setGiveawayFilters] = usePersistedJson<GiveawaysFiltersState>(
    DEALS_FILTER_KEYS.giveaways,
    DEFAULT_GIVEAWAY_FILTERS,
  );
  const [ptFilters, setPtFilters] = usePersistedJson<PlaytesterFiltersState>(
    DEALS_FILTER_KEYS.playtester,
    DEFAULT_PLAYTESTER_FILTERS,
  );

  // The overview needs every source; a source tab only needs its own.
  const wantsAll = activeTab === "overview";
  const dealsEnabled = wantsAll || activeTab === "deals";
  const gpEnabled = wantsAll || activeTab === "gamepass";
  const giveawaysEnabled = wantsAll || activeTab === "giveaways";
  const ptEnabled = wantsAll || activeTab === "playtester";

  const gpPayload = useMemo(() => buildGamePassPayload(gpFilters), [gpFilters]);
  const dealsPayload = useMemo(() => buildDealsPayload(dealFilters), [dealFilters]);

  const gamepass = useSourceFeed<GamePassGame[]>(
    JSON.stringify(gpPayload),
    gpEnabled,
    () => invoke<GamePassGame[]>("fetch_gamepass_catalog", { filters: gpPayload }),
    t("deals.errorGamepass"),
  );

  const deals = useSourceFeed<DealItem[]>(
    JSON.stringify(dealsPayload),
    dealsEnabled,
    () => invoke<DealItem[]>("fetch_isthereanydeal_deals", { filters: dealsPayload }),
    t("deals.errorDeals"),
  );

  const giveaways = useSourceFeed<Giveaway[]>(
    "giveaways",
    giveawaysEnabled,
    () => invoke<Giveaway[]>("fetch_giveaways"),
    t("deals.errorGiveaways"),
  );

  const playtester = useSourceFeed<PlaytesterFeed>(
    "playtester",
    ptEnabled,
    () =>
      invoke<PlaytesterFeed>("fetch_playtester_games", {
        offset: 0,
        limit: PLAYTESTER_PAGE_SIZE,
      }),
    t("deals.errorPlaytester"),
  );

  // itch.io paginates server-side, so it owns its own first-page + load-more
  // state (and its own persisted filter document).
  const itch = useItchFeed(activeTab === "webgames" && webSource === "itch", t("itch.errorFeed"));

  // The other portals share one generic feed, keyed by the selected source.
  // Neither this hook nor `useItchFeed` fetches until the group is opened, so
  // the five portals cost nothing while the user browses deals or Game Pass.
  const web = useWebGameFeed(
    webSource === "itch" || webSource === "all" ? "gx" : webSource,
    activeTab === "webgames" && webSource !== "itch" && webSource !== "all",
    t("webgames.errorFeed"),
  );

  // The merged view fetches the four generic portals concurrently; itch is its
  // own tab and is never folded into the merge.
  const all = useAllWebGames(
    activeTab === "webgames" && webSource === "all",
    t("webgames.errorFeed"),
  );

  // ── Web-games URL state (webgames group only) ────────────────────────────
  // The URL mirrors the group so a reload keeps the portal and the filters in
  // view. Everything else keeps localStorage as its durable fallback. The
  // detail modal's selection is deliberately not encoded: the full-page route
  // (`/webgames/:source/:id`) is the shareable game link.
  const pendingUrlFiltersRef = useRef<{
    source: WebGamesGroupSource;
    patch: Partial<WebGamesFiltersState>;
  } | null>(null);
  const urlTargetRef = useRef<{
    tab: SubTab | null;
    source: WebGamesGroupSource | null;
  }>({ tab: null, source: null });

  // Start writing the URL only after an initial URL state has been applied, so
  // the first paint cannot erase the params the reader arrived with.
  const [urlSynced, setUrlSynced] = useState(
    () => !hasManagedWebGamesParams(searchParams),
  );

  useEffect(() => {
    const tab = searchParams.get("tab");
    const tabTarget =
      tab && (SUB_TABS as string[]).includes(tab) ? (tab as SubTab) : null;
    if (tabTarget) setActiveTab(tabTarget);

    const sourceParam = searchParams.get("source");
    const source =
      sourceParam && (WEBGAMES_SOURCE_VALUES as string[]).includes(sourceParam)
        ? (sourceParam as WebGamesGroupSource)
        : null;
    if (source) setWebSource(source);
    urlTargetRef.current = { tab: tabTarget, source };

    const hasFilters = WEBGAMES_URL_FILTER_PARAMS.some((key) => searchParams.has(key));
    if (!hasFilters) return;
    const patch = readWebGamesUrlFilters(searchParams);
    if (Object.keys(patch).length === 0) return;
    pendingUrlFiltersRef.current = {
      source: source ?? webSource,
      patch,
    };
    // One-shot restore from the URL the page mounted with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const pending = pendingUrlFiltersRef.current;
    if (!pending || pending.source !== webSource) return;
    pendingUrlFiltersRef.current = null;
    if (webSource === "itch") return;
    const apply = (prev: WebGamesFiltersState) => ({ ...prev, ...pending.patch });
    if (webSource === "all") all.setFilters(apply);
    else web.setFilters(apply);
  }, [activeTab, webSource, all.setFilters, web.setFilters]);

  useEffect(() => {
    if (urlSynced) return;
    const target = urlTargetRef.current;
    const tabOk = target.tab === null || target.tab === activeTab;
    const sourceOk = target.source === null || target.source === webSource;
    const filtersOk = pendingUrlFiltersRef.current === null;
    if (tabOk && sourceOk && filtersOk) setUrlSynced(true);
  }, [urlSynced, activeTab, webSource]);

  useEffect(() => {
    if (!urlSynced) return;
    const params = new URLSearchParams();
    params.set("tab", activeTab);
    if (activeTab === "webgames") {
      params.set("source", webSource);
      if (webSource !== "itch") {
        const filters = webSource === "all" ? all.filters : web.filters;
        if (filters.query) params.set("q", filters.query);
        params.set("sort", filters.sort);
        if (filters.category !== "all") params.set("category", filters.category);
        if (filters.platform !== "all") params.set("platform", filters.platform);
        if (filters.interval !== "week") params.set("interval", filters.interval);
        if (filters.multiplayer) params.set("mp", "1");
        if (filters.phone) params.set("phone", "1");
        if (filters.favouritesOnly) params.set("fav", "1");
      }
    }

    // Keep params owned by other features; replace only this group's, without
    // pushing a history entry for every keystroke.
    const next = new URLSearchParams(searchParamString);
    for (const key of WEBGAMES_URL_MANAGED_PARAMS) next.delete(key);
    params.forEach((value, key) => next.set(key, value));
    const nextString = next.toString();
    if (nextString === searchParamString) return;
    setSearchParams(next, { replace: true });
  }, [
    urlSynced,
    activeTab,
    webSource,
    web.filters,
    all.filters,
    searchParamString,
    setSearchParams,
  ]);

  useWebGamesScrollMemory(activeTab, webSource);


  // ── Playtester pagination ────────────────────────────────────────────────
  const [ptExtra, setPtExtra] = useState<PlaytesterGame[]>([]);
  const [ptMore, setPtMore] = useState(false);
  const [ptCursor, setPtCursor] = useState(0);
  const [ptLoadingMore, setPtLoadingMore] = useState(false);

  // A fresh first page invalidates the appended pages.
  useEffect(() => {
    setPtExtra([]);
    setPtMore(false);
    setPtCursor(playtester.data?.nextOffset ?? 0);
  }, [playtester.data]);

  const loadMorePlaytester = useCallback(async () => {
    if (ptLoadingMore) return;
    const base = playtester.data?.games ?? [];
    const hasMore = ptExtra.length > 0 ? ptMore : playtester.data?.hasMore ?? false;
    const offset = ptExtra.length > 0 ? ptCursor : playtester.data?.nextOffset ?? 0;
    if (!hasMore) return;

    setPtLoadingMore(true);
    try {
      const page = await invoke<PlaytesterFeed>("fetch_playtester_games", {
        offset,
        limit: PLAYTESTER_PAGE_SIZE,
      });
      const seen = new Set([...base, ...ptExtra].map((game) => game.id));
      const fresh = page.games.filter((game) => !seen.has(game.id));
      if (fresh.length > 0) setPtExtra((prev) => [...prev, ...fresh]);
      setPtMore(page.hasMore);
      setPtCursor(page.nextOffset);
    } catch {
      // The first page is already on screen; a failed "load more" leaves it be.
    } finally {
      setPtLoadingMore(false);
    }
  }, [playtester.data, ptCursor, ptExtra, ptLoadingMore, ptMore]);

  const playtesterGames = useMemo(() => {
    const base = playtester.data?.games ?? [];
    if (ptExtra.length === 0) return base;
    const seen = new Set(base.map((game) => game.id));
    return [...base, ...ptExtra.filter((game) => !seen.has(game.id))];
  }, [playtester.data, ptExtra]);

  const ptHasMore =
    ptExtra.length > 0 ? ptMore : playtester.data?.hasMore ?? false;

  // ── Cross-store grouping ────────────────────────────────────────────────
  const dealGroups = useMemo<DealGroup[]>(
    () => groupDealsByTitle(deals.data ?? []),
    [deals.data],
  );

  // ── Client-side filtering ───────────────────────────────────────────────
  const { isWishlisted } = useWishlistContext();
  const isOwned = useOwnedTitles();

  const filterContext = useMemo<DealFilterContext>(
    () => ({ isWishlisted, isOwned }),
    [isWishlisted, isOwned],
  );

  // Live clock: countdowns tick while the page is open instead of freezing at
  // first render. Paused while the window is hidden (see useVisibleInterval).
  const [now, setNow] = useState(() => Date.now());
  useVisibleInterval(() => setNow(Date.now()), 30_000, giveawaysEnabled);

  const filteredDeals = useMemo(
    () => filterDealGroups(dealGroups, dealFilters, filterContext),
    [dealGroups, dealFilters, filterContext],
  );

  const filteredGamepass = useMemo(
    () => filterGamePassGames(gamepass.data ?? [], gpFilters, filterContext),
    [gamepass.data, gpFilters, filterContext],
  );

  const filteredGiveaways = useMemo(
    () => filterGiveaways(giveaways.data ?? [], giveawayFilters, now),
    [giveaways.data, giveawayFilters, now],
  );

  const filteredPlaytester = useMemo(
    () => filterPlaytesterGames(playtesterGames, ptFilters, filterContext),
    [playtesterGames, ptFilters, filterContext],
  );

  // ── Web games (single portal and merged) ────────────────────────────────
  const favouriteWebGames = useFavouriteWebGames();

  const webGames = useMemo(() => {
    if (!web.filters.favouritesOnly) return web.games;
    return web.games.filter((game) =>
      favouriteWebGames.has(webGameKey(game.source, game.id)),
    );
  }, [web.games, web.filters.favouritesOnly, favouriteWebGames]);

  const allWebGames = useMemo(() => {
    if (!all.filters.favouritesOnly) return all.games;
    return all.games.filter((game) =>
      favouriteWebGames.has(webGameKey(game.source, game.id)),
    );
  }, [all.games, all.filters.favouritesOnly, favouriteWebGames]);

  // ── Overview rails ──────────────────────────────────────────────────────
  const rails = useMemo(
    () => ({
      bestDiscounts: [...dealGroups].sort((a, b) => b.maxDiscount - a.maxDiscount),
      freeNow: [...(giveaways.data ?? [])]
        .filter((giveaway) => {
          if (!giveaway.expiry) return true;
          const end = new Date(giveaway.expiry).getTime();
          return !Number.isFinite(end) || end > now;
        })
        .sort((a, b) => {
          const ta = a.expiry ? new Date(a.expiry).getTime() : Infinity;
          const tb = b.expiry ? new Date(b.expiry).getTime() : Infinity;
          return ta - tb;
        }),
      endingSoon: endingSoonGiveaways(giveaways.data ?? [], now, ENDING_SOON_MS),
      newOnGamePass: [...(gamepass.data ?? [])].sort((a, b) => {
        const da = a.releaseDate ? new Date(a.releaseDate).getTime() : 0;
        const db = b.releaseDate ? new Date(b.releaseDate).getTime() : 0;
        return db - da;
      }),
      playtests: playtesterGames
        .filter((game) => game.status.toLowerCase() === "active")
        .sort((a, b) => {
          const da = a.dateAdded ? new Date(a.dateAdded).getTime() : 0;
          const db = b.dateAdded ? new Date(b.dateAdded).getTime() : 0;
          return db - da;
        }),
      wishlistOnSale: wishlistGroups(dealGroups, (slug) =>
        isWishlisted(slug),
      ),
    }),
    [dealGroups, gamepass.data, giveaways.data, isWishlisted, now, playtesterGames],
  );

  const reloadSource = useCallback(
    (source: DealsSource) => {
      if (source === "deals") deals.reload();
      else if (source === "gamepass") gamepass.reload();
      else if (source === "giveaways") giveaways.reload();
      else if (source === "itch") itch.reload();
      else if (source === "webgames") {
        if (webSource === "itch") itch.reload();
        else if (webSource === "all") all.reload();
        else web.reload();
      } else playtester.reload();
    },
    [deals, gamepass, giveaways, playtester, itch, web, all, webSource],
  );

  const reloadAll = useCallback(() => {
    deals.reload();
    gamepass.reload();
    giveaways.reload();
    playtester.reload();
    if (activeTab === "webgames") {
      if (webSource === "itch") itch.reload();
      else if (webSource === "all") all.reload();
      else web.reload();
    }
  }, [deals, gamepass, giveaways, playtester, itch, web, all, activeTab, webSource]);

  /** Health strip: retry the portal in view, or one portal of the merge. */
  const reloadWebPortal = useCallback(
    (source: WebGameSource) => {
      if (webSource === "all") all.reload(source);
      else if (webSource === source) web.reload();
    },
    [all, web, webSource],
  );

  const refreshAllWebPortals = useCallback(() => {
    all.refreshAll();
  }, [all]);

  /** "Search all portals" from a single-portal toolbar. */
  const searchAllPortals = useCallback(
    (query: string) => {
      const value = query.trim();
      all.setFilters((prev) => ({ ...prev, query: value }));
      setWebSource("all");
      setActiveTab("webgames");
    },
    [all, setWebSource, setActiveTab],
  );

  return {
    activeTab,
    setActiveTab,
    webSource,
    setWebSource,
    searchAllPortals,
    filters: {
      deals: dealFilters,
      gamepass: gpFilters,
      giveaways: giveawayFilters,
      playtester: ptFilters,
      itch: itch.filters,
      web: web.filters,
      webAll: all.filters,
    },
    setFilters: {
      deals: setDealFilters,
      gamepass: setGpFilters,
      giveaways: setGiveawayFilters,
      playtester: setPtFilters,
      itch: itch.setFilters,
      web: web.setFilters,
      webAll: all.setFilters,
    },
    feeds: {
      deals: {
        ...deals,
        groups: dealGroups,
        items: filteredDeals,
        total: dealGroups.length,
      },
      gamepass: {
        ...gamepass,
        items: filteredGamepass,
        total: (gamepass.data ?? []).length,
      },
      giveaways: {
        ...giveaways,
        items: filteredGiveaways,
        total: (giveaways.data ?? []).length,
      },
      playtester: {
        ...playtester,
        items: filteredPlaytester,
        total: playtesterGames.length,
        hasMore: ptHasMore,
        loadingMore: ptLoadingMore,
        loadMore: loadMorePlaytester,
      },
      itch: {
        items: itch.games,
        total: itch.total,
        loading: itch.loading,
        loadingMore: itch.loadingMore,
        error: itch.error,
        hasMore: itch.hasMore,
        authenticated: itch.authenticated,
        loadMore: itch.loadMore,
        reload: itch.reload,
      },
      web: {
        items: webGames,
        total: web.total,
        loading: web.loading,
        loadingMore: web.loadingMore,
        error: web.error,
        errorInfo: web.errorInfo,
        stale: web.stale,
        fetchedAt: web.fetchedAt,
        capped: web.capped,
        hasMore: web.hasMore,
        loadMore: web.loadMore,
        reload: web.reload,
      },
      webAll: {
        items: allWebGames,
        total: all.total,
        loading: all.loading,
        loadingMore: false,
        error: all.error,
        errorInfo: all.errorInfo,
        stale: all.stale,
        fetchedAt: all.fetchedAt,
        hasMore: false,
        loadMore: () => undefined,
        reload: () => all.reload(),
      },
    },
    rails,
    reloadSource,
    reloadAll,
    reloadWebPortal,
    refreshAllWebPortals,
    now,
  };
}

export type DealsPageController = ReturnType<typeof useDealsPageController>;
