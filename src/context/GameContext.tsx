import {
  useContext,
  useState,
  useCallback,
  useRef,
  useMemo,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  gameNameFromPath,
  extractSteamAppId,
  extractSteamAppIdFromWebsites,
  dedupeGamesById,
  type Game,
  type GameExecutable,
  type GameMetadataResult,
} from "../types/game";
import { useToast } from "./ToastContext";
import { useLanguage } from "./LanguageContext";
import { useSplash } from "./SplashContext";
import { useMemoryPurge } from "../hooks/useMemoryPurge";
import { usePersistence } from "./game/usePersistence";
import { DETAIL_GAME_FIELDS, stripHeavyGameFields } from "../utils/gameDetailFields";
import { useWatcherIndex } from "./game/useWatcherIndex";
import { useSessions } from "./game/useSessions";
import { useLaunch } from "./game/useLaunch";
import { useEnrich } from "./game/useEnrich";
import { useStoreInstallEvents } from "./game/useStoreInstallEvents";
import { deduplicateAndMergeTags } from "../utils/genreTags";
import { normalizeGameArtworkUrls } from "../utils/artworkUrl";
import { normalizeTitle } from "../utils/gameTitle";
import { saveRemovedSteamGame } from "../utils/removedSteamGames";

interface GameContextType {
  games: Game[];
  /** True until the initial `load_games` read settles. Pages use it to
   *  avoid flashing an empty library / hero while hydration runs. */
  gamesHydrated: boolean;
  setSelectedGameId: (id: string | null) => void;
  addGame: (game: Game) => void;
  addGames: (games: Game[]) => void;
  /** Upsert many full records in one library update, preserving absent rows. */
  mergeGames: (incoming: Game[]) => void;
  removeGame: (id: string) => void;
  /** Bulk-remove every game matching `predicate` (e.g. all games from a
   *  given integration). Used by the Settings integrations panel to wipe
   *  an integration's imported library in one action. */
  removeGames: (predicate: (game: Game) => boolean) => void;
  updateGame: (id: string, updates: Partial<Game>) => void;
  /** Coalesced bulk patch: one library map for the whole selection. */
  updateGames: (ids: Iterable<string>, updates: Partial<Game>) => void;
  /** Apply per-row partial patches in one library map without promoting detail. */
  patchGames: (patches: Array<{ id: string; patch: Partial<Game> }>) => void;
  getGame: (id: string) => Game | undefined;
  /**
   * Fetch and merge the full game record (screenshots, videos, reviews,
   * releases, similar games, …) for a single game. The library loads
   * lightweight summaries; detail surfaces call this on mount.
   */
  loadGameDetail: (id: string) => Promise<Game | null>;
  /** Whether `loadGameDetail` has already fetched a game's full record. */
  isGameDetailLoaded: (id: string) => boolean;
  runningGameIds: string[];
  /** Game ids whose tracked process just went missing and are in the
   *  watcher's grace period (e.g. a launcher handing off to the real game).
   *  The UI shows these as "closing" instead of flipping straight to stopped. */
  closingGameIds: string[];
  launchGame: (game: Game, exeOverride?: GameExecutable) => void;
  /**
   * Force-terminate the running game process and record the session.
   * Visible from the Game page "Force Close" button — pairs with the
   * `force_close_game` Tauri command. Reuses the same `game-exited`
   * event path as a natural exit, so activity / playtime / lastPlayed
   * all flow through to the existing listeners without bespoke
   * bookkeeping.
   */
  forceCloseGame: (game: Game) => Promise<void>;
  addStoreGame: (metadata: GameMetadataResult) => Promise<string>;
  importLocalGames: (items: { path: string; metadata: GameMetadataResult | null }[]) => Promise<void>;
  fetchGameReviews: (gameId: string, gameName: string, steamAppId?: number) => Promise<void>;
  /**
   * On-demand IGDB metadata enrichment. Called by GamePage on mount when
   * a game lacks a description (e.g. freshly Steam-synced, or imported
   * without metadata). Single IGDB call per invocation — well under the
   * 4 req/s cap. Safe to call multiple times; the function silently skips
   * games IGDB doesn't recognise.
   */
  enrichGameMetadata: (gameId: string, gameName: string, steamAppId?: number) => Promise<void>;
  /** Enqueue a single game for background auto-enrichment. */
  enqueueEnrich: (game: { id: string; name: string; steamAppId?: number }, highPriority?: boolean) => void;
  /** Enqueue a batch of games for background auto-enrichment. */
  enqueueEnrichBatch: (games: { id: string; name: string; steamAppId?: number }[]) => void;
  /** Refresh only the HowLongToBeat stats for a game. */
  fetchGameHltb: (gameId: string, gameName: string) => Promise<void>;
  /** Check whether a game is excluded from playtime/session tracking. */
  isGameUntracked: (gameId: string) => boolean;
  /** Toggle or set tracking exclusion for a game. */
  toggleGameTracking: (gameId: string, forceUntracked?: boolean) => void;
}

// Per-game narrow subscription surface. Consumers that only need ONE game
// (GamePage, hero accents, …) subscribe here instead of to the full
// `games` array, so a change to an unrelated game never re-renders them.
interface GameByIdValue {
  subscribeToGame: (id: string, cb: () => void) => () => void;
  getGameSnapshot: (id: string) => Game | undefined;
}

/** Count-only library snapshot for badges, navigation labels, and summaries. */
export interface LibraryCounts {
  total: number;
  installed: number;
}

interface LibraryCountsValue {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => LibraryCounts;
}

/** Title/id identity snapshot. Values are refreshed only when ids, names or
 *  display names change; consumers needing live metadata should subscribe to
 *  the game itself. Treat the maps as read-only lookup tables. */
export interface LibraryTitleIndex {
  byTitle: ReadonlyMap<string, Game>;
  byId: ReadonlyMap<string, Game>;
}

interface LibraryTitleIndexValue {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => LibraryTitleIndex;
}

// Narrow subscription surface for the live session-timer map. The watcher's
// `game-progress` heartbeat refreshes this every HEARTBEAT_INTERVAL (30 s)
// while a game runs; keeping it OUT of the main context value means those
// ticks no longer re-render every `useGames()` consumer (TopNav, the whole
// sidebar row set, every page) — only the two components that actually
// render the timer (HomeHero, GameLaunchActions) re-render, and only when
// the map identity actually changes.
interface LiveElapsedValue {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => Record<string, number>;
  /** Per-game subscription: fires only when THIS game's elapsed changed. */
  subscribeForId: (id: string, cb: () => void) => () => void;
  getSnapshotForId: (id: string) => number | undefined;
}

// Narrow subscription surface for the running game id list. The watcher's
// session events update it through `useSessions`; keeping the id list OUT of
// a wide subscription lets shell-level consumers (the app shell itself,
// Discord presence, tray bridges) observe it without re-rendering on
// unrelated library mutations.
interface RunningIdsValue {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => string[];
}

// Stable action surface for library cards. A `React.memo` card can't bail out
// on context changes, and `GameContext`'s value changes on every enrichment
// patch, so cards read their launch/enrich actions from here instead. The
// callbacks are ref-forwarded, so this value's identity never changes even
// when `launchGame` is re-created for a new running-game set.
export interface GameCardActions {
  launchGame: (game: Game, exeOverride?: GameExecutable) => void;
  enrichGameMetadata: (gameId: string, gameName: string, steamAppId?: number) => Promise<void>;
  /** Queue a newly visible card's missing cover for paced enrichment. */
  enqueueEnrich: (
    game: { id: string; name: string; steamAppId?: number },
    highPriority?: boolean
  ) => void;
  /** Persist a single-row patch without subscribing to the whole library. */
  updateGame: (id: string, patch: Partial<Game>) => void;
}

// Stable action surface for consumers that only CALL into the library (menus,
// modals, download rows). The wide context value changes on every games /
// selection / running update, so a component that only destructures an action
// still re-renders for unrelated library mutations. Every callback here is
// ref-forwarded, so this value's identity never changes after mount.
export interface GameActions {
  addGame: (game: Game) => void;
  addGames: (games: Game[]) => void;
  /** Upsert many full records in one library update, preserving absent rows. */
  mergeGames: (incoming: Game[]) => void;
  removeGame: (id: string) => void;
  removeGames: (predicate: (game: Game) => boolean) => void;
  updateGame: (id: string, updates: Partial<Game>) => void;
  updateGames: (ids: Iterable<string>, updates: Partial<Game>) => void;
  /** Apply per-row partial patches in one library map without promoting detail. */
  patchGames: (patches: Array<{ id: string; patch: Partial<Game> }>) => void;
  getGame: (id: string) => Game | undefined;
  /** Fetch and merge one full detail record, coalesced and LRU-pinned. */
  loadGameDetail: (id: string) => Promise<Game | null>;
  /** Whether the full detail record is already resident. */
  isGameDetailLoaded: (id: string) => boolean;
  setSelectedGameId: (id: string | null) => void;
  launchGame: (game: Game, exeOverride?: GameExecutable) => Promise<void>;
  forceCloseGame: (game: Game) => Promise<void>;
  addStoreGame: (metadata: GameMetadataResult) => Promise<string>;
  importLocalGames: (
    items: { path: string; metadata: GameMetadataResult | null }[]
  ) => Promise<void>;
  fetchGameReviews: (gameId: string, gameName: string, steamAppId?: number) => Promise<void>;
  enrichGameMetadata: (gameId: string, gameName: string, steamAppId?: number) => Promise<void>;
  enqueueEnrich: (
    game: { id: string; name: string; steamAppId?: number },
    highPriority?: boolean
  ) => void;
  enqueueEnrichBatch: (games: { id: string; name: string; steamAppId?: number }[]) => void;
  fetchGameHltb: (gameId: string, gameName: string) => Promise<void>;
  toggleGameTracking: (gameId: string, forceUntracked?: boolean) => void;
  /** Read the latest library snapshot without subscribing to game updates. */
  getGames: () => Game[];
}

// Shared empty snapshot so consumers outside the provider (or before the
// first heartbeat) always get a stable identity — useSyncExternalStore
// bails out of re-renders when the snapshot reference is unchanged.
const EMPTY_LIVE_ELAPSED: Record<string, number> = {};
const EMPTY_GAME_IDS: string[] = [];
const EMPTY_LIBRARY_COUNTS: LibraryCounts = { total: 0, installed: 0 };
const EMPTY_LIBRARY_TITLE_INDEX: LibraryTitleIndex = {
  byTitle: new Map(),
  byId: new Map(),
};

const GameContext = createPersistentContext<GameContextType | null>("__gamelib_game_context__", null);
const GameByIdContext = createPersistentContext<GameByIdValue | null>("__gamelib_game_by_id_context__", null);
const LibraryCountsContext = createPersistentContext<LibraryCountsValue | null>(
  "__gamelib_library_counts_context__",
  null,
);
const LibraryTitleIndexContext = createPersistentContext<LibraryTitleIndexValue | null>(
  "__gamelib_library_title_index_context__",
  null,
);
const SelectedGameIdContext = createPersistentContext<{ selectedGameId: string | null } | null>(
  "__gamelib_selected_game_id_context__",
  null,
);
const LiveElapsedContext = createPersistentContext<LiveElapsedValue | null>("__gamelib_live_elapsed_context__", null);
const GameCardActionsContext = createPersistentContext<GameCardActions | null>("__gamelib_game_card_actions_context__", null);
const GameActionsContext = createPersistentContext<GameActions | null>("__gamelib_game_actions_context__", null);
const RunningIdsContext = createPersistentContext<RunningIdsValue | null>("__gamelib_running_ids_context__", null);
const ClosingIdsContext = createPersistentContext<RunningIdsValue | null>("__gamelib_closing_ids_context__", null);
const LaunchingIdsContext = createPersistentContext<RunningIdsValue | null>("__gamelib_launching_ids_context__", null);
const GamesHydratedContext = createPersistentContext<boolean | null>("__gamelib_games_hydrated_context__", null);

export const NO_IGDB_MATCH_SOURCE = "Steam (no IGDB match)";

let nextId = 1;
function generateId(): string {
  return `game-${Date.now()}-${nextId++}`;
}

const WATCHER_MATCH_FIELDS = new Set<keyof Game>([
  "path",
  "name",
  "platform",
  "installed",
  "steamAppId",
  "emulatorId",
]);

function touchesWatcherMatchFields(updates: Partial<Game>): boolean {
  return (Object.keys(updates) as Array<keyof Game>).some((key) =>
    WATCHER_MATCH_FIELDS.has(key),
  );
}

/**
 * Merge `updates` into the games whose id is in `ids`. Returns `prev` itself
 * when nothing would change, so a no-op enrichment or a missing id does not
 * copy the library or wake every subscriber.
 */
function mergeGameUpdates(prev: Game[], ids: ReadonlySet<string>, updates: Partial<Game>): Game[] {
  const entries = Object.entries(updates);
  let next: Game[] | null = null;
  for (let i = 0; i < prev.length; i++) {
    const game = prev[i];
    if (!ids.has(game.id)) continue;
    const current = game as unknown as Record<string, unknown>;
    if (!entries.some(([key, value]) => !Object.is(current[key], value))) continue;
    next ??= prev.slice();
    next[i] = { ...game, ...updates };
  }
  return next ?? prev;
}

/**
 * Single-row variant of `mergeGameUpdates` for the frequent `updateGame`
 * path (enrichment/size probes): `findIndex` early-exits at the row and no
 * id Set is allocated per call. Returns `prev` itself on a missing id or a
 * no-op patch, exactly like the bulk helper.
 */
function mergeGameUpdate(prev: Game[], id: string, updates: Partial<Game>): Game[] {
  const idx = prev.findIndex((game) => game.id === id);
  if (idx < 0) return prev;
  const game = prev[idx];
  const current = game as unknown as Record<string, unknown>;
  if (!Object.entries(updates).some(([key, value]) => !Object.is(current[key], value))) {
    return prev;
  }
  const next = prev.slice();
  next[idx] = { ...game, ...updates };
  return next;
}

/**
 * Rebase a full detail response over the row that is current when the request
 * settles. Summary/evicted rows carry `undefined` heavy placeholders; those
 * accept the fetched arrays. A field changed locally while the request was in
 * flight — including an explicit clear — wins over the older detail response.
 */
function rebaseGameDetail(
  base: Game | undefined,
  latest: Game | undefined,
  detail: Game,
): Game {
  if (!latest) return detail;
  const merged: Record<string, unknown> = { ...detail };
  for (const [key, value] of Object.entries(latest as unknown as Record<string, unknown>)) {
    merged[key] = value;
  }
  if (base) {
    for (const key of Object.keys(base as unknown as Record<string, unknown>)) {
      if (!Object.prototype.hasOwnProperty.call(latest, key)) delete merged[key];
    }
  }
  for (const field of DETAIL_GAME_FIELDS) {
    if (base?.[field] === undefined && latest[field] === undefined) {
      merged[field] = detail[field];
    }
  }
  return merged as unknown as Game;
}

/**
 * How many fully-detailed game records stay resident. The durable copy lives
 * in SQLite; eviction only drops the in-memory merge, and revisiting the game
 * refetches it.
 */
const DETAIL_CACHE_MAX = 8;

export function GameProvider({ children }: { children: ReactNode }) {
  const { showToast } = useToast();
  const { t } = useLanguage();
  // SplashProvider wraps GameProvider in App.tsx, so we can read the
  // splash dispatcher straight from context. The provider owns the state
  // machine; LaunchSplashBridge mirrors it into the standalone
  // `launch-splash` window. Keep call order intact — Splash wraps Game.
  const splash = useSplash();

  const [games, setGames] = useState<Game[]>([]);
  const [gamesHydrated, setGamesHydrated] = useState(false);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);

  // Keep a ref to the latest games array so the enrichGameMetadata callback
  // identity stays stable across any game mutation. Otherwise the dep on
  // `games` would re-create this callback on every keystroke or insert,
  // forcing the GamePage effect to re-run (subsequent guard still prevents
  // redundant IGDB calls, but the closure churn was wasted CPU).
  const gamesRef = useRef(games);
  gamesRef.current = games;

  // Shared ref for watcher index filtering (untracked games are excluded)
  const untrackedGameIdsRef = useRef<Set<string>>(new Set());

  // Ids the user explicitly asked to delete. Only these are ever written to
  // disk as deletions: a truncated in-memory snapshot (HMR / failed load)
  // must never be interpreted as "delete the rest of the library".
  const explicitRemovalsRef = useRef<Set<string>>(new Set());

  // Ref to `removeGames` for the Steam-uninstall listener in
  // `useWatcherIndex`. Passed by ref because `removeGames` depends on
  // `scheduleWatcherIndexRebuild` (produced by that hook) — assigning
  // the current function after its definition breaks the circular
  // dependency without re-registering the event listener every render.
  const removeGamesRef = useRef<((predicate: (game: Game) => boolean) => void) | null>(null);

  // Ids whose full game record has been fetched via `get_game_detail`,
  // ordered as an LRU (a Map preserves insertion order; re-insert on touch).
  // Games loaded from the summary list are absent; detail-loaded games are
  // persisted with a full `save_game`, while summary-only games use the
  // merge-safe `patch_game` so a light mutation can't clear heavy columns.
  const detailLoadedIdsRef = useRef<Map<string, true>>(new Map());

  // Several detail surfaces can ask for the same game in one render (tabs,
  // hero accents, relations). Keep one request per id so they share the IPC
  // payload and cache work. Entries are removed on both success and failure;
  // a failed request must remain retryable.
  const detailRequestsRef = useRef<Map<string, Promise<Game | null>>>(new Map());

  // The game page currently on screen. Eviction must never strip the record
  // the user is looking at: doing so removes its screenshots/videos from the
  // live object and the media section unmounts seconds after opening (the
  // detail cache is LRU, and a background detail load can pass it while the
  // page is open).
  const selectedGameIdRef = useRef<string | null>(selectedGameId);
  selectedGameIdRef.current = selectedGameId;

  // Mark a game's detail as resident, refreshing its recency. Once the cache
  // exceeds the cap the least-recently-used record has its heavy arrays
  // dropped from `games`; `patch_game` ignores heavy keys, so the DB row is
  // preserved and a revisit refetches it.
  const findDetailEvictions = useCallback(
    (keepId?: string): Set<string> => {
      const map = detailLoadedIdsRef.current;
      if (map.size <= DETAIL_CACHE_MAX) return new Set();
      const pinned = new Set(
        [keepId, selectedGameIdRef.current].filter((id): id is string => !!id)
      );
      const evicted = new Set<string>();
      while (map.size > DETAIL_CACHE_MAX) {
        let oldest: string | undefined;
        for (const id of map.keys()) {
          if (!pinned.has(id)) {
            oldest = id;
            break;
          }
        }
        if (oldest === undefined) break;
        map.delete(oldest);
        evicted.add(oldest);
      }
      return evicted;
    },
    [],
  );

  const stripEvictedDetailRows = useCallback(
    (evicted: Set<string>) => {
      if (evicted.size === 0) return;
      setGames((prev) => {
        // `map` unconditionally allocated a new library array (waking every
        // `games` subscriber) even when an evicted row was already stripped.
        // Copy lazily and return `prev` itself when nothing actually strips.
        let next: Game[] | null = null;
        for (let i = 0; i < prev.length; i++) {
          const game = prev[i];
          if (!evicted.has(game.id)) continue;
          if (!DETAIL_GAME_FIELDS.some((field) => game[field] !== undefined)) continue;
          next ??= prev.slice();
          next[i] = stripHeavyGameFields(game);
        }
        return next ?? prev;
      });
    },
    [setGames]
  );

  const evictDetailOverflow = useCallback(
    (keepId?: string) => {
      stripEvictedDetailRows(findDetailEvictions(keepId));
    },
    [findDetailEvictions, stripEvictedDetailRows]
  );

  // A hidden window has no visible game page to protect: keep only the
  // selected record's heavy media and release every other detail payload so
  // long browsing sessions do not pin old screenshots/videos in RAM.
  const releaseInactiveDetailCache = useCallback(() => {
    const map = detailLoadedIdsRef.current;
    const keep = selectedGameIdRef.current;
    const evicted = new Set<string>();
    for (const id of Array.from(map.keys())) {
      if (id === keep) continue;
      map.delete(id);
      evicted.add(id);
    }
    stripEvictedDetailRows(evicted);
  }, [stripEvictedDetailRows]);

  useMemoryPurge(releaseInactiveDetailCache);

  const markDetailLoaded = useCallback(
    (id: string) => {
      const map = detailLoadedIdsRef.current;
      if (map.has(id)) map.delete(id);
      map.set(id, true);
      evictDetailOverflow(id);
    },
    [evictDetailOverflow]
  );

  // Batch variant so importing a whole library marks every row before a
  // single eviction pass, instead of one array-wide strip per game.
  const markManyDetailLoaded = useCallback(
    (ids: string[]) => {
      const map = detailLoadedIdsRef.current;
      for (const id of ids) {
        if (map.has(id)) map.delete(id);
        map.set(id, true);
      }
      evictDetailOverflow();
    },
    [evictDetailOverflow]
  );

  const loadGameDetail = useCallback((id: string): Promise<Game | null> => {
    if (detailLoadedIdsRef.current.has(id)) {
      markDetailLoaded(id);
      return Promise.resolve(gamesRef.current.find((g) => g.id === id) ?? null);
    }

    const inFlight = detailRequestsRef.current.get(id);
    if (inFlight) return inFlight;

    const baseRow = gamesRef.current.find((game) => game.id === id);
    const request: Promise<Game | null> = Promise.resolve()
      .then(() => invoke<Game | null>("get_game_detail", { id }))
      .then((full) => {
        if (!full) return null;
        const normalized = normalizeGameArtworkUrls(full);
        const latestRow = gamesRef.current.find((game) => game.id === id);
        const merged = rebaseGameDetail(baseRow, latestRow, normalized);
        markDetailLoaded(id);
        setGames((prev) =>
          prev.map((game) =>
            game.id === id ? rebaseGameDetail(baseRow, game, normalized) : game,
          ),
        );
        return merged;
      })
      .catch((err) => {
        console.warn(`[GameContext] Failed to load detail for ${id}:`, err);
        return null;
      })
      .finally(() => {
        // Identity guard keeps an older request from deleting a newer retry.
        if (detailRequestsRef.current.get(id) === request) {
          detailRequestsRef.current.delete(id);
        }
      });
    detailRequestsRef.current.set(id, request);
    return request;
  }, [markDetailLoaded]);

  const isGameDetailLoaded = useCallback(
    (id: string) => detailLoadedIdsRef.current.has(id),
    []
  );

  // ── Per-game narrow subscriptions ────────────────────────────────
  // `gameMapRef` mirrors the games array as an id→Game map so a
  // `useGameById(id)` consumer can snapshot its own game without walking
  // (or subscribing to) the whole array. After every `games` change we
  // diff object identities against the previous map and notify only the
  // subscribers whose game actually changed — a `lastPlayed` bump on one
  // title no longer re-renders the open GamePage of another.
  const gameMapRef = useRef(new Map<string, Game>());
  const prevGameMapRef = useRef(new Map<string, Game>());
  const gameSubsRef = useRef(new Map<string, Set<() => void>>());
  const libraryCountsRef = useRef<LibraryCounts>(EMPTY_LIBRARY_COUNTS);
  const libraryCountSubsRef = useRef(new Set<() => void>());
  const libraryTitleIndexRef = useRef<LibraryTitleIndex>(EMPTY_LIBRARY_TITLE_INDEX);
  const libraryTitleIndexSubsRef = useRef(new Set<() => void>());

  useEffect(() => {
    const next = new Map<string, Game>();
    let installed = 0;
    for (const g of games) {
      next.set(g.id, g);
      if (g.installed) installed += 1;
    }
    const prev = prevGameMapRef.current;
    const changed = new Set<string>();
    let titleIndexChanged = next.size !== prev.size;
    for (const [id, g] of next) {
      const previous = prev.get(id);
      if (previous !== g) changed.add(id);
      if (previous?.name !== g.name || previous?.displayName !== g.displayName) {
        titleIndexChanged = true;
      }
    }
    for (const id of prev.keys()) {
      if (!next.has(id)) {
        changed.add(id);
        titleIndexChanged = true;
      }
    }
    gameMapRef.current = next;
    prevGameMapRef.current = next;
    if (changed.size > 0) {
      const subs = gameSubsRef.current;
      for (const id of changed) {
        const set = subs.get(id);
        if (set) {
          for (const cb of set) cb();
        }
      }
    }

    const previousCounts = libraryCountsRef.current;
    if (
      previousCounts.total !== next.size ||
      previousCounts.installed !== installed
    ) {
      libraryCountsRef.current = { total: next.size, installed };
      for (const cb of libraryCountSubsRef.current) cb();
    }

    if (titleIndexChanged) {
      const byTitle = new Map<string, Game>();
      for (const game of next.values()) {
        const key = normalizeTitle(game.name);
        if (key) byTitle.set(key, game);
      }
      libraryTitleIndexRef.current = { byTitle, byId: next };
      for (const cb of libraryTitleIndexSubsRef.current) cb();
    }
  }, [games]);

  const subscribeToGame = useCallback((id: string, cb: () => void) => {
    let set = gameSubsRef.current.get(id);
    if (!set) {
      set = new Set();
      gameSubsRef.current.set(id, set);
    }
    set.add(cb);
    return () => {
      set.delete(cb);
      if (set.size === 0) gameSubsRef.current.delete(id);
    };
  }, []);

  const gameByIdValue = useMemo<GameByIdValue>(
    () => ({
      subscribeToGame,
      getGameSnapshot: (id: string) => gameMapRef.current.get(id),
    }),
    [subscribeToGame]
  );

  const subscribeLibraryCounts = useCallback((cb: () => void) => {
    libraryCountSubsRef.current.add(cb);
    return () => {
      libraryCountSubsRef.current.delete(cb);
    };
  }, []);

  const libraryCountsValue = useMemo<LibraryCountsValue>(
    () => ({
      subscribe: subscribeLibraryCounts,
      getSnapshot: () => libraryCountsRef.current,
    }),
    [subscribeLibraryCounts],
  );

  const subscribeLibraryTitleIndex = useCallback((cb: () => void) => {
    libraryTitleIndexSubsRef.current.add(cb);
    return () => {
      libraryTitleIndexSubsRef.current.delete(cb);
    };
  }, []);

  const libraryTitleIndexValue = useMemo<LibraryTitleIndexValue>(
    () => ({
      subscribe: subscribeLibraryTitleIndex,
      getSnapshot: () => libraryTitleIndexRef.current,
    }),
    [subscribeLibraryTitleIndex],
  );

  // ── Watcher process index ──────────────────────────────────────
  const { scheduleWatcherIndexRebuild } = useWatcherIndex({
    gamesRef,
    untrackedGameIdsRef,
    setGames,
    showToast,
    t,
    removeGamesRef,
  });

  // ── Store install completions ───────────────────────────────────
  // A finished Steam / Epic download flips the game to installed right
  // away instead of waiting for the watcher's own (much slower) scan.
  useStoreInstallEvents({ gamesRef, setGames, showToast, t });

  // Cross-window sync: the main process emits `game-changed` after every
  // library write (see libraryStore), so edits made in another window
  // (e.g. a game popout) merge here immediately instead of lingering stale.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<{ id: string; game: Game | null }>("game-changed", (event) => {
      const payload = event.payload;
      if (!payload?.id) return;
      setGames((prev) => {
        if (!payload.game) {
          return prev.some((g) => g.id === payload.id)
            ? prev.filter((g) => g.id !== payload.id)
            : prev;
        }
        const idx = prev.findIndex((g) => g.id === payload.id);
        if (idx < 0) return [...prev, payload.game];
        const next = [...prev];
        next[idx] = payload.game;
        return next;
      });
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // ── Sessions: running / closing / liveElapsed / untracked ───────
  const sessions = useSessions({
    setGames,
    scheduleWatcherIndexRebuild,
    untrackedGameIdsRef,
    // Upload hookup only: lets the session-end handler resolve the
    // exiting game's Epic/GOG ids for playtime upload.
    gamesRef,
  });

  // Keep the shared ref in sync with sessions state (sessions owns the Set)
  // This assignment runs every render so watcher rebuilds always see latest.
  untrackedGameIdsRef.current = sessions.untrackedGameIds;

  // ── Live session timers (narrow subscription) ───────────────────
  // The heartbeat state lives in `useSessions`; this provider only fans it
  // out to the handful of consumers that render the running timer. The
  // effect below fires exactly when the map identity changes (every
  // heartbeat), notifying subscribers without touching the main context
  // value — so a 30 s timer tick costs two small re-renders instead of a
  // full-tree sweep.
  const liveElapsedSubsRef = useRef(new Set<() => void>());
  const liveElapsedForIdSubsRef = useRef(new Map<string, Set<() => void>>());
  const prevLiveElapsedRef = useRef<Record<string, number>>({});

  useEffect(() => {
    const prev = prevLiveElapsedRef.current;
    const next = sessions.liveElapsed;
    prevLiveElapsedRef.current = next;
    // Generic subscribers (whole-map consumers) keep the legacy fan-out.
    const subs = liveElapsedSubsRef.current;
    for (const cb of subs) cb();
    // Per-game subscribers only wake for their own game's changed record —
    // with the 1s local tick, a whole-map wake per second per running game
    // would re-render every `useLiveElapsedFor` consumer needlessly.
    const changed = new Set<string>();
    for (const id of Object.keys(next)) {
      if (prev[id] !== next[id]) changed.add(id);
    }
    for (const id of Object.keys(prev)) {
      if (!(id in next)) changed.add(id);
    }
    if (changed.size > 0) {
      const byId = liveElapsedForIdSubsRef.current;
      for (const id of changed) {
        const set = byId.get(id);
        if (set) for (const cb of set) cb();
      }
    }
  }, [sessions.liveElapsed]);

  const subscribeLiveElapsed = useCallback((cb: () => void) => {
    liveElapsedSubsRef.current.add(cb);
    return () => {
      liveElapsedSubsRef.current.delete(cb);
    };
  }, []);

  const subscribeLiveElapsedForId = useCallback((id: string, cb: () => void) => {
    let set = liveElapsedForIdSubsRef.current.get(id);
    if (!set) {
      set = new Set();
      liveElapsedForIdSubsRef.current.set(id, set);
    }
    set.add(cb);
    return () => {
      set.delete(cb);
      if (set.size === 0) liveElapsedForIdSubsRef.current.delete(id);
    };
  }, []);

  // The snapshot is read from a ref so the store object's identity stays
  // stable: `useSyncExternalStore` consumers subscribe once instead of
  // tearing down and re-subscribing on every 30 s heartbeat. The effect above
  // still notifies them whenever the underlying map actually changes, so
  // semantics are unchanged.
  const liveElapsedRef = useRef(sessions.liveElapsed);
  liveElapsedRef.current = sessions.liveElapsed;
  const liveElapsedValue = useMemo<LiveElapsedValue>(
    () => ({
      subscribe: subscribeLiveElapsed,
      getSnapshot: () => liveElapsedRef.current,
      subscribeForId: subscribeLiveElapsedForId,
      getSnapshotForId: (id: string) => liveElapsedRef.current[id],
    }),
    [subscribeLiveElapsed, subscribeLiveElapsedForId]
  );

  // ── Running id narrow subscriptions ─────────────────────────────
  // Same fan-out pattern as liveElapsed: subscribers are notified exactly
  // when the running-ids reference changes (game start/exit), so shell-level
  // consumers don't need the wide context.
  const runningIdsSubsRef = useRef(new Set<() => void>());

  useEffect(() => {
    const subs = runningIdsSubsRef.current;
    for (const cb of subs) cb();
  }, [sessions.runningGameIds]);

  const subscribeRunningIds = useCallback((cb: () => void) => {
    runningIdsSubsRef.current.add(cb);
    return () => {
      runningIdsSubsRef.current.delete(cb);
    };
  }, []);

  const runningIdsRef = useRef(sessions.runningGameIds);
  runningIdsRef.current = sessions.runningGameIds;
  const runningIdsValue = useMemo<RunningIdsValue>(
    () => ({
      subscribe: subscribeRunningIds,
      getSnapshot: () => runningIdsRef.current,
    }),
    [subscribeRunningIds]
  );

  // ── Closing id narrow subscriptions ─────────────────────────────
  // Same fan-out for the watcher's grace-period window, so the launch button
  // can render "Closing…" without subscribing to the library.
  const closingIdsSubsRef = useRef(new Set<() => void>());

  useEffect(() => {
    const subs = closingIdsSubsRef.current;
    for (const cb of subs) cb();
  }, [sessions.closingGameIds]);

  const subscribeClosingIds = useCallback((cb: () => void) => {
    closingIdsSubsRef.current.add(cb);
    return () => {
      closingIdsSubsRef.current.delete(cb);
    };
  }, []);

  const closingIdsRef = useRef(sessions.closingGameIds);
  closingIdsRef.current = sessions.closingGameIds;
  const closingIdsValue = useMemo<RunningIdsValue>(
    () => ({
      subscribe: subscribeClosingIds,
      getSnapshot: () => closingIdsRef.current,
    }),
    [subscribeClosingIds]
  );

  // ── Launch: launchGame / forceCloseGame / splash timers ─────────
  const { launchGame, launchingGameIds, forceCloseGame } = useLaunch({
    setGames,
    runningGameIds: sessions.runningGameIds,
    setRunningGameIds: sessions.setRunningGameIds,
    splash,
    showToast,
    t,
  });

  // ── Launching ids (narrow subscription, same pattern as running) ──
  const launchingIdsSubsRef = useRef(new Set<() => void>());
  useEffect(() => {
    const subs = launchingIdsSubsRef.current;
    for (const cb of subs) cb();
  }, [launchingGameIds]);
  const subscribeLaunchingIds = useCallback((cb: () => void) => {
    launchingIdsSubsRef.current.add(cb);
    return () => {
      launchingIdsSubsRef.current.delete(cb);
    };
  }, []);
  const launchingIdsRef = useRef(launchingGameIds);
  launchingIdsRef.current = launchingGameIds;
  const launchingIdsValue = useMemo<RunningIdsValue>(
    () => ({
      subscribe: subscribeLaunchingIds,
      getSnapshot: () => launchingIdsRef.current,
    }),
    [subscribeLaunchingIds],
  );

  // ── Persistence: load / save debounced pipeline ─────────────────
  usePersistence({
    games,
    setGames,
    gamesRef,
    untrackedGameIdsRef,
    isDetailLoaded: isGameDetailLoaded,
    onLoaded: () => setGamesHydrated(true),
    peekExplicitRemovals: () => explicitRemovalsRef.current,
    acknowledgeExplicitRemovals: (ids) => {
      for (const id of ids) explicitRemovalsRef.current.delete(id);
    },
  });

  // ── Update helper (used by enrich and library mutations) ─────────
  const updateGame = useCallback((id: string, updates: Partial<Game>) => {
    setGames((prev) => mergeGameUpdate(prev, id, updates));
    // Artwork/metadata responses are frequent; only process-matching fields
    // need the O(library) watcher fingerprint/rebuild pass.
    if (touchesWatcherMatchFields(updates)) scheduleWatcherIndexRebuild();
  }, [scheduleWatcherIndexRebuild]);

  /**
   * Coalesced bulk patch: one array map for the whole selection instead of
   * one per game (bulk status changes used to copy the library k times and
   * schedule k watcher rebuilds).
   */
  const updateGames = useCallback(
    (ids: Iterable<string>, updates: Partial<Game>) => {
      const idSet = new Set(ids);
      if (idSet.size === 0) return;
      setGames((prev) => mergeGameUpdates(prev, idSet, updates));
      if (touchesWatcherMatchFields(updates)) scheduleWatcherIndexRebuild();
    },
    [scheduleWatcherIndexRebuild]
  );

  const patchGames = useCallback(
    (patches: Array<{ id: string; patch: Partial<Game> }>) => {
      if (patches.length === 0) return;
      const patchesById = new Map<string, Partial<Game>>();
      for (const { id, patch } of patches) {
        const existing = patchesById.get(id);
        if (existing) Object.assign(existing, patch);
        else patchesById.set(id, { ...patch });
      }
      // Resolve each patch's entries once; the scan below previously rebuilt
      // them for every matched row.
      const entriesById = new Map<string, Array<[string, unknown]>>();
      for (const [id, patch] of patchesById) {
        entriesById.set(id, Object.entries(patch));
      }

      setGames((prev) => {
        let next: Game[] | null = null;
        for (let i = 0; i < prev.length; i++) {
          const game = prev[i];
          const patch = patchesById.get(game.id);
          if (!patch) continue;
          const current = game as unknown as Record<string, unknown>;
          const changed = entriesById.get(game.id)!.some(
            ([key, value]) => !Object.is(current[key], value),
          );
          if (!changed) continue;
          next ??= prev.slice();
          next[i] = { ...game, ...patch };
        }
        // No row actually changed: keep the previous array identity so the
        // wide context value (and every `games`-keyed effect) stays put.
        return next ?? prev;
      });
      // Partial patches may change watcher-relevant scalars (path, platform,
      // Steam id), but they never promote a summary row to full detail.
      if (patches.some(({ patch }) => touchesWatcherMatchFields(patch))) {
        scheduleWatcherIndexRebuild();
      }
    },
    [scheduleWatcherIndexRebuild],
  );

  // ── Enrich: IGDB metadata + reviews + image batch + background queue ──
  const {
    enrichGameMetadata,
    enqueueEnrich,
    enqueueEnrichBatch,
    fetchGameHltb,
    fetchGameReviews,
    fetchAllImages,
  } = useEnrich({
    gamesRef,
    updateGame,
    loadGameDetail,
  });

  // Ref-forwarded card actions. `launchGame`/`enrichGameMetadata` are
  // re-created when their own deps move (running set, splash, language),
  // which must not churn the memoised provider value below.
  const launchGameActionRef = useRef(launchGame);
  launchGameActionRef.current = launchGame;
  const enrichGameMetadataActionRef = useRef(enrichGameMetadata);
  enrichGameMetadataActionRef.current = enrichGameMetadata;
  const enqueueEnrichActionRef = useRef(enqueueEnrich);
  enqueueEnrichActionRef.current = enqueueEnrich;
  const updateGameActionRef = useRef(updateGame);
  updateGameActionRef.current = updateGame;

  const gameCardActions = useMemo<GameCardActions>(
    () => ({
      launchGame: (game: Game, exeOverride?: GameExecutable) => {
        void launchGameActionRef.current(game, exeOverride);
      },
      enrichGameMetadata: (gameId: string, gameName: string, steamAppId?: number) =>
        enrichGameMetadataActionRef.current(gameId, gameName, steamAppId),
      enqueueEnrich: (
        game: { id: string; name: string; steamAppId?: number },
        highPriority?: boolean
      ) => enqueueEnrichActionRef.current(game, highPriority),
      updateGame: (id: string, patch: Partial<Game>) =>
        updateGameActionRef.current(id, patch),
    }),
    [],
  );

  // On initial library load, auto-enrich any games that are missing metadata or tags/relations
  //
  // Deliberately NOT run here. A library-wide sweep searched metadata for every
  // row that looked incomplete on every launch: it re-hit IGDB/HLTB for games
  // that had already been enriched but lack optional relations, and each item
  // loads its full detail record, which evicts the open game page's media after
  // ~8 rows (the "screenshots vanish after a few seconds" bug). The queue also
  // produced hundreds of full-library state updates while the user was already
  // scrolling the game page.
  //
  // Enrichment now runs only where it is needed:
  //  - `addGame` / `addGames` / store-sync imports enqueue new rows;
  //  - the game page enriches the title it opens (once metadata is present it
  //    is not searched again);
  //  - Library health offers a manual "fetch missing metadata" action.

  const addGame = useCallback((game: Game) => {
    const id = game.id || generateId();
    const withId = { ...game, id };
    // Authored in-memory with its full metadata, so it is detail-loaded.
    markDetailLoaded(id);
    setGames((prev) => dedupeGamesById([...prev, withId]));
    // Refresh the watcher index so the new game is passively detectable.
    scheduleWatcherIndexRebuild();
    // Auto-enrich in background queue (installed or not)
    enqueueEnrich({ id: withId.id, name: withId.name, steamAppId: withId.steamAppId });
  }, [scheduleWatcherIndexRebuild, enqueueEnrich, markDetailLoaded]);

  const addGames = useCallback((newGames: Game[]) => {
    const withIds = newGames.map((g) => ({ ...g, id: g.id || generateId() }));
    setGames((prev) => dedupeGamesById([...prev, ...withIds]));
    // Mark after the append is queued so the eviction strip queued by the
    // mark runs against the post-append array and can strip evicted *new*
    // rows; marking first would strip against the pre-append array and
    // leave evicted imports holding their heavy fields indefinitely.
    markManyDetailLoaded(withIds.map((g) => g.id));
    // Refresh the watcher index so the imported games are passively
    // detectable without a restart.
    scheduleWatcherIndexRebuild();
    // Auto-enrich newly added games in the background queue (installed or not)
    enqueueEnrichBatch(
      withIds.map((g) => ({ id: g.id, name: g.name, steamAppId: g.steamAppId }))
    );
  }, [scheduleWatcherIndexRebuild, enqueueEnrichBatch, markManyDetailLoaded]);

  const mergeGames = useCallback((incoming: Game[]) => {
    if (incoming.length === 0) return;
    const incomingById = new Map(incoming.map((game) => [game.id, game]));

    // Incoming records are full detail. Refresh their LRU positions first, then
    // compute evictions without touching state so the upsert and strip happen
    // in one array map rather than one provider update per ROM.
    const detailMap = detailLoadedIdsRef.current;
    for (const id of incomingById.keys()) {
      detailMap.delete(id);
      detailMap.set(id, true);
    }
    const evicted = findDetailEvictions();

    setGames((prev) => {
      const remaining = new Map(incomingById);
      let changed = false;
      const next = prev.map((existing) => {
        const replacement = remaining.get(existing.id);
        if (replacement) {
          remaining.delete(existing.id);
          const merged = evicted.has(existing.id)
            ? stripHeavyGameFields(replacement)
            : replacement;
          if (merged !== existing) changed = true;
          return merged;
        }
        if (evicted.has(existing.id)) {
          changed = true;
          return stripHeavyGameFields(existing);
        }
        return existing;
      });
      for (const game of remaining.values()) {
        changed = true;
        next.push(evicted.has(game.id) ? stripHeavyGameFields(game) : game);
      }
      return changed ? next : prev;
    });
    scheduleWatcherIndexRebuild();
  }, [findDetailEvictions, scheduleWatcherIndexRebuild, setGames]);

  const removeGame = useCallback(
    (id: string) => {
      detailLoadedIdsRef.current.delete(id);
      explicitRemovalsRef.current.add(id);
      // Snapshot Steam games before the row goes: the next Steam sync would
      // otherwise resurrect the still-owned game as a fresh row and every
      // manual field on it (tags, collection, edits) would look lost.
      const removedGame = gamesRef.current.find((g) => g.id === id);
      const tombstoned = removedGame ? saveRemovedSteamGame(removedGame) : false;
      setGames((prev) => prev.filter((g) => g.id !== id));
      setSelectedGameId((current) => (current === id ? null : current));
      sessions.setUntrackedGameIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        try {
          localStorage.setItem("gamelib.untracked_games", JSON.stringify([...next]));
        } catch (e) {
          console.error("Failed to save untracked games to localStorage:", e);
        }
        return next;
      });
      // Drop the exe from the watcher index so a stale process match can't
      // resurrect the deleted game as a phantom running entry.
      scheduleWatcherIndexRebuild();
      // Notes live in their own domain DB; clean them up with the game —
      // unless the game was tombstoned, in which case they stay keyed by the
      // original id and reattach when a reinstall restores the row.
      if (!tombstoned) {
        invoke("delete_game_notes_for_game", { gameId: id }).catch((err) =>
          console.error("Failed to delete game notes:", err)
        );
      }
    },
    [scheduleWatcherIndexRebuild, sessions.setUntrackedGameIds]
  );

  const removeGames = useCallback(
    (predicate: (game: Game) => boolean) => {
      // Snapshot the ids before the state update so the notes domain can
      // be cleaned up without side effects inside the updater.
      const removedGames = gamesRef.current.filter(predicate);
      for (const removedGame of removedGames) {
        const removedId = removedGame.id;
        detailLoadedIdsRef.current.delete(removedId);
        explicitRemovalsRef.current.add(removedId);
        // Tombstone Steam games (see removeGame): a later uninstall/reinstall
        // cycle must not resurrect them fresh or lose their manual fields.
        const tombstoned = saveRemovedSteamGame(removedGame);
        if (!tombstoned) {
          invoke("delete_game_notes_for_game", { gameId: removedId }).catch((err) =>
            console.error("Failed to delete game notes:", err)
          );
        }
      }
      setGames((prev) => {
        // Single pass: the predicate previously ran up to 3x per row here
        // (`some` + two `filter`s), on top of the snapshot pass above. The
        // copy is still lazy, so a no-match removal keeps `prev` identity.
        let next: Game[] | null = null;
        const removed: Game[] = [];
        for (let i = 0; i < prev.length; i++) {
          const game = prev[i];
          if (!predicate(game)) {
            next?.push(game);
            continue;
          }
          removed.push(game);
          if (next === null) next = prev.slice(0, i);
        }
        if (next === null) return prev;
        sessions.setUntrackedGameIds((oldUntracked) => {
          const nextUntracked = new Set(oldUntracked);
          for (const g of removed) {
            nextUntracked.delete(g.id);
          }
          try {
            localStorage.setItem("gamelib.untracked_games", JSON.stringify([...nextUntracked]));
          } catch (e) {}
          return nextUntracked;
        });
        return next;
      });
      // Refresh the index so removed exes stop matching (a harmless no-op
      // rebuild when the predicate matched nothing).
      scheduleWatcherIndexRebuild();
    },
    [scheduleWatcherIndexRebuild, sessions.setUntrackedGameIds]
  );

  // Keep the Steam-uninstall listener in `useWatcherIndex` pointing at
  // the latest `removeGames` (same render-time assignment pattern as
  // `gamesRef.current = games` above).
  removeGamesRef.current = removeGames;

  // Intentionally re-created when `games` changes: wide-context consumers
  // key memos/effects on this identity as their "library changed" signal
  // (AdaptiveThemeSync's route artwork, the overlay accent memos), so a
  // ref-stable identity would freeze those memos on pre-patch rows. Callers
  // that only *call* getGame use the ref-forwarded `useGameActions()`
  // surface below, which stays identity-stable and reads fresh state.
  const getGame = useCallback(
    (id: string) => games.find((g) => g.id === id),
    [games]
  );

  const getGames = useCallback(() => gamesRef.current, []);

  const addStoreGame = useCallback(async (metadata: GameMetadataResult): Promise<string> => {
    // Duplicate check — normalized name comparison. Via `gamesRef` (same
    // render snapshot the `[games]` closure captured) so this callback's
    // identity does not churn on every library mutation.
    const normName = metadata.title.toLowerCase().trim();
    const existing = gamesRef.current.find(
      (g) => g.name.toLowerCase().trim() === normName
    );
    if (existing) {
      showToast(t("gameContext.alreadyInLibrary", { name: metadata.title }), "info");
      return existing.id;
    }

    // Resolve Steam App ID and community tags if available
    const resolvedSteamAppId = extractSteamAppIdFromWebsites(metadata.websites);
    let steamTags: string[] = [];
    if (resolvedSteamAppId) {
      try {
        steamTags = await invoke<string[]>("get_steam_tags", { appId: resolvedSteamAppId });
      } catch (err) {
        console.warn(`Steam tags fetch failed for store game ${metadata.title}:`, err);
      }
    }
    const mergedGenres = deduplicateAndMergeTags(
      metadata.genres,
      metadata.themes,
      steamTags
    );

    // Download artwork to disk under the new id and reference it through the
    // asset protocol. Passing an id keeps full base64 images out of React
    // state and out of the DB row (where they'd otherwise linger until the
    // next boot externalized them).
    const newGameId = generateId();
    const imageData = await fetchAllImages(metadata.images, newGameId);

    // Re-check after the awaits above: the duplicate check at entry read a
    // snapshot that concurrent adds (e.g. a second click, or "add all"
    // racing this one) may have superseded while artwork was downloading.
    const existingAfterFetch = gamesRef.current.find(
      (g) => g.name.toLowerCase().trim() === normName
    );
    if (existingAfterFetch) {
      showToast(t("gameContext.alreadyInLibrary", { name: metadata.title }), "info");
      return existingAfterFetch.id;
    }

    const newGame: Game = {
      id: newGameId,
      name: metadata.title,
      path: "",
      platform: "Store",
      installed: false,
      playTime: "0h",
      addedAt: Date.now(),
      steamAppId: resolvedSteamAppId ?? undefined,
      coverArtUrl: imageData.coverArtUrl,
      coverSourceUrl: imageData.coverSourceUrl,
      iconUrl: undefined,
      bannerUrl: imageData.bannerUrl,
      logoUrl: imageData.logoUrl,
      logoSourceUrl: imageData.logoSourceUrl,
      description: metadata.description ?? undefined,
      developer: metadata.developer ?? undefined,
      publisher: metadata.publisher ?? undefined,
      releaseDate: metadata.releaseDate ?? undefined,
      genres: mergedGenres.length > 0 ? mergedGenres : undefined,
      storyline: metadata.storyline,
      igdbRating: metadata.igdbRating ?? undefined,
      criticRating: metadata.criticRating ?? undefined,
      themes: metadata.themes ?? undefined,
      gameModes: metadata.gameModes ?? undefined,
      playerPerspectives: metadata.playerPerspectives ?? undefined,
      screenshots: metadata.screenshots ?? undefined,
      videos: metadata.videos ?? undefined,
      websites: metadata.websites ?? undefined,
      timeToBeat: metadata.timeToBeat ?? undefined,
      similarGames: metadata.similarGames ?? undefined,
      releases: metadata.releases ?? undefined,
      igdbReviews: metadata.igdbReviews ?? undefined,
      alternativeNames: metadata.alternativeNames ?? undefined,
      collection: metadata.collection ?? undefined,
      collectionId: metadata.collectionId,
      igdbId: metadata.igdbId,
      franchise: metadata.franchise ?? undefined,
      gameCategory: metadata.gameCategory ?? undefined,
      releaseStatus: metadata.releaseStatus ?? undefined,
      languageSupports: metadata.languageSupports ?? undefined,
      isVr: metadata.isVr,
      metadataSource: metadata.sourceName,
      metadataUrl: metadata.sourceUrl,
    };

    markDetailLoaded(newGame.id);
    setGames((prev) => [...prev, newGame]);
    // Refresh the watcher index so the new store game is passively
    // detectable once it has a path.
    scheduleWatcherIndexRebuild();
    showToast(t("gameContext.addedToLibrary", { name: metadata.title }), "success");

    // Kick off a background review fetch so reviews are ready when the user
    // opens the Reviews tab.
    fetchGameReviews(newGame.id, newGame.name, resolvedSteamAppId ?? undefined).catch((err) =>
      console.error("Background review fetch on add failed:", err)
    );

    return newGame.id;
  }, [showToast, fetchGameReviews, fetchAllImages, scheduleWatcherIndexRebuild, t, markDetailLoaded]);

  const importLocalGames = useCallback(async (
    items: { path: string; metadata: GameMetadataResult | null }[]
  ) => {
    const imported: Game[] = [];
    for (const item of items) {
      const pathNorm = item.path.toLowerCase().trim();
      // Re-read the ref per item (earlier iterations await IPC/image work,
      // so concurrent appends commit meanwhile) and also check `imported`,
      // which is not appended until the end — otherwise a path repeated
      // within the batch itself imports twice.
      const duplicate =
        gamesRef.current.find((g) => (g.path || "").toLowerCase().trim() === pathNorm) ??
        imported.find((g) => (g.path || "").toLowerCase().trim() === pathNorm);
      if (duplicate) {
        continue;
      }

      let newGame: Game;
      if (item.metadata) {
        const resolvedSteamAppId = extractSteamAppIdFromWebsites(item.metadata.websites);
        let steamTags: string[] = [];
        if (resolvedSteamAppId) {
          try {
            steamTags = await invoke<string[]>("get_steam_tags", { appId: resolvedSteamAppId });
          } catch (err) {
            console.warn(`Steam tags fetch failed for local game ${item.metadata.title}:`, err);
          }
        }
        const mergedGenres = deduplicateAndMergeTags(
          item.metadata.genres,
          item.metadata.themes,
          steamTags
        );

        const newGameId = generateId();
        const imageData = await fetchAllImages(item.metadata.images, newGameId);
        newGame = {
          id: newGameId,
          name: item.metadata.title,
          path: item.path,
          platform: "Local",
          installed: true,
          playTime: "0h",
          addedAt: Date.now(),
          steamAppId: resolvedSteamAppId ?? undefined,
          coverArtUrl: imageData.coverArtUrl,
          coverSourceUrl: imageData.coverSourceUrl,
          bannerUrl: imageData.bannerUrl,
          logoUrl: imageData.logoUrl,
          logoSourceUrl: imageData.logoSourceUrl,
          description: item.metadata.description ?? undefined,
          developer: item.metadata.developer ?? undefined,
          publisher: item.metadata.publisher ?? undefined,
          releaseDate: item.metadata.releaseDate ?? undefined,
          genres: mergedGenres.length > 0 ? mergedGenres : undefined,
          storyline: item.metadata.storyline,
          igdbRating: item.metadata.igdbRating ?? undefined,
          criticRating: item.metadata.criticRating ?? undefined,
          themes: item.metadata.themes ?? undefined,
          gameModes: item.metadata.gameModes ?? undefined,
          playerPerspectives: item.metadata.playerPerspectives ?? undefined,
          screenshots: item.metadata.screenshots ?? undefined,
          videos: item.metadata.videos ?? undefined,
          websites: item.metadata.websites ?? undefined,
          timeToBeat: item.metadata.timeToBeat ?? undefined,
          similarGames: item.metadata.similarGames ?? undefined,
          releases: item.metadata.releases ?? undefined,
          igdbReviews: item.metadata.igdbReviews ?? undefined,
          alternativeNames: item.metadata.alternativeNames ?? undefined,
          collection: item.metadata.collection ?? undefined,
          collectionId: item.metadata.collectionId,
          franchise: item.metadata.franchise ?? undefined,
          gameCategory: item.metadata.gameCategory ?? undefined,
          releaseStatus: item.metadata.releaseStatus ?? undefined,
          languageSupports: item.metadata.languageSupports ?? undefined,
          isVr: item.metadata.isVr,
          metadataSource: item.metadata.sourceName,
          metadataUrl: item.metadata.sourceUrl,
        };
      } else {
        newGame = {
          id: generateId(),
          name: gameNameFromPath(item.path),
          path: item.path,
          platform: "Local",
          installed: true,
          playTime: "0h",
          addedAt: Date.now(),
        };
        // Auto-enrich in background
        enqueueEnrich({ id: newGame.id, name: newGame.name });
      }
      imported.push(newGame);
    }

    if (imported.length > 0) {
      setGames((prev) => [...prev, ...imported]);
      // Mark after the append is queued (see `addGames`): the eviction
      // strip must run against the post-append array to reach new rows.
      markManyDetailLoaded(imported.map((g) => g.id));
      // Refresh the watcher index so the imported exes are passively
      // detectable immediately.
      scheduleWatcherIndexRebuild();
      showToast(t("gameContext.imported", { count: imported.length }), "success");

      // Kick off background review fetches so the Reviews tab is populated
      // when the user opens it. Each import is a potential "game added"
      // event per the spec.
      for (const game of imported) {
        const steamAppId = extractSteamAppId(game.path) ?? undefined;
        fetchGameReviews(game.id, game.name, steamAppId).catch((err: unknown) =>
          console.error(`Background review fetch on import failed for ${game.name}:`, err)
        );
      }

      // Auto-size every locally-imported game in the background. We
      // delegate to the Rust `detect_game_size` Tauri command (same
      // path the Storage tab's Auto-detect button uses); on success
      // we patch the Game record in-place via `updateGame` so the
      // Storage tab picks up the new size the next time it mounts.
      //
      // Failures are silent (per-game) so a single bad path can't
      // poison the batch — the user can always click "Set size" /
      // "Auto-detect" on the Storage row to retry manually.
      for (const game of imported) {
        if (!game.path) continue;
        invoke<{ sizeBytes: number; rootPath: string }>("detect_game_size", {
          exePath: game.path,
          gameName: game.name,
          rootOverride: null,
        })
          .then((result) => {
            if (result && result.sizeBytes > 0) {
              updateGame(game.id, {
                sizeBytes: result.sizeBytes,
                sizeRootPath: result.rootPath,
                sizeDetectedAt: new Date().toISOString(),
              });
            }
          })
          .catch((err: unknown) => {
            // Per-game failure is non-fatal — just log so the user
            // can debug if the Storage tab shows "Not set" later.
            console.warn(`Auto-size on import failed for ${game.name}:`, err);
          });
      }
    } else {
      showToast(t("gameContext.noNewImports"), "info");
    }
  }, [showToast, fetchGameReviews, updateGame, fetchAllImages, scheduleWatcherIndexRebuild, enqueueEnrich, t, markManyDetailLoaded]);

  // The broad action surface, ref-forwarded for the same reason as the card
  // actions: most of these callbacks close over `games` / session state and
  // get re-created on every library mutation. The memoised proxy always
  // dispatches to the latest implementation while keeping one identity.
  const gameActionsRef = useRef<GameActions | null>(null);
  gameActionsRef.current = {
    addGame,
    addGames,
    mergeGames,
    removeGame,
    removeGames,
    updateGame,
    updateGames,
    patchGames,
    getGame,
    getGames,
    loadGameDetail,
    isGameDetailLoaded,
    setSelectedGameId,
    launchGame,
    forceCloseGame,
    addStoreGame,
    importLocalGames,
    fetchGameReviews,
    enrichGameMetadata,
    enqueueEnrich,
    enqueueEnrichBatch,
    fetchGameHltb,
    toggleGameTracking: sessions.toggleGameTracking,
  };

  const gameActions = useMemo<GameActions>(
    () => ({
      addGame: (game) => gameActionsRef.current!.addGame(game),
      addGames: (games) => gameActionsRef.current!.addGames(games),
      mergeGames: (incoming) => gameActionsRef.current!.mergeGames(incoming),
      removeGame: (id) => gameActionsRef.current!.removeGame(id),
      removeGames: (predicate) => gameActionsRef.current!.removeGames(predicate),
      updateGame: (id, updates) => gameActionsRef.current!.updateGame(id, updates),
      updateGames: (ids, updates) => gameActionsRef.current!.updateGames(ids, updates),
      patchGames: (patches) => gameActionsRef.current!.patchGames(patches),
      getGame: (id) => gameActionsRef.current!.getGame(id),
      getGames: () => gameActionsRef.current!.getGames(),
      loadGameDetail: (id) => gameActionsRef.current!.loadGameDetail(id),
      isGameDetailLoaded: (id) => gameActionsRef.current!.isGameDetailLoaded(id),
      setSelectedGameId: (id) => gameActionsRef.current!.setSelectedGameId(id),
      launchGame: (game, exeOverride) =>
        gameActionsRef.current!.launchGame(game, exeOverride),
      forceCloseGame: (game) => gameActionsRef.current!.forceCloseGame(game),
      addStoreGame: (metadata) => gameActionsRef.current!.addStoreGame(metadata),
      importLocalGames: (items) => gameActionsRef.current!.importLocalGames(items),
      fetchGameReviews: (gameId, gameName, steamAppId) =>
        gameActionsRef.current!.fetchGameReviews(gameId, gameName, steamAppId),
      enrichGameMetadata: (gameId, gameName, steamAppId) =>
        gameActionsRef.current!.enrichGameMetadata(gameId, gameName, steamAppId),
      enqueueEnrich: (game, highPriority) =>
        gameActionsRef.current!.enqueueEnrich(game, highPriority),
      enqueueEnrichBatch: (games) => gameActionsRef.current!.enqueueEnrichBatch(games),
      fetchGameHltb: (gameId, gameName) =>
        gameActionsRef.current!.fetchGameHltb(gameId, gameName),
      toggleGameTracking: (gameId, forceUntracked) =>
        gameActionsRef.current!.toggleGameTracking(gameId, forceUntracked),
    }),
    [],
  );

  const contextValue = useMemo(() => ({
    games,
    gamesHydrated,
    setSelectedGameId,
    addGame,
    addGames,
    mergeGames,
    removeGame,
    removeGames,
    updateGame,
    updateGames,
    patchGames,
    getGame,
    loadGameDetail,
    isGameDetailLoaded,
    runningGameIds: sessions.runningGameIds,
    closingGameIds: sessions.closingGameIds,
    launchGame,
    forceCloseGame,
    addStoreGame,
    importLocalGames,
    fetchGameReviews,
    enrichGameMetadata,
    enqueueEnrich,
    enqueueEnrichBatch,
    fetchGameHltb,
    isGameUntracked: sessions.isGameUntracked,
    toggleGameTracking: sessions.toggleGameTracking,
  }), [
    games,
    gamesHydrated,
    addGame,
    addGames,
    mergeGames,
    removeGame,
    removeGames,
    updateGame,
    updateGames,
    patchGames,
    getGame,
    loadGameDetail,
    isGameDetailLoaded,
    sessions.runningGameIds,
    sessions.closingGameIds,
    launchGame,
    forceCloseGame,
    addStoreGame,
    importLocalGames,
    fetchGameReviews,
    enrichGameMetadata,
    enqueueEnrich,
    enqueueEnrichBatch,
    fetchGameHltb,
    sessions.isGameUntracked,
    sessions.toggleGameTracking,
  ]);

  // Selection changes invalidate only this small value. Sidebar navigation can
  // observe the active id without subscribing to the library or action slices.
  const selectedGameIdValue = useMemo(
    () => ({ selectedGameId }),
    [selectedGameId],
  );

  return (
    <GameContext.Provider value={contextValue}>
      <GamesHydratedContext.Provider value={gamesHydrated}>
        <GameByIdContext.Provider value={gameByIdValue}>
          <LibraryTitleIndexContext.Provider value={libraryTitleIndexValue}>
            <LibraryCountsContext.Provider value={libraryCountsValue}>
              <SelectedGameIdContext.Provider value={selectedGameIdValue}>
                <GameCardActionsContext.Provider value={gameCardActions}>
                  <GameActionsContext.Provider value={gameActions}>
                    <LiveElapsedContext.Provider value={liveElapsedValue}>
                      <RunningIdsContext.Provider value={runningIdsValue}>
                        <ClosingIdsContext.Provider value={closingIdsValue}>
                          <LaunchingIdsContext.Provider value={launchingIdsValue}>
                            {children}
                          </LaunchingIdsContext.Provider>
                        </ClosingIdsContext.Provider>
                      </RunningIdsContext.Provider>
                    </LiveElapsedContext.Provider>
                  </GameActionsContext.Provider>
                </GameCardActionsContext.Provider>
              </SelectedGameIdContext.Provider>
            </LibraryCountsContext.Provider>
          </LibraryTitleIndexContext.Provider>
        </GameByIdContext.Provider>
      </GamesHydratedContext.Provider>
    </GameContext.Provider>
  );
}

export function useGames(): GameContextType {
  const ctx = useContext(GameContext);
  if (!ctx) {
    throw new Error("useGames must be used within a GameProvider");
  }
  return ctx;
}

export function useOptionalGames(): GameContextType | null {
  return useContext(GameContext);
}

/** Narrow selector for the active library selection. Unrelated game patches
 *  keep the selected-id context value stable, so Sidebar navigation does not
 *  subscribe to (or re-render for) the full library/action context. */
export function useSelectedGameId(): string | null {
  const ctx = useContext(SelectedGameIdContext);
  if (!ctx) {
    throw new Error("useSelectedGameId must be used within a GameProvider");
  }
  return ctx.selectedGameId;
}

/** Narrow count snapshot. Artwork, metadata, and playtime patches keep the
 *  same snapshot identity and do not notify count-only consumers. */
export function useLibraryCounts(): LibraryCounts {
  const value = useContext(LibraryCountsContext);
  if (!value) {
    throw new Error("useLibraryCounts must be used within a GameProvider");
  }
  const subscribe = useCallback((cb: () => void) => value.subscribe(cb), [value]);
  const getSnapshot = useCallback(() => value.getSnapshot(), [value]);
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_LIBRARY_COUNTS);
}

/** Narrow title/id lookup snapshot. It republishes only when the library's
 *  ids or names change, using the shared deals/library title normalization. */
export function useLibraryTitleIndex(): LibraryTitleIndex {
  const value = useContext(LibraryTitleIndexContext);
  if (!value) {
    throw new Error("useLibraryTitleIndex must be used within a GameProvider");
  }
  const subscribe = useCallback((cb: () => void) => value.subscribe(cb), [value]);
  const getSnapshot = useCallback(() => value.getSnapshot(), [value]);
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_LIBRARY_TITLE_INDEX);
}

/** Narrow selector: returns the list of running game ids without subscribing to full games array changes.
 *  Delegates to `useRunningIds` (same underlying array) so consumers no
 *  longer re-render on every library mutation via the wide context. */
export function useRunningGames(): string[] {
  return useRunningIds();
}

/**
 * Narrow selector: running game ids via `useSyncExternalStore`. Re-renders the
 * consumer only when a game starts/exits — never on library mutations,
 * enrichment patches or playtime bumps. Must sit inside `GameProvider`.
 */
export function useRunningIds(): string[] {
  const value = useContext(RunningIdsContext);
  if (!value) {
    throw new Error("useRunningIds must be used within a GameProvider");
  }
  const subscribe = useCallback(
    (cb: () => void) => value.subscribe(cb),
    [value]
  );
  const getSnapshot = useCallback(() => value.getSnapshot(), [value]);
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_GAME_IDS);
}

/**
 * Narrow selector: game ids whose tracked process is in the watcher's
 * grace period (a launcher may be handing off to the real game). Mirrors
 * `useRunningIds`, so the "Closing…" UI doesn't subscribe to the library.
 */
export function useClosingIds(): string[] {
  const value = useContext(ClosingIdsContext);
  if (!value) {
    throw new Error("useClosingIds must be used within a GameProvider");
  }
  const subscribe = useCallback(
    (cb: () => void) => value.subscribe(cb),
    [value]
  );
  const getSnapshot = useCallback(() => value.getSnapshot(), [value]);
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_GAME_IDS);
}

/**
 * Narrow selector: game ids whose launch prep is currently in flight
 * (between the Play click and the spawn settling). Play buttons disable +
 * spin on this so a double-click during prep is visibly guarded.
 * Must sit inside `GameProvider`.
 */
export function useLaunchingIds(): string[] {
  const value = useContext(LaunchingIdsContext);
  const subscribe = useCallback(
    (cb: () => void) => (value ? value.subscribe(cb) : () => {}),
    [value],
  );
  const getSnapshot = useCallback(
    () => (value ? value.getSnapshot() : EMPTY_GAME_IDS),
    [value],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_GAME_IDS);
}

/**
 * Narrow selector: identity-stable library actions. Consumers that only call
 * into the library (menus, modals, download rows) subscribe here so unrelated
 * library mutations never re-render them.
 */
export function useGameActions(): GameActions {
  const ctx = useContext(GameActionsContext);
  if (!ctx) {
    throw new Error("useGameActions must be used within a GameProvider");
  }
  return ctx;
}

/**
 * Narrow selector: whether the initial `load_games` read has settled. Only
 * re-renders when that flag flips, never on library changes.
 */
export function useGamesHydrated(): boolean {
  const value = useContext(GamesHydratedContext);
  if (value === null) {
    throw new Error("useGamesHydrated must be used within a GameProvider");
  }
  return value;
}

/**
 * Narrow selector: stable launch/enrich callbacks for memoised cards.
 * Consumers subscribe to a provider value whose identity never changes, so
 * background enrichment of another game can't re-render them.
 */
export function useGameCardActions(): GameCardActions {
  const ctx = useContext(GameCardActionsContext);
  if (!ctx) {
    throw new Error("useGameCardActions must be used within a GameProvider");
  }
  return ctx;
}

/**
 * Narrow selector: live elapsed-seconds per running game, fed by the
 * watcher's `game-progress` heartbeat. Subscribes via `useSyncExternalStore`
 * and re-renders ONLY when the timer map changes, so the 30 s heartbeat
 * never re-renders the rest of the tree.
 */
export function useLiveElapsed(): Record<string, number> {
  const value = useContext(LiveElapsedContext);

  const subscribe = useCallback(
    (cb: () => void) => (value ? value.subscribe(cb) : () => {}),
    [value]
  );
  const getSnapshot = useCallback(
    () => (value ? value.getSnapshot() : EMPTY_LIVE_ELAPSED),
    [value]
  );

  return useSyncExternalStore(subscribe, getSnapshot);
}

/**
 * Per-game live elapsed selector: re-renders only when THIS game's elapsed
 * seconds change (the 1s local tick included), never for other games.
 * Returns `undefined` while the game is not running.
 */
export function useLiveElapsedFor(id: string): number | undefined {
  const value = useContext(LiveElapsedContext);
  const subscribe = useCallback(
    (cb: () => void) => (value ? value.subscribeForId(id, cb) : () => {}),
    [value, id],
  );
  const getSnapshot = useCallback(
    () => (value ? value.getSnapshotForId(id) : undefined),
    [value, id],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined);
}

/**
 * Narrow selector: returns a single game by id via `useSyncExternalStore`,
 * re-rendering only when THAT game's object identity changes (or it is
 * removed). Unlike `getGame`-based lookups it does not subscribe to the
 * whole `games` array, so an unrelated game mutation — a session exit,
 * an image enrichment, a size probe — doesn't re-render this consumer.
 */
export function useGameById(id: string): Game | undefined {
  const value = useContext(GameByIdContext);
  if (!value) {
    throw new Error("useGameById must be used within a GameProvider");
  }

  const subscribe = useCallback(
    (cb: () => void) => value.subscribeToGame(id, cb),
    [value, id]
  );
  const getSnapshot = useCallback(
    () => value.getGameSnapshot(id),
    [value, id]
  );

  return useSyncExternalStore(subscribe, getSnapshot);
}
