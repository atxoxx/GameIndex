import {
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useGames } from "./GameContext";
import { useToast } from "./ToastContext";
import { useLanguage } from "./LanguageContext";
import type {
  Game,
  GameAchievementData,
  Achievement,
  AchievementLink,
  AchievementOverview,
  AchievementSummary,
  AchievementMonthlyPoint,
  AchievementUnlockRecord,
  AchievementCompletionEntry,
  AchievementLibraryStats,
  AchievementSyncTarget,
  RetroSettings,
  RetroSettingsUpdate,
  RaConsole,
  RaSearchResult,
  SteamSearchResult,
  ManualUnlock,
  BatchSyncResult,
} from "../types/game";
import type { SteamSession } from "../types/steam";
import { afterShellRevealed } from "../utils/reveal";
import { putAchievementDetail } from "./achievementDetailCache";

// ── Settings persistence ────────────────────────────────────────────────

export interface AchievementSettings {
  /** Auto-sync achievements when Steam library syncs. */
  autoSyncOnSteamSync: boolean;
  /** Show descriptions for locked achievements (vs "Hidden achievement"). */
  showLockedDescriptions: boolean;
  /** Show toast when a newly-unlocked achievement is detected. */
  notifyOnUnlock: boolean;
  /**
   * Track achievements for cracked / downloaded (non-Steam) games by
   * watching local crack/emulator achievement files. Mirrored to the
   * Rust background watcher.
   */
  localAchievementsEnabled: boolean;
}

const DEFAULT_SETTINGS: AchievementSettings = {
  autoSyncOnSteamSync: true,
  showLockedDescriptions: true,
  notifyOnUnlock: true,
  localAchievementsEnabled: true,
};

const SETTINGS_KEY = "gamelib-achievement-settings";

function loadSettings(): AchievementSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(s: AchievementSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

// ── Context type ────────────────────────────────────────────────────────

export interface AchievementOverviewContextValue {
  /**
   * Backend-computed cross-game overview: compact per-game summaries plus
   * the bounded showcase lists (recent/rarest unlocks, perfect/
   * near-completion, monthly activity). `null` until the first load.
   */
  overview: AchievementOverview | null;
  /** Convenience view of `overview.summaries` (empty until loaded). */
  summaries: Record<string, AchievementSummary>;
  /** Library-wide aggregates (null until loaded). */
  stats: AchievementLibraryStats | null;
  /** Monthly unlock activity, oldest first. */
  monthly: AchievementMonthlyPoint[];
  /** Newest unlocks across the library. */
  recentUnlocks: AchievementUnlockRecord[];
  /** Rarest unlocked achievements across the library. */
  rarestUnlocks: AchievementUnlockRecord[];
  /** Games at 100% completion, most recently completed first. */
  perfectGames: AchievementCompletionEntry[];
  /** Games at 50–99% completion, highest percentage first. */
  nearCompletion: AchievementCompletionEntry[];
  /** Synchronous summary lookup for a single game (null when uncached). */
  getAchievementSummary: (gameId: string) => AchievementSummary | null;
  /** Re-fetch the cross-game overview (after syncs, clears, etc.). */
  refreshOverview: () => Promise<void>;
}

export interface AchievementDetailsContextValue {
  /**
   * Full achievement payload for a single game, or `null` until it has
   * been loaded via `loadGameAchievements`. Only the detail surfaces that
   * render the achievement list need this.
   */
  getGameAchievements: (gameId: string) => GameAchievementData | null;
  /** Lazily fetch + cache one game's full achievement payload. */
  loadGameAchievements: (gameId: string) => Promise<GameAchievementData | null>;
  /** Per-game source identities (`achievement_links` table), keyed by game ID. */
  links: Record<string, AchievementLink[]>;
}

export interface AchievementSyncContextValue {
  /** Whether a sync operation is in progress. */
  isSyncing: boolean;
  /** Progress of a bulk sync operation. */
  syncProgress: { current: number; total: number } | null;
  /** Achievement settings. */
  settings: AchievementSettings;
  /** Update achievement settings. */
  updateSettings: (updates: Partial<AchievementSettings>) => void;
}

export interface AchievementActionsContextValue {
  /** Fetch achievements for a single game from Steam and update the cache. */
  syncGameAchievements: (gameId: string, steamAppId: number) => Promise<void>;
  /**
   * Sync achievements for a single game from local crack/emulator files.
   * Works for non-Steam / cracked games.
   * An optional `steamAppId` override is used when the game row doesn't
   * yet have one persisted.
   */
  syncLocalAchievements: (gameId: string, steamAppId?: number) => Promise<void>;
  /** Bulk-sync achievements for all Steam games in the library. */
  syncAllAchievements: (games: Game[]) => Promise<number>;
  /** Clear the entire achievements cache. */
  clearCache: () => Promise<void>;
  /** Reload the cross-game overview and drop cached per-game details. */
  reloadCache: () => Promise<void>;
  /** Re-fetch the achievement-links map after any link-mutating call. */
  refreshLinks: () => Promise<void>;
  /** Sync a game's achievements from RetroAchievements and update the cache. */
  syncRetroAchievements: (gameId: string) => Promise<GameAchievementData>;
  /** Sync a game's manually-tracked achievements (Steam schema + local unlocks). */
  syncManualAchievements: (gameId: string) => Promise<GameAchievementData>;
  /** Batch-sync achievements from GOG; applies each success and returns per-game results. */
  syncGogAchievements: (targets: AchievementSyncTarget[]) => Promise<BatchSyncResult[]>;
  /** Batch-sync achievements from Epic; applies each success and returns per-game results. */
  syncEpicAchievements: (targets: AchievementSyncTarget[]) => Promise<BatchSyncResult[]>;
  /** Persist manual unlock state for a game and refresh its cached payload. */
  saveManualUnlocks: (
    gameId: string,
    unlocks: ManualUnlock[]
  ) => Promise<GameAchievementData>;
  /** Set (or clear) the forced RetroAchievements game id for a game. */
  setForcedRaGameId: (
    gameId: string,
    raGameId: number | null
  ) => Promise<AchievementLink>;
  /** Create or update the manual Steam link for a game. */
  createManualLink: (
    gameId: string,
    appid: number,
    name?: string
  ) => Promise<AchievementLink>;
  /** Remove the manual Steam link for a game. */
  removeManualLink: (gameId: string) => Promise<void>;
  /** Search the Steam Store for manual-link candidates. */
  searchManualSteam: (query: string) => Promise<SteamSearchResult[]>;
  /** Fetch the public Steam achievement schema for an appid (no unlock state). */
  fetchManualSchema: (appid: number) => Promise<Achievement[]>;
  /** Read RetroAchievements settings (credentials masked). */
  getRetroSettings: () => Promise<RetroSettings>;
  /** Persist RetroAchievements settings (only provided fields are touched). */
  saveRetroSettings: (partial: RetroSettingsUpdate) => Promise<void>;
  /** List RetroAchievements consoles for the settings picker. */
  getRetroConsoles: () => Promise<RaConsole[]>;
  /** Search a console's RA game list. */
  searchRetroGames: (
    consoleId: number,
    query: string
  ) => Promise<RaSearchResult[]>;
}

interface AchievementContextType
  extends AchievementOverviewContextValue,
    AchievementDetailsContextValue,
    AchievementSyncContextValue,
    AchievementActionsContextValue {}

interface AchievementCacheEntry {
  gameId: string;
  data: GameAchievementData;
}

const EMPTY_SUMMARIES: Record<string, AchievementSummary> = {};
const EMPTY_MONTHLY: AchievementMonthlyPoint[] = [];
const EMPTY_UNLOCKS: AchievementUnlockRecord[] = [];
const EMPTY_COMPLETIONS: AchievementCompletionEntry[] = [];

const AchievementOverviewContext = createPersistentContext<AchievementOverviewContextValue | null>(
  "__gamelib_achievement_overview_context__",
  null,
);
const AchievementDetailsContext = createPersistentContext<AchievementDetailsContextValue | null>(
  "__gamelib_achievement_details_context__",
  null,
);
const AchievementSyncContext = createPersistentContext<AchievementSyncContextValue | null>(
  "__gamelib_achievement_sync_context__",
  null,
);
const AchievementActionsContext = createPersistentContext<AchievementActionsContextValue | null>(
  "__gamelib_achievement_actions_context__",
  null,
);

// ── Provider ────────────────────────────────────────────────────────────

export function AchievementProvider({ children }: { children: ReactNode }) {
  // Cross-game overview (small: summaries + bounded showcase lists). This
  // is the only achievement state loaded at startup — the full per-game
  // arrays live in `details` and are fetched on demand.
  const [overview, setOverview] = useState<AchievementOverview | null>(null);

  // Lazily-populated full per-game payloads, keyed by game id. Only the
  // detail surfaces that render the achievement list populate this.
  const [details, setDetails] = useState<Record<string, GameAchievementData>>({});
  const detailsRef = useRef(details);
  // Game ids with an in-flight `get_achievements_for_game` request.
  const inFlightRef = useRef<Set<string>>(new Set());

  const [isSyncing, setIsSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [settings, setSettings] = useState<AchievementSettings>(loadSettings);
  // Per-game source identities (`achievement_links` table). The backend
  // is the source of truth; the frontend only reads the map back and
  // refreshes it after link-mutating calls.
  const [links, setLinks] = useState<Record<string, AchievementLink[]>>({});

  // Serialize per-game writes so two overlapping syncs for the same game
  // can't interleave and let an older payload win.
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  // Whether a bulk sync owns the in-memory overview. reloadCache defers
  // while true so the disk snapshot can't clobber games synced since the
  // last refresh.
  const isSyncingRef = useRef(false);
  const reloadQueuedRef = useRef(false);

  const refreshOverview = useCallback(async () => {
    try {
      const next = await invoke<AchievementOverview>("get_achievement_overview");
      setOverview(next);
    } catch (err) {
      console.warn("[AchievementContext] Failed to load overview:", err);
    }
  }, []);

  // Load the cross-game overview only after the shell is revealed. Even the
  // compact overview parses every cached payload server-side, so running it
  // during boot would compete with the library read the reveal waits on.
  // `afterShellRevealed` retains the idle timeout fallback and cancellation.
  useEffect(() => {
    return afterShellRevealed(() => {
      void refreshOverview();
    }, 2500);
  }, [refreshOverview]);

  // The summary getter reads through a ref so its identity stays stable:
  // keying it on the whole `overview` object would mint a new callback on
  // every refresh. This is safe here (unlike `getGameAchievements` below,
  // whose identity is the details value's only change signal) because the
  // overview value still changes whenever `overview` itself changes.
  const overviewRef = useRef(overview);
  overviewRef.current = overview;

  const getAchievementSummary = useCallback(
    (gameId: string): AchievementSummary | null => overviewRef.current?.summaries[gameId] ?? null,
    []
  );

  // NOTE: intentionally keyed on `details`. `getGameAchievements` is read
  // during render by detail surfaces, and its changing identity is the
  // only signal that a lazily-loaded payload has landed — stabilizing it
  // via `detailsRef` would leave mounted tabs showing stale data.
  const getGameAchievements = useCallback(
    (gameId: string): GameAchievementData | null => details[gameId] ?? null,
    [details]
  );

  const loadGameAchievements = useCallback(
    async (gameId: string): Promise<GameAchievementData | null> => {
      const cached = detailsRef.current[gameId];
      if (cached) return cached;
      if (inFlightRef.current.has(gameId)) return null;
      inFlightRef.current.add(gameId);
      try {
        const raw = await invoke<GameAchievementData | null>(
          "get_achievements_for_game",
          { gameId }
        );
        if (raw) {
          detailsRef.current = putAchievementDetail(detailsRef.current, gameId, raw);
          setDetails(detailsRef.current);
          return raw;
        }
        return null;
      } catch (err) {
        console.warn(
          `[AchievementContext] Failed to load achievements for ${gameId}:`,
          err
        );
        return null;
      } finally {
        inFlightRef.current.delete(gameId);
      }
    },
    []
  );

  const cacheGames = useCallback((entries: AchievementCacheEntry[]) => {
    if (entries.length === 0) return;
    // Bounded: a whole-library sync must not pin every game's payload in
    // memory. The backend holds the durable copy.
    let next = detailsRef.current;
    for (const { gameId, data } of entries) {
      next = putAchievementDetail(next, gameId, data);
    }
    detailsRef.current = next;
    setDetails(next);
  }, []);

  /** Persist one game's payload and mirror it into the in-memory detail map. */
  const persistGame = useCallback((gameId: string, data: GameAchievementData) => {
    cacheGames([{ gameId, data }]);
    const snapshot = JSON.stringify(data);
    saveChainRef.current = saveChainRef.current.then(async () => {
      try {
        await invoke("save_achievement", { gameId, data: snapshot });
      } catch (err) {
        console.warn("[AchievementContext] Failed to save achievements:", err);
      }
    });
    return saveChainRef.current;
  }, [cacheGames]);

  /** Commit a bounded group of payloads atomically, in save-chain order. */
  const persistGames = useCallback((entries: AchievementCacheEntry[]) => {
    if (entries.length === 0) return Promise.resolve();
    cacheGames(entries);
    const payloads = entries.map(({ gameId, data }) => ({
      gameId,
      data: JSON.stringify(data),
    }));
    saveChainRef.current = saveChainRef.current.then(async () => {
      try {
        await invoke<number>("save_achievements_batch", { entries: payloads });
      } catch (err) {
        console.warn("[AchievementContext] Failed to save achievement batch:", err);
      }
    });
    return saveChainRef.current;
  }, [cacheGames]);

  const clearCache = useCallback(async () => {
    detailsRef.current = {};
    setDetails({});
    try {
      await invoke("clear_achievements_cache");
    } catch (err) {
      console.warn("[AchievementContext] Failed to clear cache:", err);
    }
    await refreshOverview();
  }, [refreshOverview]);

  const reloadCache = useCallback(async () => {
    // A bulk sync owns the in-memory overview: loading now would clobber
    // games synced since the last refresh. Defer until the loop ends.
    if (isSyncingRef.current) {
      reloadQueuedRef.current = true;
      return;
    }
    detailsRef.current = {};
    setDetails({});
    await refreshOverview();
  }, [refreshOverview]);

  const getSteamSession = useCallback(async () => {
    // Probe the OS keychain first — it owns the verified session blob.
    try {
      const session = await invoke<SteamSession | null>("steam_get_session");
      if (session) return session;
    } catch {
      // fall through to the recovery path below
    }

    // The OS keychain occasionally loses entries across reboots (Windows
    // Credential Manager after OS upgrades, Secret Service daemon
    // hiccups on Linux). SettingsPage auto-reconnects from the
    // localStorage-persisted inputs when it mounts; mirror that recovery
    // here so achievement syncs heal themselves too instead of failing
    // with "Not connected to Steam" while the user is actually connected.
    // `steam_connect` re-validates the pair and rewrites the keychain
    // entry, so subsequent calls hit the fast path again.
    const apiKey = localStorage.getItem("gamelib-steam-apikey")?.trim();
    const steamId = localStorage.getItem("gamelib-steam-steamid")?.trim();
    if (!apiKey || !steamId) return null;
    try {
      return await invoke<SteamSession>("steam_connect", { apiKey, steamId });
    } catch {
      return null;
    }
  }, []);

  const syncGameAchievements = useCallback(
    async (gameId: string, steamAppId: number) => {
      const session = await getSteamSession();
      if (!session) {
        throw new Error("Not connected to Steam. Please log in via Settings.");
      }

      const data: GameAchievementData = await invoke("fetch_achievements", {
        steamAppId,
        steamId: session.steamId,
        apiToken: session.apiKey,
      });

      data.lastSynced = Date.now();
      await persistGame(gameId, data);
      await refreshOverview();
    },
    [getSteamSession, persistGame, refreshOverview]
  );

  // How often the bulk loop flushes to disk. Each flush is one transactional
  // batch command, and the overview refreshes once per batch rather than
  // re-parsing the entire cache after every game.
  const SAVE_EVERY_N_GAMES = 10;

  const syncAllAchievements = useCallback(
    async (games: Game[]) => {
      const steamGames = games.filter((g) => g.steamAppId && g.platform === "Steam");
      if (steamGames.length === 0) return 0;

      const session = await getSteamSession();
      if (!session) {
        throw new Error("Not connected to Steam. Please log in via Settings.");
      }

      setIsSyncing(true);
      isSyncingRef.current = true;
      setSyncProgress({ current: 0, total: steamGames.length });

      let syncedCount = 0;

      try {
        let current = 0;
        let pending: AchievementCacheEntry[] = [];

        for (const game of steamGames) {
          try {
            const data: GameAchievementData = await invoke("fetch_achievements", {
              steamAppId: game.steamAppId!,
              steamId: session.steamId,
              apiToken: session.apiKey,
            });
            data.lastSynced = Date.now();
            pending.push({ gameId: game.id, data });
            syncedCount += 1;
          } catch (err) {
            console.warn(
              `[AchievementContext] Failed to sync ${game.name}:`,
              err
            );
          }
          current++;
          setSyncProgress({ current, total: steamGames.length });

          // Commit successful payloads in bounded atomic batches so an app
          // reload mid-sync still sees everything flushed so far.
          if (current % SAVE_EVERY_N_GAMES === 0) {
            await persistGames(pending);
            pending = [];
            await refreshOverview();
          }

          // Rate limit: Steam API allows ~100k/day but can 429 on bursts.
          // 300ms between requests ≈ 3.3 req/s — well within limits.
          if (current < steamGames.length) {
            await new Promise((r) => setTimeout(r, 300));
          }
        }

        await persistGames(pending);
        // Final refresh — always reflects the tail of the loop.
        await refreshOverview();
      } finally {
        setIsSyncing(false);
        isSyncingRef.current = false;
        setSyncProgress(null);
        // reloadCache calls that arrived mid-run (e.g. an
        // `achievements-updated` event) were deferred because the bulk
        // loop owns the in-memory overview; run them now.
        if (reloadQueuedRef.current) {
          reloadQueuedRef.current = false;
          await reloadCache();
        }
      }
      return syncedCount;
    },
    [getSteamSession, persistGames, refreshOverview, reloadCache]
  );

  const { showToast } = useToast();
  const { t } = useLanguage();
  // Latest translator behind a ref so the `achievement-unlocked` listener
  // below subscribes once instead of tearing down/re-subscribing (and
  // potentially missing an unlock in the gap) on every language switch.
  const tRef = useRef(t);
  tRef.current = t;

  const syncLocalAchievements = useCallback(
    async (gameId: string, steamAppId?: number) => {
      const data: GameAchievementData = await invoke("sync_local_achievements", {
        gameId,
        steamAppId: steamAppId ?? null,
      });
      data.lastSynced = Date.now();
      await persistGame(gameId, data);
      await refreshOverview();
    },
    [persistGame, refreshOverview]
  );

  // ── Multi-source sync helper ──────────────────────────────────────────

  // Generic "apply a freshly synced payload" step shared by every
  // non-Steam source (retro / manual / gog / epic). Mirrors the Steam
  // path: stamp the sync time, mirror into the detail map, persist the
  // one row, then refresh the cross-game overview.
  const applySynced = useCallback(
    async (gameId: string, data: GameAchievementData): Promise<void> => {
      data.lastSynced = Date.now();
      await persistGame(gameId, data);
      await refreshOverview();
    },
    [persistGame, refreshOverview]
  );

  const applySyncedBatch = useCallback(
    async (entries: AchievementCacheEntry[]): Promise<void> => {
      if (entries.length === 0) return;
      for (const { data } of entries) data.lastSynced = Date.now();
      await persistGames(entries);
      await refreshOverview();
    },
    [persistGames, refreshOverview]
  );

  // ── Achievement links ─────────────────────────────────────────────────

  const loadLinks = useCallback(async () => {
    try {
      const data: Record<string, AchievementLink[]> = await invoke(
        "achievement_links_list"
      );
      setLinks(data ?? {});
    } catch (err) {
      console.warn(
        "[AchievementContext] Failed to load achievement links:",
        err
      );
    }
  }, []);

  // Re-fetch the link map after any link-mutating call (create / remove
  // / force) so consumers always see fresh source identities.
  const refreshLinks = useCallback(async () => {
    await loadLinks();
  }, [loadLinks]);

  // Load the achievement-links map from disk after the shell is revealed:
  // consumers (e.g. per-game source pickers) can read links as soon as they
  // exist, and the read is only needed by detail surfaces. Keeping its IPC
  // behind reveal prevents it from competing with the boot library read; the
  // map is empty until then, exactly as it was before the first response.
  useEffect(() => {
    return afterShellRevealed(() => {
      void loadLinks();
    }, 2500);
  }, [loadLinks]);

  // ── RetroAchievements ─────────────────────────────────────────────────

  const syncRetroAchievements = useCallback(
    async (gameId: string): Promise<GameAchievementData> => {
      const data: GameAchievementData = await invoke("retro_sync_game", {
        gameId,
      });
      await applySynced(gameId, data);
      return data;
    },
    [applySynced]
  );

  const setForcedRaGameId = useCallback(
    async (
      gameId: string,
      raGameId: number | null
    ): Promise<AchievementLink> => {
      const link: AchievementLink = await invoke("retro_set_forced_game_id", {
        gameId,
        raGameId,
      });
      await refreshLinks();
      return link;
    },
    [refreshLinks]
  );

  const getRetroSettings = useCallback(async (): Promise<RetroSettings> => {
    return invoke("retro_get_settings");
  }, []);

  const saveRetroSettings = useCallback(
    async (partial: RetroSettingsUpdate) => {
      // Send only the fields the caller provided (undefined keys would
      // otherwise be ambiguous on the wire); each maps 1:1 to a Rust arg.
      const args: Record<string, unknown> = {};
      if (partial.username !== undefined) args.username = partial.username;
      if (partial.apiKey !== undefined) args.apiKey = partial.apiKey;
      if (partial.consoleMap !== undefined) args.consoleMap = partial.consoleMap;
      if (partial.enabled !== undefined) args.enabled = partial.enabled;
      await invoke("retro_save_settings", args);
    },
    []
  );

  const getRetroConsoles = useCallback(async (): Promise<RaConsole[]> => {
    return invoke("retro_get_consoles");
  }, []);

  const searchRetroGames = useCallback(
    async (consoleId: number, query: string): Promise<RaSearchResult[]> => {
      return invoke("retro_search_games", { consoleId, query });
    },
    []
  );

  // ── Manual (Steam-schema-backed) ──────────────────────────────────────

  const syncManualAchievements = useCallback(
    async (gameId: string): Promise<GameAchievementData> => {
      const data: GameAchievementData = await invoke("manual_sync", {
        gameId,
      });
      await applySynced(gameId, data);
      return data;
    },
    [applySynced]
  );

  const saveManualUnlocks = useCallback(
    async (
      gameId: string,
      unlocks: ManualUnlock[]
    ): Promise<GameAchievementData> => {
      const data: GameAchievementData = await invoke("manual_save_unlocks", {
        gameId,
        unlocks,
      });
      await applySynced(gameId, data);
      return data;
    },
    [applySynced]
  );

  const createManualLink = useCallback(
    async (
      gameId: string,
      appid: number,
      name?: string
    ): Promise<AchievementLink> => {
      const link: AchievementLink = await invoke("manual_link_create", {
        gameId,
        appid,
        name: name ?? null,
      });
      await refreshLinks();
      return link;
    },
    [refreshLinks]
  );

  const removeManualLink = useCallback(async (gameId: string) => {
    await invoke("manual_link_remove", { gameId });
    await refreshLinks();
  }, [refreshLinks]);

  const searchManualSteam = useCallback(
    async (query: string): Promise<SteamSearchResult[]> => {
      return invoke("manual_search_steam", { query });
    },
    []
  );

  const fetchManualSchema = useCallback(
    async (appid: number): Promise<Achievement[]> => {
      return invoke("manual_fetch_schema", { appid });
    },
    []
  );

  // ── GOG / Epic batch sync ─────────────────────────────────────────────

  const syncGogAchievements = useCallback(
    async (targets: AchievementSyncTarget[]): Promise<BatchSyncResult[]> => {
      const results: BatchSyncResult[] = await invoke("gog_fetch_achievements", {
        games: targets,
      });
      const successes: AchievementCacheEntry[] = [];
      for (const result of results) {
        // A success row carries data; a soft note or hard error doesn't.
        if (result.data) {
          successes.push({ gameId: result.gameId, data: result.data });
        }
      }
      await applySyncedBatch(successes);
      return results;
    },
    [applySyncedBatch]
  );

  const syncEpicAchievements = useCallback(
    async (targets: AchievementSyncTarget[]): Promise<BatchSyncResult[]> => {
      const results: BatchSyncResult[] = await invoke(
        "epic_fetch_achievements",
        { games: targets }
      );
      const successes: AchievementCacheEntry[] = [];
      for (const result of results) {
        if (result.data) {
          successes.push({ gameId: result.gameId, data: result.data });
        }
      }
      await applySyncedBatch(successes);
      return results;
    },
    [applySyncedBatch]
  );

  const updateSettings = useCallback(
    (updates: Partial<AchievementSettings>) => {
      setSettings((prev) => {
        const next = { ...prev, ...updates };
        saveSettings(next);
        // Mirror the local-achievement toggle to the Rust watcher.
        if (
          updates.localAchievementsEnabled !== undefined &&
          updates.localAchievementsEnabled !== prev.localAchievementsEnabled
        ) {
          invoke("set_local_achievements_enabled", {
            enabled: updates.localAchievementsEnabled,
          }).catch((err) =>
            console.warn(
              "[AchievementContext] Failed to set local achievements flag:",
              err
            )
          );
        }
        return next;
      });
    },
    []
  );

  // Listen for game-exited events to automatically sync achievements for that game
  const { games } = useGames();
  const gamesRef = useRef(games);
  useEffect(() => {
    gamesRef.current = games;
  }, [games]);

  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    const unlisten = listen<{ gameId: string }>("game-exited", async (event) => {
      const { gameId } = event.payload;
      const game = gamesRef.current.find((g) => g.id === gameId);
      if (!game) return;

      // Owned Steam games → authoritative Steam Web API sync. Gated by
      // the auto-sync setting: users who disabled it skip the Steam Web
      // API call entirely (avoids wasted requests / 429s on short
      // sessions).
      if (
        game.steamAppId &&
        game.platform === "Steam" &&
        settingsRef.current.autoSyncOnSteamSync
      ) {
        try {
          await syncGameAchievements(game.id, game.steamAppId);
          console.log(`[AchievementContext] Auto-synced Steam achievements for ${game.name} on exit`);
        } catch (err) {
          console.warn(`[AchievementContext] Failed to auto-sync Steam achievements on exit for ${game.name}:`, err);
        }
      }

      // Non-Steam games with a Steam AppID (cracked / downloaded) → scan
      // local crack/emulator achievement files. Owned Steam games are
      // covered by the authoritative Steam sync above.
      if (
        game.steamAppId &&
        game.platform !== "Steam" &&
        settingsRef.current.localAchievementsEnabled
      ) {
        try {
          await syncLocalAchievements(game.id);
          console.log(`[AchievementContext] Synced local achievements for ${game.name} on exit`);
        } catch (err) {
          console.warn(`[AchievementContext] Failed to sync local achievements on exit for ${game.name}:`, err);
        }
      }
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [syncGameAchievements, syncLocalAchievements]);

  // Backend watcher events: refresh the overview, and toast on
  // newly-unlocked achievements.
  useEffect(() => {
    const unlistenUpdated = listen<{ gameId: string }>(
      "achievements-updated",
      () => {
        reloadCache();
      }
    );
    const unlistenUnlocked = listen<{
      gameId: string;
      gameName: string;
      achievements: { displayName: string; icon: string; isRare: boolean }[];
    }>("achievement-unlocked", (event) => {
      if (!settingsRef.current.notifyOnUnlock) return;
      const { gameName, achievements } = event.payload;
      if (!achievements?.length) return;
      const label =
        achievements.length === 1
          ? tRef.current("achievementsTab.unlockedSingular", { name: achievements[0].displayName, game: gameName })
          : tRef.current("achievementsTab.unlockedPlural", { count: achievements.length, game: gameName });
      showToast(label, "success");
    });

    return () => {
      unlistenUpdated.then((fn) => fn());
      unlistenUnlocked.then((fn) => fn());
    };
  }, [reloadCache, showToast]);

  // Push the persisted local-achievement toggle to the backend watcher after
  // the shell is revealed so the two stay in sync across restarts. It is a
  // durable boot-only write; user-triggered setting updates still invoke the
  // backend immediately from `updateSettings`.
  useEffect(() => {
    return afterShellRevealed(() => {
      invoke("set_local_achievements_enabled", {
        enabled: settingsRef.current.localAchievementsEnabled,
      }).catch(() => {});
    }, 2500);
    // Run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const summaries = overview?.summaries ?? EMPTY_SUMMARIES;
  const stats = overview?.stats ?? null;
  const monthly = overview?.monthly ?? EMPTY_MONTHLY;
  const recentUnlocks = overview?.recentUnlocks ?? EMPTY_UNLOCKS;
  const rarestUnlocks = overview?.rarestUnlocks ?? EMPTY_UNLOCKS;
  const perfectGames = overview?.perfectGames ?? EMPTY_COMPLETIONS;
  const nearCompletion = overview?.nearCompletion ?? EMPTY_COMPLETIONS;

  const overviewValue = useMemo<AchievementOverviewContextValue>(() => ({
    overview,
    summaries,
    stats,
    monthly,
    recentUnlocks,
    rarestUnlocks,
    perfectGames,
    nearCompletion,
    getAchievementSummary,
    refreshOverview,
  }), [
    overview,
    summaries,
    stats,
    monthly,
    recentUnlocks,
    rarestUnlocks,
    perfectGames,
    nearCompletion,
    getAchievementSummary,
    refreshOverview,
  ]);

  const detailsValue = useMemo<AchievementDetailsContextValue>(() => ({
    getGameAchievements,
    loadGameAchievements,
    links,
  }), [getGameAchievements, loadGameAchievements, links]);

  const syncValue = useMemo<AchievementSyncContextValue>(() => ({
    isSyncing,
    syncProgress,
    settings,
    updateSettings,
  }), [isSyncing, syncProgress, settings, updateSettings]);

  const actionsValue = useMemo<AchievementActionsContextValue>(() => ({
    syncGameAchievements,
    syncLocalAchievements,
    syncAllAchievements,
    clearCache,
    reloadCache,
    refreshLinks,
    syncRetroAchievements,
    syncManualAchievements,
    syncGogAchievements,
    syncEpicAchievements,
    saveManualUnlocks,
    setForcedRaGameId,
    createManualLink,
    removeManualLink,
    searchManualSteam,
    fetchManualSchema,
    getRetroSettings,
    saveRetroSettings,
    getRetroConsoles,
    searchRetroGames,
  }), [
    syncGameAchievements,
    syncLocalAchievements,
    syncAllAchievements,
    clearCache,
    reloadCache,
    refreshLinks,
    syncRetroAchievements,
    syncManualAchievements,
    syncGogAchievements,
    syncEpicAchievements,
    saveManualUnlocks,
    setForcedRaGameId,
    createManualLink,
    removeManualLink,
    searchManualSteam,
    fetchManualSchema,
    getRetroSettings,
    saveRetroSettings,
    getRetroConsoles,
    searchRetroGames,
  ]);

  return (
    <AchievementOverviewContext.Provider value={overviewValue}>
      <AchievementDetailsContext.Provider value={detailsValue}>
        <AchievementSyncContext.Provider value={syncValue}>
          <AchievementActionsContext.Provider value={actionsValue}>
            {children}
          </AchievementActionsContext.Provider>
        </AchievementSyncContext.Provider>
      </AchievementDetailsContext.Provider>
    </AchievementOverviewContext.Provider>
  );
}

/** Compatibility wrapper over all four narrow achievement surfaces. */
export function useAchievements(): AchievementContextType {
  const overview = useContext(AchievementOverviewContext);
  const details = useContext(AchievementDetailsContext);
  const sync = useContext(AchievementSyncContext);
  const actions = useContext(AchievementActionsContext);
  // Memoized so the merged object keeps its identity while none of the
  // four slices change (the hook itself is still called unconditionally).
  const value = useMemo<AchievementContextType | null>(
    () =>
      overview && details && sync && actions
        ? { ...overview, ...details, ...sync, ...actions }
        : null,
    [overview, details, sync, actions],
  );
  if (!value) {
    throw new Error("useAchievements must be used within AchievementProvider");
  }
  return value;
}

/** Compact cross-game overview and showcase lists. */
export function useAchievementOverview(): AchievementOverviewContextValue {
  const ctx = useContext(AchievementOverviewContext);
  if (!ctx) {
    throw new Error("useAchievementOverview must be used within AchievementProvider");
  }
  return ctx;
}

/** Lazily-loaded full payloads and per-game source links. */
export function useAchievementDetails(): AchievementDetailsContextValue {
  const ctx = useContext(AchievementDetailsContext);
  if (!ctx) {
    throw new Error("useAchievementDetails must be used within AchievementProvider");
  }
  return ctx;
}

/** Bulk-sync progress and achievement preferences. */
export function useAchievementSync(): AchievementSyncContextValue {
  const ctx = useContext(AchievementSyncContext);
  if (!ctx) {
    throw new Error("useAchievementSync must be used within AchievementProvider");
  }
  return ctx;
}

/** Stable achievement mutation and provider actions. */
export function useAchievementActions(): AchievementActionsContextValue {
  const ctx = useContext(AchievementActionsContext);
  if (!ctx) {
    throw new Error("useAchievementActions must be used within AchievementProvider");
  }
  return ctx;
}
