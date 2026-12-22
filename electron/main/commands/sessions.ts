/**
 * Session history commands.
 *
 * Mirrors the Rust `sessions.rs` + `db/sessions.rs` contract:
 *  • `get_sessions` returns finished rows only, newest first, with the
 *    per-sample telemetry stripped (`metricsJson.samples` removed).
 *  • `get_session_samples` lazily returns just the curves for requested ids.
 *  • `insert_session` is the legacy-migration/import path.
 *
 * Persistence lives in `state/sessionsStore.ts` (shared with the launch
 * watcher), so a storage-backend change does not touch these handlers.
 */
import type { CommandHandler } from "../ipc";
import { yieldToEventLoop } from "../lib/concurrency";
import {
  deleteSession,
  deleteSessionsForGame,
  getSessionSamples,
  listFinishedSessions,
  readLegacySessions,
  relinkSessionsForGame,
  startSession,
  finishSession,
  stripSamples,
} from "../state/sessionsStore";

function numeric(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function requiredNumber(value: unknown, field: string): number {
  const n = numeric(value);
  if (n === null) throw new Error(`insert_session expects a numeric \`${field}\``);
  return Math.max(0, Math.trunc(n));
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

const MAX_IMPORT_RECORDS = 5000;
const MAX_IMPORT_DURATION_SECONDS = 24 * 60 * 60;
const MIN_IMPORT_START_MS = Date.UTC(2000, 0, 1);
const MAX_IMPORT_FUTURE_MS = 24 * 60 * 60 * 1000;

const IMPORT_DUPLICATE_WINDOW_MS = 60_000;

interface ImportDedupeRow {
  gameId: string;
  nameKey: string;
  startMs: number;
  endMs: number;
  durationSeconds: number;
}

interface ImportDedupeBuckets {
  byStart: Map<number, ImportDedupeRow[]>;
  byEnd: Map<number, ImportDedupeRow[]>;
}

type ImportDedupeIndex = Map<string, ImportDedupeBuckets>;

function pushImportBucket(
  map: Map<number, ImportDedupeRow[]>,
  bucket: number,
  row: ImportDedupeRow,
): void {
  const list = map.get(bucket);
  if (list) list.push(row);
  else map.set(bucket, [row]);
}

function addImportDedupeRow(index: ImportDedupeIndex, row: ImportDedupeRow): void {
  const keys: string[] = [];
  if (row.gameId) keys.push(`id:${row.gameId}`);
  if (row.nameKey) keys.push(`name:${row.nameKey}`);
  const startBucket = Math.floor(row.startMs / IMPORT_DUPLICATE_WINDOW_MS);
  const endBucket = Math.floor(row.endMs / IMPORT_DUPLICATE_WINDOW_MS);
  for (const key of keys) {
    let buckets = index.get(key);
    if (!buckets) {
      buckets = { byStart: new Map(), byEnd: new Map() };
      index.set(key, buckets);
    }
    pushImportBucket(buckets.byStart, startBucket, row);
    pushImportBucket(buckets.byEnd, endBucket, row);
  }
}

/** Same-game + ±1 minute start match, or ±1 minute end match with equal
 *  duration. Uses per-game minute buckets so a large history is not scanned
 *  linearly for every imported row. */
function isDuplicateImport(index: ImportDedupeIndex, candidate: ImportDedupeRow): boolean {
  const keys: string[] = [];
  if (candidate.gameId) keys.push(`id:${candidate.gameId}`);
  if (candidate.nameKey) keys.push(`name:${candidate.nameKey}`);
  if (keys.length === 0) return false;
  const sameGame = (row: ImportDedupeRow): boolean => {
    if (row.gameId === candidate.gameId) return true;
    return (
      candidate.nameKey !== "" &&
      row.nameKey !== "" &&
      row.nameKey === candidate.nameKey
    );
  };
  const startBucket = Math.floor(candidate.startMs / IMPORT_DUPLICATE_WINDOW_MS);
  const endBucket = Math.floor(candidate.endMs / IMPORT_DUPLICATE_WINDOW_MS);
  const candidateDuration = Math.round(candidate.durationSeconds);
  for (const key of keys) {
    const buckets = index.get(key);
    if (!buckets) continue;
    for (let delta = -1; delta <= 1; delta += 1) {
      const byStart = buckets.byStart.get(startBucket + delta);
      if (byStart) {
        for (const row of byStart) {
          if (
            sameGame(row) &&
            Math.abs(row.startMs - candidate.startMs) <= IMPORT_DUPLICATE_WINDOW_MS
          ) {
            return true;
          }
        }
      }
    }
    for (let delta = -1; delta <= 1; delta += 1) {
      const byEnd = buckets.byEnd.get(endBucket + delta);
      if (byEnd) {
        for (const row of byEnd) {
          if (
            sameGame(row) &&
            Math.abs(row.endMs - candidate.endMs) <= IMPORT_DUPLICATE_WINDOW_MS &&
            Math.round(row.durationSeconds) === candidateDuration
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export const sessionCommands: Record<string, CommandHandler> = {
  /**
   * Full finished-session history for the Activity page.
   *
   * The SQLite read is one cheap query, but stripping `samples` from every
   * row's metrics blob is a JSON parse + stringify per session. A multi-year
   * history therefore spent tens of milliseconds synchronously; map in batches
   * so a page mount cannot stall IPC behind it. The payload is unchanged.
   */
  get_sessions: async () => {
    const rows = listFinishedSessions();
    const out: Array<
      (typeof rows)[number] & { startedAt: number; endedAt: number | null }
    > = [];
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      // The renderer's Activity mapper reads `startedAt`/`endedAt` (epoch ms).
      // Keep the explicit `*Ms` names too so other callers keep working.
      out.push({
        ...row,
        startedAt: row.startedAtMs,
        endedAt: row.endedAtMs ?? null,
        metricsJson: stripSamples(row.metricsJson),
      });
      if (index % 250 === 249) await yieldToEventLoop();
    }
    return out;
  },

  get_session_samples: (args) => {
    const ids = Array.isArray(args.ids) ? args.ids.map((id) => Number(id)) : [];
    return getSessionSamples(ids);
  },

  insert_session: (args) => {
    const gameId = stringValue(args.gameId ?? args.game_id);
    if (!gameId) throw new Error("insert_session expects a `gameId`");
    const gameName = stringValue(args.gameName ?? args.game_name);
    const startedAtMs = requiredNumber(
      args.startedAtMs ?? args.started_at_ms,
      "startedAtMs",
    );
    const elapsedSeconds = Math.max(
      0,
      Math.trunc(numeric(args.elapsedSeconds ?? args.elapsed_seconds) ?? 0),
    );

    const id = startSession({
      gameId,
      gameName,
      startedAtMs,
      elapsedSeconds,
      avgFps: numeric(args.avgFps ?? args.avg_fps),
      avgCpu: numeric(args.avgCpu ?? args.avg_cpu),
      avgGpu: numeric(args.avgGpu ?? args.avg_gpu),
      avgRam: numeric(args.avgRam ?? args.avg_ram),
      metricsJson: typeof args.metricsJson === "string" ? args.metricsJson : null,
    });
    finishSession(id, {
      endedAtMs: startedAtMs + elapsedSeconds * 1000,
      elapsedSeconds,
    });
    return id;
  },

  delete_session: (args) => {
    const id = numeric(args.id);
    if (id === null) return 0;
    return deleteSession(id);
  },

  /**
   * Batch import of external history rows (CSV import / manual tooling).
   *
   * Every row is validated and sanitized in the main process: non-empty game
   * id, plausible start timestamp, integer seconds in (0, 24h]. Duplicates
   * are skipped using the same rule as the renderer preview (same game and
   * start within ±1 minute, or same end within ±1 minute with equal duration)
   * and the check also covers earlier rows in the same batch. Returns a
   * per-input-index result so the renderer can attach notes to inserted ids.
   */
  import_sessions: async (args) => {
    if (!Array.isArray(args.records)) {
      throw new Error("[INVALID_ARG] import_sessions expects a `records` array");
    }
    const rawRecords = args.records as unknown[];
    if (rawRecords.length > MAX_IMPORT_RECORDS) {
      throw new Error(
        `[INVALID_ARG] import_sessions accepts at most ${MAX_IMPORT_RECORDS} records`,
      );
    }
    const now = Date.now();
    const dedupeIndex: ImportDedupeIndex = new Map();
    for (const row of listFinishedSessions()) {
      const startMs = row.startedAtMs;
      const elapsed = row.elapsedSeconds ?? 0;
      const endMs = row.endedAtMs ?? startMs + elapsed * 1000;
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      addImportDedupeRow(dedupeIndex, {
        gameId: row.gameId,
        nameKey: (row.gameName ?? "").trim().toLowerCase(),
        startMs,
        endMs,
        durationSeconds: elapsed,
      });
    }

    const results: Array<{
      index: number;
      id: number | null;
      reason?: "duplicate" | "invalid";
    }> = [];
    let imported = 0;
    let duplicates = 0;
    let invalid = 0;

    for (let index = 0; index < rawRecords.length; index += 1) {
      const raw = rawRecords[index];
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        invalid += 1;
        results.push({ index, id: null, reason: "invalid" });
        continue;
      }
      const record = raw as Record<string, unknown>;
      const gameId = stringValue(record.gameId ?? record.game_id).trim().slice(0, 200);
      const gameName = stringValue(record.gameName ?? record.game_name).trim().slice(0, 300);
      const startedRaw = numeric(record.startedAtMs ?? record.started_at_ms);
      const startedAtMs = startedRaw === null ? NaN : Math.trunc(startedRaw);
      const durationMin = numeric(record.durationMin ?? record.duration_min);
      const elapsedRaw = numeric(record.elapsedSeconds ?? record.elapsed_seconds);
      const secondsRaw = durationMin !== null ? durationMin * 60 : elapsedRaw;
      const elapsedSeconds =
        secondsRaw === null || !Number.isFinite(secondsRaw)
          ? NaN
          : Math.round(secondsRaw);

      if (
        !gameId ||
        !Number.isFinite(startedAtMs) ||
        startedAtMs < MIN_IMPORT_START_MS ||
        startedAtMs > now + MAX_IMPORT_FUTURE_MS ||
        !Number.isFinite(elapsedSeconds) ||
        elapsedSeconds <= 0 ||
        elapsedSeconds > MAX_IMPORT_DURATION_SECONDS
      ) {
        invalid += 1;
        results.push({ index, id: null, reason: "invalid" });
        continue;
      }

      const endedAtMs = startedAtMs + elapsedSeconds * 1000;
      const candidate: ImportDedupeRow = {
        gameId,
        nameKey: gameName.trim().toLowerCase(),
        startMs: startedAtMs,
        endMs: endedAtMs,
        durationSeconds: elapsedSeconds,
      };
      if (isDuplicateImport(dedupeIndex, candidate)) {
        duplicates += 1;
        results.push({ index, id: null, reason: "duplicate" });
        continue;
      }

      const id = startSession({
        gameId,
        gameName,
        startedAtMs,
        elapsedSeconds,
        avgFps: null,
        avgCpu: null,
        avgGpu: null,
        avgRam: null,
        metricsJson: null,
      });
      finishSession(id, { endedAtMs, elapsedSeconds });
      addImportDedupeRow(dedupeIndex, candidate);
      imported += 1;
      results.push({ index, id });

      if (index % 100 === 99) await yieldToEventLoop();
    }

    return {
      imported,
      skipped: duplicates + invalid,
      duplicates,
      invalid,
      records: results,
    };
  },

  delete_sessions_for_game: (args) =>
    deleteSessionsForGame(stringValue(args.gameId ?? args.game_id)),

  relink_sessions_for_game: (args) =>
    relinkSessionsForGame(
      stringValue(args.oldGameId ?? args.old_game_id),
      stringValue(args.newGameId ?? args.new_game_id),
      stringValue(args.newGameName ?? args.new_game_name),
    ),

  /** Legacy `sessions.json` migration source. Read-only. */
  load_sessions: () => readLegacySessions(),
};
