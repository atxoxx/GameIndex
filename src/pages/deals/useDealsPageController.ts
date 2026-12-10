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
  filterDealGroups,
  filterGamePassGames,
  filterGiveaways,
  filterPlaytesterGames,
  type DealFilterContext,
} from "./dealsFilters";
import {
  buildGiveawayRails,
  buildStaticDealRails,
  giveawayFilterClock,
} from "./dealsRails";
import { useItchFeed } from "./useItchFeed";
import { useWebGameFeed } from "./useWebGameFeed";
import { useAllWebGames } from "./useAllWebGames";
import {
  WEB_GAME_SOURCES,
  type WebGameSource,
  type WebGameSummary,
} from "../../types/webgames";
import {
  defaultWebGamesFilters,
  isExternalOnlyGame,
  mergedSortForPortalSort,
  type WebGamesFiltersState,
} from "./webgamesConstants";
import {
  useWebGameFavourites,
  useWebGameHidden,
  webGameKey,
  type WebGameFavouriteEntry,
} from "../../utils/webGamePrefs";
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
  "hideext",
  "genre",
] as const;


interface FeedState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  fetchedAt: number | null;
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
    fetchedAt: null,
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
        setState({ data, loading: false, error: null, fetchedAt: Date.now(), key });
      } catch (err) {
        if (request !== requestRef.current) return;
        // A failed refresh keeps the settled page on screen. Only a failure
        // with no cached rows becomes the full error state.
        setState((prev) => ({
          data: prev.data,
          loading: false,
          error: errorMessage(err, fallbackRef.current),
          key,
        }));
      }
    })();
  }, [enabled, key, state.key]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return {
    data: state.data,
    loading: state.loading,
    error: state.error,
    fetchedAt: state.fetchedAt,
    reload,
  };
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
  const hideExternal = params.get("hideext");
  if (hideExternal !== null) patch.hideExternalOnly = hideExternal === "1";
  const genre = params.get("genre");
  if (genre) patch.genre = genre;
  return patch;
}

/** Human title for a bare favourite id (`neon-racer_2` → "Neon Racer 2"). */
export function prettifyWebGameId(id: string): string {
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    // Keep the raw id when it is not valid percent-encoding.
  }
  const cleaned = decoded
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_/+.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return id;
  return cleaned
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Minimal card for a migrated favourite with no snapshot: the detail view
 * resolves the real game from `source`/`id` when the card is opened.
 */
export function bareWebGameSummary(key: string): WebGameSummary {
  const separator = key.indexOf(":");
  const sourceRaw = separator > 0 ? key.slice(0, separator) : "";
  const id = separator > 0 ? key.slice(separator + 1) : key;
  const source = (WEB_GAME_SOURCES as string[]).includes(sourceRaw)
    ? (sourceRaw as WebGameSource)
    : "gx";
  return {
    source,
    id,
    slug: id,
    title: prettifyWebGameId(id) || id,
    author: null,
    url: "",
    coverUrl: null,
    blurb: null,
    genres: [],
    rating: null,
    ratingCount: null,
    plays: null,
    releasedAt: null,
    playMode: "none",
    playable: false,
  };
}

/** Favourite entries as cards: snapshot first, then the live feed row, then bare. */
function favouriteSnapshotGames(
  entries: WebGameFavouriteEntry[],
  liveByKey: Map<string, WebGameSummary>,
  source?: WebGameSource,
): WebGameSummary[] {
  const games: WebGameSummary[] = [];
  for (const entry of entries) {
    if (source) {
      const entrySource = entry.summary?.source ?? entry.key.split(":")[0];
      if (entrySource !== source) continue;
    }
    games.push(entry.summary ?? liveByKey.get(entry.key) ?? bareWebGameSummary(entry.key));
  }
  return games;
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
        const intervalDefault =
          webSource === "all"
            ? "week"
            : defaultWebGamesFilters(webSource).interval;
        if (filters.interval !== intervalDefault) params.set("interval", filters.interval);
        if (filters.multiplayer) params.set("mp", "1");
        if (filters.phone) params.set("phone", "1");
        if (filters.favouritesOnly) params.set("fav", "1");
        if (filters.hideExternalOnly) params.set("hideext", "1");
        if (webSource === "all" && filters.genre && filters.genre !== "all") {
          params.set("genre", filters.genre);
        }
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

  const giveawayClock = giveawayFilterClock(giveawayFilters.activeOnly, now);
  const filteredGiveaways = useMemo(
    () => filterGiveaways(giveaways.data ?? [], giveawayFilters, giveawayClock, filterContext),
    [giveaways.data, giveawayFilters, giveawayClock, filterContext],
  );

  const filteredPlaytester = useMemo(
    () => filterPlaytesterGames(playtesterGames, ptFilters, filterContext),
    [playtesterGames, ptFilters, filterContext],
  );

  // ── Web games (single portal and merged) ────────────────────────────────
  // Favourites-only renders the stored snapshots (not just the games that
  // happen to be on the loaded pages), so favourites survive paging; a bare
  // migrated entry falls back to the live row, then to a minimal card.
  const webFavourites = useWebGameFavourites();
  const { hiddenKeys } = useWebGameHidden();

  const webGames = useMemo(() => {
    let games: WebGameSummary[];
    if (web.filters.favouritesOnly) {
      const liveByKey = new Map(
        web.games.map((game) => [webGameKey(game.source, game.id), game]),
      );
      const source =
        webSource === "itch" || webSource === "all" ? undefined : webSource;
      games = favouriteSnapshotGames(webFavourites.entries, liveByKey, source);
    } else {
      games = web.games;
    }
    if (web.filters.hideExternalOnly) {
      games = games.filter((game) => !isExternalOnlyGame(game));
    }
    if (hiddenKeys.size > 0) {
      games = games.filter(
        (game) => !hiddenKeys.has(webGameKey(game.source, game.id)),
      );
    }
    return games;
  }, [
    web.games,
    web.filters.favouritesOnly,
    web.filters.hideExternalOnly,
    webFavourites.entries,
    webSource,
    hiddenKeys,
  ]);

  const allWebGames = useMemo(() => {
    let games: WebGameSummary[];
    if (all.filters.favouritesOnly) {
      const liveByKey = new Map(
        all.games.map((game) => [webGameKey(game.source, game.id), game]),
      );
      games = favouriteSnapshotGames(webFavourites.entries, liveByKey);
    } else {
      games = all.games;
    }
    if (all.filters.hideExternalOnly) {
      games = games.filter((game) => !isExternalOnlyGame(game));
    }
    if (hiddenKeys.size > 0) {
      games = games.filter(
        (game) => !hiddenKeys.has(webGameKey(game.source, game.id)),
      );
    }
    return games;
  }, [
    all.games,
    all.filters.favouritesOnly,
    all.filters.hideExternalOnly,
    webFavourites.entries,
    hiddenKeys,
  ]);

  // ── Overview rails ──────────────────────────────────────────────────────
  // Static rails do not depend on the countdown clock. Keeping them separate
  // means a 30 s giveaway tick cannot re-sort every deals/Game Pass rail.
  const rails = useMemo(
    () =>
      buildStaticDealRails({
        dealGroups,
        gamepass: gamepass.data ?? [],
        playtests: playtesterGames,
        isWishlisted,
      }),
    [dealGroups, gamepass.data, isWishlisted, playtesterGames],
  );

  const giveawayRails = useMemo(
    () => buildGiveawayRails(giveaways.data ?? [], now),
    [giveaways.data, now],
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

  // Background refetch: every 5 minutes while the document is visible.
  const reloadAllRef = useRef(reloadAll);
  reloadAllRef.current = reloadAll;
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) reloadAllRef.current();
    }, 5 * 60_000);
    return () => window.clearInterval(id);
  }, []);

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

  /** "Search all portals" from a single-portal toolbar, carrying its sort/genre over. */
  const searchAllPortals = useCallback(
    (query: string) => {
      const value = query.trim();
      const currentCategory = web.filters.category;
      all.setFilters((prev) => ({
        ...prev,
        query: value,
        sort: mergedSortForPortalSort(web.filters.sort),
        genre: currentCategory && currentCategory !== "all" ? currentCategory : "all",
      }));
      setWebSource("all");
      setActiveTab("webgames");
    },
    [all, web.filters, setWebSource, setActiveTab],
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
        total:
          web.filters.favouritesOnly || web.filters.hideExternalOnly || hiddenKeys.size > 0
            ? webGames.length
            : web.total,
        loading: web.loading,
        loadingMore: web.loadingMore,
        error: web.error,
        errorInfo: web.errorInfo,
        loadMoreError: web.loadMoreError,
        loadMoreErrorInfo: web.loadMoreErrorInfo,
        stale: web.stale,
        fetchedAt: web.fetchedAt,
        capped: web.capped,
        // Snapshot favourites do not grow with feed pages, so no Load more.
        hasMore: web.filters.favouritesOnly ? false : web.hasMore,
        loadMore: web.loadMore,
        reload: web.reload,
      },
      webAll: {
        items: allWebGames,
        total:
          all.filters.favouritesOnly || all.filters.hideExternalOnly || hiddenKeys.size > 0
            ? allWebGames.length
            : all.total,
        loading: all.loading,
        loadingMore: all.loadingMore,
        error: all.error,
        errorInfo: all.errorInfo,
        loadMoreError: all.loadMoreError,
        loadMoreErrorInfo: all.loadMoreErrorInfo,
        stale: all.stale,
        fetchedAt: all.fetchedAt,
        hasMore: all.filters.favouritesOnly ? false : all.hasMore,
        loadMore: all.loadMore,
        reload: () => all.reload(),
      },
    },
    rails,
    giveawayRails,
    reloadSource,
    reloadAll,
    reloadWebPortal,
    refreshAllWebPortals,
    now,
  };
}

export type DealsPageController = ReturnType<typeof useDealsPageController>;
