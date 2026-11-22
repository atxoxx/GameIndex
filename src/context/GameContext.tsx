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
import { usePersistence } from "./game/usePersistence";
import { useWatcherIndex } from "./game/useWatcherIndex";
import { useSessions } from "./game/useSessions";
import { useLaunch } from "./game/useLaunch";
import { useEnrich } from "./game/useEnrich";
import { useStoreInstallEvents } from "./game/useStoreInstallEvents";
import { deduplicateAndMergeTags } from "../utils/genreTags";
import { normalizeGameArtworkUrls } from "../utils/artworkUrl";

interface GameContextType {
  games: Game[];
  /** True until the initial `load_games` read settles. Pages use it to
   *  avoid flashing an empty library / hero while hydration runs. */
  gamesHydrated: boolean;
  selectedGameId: string | null;
  setSelectedGameId: (id: string | null) => void;
  addGame: (game: Game) => void;
  addGames: (games: Game[]) => void;
  removeGame: (id: string) => void;
  /** Bulk-remove every game matching `predicate` (e.g. all games from a
   *  given integration). Used by the Settings integrations panel to wipe
   *  an integration's imported library in one action. */
  removeGames: (predicate: (game: Game) => boolean) => void;
  updateGame: (id: string, updates: Partial<Game>) => void;
  /** Coalesced bulk patch: one library map for the whole selection. */
  updateGames: (ids: Iterable<string>, updates: Partial<Game>) => void;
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
  removeGame: (id: string) => void;
  removeGames: (predicate: (game: Game) => boolean) => void;
  updateGame: (id: string, updates: Partial<Game>) => void;
  updateGames: (ids: Iterable<string>, updates: Partial<Game>) => void;
  getGame: (id: string) => Game | undefined;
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
}

// Shared empty snapshot so consumers outside the provider (or before the
// first heartbeat) always get a stable identity — useSyncExternalStore
// bails out of re-renders when the snapshot reference is unchanged.
const EMPTY_LIVE_ELAPSED: Record<string, number> = {};
const EMPTY_GAME_IDS: string[] = [];

const GameContext = createPersistentContext<GameContextType | null>("__gamelib_game_context__", null);
const GameByIdContext = createPersistentContext<GameByIdValue | null>("__gamelib_game_by_id_context__", null);
const LiveElapsedContext = createPersistentContext<LiveElapsedValue | null>("__gamelib_live_elapsed_context__", null);
const GameCardActionsContext = createPersistentContext<GameCardActions | null>("__gamelib_game_card_actions_context__", null);
const GameActionsContext = createPersistentContext<GameActions | null>("__gamelib_game_actions_context__", null);
const RunningIdsContext = createPersistentContext<RunningIdsValue | null>("__gamelib_running_ids_context__", null);
const ClosingIdsContext = createPersistentContext<RunningIdsValue | null>("__gamelib_closing_ids_context__", null);
const GamesHydratedContext = createPersistentContext<boolean | null>("__gamelib_games_hydrated_context__", null);

export const NO_IGDB_MATCH_SOURCE = "Steam (no IGDB match)";

let nextId = 1;
function generateId(): string {
  return `game-${Date.now()}-${nextId++}`;
}

/**
 * Heavy IGDB/media arrays fetched on demand by `get_game_detail`. Mirrors the
 * backend's `HEAVY_GAME_FIELDS`; stripped from an evicted detail record so the
 * in-memory library doesn't pin every game's screenshots/trailers/reviews for
 * the whole session.
 */
function stripHeavyGameFields(game: Game): Game {
  return {
    ...game,
    screenshots: undefined,
    videos: undefined,
    similarGames: undefined,
    releases: undefined,
    igdbReviews: undefined,
    languageSupports: undefined,
    steamAchievements: undefined,
  };
}

/**
 * How many fully-detailed game records stay resident. The durable copy lives
 * in SQLite; eviction only drops the in-memory merge, and revisiting the game
 * refetches it.
 */
const DETAIL_CACHE_MAX = 16;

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
  const evictDetailOverflow = useCallback(
    (keepId?: string) => {
      const map = detailLoadedIdsRef.current;
      if (map.size <= DETAIL_CACHE_MAX) return;
      const pinned = new Set(
        [keepId, selectedGameIdRef.current].filter((id): id is string => !!id)
      );
      const evicted: string[] = [];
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
        evicted.push(oldest);
      }
      if (evicted.length === 0) return;
      const evictedSet = new Set(evicted);
      setGames((prev) =>
        prev.map((g) => (evictedSet.has(g.id) ? stripHeavyGameFields(g) : g))
      );
    },
    [setGames]
  );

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

  const loadGameDetail = useCallback(async (id: string): Promise<Game | null> => {
    if (detailLoadedIdsRef.current.has(id)) {
      markDetailLoaded(id);
      return gamesRef.current.find((g) => g.id === id) ?? null;
    }
    try {
      const full = await invoke<Game | null>("get_game_detail", { id });
      if (!full) return null;
      const normalized = normalizeGameArtworkUrls(full);
      markDetailLoaded(id);
      setGames((prev) => prev.map((g) => (g.id === id ? { ...g, ...normalized } : g)));
      return normalized;
    } catch (err) {
      console.warn(`[GameContext] Failed to load detail for ${id}:`, err);
      return null;
    }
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

  useEffect(() => {
    const next = new Map<string, Game>();
    for (const g of games) next.set(g.id, g);
    const prev = prevGameMapRef.current;
    const changed = new Set<string>();
    for (const [id, g] of next) {
      if (prev.get(id) !== g) changed.add(id);
    }
    for (const id of prev.keys()) {
      if (!next.has(id)) changed.add(id);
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

  // ── Sessions: running / closing / liveElapsed / untracked ───────
  const sessions = useSessions({
    setGames,
    scheduleWatcherIndexRebuild,
    untrackedGameIdsRef,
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

  useEffect(() => {
    const subs = liveElapsedSubsRef.current;
    for (const cb of subs) cb();
  }, [sessions.liveElapsed]);

  const subscribeLiveElapsed = useCallback((cb: () => void) => {
    liveElapsedSubsRef.current.add(cb);
    return () => {
      liveElapsedSubsRef.current.delete(cb);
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
    }),
    [subscribeLiveElapsed]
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
  const { launchGame, forceCloseGame } = useLaunch({
    setGames,
    runningGameIds: sessions.runningGameIds,
    setRunningGameIds: sessions.setRunningGameIds,
    splash,
    showToast,
    t,
  });

  // ── Persistence: load / save debounced pipeline ─────────────────
  usePersistence({
    games,
    setGames,
    gamesRef,
    untrackedGameIdsRef,
    isDetailLoaded: isGameDetailLoaded,
    onLoaded: () => setGamesHydrated(true),
    consumeExplicitRemovals: () => {
      const ids = explicitRemovalsRef.current;
      explicitRemovalsRef.current = new Set();
      return ids;
    },
  });

  // ── Update helper (used by enrich and library mutations) ─────────
  const updateGame = useCallback((id: string, updates: Partial<Game>) => {
    setGames((prev) =>
      prev.map((g) => (g.id === id ? { ...g, ...updates } : g))
    );
    // Path / Steam-app-id edits can change what the watcher matches, so
    // refresh the process index.
    scheduleWatcherIndexRebuild();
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
      setGames((prev) =>
        prev.map((g) => (idSet.has(g.id) ? { ...g, ...updates } : g))
      );
      scheduleWatcherIndexRebuild();
    },
    [scheduleWatcherIndexRebuild]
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
  // ~16 rows (the "screenshots vanish after a few seconds" bug). The queue also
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
    markManyDetailLoaded(withIds.map((g) => g.id));
    setGames((prev) => dedupeGamesById([...prev, ...withIds]));
    // Refresh the watcher index so the imported games are passively
    // detectable without a restart.
    scheduleWatcherIndexRebuild();
    // Auto-enrich newly added games in the background queue (installed or not)
    enqueueEnrichBatch(
      withIds.map((g) => ({ id: g.id, name: g.name, steamAppId: g.steamAppId }))
    );
  }, [scheduleWatcherIndexRebuild, enqueueEnrichBatch, markManyDetailLoaded]);

  const removeGame = useCallback(
    (id: string) => {
      detailLoadedIdsRef.current.delete(id);
      explicitRemovalsRef.current.add(id);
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
      // Notes live in their own domain DB; clean them up with the game.
      invoke("delete_game_notes_for_game", { gameId: id }).catch((err) =>
        console.error("Failed to delete game notes:", err)
      );
    },
    [scheduleWatcherIndexRebuild, sessions]
  );

  const removeGames = useCallback(
    (predicate: (game: Game) => boolean) => {
      // Snapshot the ids before the state update so the notes domain can
      // be cleaned up without side effects inside the updater.
      const removedIds = gamesRef.current.filter(predicate).map((g) => g.id);
      for (const removedId of removedIds) {
        detailLoadedIdsRef.current.delete(removedId);
        explicitRemovalsRef.current.add(removedId);
        invoke("delete_game_notes_for_game", { gameId: removedId }).catch((err) =>
          console.error("Failed to delete game notes:", err)
        );
      }
      setGames((prev) => {
        if (!prev.some(predicate)) return prev;
        const removed = prev.filter(predicate);
        if (removed.length > 0) {
          sessions.setUntrackedGameIds((oldUntracked) => {
            const next = new Set(oldUntracked);
            for (const g of removed) {
              next.delete(g.id);
            }
            try {
              localStorage.setItem("gamelib.untracked_games", JSON.stringify([...next]));
            } catch (e) {}
            return next;
          });
        }
        return prev.filter((g) => !predicate(g));
      });
      // Refresh the index so removed exes stop matching (a harmless no-op
      // rebuild when the predicate matched nothing).
      scheduleWatcherIndexRebuild();
    },
    [scheduleWatcherIndexRebuild, sessions]
  );

  // Keep the Steam-uninstall listener in `useWatcherIndex` pointing at
  // the latest `removeGames` (same render-time assignment pattern as
  // `gamesRef.current = games` above).
  removeGamesRef.current = removeGames;

  const getGame = useCallback(
    (id: string) => games.find((g) => g.id === id),
    [games]
  );

  const addStoreGame = useCallback(async (metadata: GameMetadataResult): Promise<string> => {
    // Duplicate check — normalized name comparison
    const normName = metadata.title.toLowerCase().trim();
    const existing = games.find(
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
  }, [games, showToast, fetchGameReviews, fetchAllImages, scheduleWatcherIndexRebuild, t, markDetailLoaded]);

  const importLocalGames = useCallback(async (
    items: { path: string; metadata: GameMetadataResult | null }[]
  ) => {
    const imported: Game[] = [];
    for (const item of items) {
      const pathNorm = item.path.toLowerCase().trim();
      const duplicate = games.find((g) => (g.path || "").toLowerCase().trim() === pathNorm);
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
      markManyDetailLoaded(imported.map((g) => g.id));
      setGames((prev) => [...prev, ...imported]);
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
  }, [games, showToast, fetchGameReviews, updateGame, fetchAllImages, scheduleWatcherIndexRebuild, enqueueEnrich, t, markManyDetailLoaded]);

  // The broad action surface, ref-forwarded for the same reason as the card
  // actions: most of these callbacks close over `games` / session state and
  // get re-created on every library mutation. The memoised proxy always
  // dispatches to the latest implementation while keeping one identity.
  const gameActionsRef = useRef<GameActions | null>(null);
  gameActionsRef.current = {
    addGame,
    addGames,
    removeGame,
    removeGames,
    updateGame,
    updateGames,
    getGame,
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
      removeGame: (id) => gameActionsRef.current!.removeGame(id),
      removeGames: (predicate) => gameActionsRef.current!.removeGames(predicate),
      updateGame: (id, updates) => gameActionsRef.current!.updateGame(id, updates),
      updateGames: (ids, updates) => gameActionsRef.current!.updateGames(ids, updates),
      getGame: (id) => gameActionsRef.current!.getGame(id),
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
    selectedGameId,
    setSelectedGameId,
    addGame,
    addGames,
    removeGame,
    removeGames,
    updateGame,
    updateGames,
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
    selectedGameId,
    addGame,
    addGames,
    removeGame,
    removeGames,
    updateGame,
    updateGames,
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

  return (
    <GameContext.Provider value={contextValue}>
      <GamesHydratedContext.Provider value={gamesHydrated}>
        <GameByIdContext.Provider value={gameByIdValue}>
          <GameCardActionsContext.Provider value={gameCardActions}>
            <GameActionsContext.Provider value={gameActions}>
              <LiveElapsedContext.Provider value={liveElapsedValue}>
                <RunningIdsContext.Provider value={runningIdsValue}>
                  <ClosingIdsContext.Provider value={closingIdsValue}>
                    {children}
                  </ClosingIdsContext.Provider>
                </RunningIdsContext.Provider>
              </LiveElapsedContext.Provider>
            </GameActionsContext.Provider>
          </GameCardActionsContext.Provider>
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

/** Narrow selector: returns the list of running game ids without subscribing to full games array changes. */
export function useRunningGames(): string[] {
  const { runningGameIds } = useGames();
  return runningGameIds;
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
