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
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useGames } from "./GameContext";
import { afterShellRevealed } from "../utils/reveal";
import { mapDbSessionsCached, type DbSessionRecord } from "./activitySessions";
import type {
  ImportSessionInput,
  ImportSessionsResult,
} from "../utils/activity/importSessions";
import {
  type GameSession,
  type SessionMetrics,
  type PerfSample,
  type ActivityStats,
  type GpuInfo,
  type Game,
  sanitizeSessionMetrics,
} from "../types/game";

interface GameExitEvent {
  gameId: string;
  elapsedSeconds: number;
  metrics?: SessionMetrics;
}

interface StatisticsGame {
  id: string;
  name: string;
  platform: string;
  genres: string[];
}

export interface ActivitySessionsContextValue {
  sessions: GameSession[];
  getGameSessions: (gameId: string) => GameSession[];
  /** Ensure per-sample telemetry is loaded into `sessions[].metrics.samples`
   *  for the given session ids, fetching only the ids not yet hydrated and
   *  coalescing concurrent requests. The boot-time `get_sessions` list ships
   *  compact summaries (no `samples`) to keep the resident history small, so
   *  components call this when they actually render a measured curve. */
  ensureSamplesFor: (sessionIds: string[]) => Promise<void>;
}

export interface ActivityHardwareContextValue {
  selectedGpu: GpuInfo | null;
  availableGpus: GpuInfo[];
  /** Total system RAM in GB, queried from the backend on mount. Used to
   *  convert RAM-usage percentages into absolute GB for the charts. Kept in
   *  React state (not localStorage) so the graph data carries no webview
   *  persistence dependency. */
  totalRamGb: number;
  setSelectedGpu: (gpu: GpuInfo | null) => void;
  refreshGpus: () => Promise<void>;
}

export interface ActivityStatsContextValue {
  getAllStats: () => ActivityStats;
  getGameStats: (gameId: string) => ActivityStats;
}

export interface ActivityActionsContextValue {
  recordSession: () => void;
  deleteSession: (sessionId: string) => void;
  /** Remove every session recorded for a game (the dashboard sidebar
   *  entry disappears with them). */
  deleteSessionsForGame: (gameId: string) => void;
  /** Re-link every session recorded for an old gameId to a new gameId & name. */
  relinkSessionsForGame: (
    oldGameId: string,
    newGameId: string,
    newGameName: string
  ) => Promise<number>;
  /** Reload the canonical session list from SQLite. */
  refreshSessions: () => Promise<void>;
  /** Persist sanitized external-history rows via `import_sessions`, then reload. */
  importSessions: (records: ImportSessionInput[]) => Promise<ImportSessionsResult>;
  /** Alias of `importSessions` for additive API naming. */
  addSessions: (records: ImportSessionInput[]) => Promise<ImportSessionsResult>;
}

interface ActivityContextType
  extends ActivitySessionsContextValue,
    ActivityHardwareContextValue,
    ActivityStatsContextValue,
    ActivityActionsContextValue {}

const ActivitySessionsContext = createPersistentContext<ActivitySessionsContextValue | null>(
  "__gamelib_activity_sessions_context__",
  null,
);
const ActivityHardwareContext = createPersistentContext<ActivityHardwareContextValue | null>(
  "__gamelib_activity_hardware_context__",
  null,
);
const ActivityStatsContext = createPersistentContext<ActivityStatsContextValue | null>(
  "__gamelib_activity_stats_context__",
  null,
);
const ActivityActionsContext = createPersistentContext<ActivityActionsContextValue | null>(
  "__gamelib_activity_actions_context__",
  null,
);

/** Stable empty list for games with no recorded sessions. */
const EMPTY_SESSIONS: GameSession[] = [];

/** Keep the stats inputs referentially stable across artwork/metadata patches. */
function useStatisticsGames(games: Game[]): StatisticsGame[] {
  const stableRef = useRef<{ source: Game[]; value: StatisticsGame[] } | null>(null);
  if (!stableRef.current || stableRef.current.source !== games) {
    const projected = games.map((game) => ({
      id: game.id,
      name: game.name,
      platform: game.platform,
      genres: [...(game.genres ?? [])],
    }));
    const current = stableRef.current;
    const previous = current && sameStatisticsGames(current.value, projected)
      ? current.value
      : projected;
    stableRef.current = { source: games, value: previous };
  }
  return stableRef.current.value;
}

function sameStatisticsGames(
  previous: StatisticsGame[] | null,
  next: StatisticsGame[],
): boolean {
  if (!previous || previous.length !== next.length) return false;
  for (let i = 0; i < next.length; i++) {
    const before = previous[i];
    const after = next[i];
    if (
      before.id !== after.id ||
      before.name !== after.name ||
      before.platform !== after.platform ||
      before.genres.length !== after.genres.length ||
      before.genres.some((genre, index) => genre !== after.genres[index])
    ) {
      return false;
    }
  }
  return true;
}


// Import one legacy GameSession (from the old sessions.json / localStorage
// store) into the SQLite sessions table. Best-effort: a failure is logged
// and skipped so one bad row doesn't abort the whole migration.
async function importLegacySession(s: GameSession): Promise<void> {
  const startedAtMs = Date.parse(s.date) - s.durationMin * 60_000;
  const m = s.metrics;
  try {
    await invoke("insert_session", {
      gameId: s.gameId,
      gameName: s.gameName,
      startedAtMs: startedAtMs > 0 ? startedAtMs : Date.parse(s.date),
      elapsedSeconds: s.durationMin * 60,
      avgFps: m?.avgFps ?? null,
      avgCpu: m?.avgCpuUsage ?? null,
      avgGpu: m?.avgGpuUsage ?? null,
      avgRam: m?.avgRamUsage ?? null,
      metricsJson: m ? JSON.stringify(m) : null,
    });
  } catch (e) {
    console.error("Failed to import legacy session:", e);
  }
}

/**
 * Resolve the persisted GPU choice against the cached adapter list.
 *
 * Detection runs after the first idle slice, so starting the selection from
 * localStorage keeps surfaces that read `selectedGpu` (e.g. the game page's
 * system requirements) correct on first paint instead of briefly falling back
 * to the first detected adapter. The post-detection load still refreshes the
 * entry, so a stale cache only lives until the probe finishes.
 */
function readCachedSelectedGpu(): GpuInfo | null {
  try {
    const id = localStorage.getItem("gamelib-selected-gpu");
    if (!id) return null;
    const raw = localStorage.getItem("gamelib-gpus");
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const match = parsed.find(
      (gpu): gpu is GpuInfo =>
        !!gpu && typeof gpu === "object" && (gpu as GpuInfo).id === id,
    );
    return match ?? null;
  } catch {
    return null;
  }
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { games } = useGames();
  const statisticsGames = useStatisticsGames(games);
  const [sessions, setSessions] = useState<GameSession[]>([]);
  const [availableGpus, setAvailableGpus] = useState<GpuInfo[]>([]);
  const [selectedGpu, setSelectedGpu] = useState<GpuInfo | null>(readCachedSelectedGpu);
  const [totalRamGb, setTotalRamGb] = useState<number>(16);
  const initializedRef = useRef(false);
  const reloadSeqRef = useRef(0);
  const importQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Keep a ref to selectedGpu so the event listener always sees the latest value
  const selectedGpuRef = useRef<GpuInfo | null>(null);

  // Session ids whose per-sample telemetry has been lazy-loaded, plus ids with
  // a fetch in flight. The backend strips `samples` from the history list, so
  // `ensureSamplesFor` pulls curves only for the sessions a chart renders.
  const hydratedSamplesRef = useRef<Set<string>>(new Set());
  const pendingSamplesRef = useRef<Set<string>>(new Set());

  // Initialize sessions from SQLite and detect GPUs in an idle slice after
  // the shell is revealed, rather than synchronously on mount. Nothing on the
  // default landing route (library) reads this state, so a large sessions
  // payload parse or slow WMI probe must not delay splash reveal/first paint.
  // `afterShellRevealed` keeps a bounded fallback when reveal never arrives.
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    let cancelled = false;

    // Load the canonical session history from the SQLite `sessions` table
    // (written atomically by the backend's `finish_session` on every game
    // exit). Each session's metrics are sanitized on read so legacy data
    // with poisoned FPS fields (maxFps = u32::MAX from older RTSS builds)
    // doesn't drive the charts into the 0x33/…/0xFF banding.
    //
    // One-time migration: if the DB is empty (fresh install or an upgrade
    // from the old `sessions.json` store), import any legacy history from
    // that file and the old `localStorage["gamelib-sessions"]` copy, then
    // stop touching them. We only import when the DB is empty to avoid
    // duplicating sessions the backend already recorded in parallel.
    const loadSessions = async () => {
      try {
        const records: DbSessionRecord[] = await invoke("get_sessions");
        if (cancelled) return;
        const mapped = mapDbSessionsCached(records);
        if (mapped.length > 0) {
          setSessions(mapped);
          return;
        }
      } catch {
        // DB read failed — fall through to migration / fresh start.
      }
      if (cancelled) return;

      const legacy: GameSession[] = [];
      try {
        const raw = (await invoke<string>("load_sessions")) || "[]";
        if (cancelled) return;
        const parsed: GameSession[] = JSON.parse(raw);
        if (Array.isArray(parsed)) legacy.push(...parsed);
      } catch {
        // Corrupt legacy file — ignore.
      }
      if (cancelled) return;
      if (legacy.length === 0) {
        const ls = localStorage.getItem("gamelib-sessions");
        if (ls) {
          try {
            const parsed: GameSession[] = JSON.parse(ls);
            if (Array.isArray(parsed)) legacy.push(...parsed);
          } catch {
            // Corrupt legacy data — ignore.
          }
        }
      }
      if (legacy.length > 0) {
        for (const s of legacy) {
          if (cancelled) return;
          await importLegacySession(s);
        }
        localStorage.removeItem("gamelib-sessions");
        try {
          const records: DbSessionRecord[] = await invoke("get_sessions");
          if (cancelled) return;
          const mapped = mapDbSessionsCached(records);
          setSessions(mapped);
        } catch {
          // Leave empty if the reload fails.
        }
      }
    };
    const cancelSessionsReveal = afterShellRevealed(() => {
      void loadSessions();
    }, 2500);

    // Load GPUs — try real detection first, fall back to cached data
    const savedGpus = localStorage.getItem("gamelib-gpus");
    let loadedGpus: GpuInfo[] = [];
    const loadGpus = async () => {
      try {
        // Try to detect real GPUs via the Rust backend
        const detected: GpuInfo[] = await invoke("detect_gpus");
        if (cancelled) return;
        if (detected.length > 0) {
          loadedGpus = detected;
          setAvailableGpus(detected);
          localStorage.setItem("gamelib-gpus", JSON.stringify(detected));
        } else if (savedGpus) {
          loadedGpus = JSON.parse(savedGpus);
          setAvailableGpus(loadedGpus);
        }
      } catch {
        if (cancelled) return;
        // Backend unavailable or non-Windows — use cached data
        if (savedGpus) {
          try {
            loadedGpus = JSON.parse(savedGpus);
            setAvailableGpus(loadedGpus);
          } catch {
            // corrupted data, leave empty
          }
        }
      }
      if (cancelled) return;

      // Load selected GPU after GPUs are available
      const savedGpuId = localStorage.getItem("gamelib-selected-gpu");
      if (savedGpuId && loadedGpus.length > 0) {
        const found = loadedGpus.find((g) => g.id === savedGpuId);
        if (found) {
          setSelectedGpu(found);
          selectedGpuRef.current = found;
        }
      }

      // Query total system RAM and hold it in React state (no localStorage).
      try {
        const totalRamGbResult = await invoke("get_system_ram_gb");
        if (!cancelled && typeof totalRamGbResult === "number" && totalRamGbResult > 0) {
          setTotalRamGb(totalRamGbResult);
        }
      } catch (e) {
        if (!cancelled) console.error("Failed to query total RAM from backend", e);
      }
    };
    const cancelGpusReveal = afterShellRevealed(() => {
      void loadGpus();
    }, 2500);

    return () => {
      cancelled = true;
      cancelSessionsReveal();
      cancelGpusReveal();
      // Allow StrictMode's setup/cleanup/setup cycle to schedule again.
      initializedRef.current = false;
    };
  }, []);

  // Sync selectedGpu to ref
  useEffect(() => {
    selectedGpuRef.current = selectedGpu;
  }, [selectedGpu]);

  // Reload the canonical session history from SQLite. The backend's
  // `finish_session` has already committed the new row before the
  // `game-exited` event fires, so a reload picks it up atomically —
  // no client-side JSON write, no risk of a truncated file.
  const reloadSessions = useCallback(async () => {
    const requestId = ++reloadSeqRef.current;
    try {
      const records: DbSessionRecord[] = await invoke("get_sessions");
      // A newer reload or optimistic mutation superseded this response.
      if (requestId !== reloadSeqRef.current) return;
      const mapped = mapDbSessionsCached(records);
      // Fresh rows are summaries — drop the hydration marks so any visible
      // chart re-fetches its samples against the new history.
      hydratedSamplesRef.current.clear();
      setSessions(mapped);
    } catch (e) {
      if (requestId === reloadSeqRef.current) console.error("Failed to reload sessions:", e);
    }
  }, []);

  const recordSession = useCallback(async () => {
    // The backend is the sole writer; just refresh from the DB.
    await reloadSessions();
  }, [reloadSessions]);

  // Lazy-load per-session telemetry. Batches the missing ids into a single
  // IPC call, dedupes ids already hydrated or in flight, and merges the
  // curves back into the matching sessions so existing chart code that reads
  // `session.metrics.samples` keeps working unchanged.
  const ensureSamplesFor = useCallback(async (sessionIds: string[]) => {
    const wanted = Array.from(new Set(sessionIds)).filter(
      (id) =>
        id &&
        !hydratedSamplesRef.current.has(id) &&
        !pendingSamplesRef.current.has(id)
    );
    if (wanted.length === 0) return;

    const numericIds = wanted
      .map((id) => Number(id))
      .filter((n) => Number.isFinite(n));
    if (numericIds.length === 0) return;

    for (const id of wanted) pendingSamplesRef.current.add(id);
    try {
      const rows = await invoke<{ id: number; samples: PerfSample[] }[]>(
        "get_session_samples",
        { ids: numericIds }
      );
      const byId = new Map<number, PerfSample[]>();
      for (const row of rows) byId.set(row.id, row.samples);
      for (const id of wanted) hydratedSamplesRef.current.add(id);

      if (byId.size > 0) {
        setSessions((prev) => {
          let next: GameSession[] | null = null;
          for (let i = 0; i < prev.length; i++) {
            const s = prev[i];
            const samples = byId.get(Number(s.id));
            if (!samples || !s.metrics) continue;
            next ??= prev.slice();
            next[i] = { ...s, metrics: sanitizeSessionMetrics({ ...s.metrics, samples }) };
          }
          // No live session matched the fetched rows: keep the previous
          // array identity rather than republishing an equal history.
          return next ?? prev;
        });
      }
    } catch (e) {
      console.error("Failed to load session samples:", e);
    } finally {
      for (const id of wanted) pendingSamplesRef.current.delete(id);
    }
  }, []);

  // ─── Refs for the game-exited listener ──────────────────────────────────
  // The Tauri event listener subscribes once on mount. Using refs ensures
  // the callback always reads the latest `games` array and `recordSession`
  // without tearing down / re-subscribing on every state change. This
  // eliminates the race condition where events were lost in the gap between
  // unsubscribe and re-subscribe — critical for Steam games whose watcher
  // thread runs for the entire play session (potentially hours).
  const gamesRef = useRef<StatisticsGame[]>(statisticsGames);
  useEffect(() => { gamesRef.current = statisticsGames; }, [statisticsGames]);

  const recordSessionRef = useRef(recordSession);
  useEffect(() => { recordSessionRef.current = recordSession; }, [recordSession]);

  // ─── Listen for game-exited events to automatically record sessions ──────
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listen<GameExitEvent>("game-exited", (event) => {
      const { gameId, elapsedSeconds } = event.payload;
      const game = gamesRef.current.find((g) => g.id === gameId);
      if (!game) return;

      const durationMin = Math.round(elapsedSeconds / 60);
      if (durationMin < 1) return; // Ignore sessions shorter than 1 minute

      recordSessionRef.current();
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error) => {
        console.error("Failed to listen for game-exited events:", error);
      });
    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Subscribe once — refs keep values fresh

  const deleteSession = useCallback(
    async (sessionId: string) => {
      // Optimistic local removal; reconcile from the DB.
      reloadSeqRef.current += 1;
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      try {
        const id = parseInt(sessionId, 10);
        if (!Number.isNaN(id)) {
          await invoke("delete_session", { id });
        }
      } catch (e) {
        console.error("Failed to delete session:", e);
        // Reconcile so the UI reflects the real DB state.
        await reloadSessions();
      }
    },
    [reloadSessions]
  );

  const deleteSessionsForGame = useCallback(
    async (gameId: string) => {
      // Optimistic local removal; reconcile from the DB.
      reloadSeqRef.current += 1;
      setSessions((prev) => prev.filter((s) => s.gameId !== gameId));
      try {
        await invoke("delete_sessions_for_game", { gameId });
      } catch (e) {
        console.error("Failed to delete sessions for game:", e);
        // Reconcile so the UI reflects the real DB state.
        await reloadSessions();
      }
    },
    [reloadSessions]
  );

  const relinkSessionsForGame = useCallback(
    async (oldGameId: string, newGameId: string, newGameName: string): Promise<number> => {
      // Optimistic local update; reconcile from the DB on failure.
      reloadSeqRef.current += 1;
      setSessions((prev) =>
        prev.map((s) =>
          s.gameId === oldGameId ? { ...s, gameId: newGameId, gameName: newGameName } : s
        )
      );
      try {
        const updated = await invoke<number>("relink_sessions_for_game", {
          oldGameId,
          newGameId,
          newGameName,
        });
        return updated;
      } catch (e) {
        console.error("Failed to relink sessions for game:", e);
        // Reconcile so the UI reflects the real DB state.
        await reloadSessions();
        throw e;
      }
    },
    [reloadSessions]
  );

  const refreshSessions = useCallback(async () => {
    await reloadSessions();
  }, [reloadSessions]);

  const importSessions = useCallback(
    async (records: ImportSessionInput[]): Promise<ImportSessionsResult> => {
      // Serialize overlapping imports so two callers cannot interleave their
      // backend batches / reloads.
      const previous = importQueueRef.current;
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      importQueueRef.current = gate;
      await previous;
      try {
        try {
          const result = await invoke<ImportSessionsResult>("import_sessions", { records });
          await reloadSessions();
          return result;
        } catch (e) {
          console.error("Failed to import sessions:", e);
          await reloadSessions();
          throw e;
        }
      } finally {
        release();
      }
    },
    [reloadSessions]
  );

  const addSessions = importSessions;

  // One bucket per game id, built once per history change. Callers ask for a
  // single game's sessions from a rail / tab, and a linear `sessions.filter`
  // per request became O(games × sessions) on the game page.
  const sessionsByGame = useMemo(() => {
    const map = new Map<string, GameSession[]>();
    for (const session of sessions) {
      const bucket = map.get(session.gameId);
      if (bucket) bucket.push(session);
      else map.set(session.gameId, [session]);
    }
    return map;
  }, [sessions]);

  const getGameSessions = useCallback(
    (gameId: string) => sessionsByGame.get(gameId) ?? EMPTY_SESSIONS,
    [sessionsByGame]
  );

  const handleSetSelectedGpu = useCallback(
    (gpu: GpuInfo | null) => {
      setSelectedGpu(gpu);
      if (gpu) {
        localStorage.setItem("gamelib-selected-gpu", gpu.id);
      } else {
        localStorage.removeItem("gamelib-selected-gpu");
      }
    },
    []
  );

  const refreshGpus = useCallback(async () => {
    try {
      // Invalidate the backend's cached hardware summary first so this is a
      // true re-detection rather than a cached read (e.g. after an eGPU).
      await invoke("refresh_hardware");
      const detected: GpuInfo[] = await invoke("detect_gpus");
      setAvailableGpus(detected);
      localStorage.setItem("gamelib-gpus", JSON.stringify(detected));
    } catch (err) {
      console.error("Failed to refresh GPU list:", err);
    }
  }, []);

  // The generation only changes when session history or the fields used by
  // `computeStats` change. Artwork and other metadata patches produce a new
  // `games` array but reuse the projection above, preserving both callback
  // identity and cached ActivityStats values.
  const statsGeneration = useMemo(
    () => ({ sessions, games: statisticsGames }),
    [sessions, statisticsGames]
  );
  const allStatsCacheRef = useRef<{
    generation: typeof statsGeneration;
    stats: ActivityStats;
  } | null>(null);
  const getAllStats = useCallback((): ActivityStats => {
    const cached = allStatsCacheRef.current;
    if (cached && cached.generation === statsGeneration) {
      return cached.stats;
    }
    const stats = computeStats(sessions, statisticsGames);
    allStatsCacheRef.current = { generation: statsGeneration, stats };
    return stats;
  }, [sessions, statisticsGames, statsGeneration]);

  // Per-game stats cache. Each entry is keyed by the same generation, so a
  // re-render of several campaign rails over the same game reuses one result
  // and a history reload drops every stale entry at once.
  const gameStatsCacheRef = useRef(
    new Map<
      string,
      { generation: typeof statsGeneration; stats: ActivityStats }
    >(),
  );
  const getGameStats = useCallback(
    (gameId: string): ActivityStats => {
      const cache = gameStatsCacheRef.current;
      const entry = cache.get(gameId);
      if (entry && entry.generation === statsGeneration) {
        return entry.stats;
      }
      const stats = computeStats(
        sessionsByGame.get(gameId) ?? EMPTY_SESSIONS,
        statisticsGames
      );
      // Re-insert for LRU order, then evict the oldest beyond the cap. The
      // eviction is unconditional so the map cannot drift past the bound.
      cache.delete(gameId);
      cache.set(gameId, { generation: statsGeneration, stats });
      while (cache.size > 64) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return stats;
    },
    [sessionsByGame, statisticsGames, statsGeneration]
  );

  // Release cached stats — and the generation object they point at, which
  // references the history array — as soon as the history or the statistics
  // projection changes. Without this, the last cache entry would keep the
  // previous (multi-MB) session history alive after `reloadSessions` replaced it.
  useEffect(() => {
    allStatsCacheRef.current = null;
    gameStatsCacheRef.current.clear();
  }, [sessions, statisticsGames]);

  const sessionsValue = useMemo<ActivitySessionsContextValue>(() => ({
    sessions,
    getGameSessions,
    ensureSamplesFor,
  }), [sessions, getGameSessions, ensureSamplesFor]);

  const hardwareValue = useMemo<ActivityHardwareContextValue>(() => ({
    selectedGpu,
    availableGpus,
    totalRamGb,
    setSelectedGpu: handleSetSelectedGpu,
    refreshGpus,
  }), [selectedGpu, availableGpus, totalRamGb, handleSetSelectedGpu, refreshGpus]);

  const statsValue = useMemo<ActivityStatsContextValue>(() => ({
    getAllStats,
    getGameStats,
  }), [getAllStats, getGameStats]);

  const actionsValue = useMemo<ActivityActionsContextValue>(() => ({
    recordSession,
    deleteSession,
    deleteSessionsForGame,
    relinkSessionsForGame,
    refreshSessions,
    importSessions,
    addSessions,
  }), [
    recordSession,
    deleteSession,
    deleteSessionsForGame,
    relinkSessionsForGame,
    refreshSessions,
    importSessions,
    addSessions,
  ]);

  return (
    <ActivitySessionsContext.Provider value={sessionsValue}>
      <ActivityHardwareContext.Provider value={hardwareValue}>
        <ActivityStatsContext.Provider value={statsValue}>
          <ActivityActionsContext.Provider value={actionsValue}>
            {children}
          </ActivityActionsContext.Provider>
        </ActivityStatsContext.Provider>
      </ActivityHardwareContext.Provider>
    </ActivitySessionsContext.Provider>
  );
}

export function useActivity(): ActivityContextType {
  const sessions = useContext(ActivitySessionsContext);
  const hardware = useContext(ActivityHardwareContext);
  const stats = useContext(ActivityStatsContext);
  const actions = useContext(ActivityActionsContext);
  // Memoized so the merged object keeps its identity while none of the
  // four slices change (the hook itself is still called unconditionally).
  const value = useMemo<ActivityContextType | null>(
    () =>
      sessions && hardware && stats && actions
        ? { ...sessions, ...hardware, ...stats, ...actions }
        : null,
    [sessions, hardware, stats, actions],
  );
  if (!value) {
    throw new Error("useActivity must be used within an ActivityProvider");
  }
  return value;
}

/** Non-throwing variant of `useActivity` for surfaces that can render
 *  outside the provider (auxiliary windows, isolated unit tests). Callers
 *  get `null` instead of an exception and fall back to their own data. */
export function useOptionalActivity(): ActivityContextType | null {
  const sessions = useContext(ActivitySessionsContext);
  const hardware = useContext(ActivityHardwareContext);
  const stats = useContext(ActivityStatsContext);
  const actions = useContext(ActivityActionsContext);
  return useMemo<ActivityContextType | null>(
    () =>
      sessions && hardware && stats && actions
        ? { ...sessions, ...hardware, ...stats, ...actions }
        : null,
    [sessions, hardware, stats, actions],
  );
}

/** Session history and lazy per-sample hydration. */
export function useActivitySessions(): ActivitySessionsContextValue {
  const ctx = useContext(ActivitySessionsContext);
  if (!ctx) {
    throw new Error("useActivitySessions must be used within an ActivityProvider");
  }
  return ctx;
}

/** GPU selection/detection and total system RAM. */
export function useActivityHardware(): ActivityHardwareContextValue {
  const ctx = useContext(ActivityHardwareContext);
  if (!ctx) {
    throw new Error("useActivityHardware must be used within an ActivityProvider");
  }
  return ctx;
}

/** Stable aggregate and per-game statistics accessors. */
export function useActivityStats(): ActivityStatsContextValue {
  const ctx = useContext(ActivityStatsContext);
  if (!ctx) {
    throw new Error("useActivityStats must be used within an ActivityProvider");
  }
  return ctx;
}

/** Session mutations, separated from frequently-changing history state. */
export function useActivityActions(): ActivityActionsContextValue {
  const ctx = useContext(ActivityActionsContext);
  if (!ctx) {
    throw new Error("useActivityActions must be used within an ActivityProvider");
  }
  return ctx;
}

// ─── Stats computation helper ────────────────────────────────────────────────

function computeStats(sessions: GameSession[], games: StatisticsGame[]): ActivityStats {
  if (sessions.length === 0) {
    return {
      totalSessions: 0,
      totalPlayTimeMin: 0,
      avgSessionMin: 0,
      mostPlayedGame: "-",
      mostPlayedGameTimeMin: 0,
      dailyAvg: [0, 0, 0, 0, 0, 0, 0],
      dailyLabels: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      weeklyAvg: [],
      weeklyLabels: [],
      genreBreakdown: [],
      platformBreakdown: [],
      topGames: [],
      longestSessionMin: 0,
      avgFpsAll: 0,
      avgGpuAll: 0,
      avgCpuAll: 0,
    };
  }

  const totalPlayTimeMin = sessions.reduce((s, sess) => s + sess.durationMin, 0);
  const totalSessions = sessions.length;
  const avgSessionMin = Math.round(totalPlayTimeMin / totalSessions);

  // Aggregate by gameId, not gameName: two library entries can share a
  // display name (the same title owned on two stores), and each row must
  // keep its own id so the UI links to the correct game.
  const gameTotals = new Map<string, { minutes: number; sessions: number; name: string }>();
  sessions.forEach((s) => {
    const entry = gameTotals.get(s.gameId);
    if (entry) {
      entry.minutes += s.durationMin;
      entry.sessions += 1;
    } else {
      gameTotals.set(s.gameId, { minutes: s.durationMin, sessions: 1, name: s.gameName });
    }
  });

  const gameById = new Map(games.map((game) => [game.id, game]));

  // Most played game
  let mostPlayedGame = "-";
  let mostPlayedGameTimeMin = 0;
  gameTotals.forEach((entry, gameId) => {
    if (entry.minutes > mostPlayedGameTimeMin) {
      mostPlayedGameTimeMin = entry.minutes;
      mostPlayedGame = gameById.get(gameId)?.name ?? entry.name;
    }
  });

  // Top played games - ranked by total playtime, with session counts
  const topGames = Array.from(gameTotals.entries())
    .map(([gameId, entry]) => ({
      gameId,
      gameName: gameById.get(gameId)?.name ?? entry.name,
      minutes: entry.minutes,
      sessions: entry.sessions,
    }))
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 10);

  // Longest single session
  const longestSessionMin = sessions.reduce(
    (max, s) => (s.durationMin > max ? s.durationMin : max),
    0
  );

  // Daily avg (last 7 days)
  const dailyAvg: number[] = [];
  const dailyLabels: string[] = [];
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const now = new Date();
  // Parse each session date once — the old per-day / per-week `filter`
  // re-parsed `s.date` (an ISO string) for every bucket, i.e. 11× per session.
  const sessionTimes = sessions.map((s) => ({
    t: new Date(s.date).getTime(),
    min: s.durationMin,
  }));
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    d.setHours(0, 0, 0, 0);
    const dEnd = new Date(d);
    dEnd.setHours(23, 59, 59, 999);
    const startT = d.getTime();
    const endT = dEnd.getTime();
    const mins = sessionTimes.reduce(
      (sum, st) => (st.t >= startT && st.t <= endT ? sum + st.min : sum),
      0,
    );
    dailyAvg.push(mins);
    dailyLabels.push(dayNames[d.getDay()]);
  }

  // Weekly avg (last 4 weeks)
  const weeklyAvg: number[] = [];
  const weeklyLabels: string[] = [];
  for (let i = 3; i >= 0; i--) {
    const weekStart = new Date(now);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay() - i * 7);
    weekStart.setHours(0, 0, 0, 0);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    weekEnd.setHours(23, 59, 59, 999);
    const startT = weekStart.getTime();
    const endT = weekEnd.getTime();
    const mins = sessionTimes.reduce(
      (sum, st) => (st.t >= startT && st.t <= endT ? sum + st.min : sum),
      0,
    );
    weeklyAvg.push(mins);
    const monthDay = weekStart.getDate();
    const monthName = weekStart.toLocaleDateString(undefined, { month: "short" });
    weeklyLabels.push(`${monthName} ${monthDay}`);
  }

  // ─── Real genre & platform breakdown from GameContext ────────────────────

  // Pre-compute per-game playtime in one pass (the previous per-id
  // `sessions.filter` was O(sessions × games)).
  const gameIdToMinutes = new Map<string, number>();
  for (const s of sessions) {
    gameIdToMinutes.set(s.gameId, (gameIdToMinutes.get(s.gameId) ?? 0) + s.durationMin);
  }
  const sessionGameIds = [...gameIdToMinutes.keys()];

  // Genre breakdown - aggregate playtime by real game genres (no mock fallback)
  const genreMap = new Map<string, number>();
  for (const gid of sessionGameIds) {
    const game = gameById.get(gid);
    const gMins = gameIdToMinutes.get(gid) || 0;
    if (game?.genres && game.genres.length > 0) {
      for (const genre of game.genres) {
        genreMap.set(genre, (genreMap.get(genre) || 0) + gMins);
      }
    }
  }
  const genreBreakdown = Array.from(genreMap.entries())
    .map(([genre, minutes]) => ({ genre, minutes }))
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 8);

  // Platform breakdown — aggregate playtime by real game platforms
  const platformMap = new Map<string, number>();
  for (const gid of sessionGameIds) {
    const game = gameById.get(gid);
    if (game) {
      const platMins = gameIdToMinutes.get(gid) || 0;
      platformMap.set(game.platform, (platformMap.get(game.platform) || 0) + platMins);
    }
  }
  const platformBreakdown = Array.from(platformMap.entries())
    .map(([platform, minutes]) => ({ platform, minutes }))
    .sort((a, b) => b.minutes - a.minutes);

  // Average metrics across all sessions
  const sessionsWithMetrics = sessions.filter((s) => s.metrics);
  const avgFpsAll = sessionsWithMetrics.length > 0
    ? Math.round(sessionsWithMetrics.reduce((s, sess) => s + sess.metrics!.avgFps, 0) / sessionsWithMetrics.length)
    : 0;
  const avgGpuAll = sessionsWithMetrics.length > 0
    ? Math.round(sessionsWithMetrics.reduce((s, sess) => s + sess.metrics!.avgGpuUsage, 0) / sessionsWithMetrics.length)
    : 0;
  const avgCpuAll = sessionsWithMetrics.length > 0
    ? Math.round(sessionsWithMetrics.reduce((s, sess) => s + sess.metrics!.avgCpuUsage, 0) / sessionsWithMetrics.length)
    : 0;

  return {
    totalSessions,
    totalPlayTimeMin,
    avgSessionMin,
    mostPlayedGame,
    mostPlayedGameTimeMin,
    dailyAvg,
    dailyLabels,
    weeklyAvg,
    weeklyLabels,
    genreBreakdown,
    platformBreakdown,
    topGames,
    longestSessionMin,
    avgFpsAll,
    avgGpuAll,
    avgCpuAll,
  };
}
