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
