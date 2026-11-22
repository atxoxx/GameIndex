import {
  sanitizeSessionMetrics,
  type GameSession,
  type SessionMetrics,
} from "../types/game";

/**
 * Shape of a `sessions` table row as returned by the backend. Mirrors the
 * Rust `db::sessions::SessionRecord` serde mapping (and the Electron
 * `state/sessionsStore` rows).
 */
export interface DbSessionRecord {
  id: number;
  gameId: string;
  gameName?: string | null;
  startedAt: number;
  endedAt?: number | null;
  elapsedSeconds?: number | null;
  avgFps?: number | null;
  avgCpu?: number | null;
  avgGpu?: number | null;
  avgRam?: number | null;
  metricsJson?: string | null;
}

/**
 * Map a stored session row to the frontend shape. Returns null for sub-minute
 * sessions, which the old JSON store also excluded.
 */
export function mapDbSession(r: DbSessionRecord): GameSession | null {
  const elapsed = r.elapsedSeconds ?? 0;
  if (elapsed < 60) return null;
  const date = r.endedAt
    ? new Date(r.endedAt).toISOString()
    : new Date(r.startedAt).toISOString();
  const durationMin = Math.round(elapsed / 60);
  let metrics: SessionMetrics | undefined;
  if (r.metricsJson) {
    try {
      metrics = sanitizeSessionMetrics(JSON.parse(r.metricsJson) as SessionMetrics);
    } catch {
      // Fall through to reconstructing from the average columns.
    }
  }
  if (!metrics && r.avgFps != null) {
    metrics = {
      avgFps: r.avgFps,
      avgCpuUsage: r.avgCpu ?? 0,
      avgGpuUsage: r.avgGpu ?? 0,
      avgRamUsage: r.avgRam ?? 0,
      avgCpuTemp: 0,
      avgGpuTemp: 0,
      minFps: 0,
      maxFps: 0,
      resolution: "",
      samples: [],
    };
  }
  return {
    id: String(r.id),
    gameId: r.gameId,
    gameName: r.gameName ?? "",
    date,
    durationMin,
    metrics,
  };
}

/**
 * Only the fields that can change after a row is finished. Rows are written
 * once by `finish_session`, but they can be re-linked to another game id or have
 * their metrics backfilled, so the key covers every mapped column except the
 * metrics JSON body (its length is enough to catch a rewrite; parsing it just to
 * build a key would defeat the cache).
 */
function rowKey(r: DbSessionRecord): string {
  return [
    r.id,
    r.gameId,
    r.gameName ?? "",
    r.startedAt,
    r.endedAt ?? 0,
    r.elapsedSeconds ?? 0,
    r.avgFps ?? "",
    r.avgCpu ?? "",
    r.avgGpu ?? "",
    r.avgRam ?? "",
    r.metricsJson?.length ?? 0,
  ].join("\u0000");
}

interface CachedSession {
  key: string;
  session: GameSession;
}

/**
 * Identity-preserving mapper for the whole history.
 *
 * `reloadSessions` re-reads every finished session after each game exit, and a
 * long-lived install can hold thousands of rows — each carrying a metrics JSON
 * blob. Re-parsing all of them and allocating a fresh `GameSession` per row on
 * every exit was a multi-millisecond main-thread stall on the same task that
 * closes the launch splash.
 *
 * This keeps the previous mapping for unchanged rows (same id/elapsed/end) and
 * only parses the new/changed ones. Reused objects also keep downstream
 * `useMemo` consumers stable across a single new session.
 */
export function mapDbSessionsCached(records: DbSessionRecord[]): GameSession[] {
  const nextCache = new Map<string, CachedSession>();
  const out: GameSession[] = [];
  for (const record of records) {
    const id = String(record.id);
    const key = rowKey(record);
    const cached = sessionCache.get(id);
    if (cached && cached.key === key) {
      nextCache.set(id, cached);
      out.push(cached.session);
      continue;
    }
    const session = mapDbSession(record);
    if (!session) continue;
    nextCache.set(id, { key, session });
    out.push(session);
  }
  // Bound the cache to the history currently held in state.
  sessionCache = nextCache;
  return out;
}

let sessionCache = new Map<string, CachedSession>();

/** Test hook: forget cached mappings. */
export function resetSessionMapCacheForTest(): void {
  sessionCache = new Map();
}
