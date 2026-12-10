/**
 * Route Chunk Preloader
 * ─────────────────────
 * Ensures instant page transitions with zero loading flashes or hangs.
 *
 * 1. Warm core pages on application idle callback.
 * 2. Warm secondary pages in background idle frames.
 * 3. Warm targeted pages immediately when the user hovers or focuses
 *    navigation tabs in TopNav or links in the Sidebar.
 */

type Importer = () => Promise<unknown>;

const routePromises = new Map<string, Promise<unknown>>();

const ROUTE_CHUNK_MAP = new Map<string, Importer>([
  ["/library", () => import("../pages/LibraryPage")],
  ["/home", () => import("../pages/HomePage")],
  ["/store", () => import("../pages/StorePage")],
  ["/wishlist", () => import("../pages/WishlistPage")],
  ["/deals", () => import("../pages/deals/DealsPage")],
  ["/activity", () => import("../pages/ActivityPage")],
  ["/news", () => import("../pages/news/NewsPage")],
  ["/achievements", () => import("../pages/AchievementsPage")],
  ["/downloads", () => import("../pages/DownloadsPage")],
  ["/storage", () => import("../pages/StoragePage")],
  ["/community", () => import("../pages/CommunityPage")],
  ["/friends", () => import("../pages/friends/FriendsPage")],
  ["/emulators", () => import("../pages/EmulatorsPage")],
  ["/ports", () => import("../pages/ports/PortsPage")],
  ["/mods", () => import("../pages/mods/ModsPage")],
  ["/mods/discover", () => import("../pages/mods/ModsDiscoverPage")],
  ["/itch", () => import("../pages/itch/ItchGamePage")],
  ["/webgames", () => import("../pages/webgames/WebGamePage")],
  ["/saves", () => import("../pages/saves/SavesPage")],
  ["/reels", () => import("../pages/ReelsPage")],
  ["/settings", () => import("../pages/SettingsPage")],
  ["/docs", () => import("../pages/DocsPage")],
  // Canonical chunk keys for the dynamic detail routes below. The aliases are
  // retained for existing direct preloadGameDetail/preloadStoreDetail callers.
  ["/game-detail", () => import("../pages/GamePage")],
  ["/store-detail", () => import("../pages/StoreGameDetail")],
]);

/** Dynamic route shapes that do not share their parent page's chunk. */
const DYNAMIC_ROUTE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/library\/[^/]+$/, "/game-detail"],
  [/^\/store\/[^/]+$/, "/store-detail"],
  [/^\/settings\/[^/]+$/, "/settings"],
  [/^\/emulators\/[^/]+$/, "/emulators"],
  [/^\/itch\/[^/]+\/[^/]+$/, "/itch"],
  [/^\/webgames\/[^/]+\/[^/]+$/, "/webgames"],
];

function normalizeRoutePath(path: string): string {
  const pathname = path.split(/[?#]/, 1)[0];
  const segments = pathname.split("/").filter(Boolean);
  return `/${segments.join("/")}`;
}

/**
 * Resolve a URL path to the chunk key that React Router will load. Exact
 * routes win over dynamic ones; query strings and fragments never affect the
 * chunk. Exported so the delegation bridge and tests share the same matcher.
 */
export function resolveRouteChunkKey(path: string): string | null {
  const normalized = normalizeRoutePath(path);
  if (ROUTE_CHUNK_MAP.has(normalized)) return normalized;
  for (const [pattern, key] of DYNAMIC_ROUTE_RULES) {
    if (pattern.test(normalized)) return key;
  }
  return null;
}

/**
 * Preload a route chunk immediately (e.g. on link hover/focus). The returned
 * promise is useful to tests and silent callers; production intent handlers
 * can continue to ignore it. Failed imports are removed so a later intent can
 * retry, while successful imports stay deduplicated by chunk rather than URL.
 */
export function preloadRoute(path: string): Promise<unknown> | null {
  const key = resolveRouteChunkKey(path);
  if (key === null) return null;
  const existing = routePromises.get(key);
  if (existing) return existing;
  const importer = ROUTE_CHUNK_MAP.get(key);
  if (!importer) return null;

  let promise: Promise<unknown>;
  try {
    promise = Promise.resolve(importer());
  } catch {
    return null;
  }
  routePromises.set(key, promise);
  void promise.catch(() => {
    if (routePromises.get(key) === promise) routePromises.delete(key);
  });
  return promise;
}

/** Preload detail pages on hover of game cards / list rows. */
export function preloadGameDetail(): Promise<unknown> | null {
  return preloadRoute("/game-detail");
}

export function preloadStoreDetail(): Promise<unknown> | null {
  return preloadRoute("/store-detail");
}

// The detail chunks ride the idle tiers even though they are larger than the
// index pages: they are the first click of almost every session, and leaving
// them to hover intent meant a cold first click paid the full fetch + parse +
// CSS restyle on the renderer thread before first paint (the reported
// freeze/hang on the first game open after a cold boot).
const HIGH_PRIORITY_KEYS = [
  "/library",
  "/home",
  "/game-detail",
];

const SECONDARY_KEYS = [
  "/store",
  "/store-detail",
  "/wishlist",
  "/deals",
  "/activity",
];

// The next tier is small enough that warming it costs almost nothing (the
// chunks are already split) but saves a skeleton flash on the first visit to
// these common surfaces. Larger/rarer pages (downloads, storage, emulators,
// ports, mods, docs, saves, reels, community) keep to hover/focus warming so
// an idle session never grows its module graph for pages that may never open.
const TERTIARY_KEYS = [
  "/settings",
  "/news",
  "/achievements",
];

/**
 * Schedule sequential background preloading well after the app is
 * interactive.
 *
 * The previous implementation passed a delay as `requestIdleCallback`'s
 * `timeout`, which is a deadline, not a wait — on an idle page it fired
 * immediately and pulled every page chunk in during the first paint. This
 * version waits a real couple of seconds, then warms one route at a time so
 * the work never lands in one burst.
 */
export function scheduleIdleRoutePreloading(): () => void {
  let cancelled = false;
  const timers = new Set<number>();

  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      if (!cancelled) fn();
    }, ms);
    timers.add(id);
  };

  const warm = (keys: string[]) => {
    let index = 0;
    const next = () => {
      if (cancelled || index >= keys.length) return;
      preloadRoute(keys[index++]);
      later(next, 450);
    };
    next();
  };

  // Phase 1: the pages a session almost always opens, plus the game-detail
  // chunk the first card click lands on.
  later(() => warm(HIGH_PRIORITY_KEYS), 4_000);
  // Phase 2: the next most visited surfaces, once the shell has settled.
  later(() => warm(SECONDARY_KEYS), 9_000);
  // Phase 3: small but common pages, long after the session has started.
  later(() => warm(TERTIARY_KEYS), 15_000);

  return () => {
    cancelled = true;
    for (const id of timers) window.clearTimeout(id);
    timers.clear();
  };
}
