/**
 * `sessions` domain repository.
 *
 * Mirrors `src-tauri/src/db/sessions.rs` for the operations the launch/watcher
 * workstream and the Activity page need. The stable `SessionRecord` shape is
 * declared here and re-exported by `state/sessionsStore.ts`.
 */
import { openDb, prepare, type SqlRow } from "./sqlite";

export interface SessionRecord {
  id: number;
  gameId: string;
  gameName?: string | null;
  startedAtMs: number;
  endedAtMs?: number | null;
  elapsedSeconds?: number | null;
  avgFps?: number | null;
  avgCpu?: number | null;
  avgGpu?: number | null;
  avgRam?: number | null;
  metricsJson?: string | null;
}

export interface SessionStart {
  gameId: string;
  gameName?: string | null;
  startedAtMs: number;
  elapsedSeconds?: number;
  avgFps?: number | null;
  avgCpu?: number | null;
  avgGpu?: number | null;
  avgRam?: number | null;
  metricsJson?: string | null;
}

const SELECT_ALL =
  "SELECT id, game_id, game_name, started_at, ended_at, elapsed_seconds, " +
  "avg_fps, avg_cpu, avg_gpu, avg_ram, metrics_json FROM sessions";

const INSERT_SQL =
  "INSERT INTO sessions(game_id, game_name, started_at, ended_at, elapsed_seconds, " +
  "avg_fps, avg_cpu, avg_gpu, avg_ram, metrics_json) VALUES (?,?,?,?,?,?,?,?,?,?)";

const UPSERT_WITH_ID_SQL =
  "INSERT INTO sessions(id, game_id, game_name, started_at, ended_at, elapsed_seconds, " +
  "avg_fps, avg_cpu, avg_gpu, avg_ram, metrics_json) VALUES (?,?,?,?,?,?,?,?,?,?,?) " +
  "ON CONFLICT(id) DO UPDATE SET game_id = excluded.game_id, game_name = excluded.game_name, " +
  "started_at = excluded.started_at, ended_at = excluded.ended_at, " +
  "elapsed_seconds = excluded.elapsed_seconds, avg_fps = excluded.avg_fps, " +
  "avg_cpu = excluded.avg_cpu, avg_gpu = excluded.avg_gpu, avg_ram = excluded.avg_ram, " +
  "metrics_json = excluded.metrics_json";

const PATCH_COLUMNS: Record<string, string> = {
  endedAtMs: "ended_at",
  elapsedSeconds: "elapsed_seconds",
  avgFps: "avg_fps",
  avgCpu: "avg_cpu",
  avgGpu: "avg_gpu",
  avgRam: "avg_ram",
  metricsJson: "metrics_json",
};

const INSERT_SAMPLE_SQL =
  "INSERT INTO session_samples(session_id, idx, sample_json) VALUES (?, ?, ?)";

const LAST_SAMPLE_IDX_SQL =
  "SELECT COALESCE(MAX(idx), -1) AS last FROM session_samples WHERE session_id = ?";

/** Insert `samples` starting at `startIdx`; returns how many rows were written. */
function insertSampleRows(sessionId: number, samples: unknown[], startIdx: number): number {
  const insert = prepare("sessions", INSERT_SAMPLE_SQL);
  let idx = startIdx;
  let written = 0;
  for (const sample of samples) {
    const json = JSON.stringify(sample);
    insert.run(sessionId, idx, typeof json === "string" ? json : "null");
    idx += 1;
    written += 1;
  }
  return written;
}

/**
 * Split the `samples` array out of a metrics blob.
 *
 * The finish path still writes `metrics.snapshot()` as `metrics_json`; the
 * series itself belongs in `session_samples`, so the blob is stored without it.
 * Anything that is not an object with a `samples` array (null, corrupt JSON)
 * passes through untouched, keeping the old tolerance.
 */
function splitMetricsSamples(value: unknown): {
  metricsJson: unknown;
  samples: unknown[] | null;
} {
  if (typeof value !== "string" || value.length === 0) {
    return { metricsJson: value, samples: null };
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { metricsJson: value, samples: null };
    }
    const record = parsed as Record<string, unknown>;
    if (!Array.isArray(record.samples)) {
      return { metricsJson: value, samples: null };
    }
    const samples = record.samples as unknown[];
    delete record.samples;
    return { metricsJson: JSON.stringify(record), samples };
  } catch {
    return { metricsJson: value, samples: null };
  }
}

function number(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function decodeSession(row: SqlRow): SessionRecord {
  const gameName = nullableString(row.game_name);
  return {
    id: number(row.id),
    gameId: typeof row.game_id === "string" ? row.game_id : "",
    gameName: gameName && gameName.length > 0 ? gameName : null,
    startedAtMs: number(row.started_at),
    endedAtMs: nullableNumber(row.ended_at),
    elapsedSeconds: nullableNumber(row.elapsed_seconds),
    avgFps: nullableNumber(row.avg_fps),
    avgCpu: nullableNumber(row.avg_cpu),
    avgGpu: nullableNumber(row.avg_gpu),
    avgRam: nullableNumber(row.avg_ram),
    metricsJson: nullableString(row.metrics_json),
  };
}

export function countSessions(): number {
  const row = prepare("sessions", "SELECT COUNT(*) AS n FROM sessions").get() as
    | { n?: number | bigint }
    | undefined;
  return Number(row?.n ?? 0);
}

export function listSessionRows(): SessionRecord[] {
  const rows = prepare("sessions", `${SELECT_ALL} ORDER BY id ASC`).all() as SqlRow[];
  return rows.map(decodeSession);
}

/** Finished rows only, newest first (what the Activity page consumes). */
export function listFinishedSessionRows(): SessionRecord[] {
  const rows = prepare(
    "sessions",
    `${SELECT_ALL} WHERE ended_at IS NOT NULL ORDER BY started_at DESC`,
  ).all() as SqlRow[];
  return rows.map(decodeSession);
}

export function getSessionSamples(
  ids: number[],
): { id: number; samples: unknown[] }[] {
  const wanted = [...new Set(ids.filter((id) => Number.isFinite(id)))];
  if (wanted.length === 0) return [];

  const placeholders = wanted.map(() => "?").join(", ");
  const rows = prepare(
    "sessions",
    `SELECT session_id, sample_json FROM session_samples WHERE session_id IN (${placeholders}) ` +
      "ORDER BY session_id ASC, idx ASC",
  ).all(...wanted) as SqlRow[];

  const grouped = new Map<number, unknown[]>();
  for (const row of rows) {
    if (typeof row.sample_json !== "string") continue;
    try {
      const sample = JSON.parse(row.sample_json) as unknown;
      const id = number(row.session_id);
      const list = grouped.get(id);
      if (list) list.push(sample);
      else grouped.set(id, [sample]);
    } catch {
      /* a single corrupt sample must not drop the rest of the series */
    }
  }

  const out: { id: number; samples: unknown[] }[] = [];
  const withoutChildRows: number[] = [];
  for (const id of wanted) {
    const samples = grouped.get(id);
    if (samples && samples.length > 0) out.push({ id, samples });
    else withoutChildRows.push(id);
  }

  // Rows written before v3 (or imported straight from the JSON store) kept the
  // series inside `metrics_json`; still read those when the child table is
  // empty, with the same tolerance for invalid JSON as before.
  if (withoutChildRows.length > 0) {
    const legacyPlaceholders = withoutChildRows.map(() => "?").join(", ");
    const legacyRows = prepare(
      "sessions",
      `SELECT id, metrics_json FROM sessions WHERE id IN (${legacyPlaceholders})`,
    ).all(...withoutChildRows) as SqlRow[];
    for (const row of legacyRows) {
      if (typeof row.metrics_json !== "string") continue;
      try {
        const parsed = JSON.parse(row.metrics_json) as { samples?: unknown };
        if (Array.isArray(parsed.samples) && parsed.samples.length > 0) {
          out.push({ id: number(row.id), samples: parsed.samples });
        }
      } catch {
        /* treat as no curves */
      }
    }
  }

  out.sort((a, b) => a.id - b.id);
  return out;
}

export function startSessionRow(input: SessionStart): number {
  const result = prepare("sessions", INSERT_SQL).run(
    input.gameId,
    input.gameName ?? "",
    input.startedAtMs,
    null,
    input.elapsedSeconds ?? 0,
    input.avgFps ?? null,
    input.avgCpu ?? null,
    input.avgGpu ?? null,
    input.avgRam ?? null,
    input.metricsJson ?? null,
  );
  return Number(result.lastInsertRowid);
}

/** Close a running session and (optionally) replace its metric blob. */
export function finishSessionRow(
  id: number,
  patch: Partial<
    Pick<
      SessionRecord,
      "endedAtMs" | "elapsedSeconds" | "avgFps" | "avgCpu" | "avgGpu" | "avgRam" | "metricsJson"
    >
  >,
): boolean {
  const db = openDb("sessions");
  const run = db.transaction(() => {
    const sets: string[] = [];
    const params: unknown[] = [];
    const patchRecord = patch as Record<string, unknown>;

    const hasExplicitEnd =
      typeof patchRecord.endedAtMs === "number" && Number.isFinite(patchRecord.endedAtMs);

    // The finish snapshot still carries a (downsampled) `samples` array; move
    // it into the child table only when nothing was streamed for this session,
    // then store the blob without the series.
    let pendingSamples: unknown[] | null = null;

    for (const [key, column] of Object.entries(PATCH_COLUMNS)) {
      if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
      let value = patchRecord[key];
      if (key === "endedAtMs" && !hasExplicitEnd) continue;
      if (key === "metricsJson") {
        const split = splitMetricsSamples(value);
        value = split.metricsJson;
        pendingSamples = split.samples;
      }
      sets.push(`${column} = ?`);
      params.push(value === undefined ? null : value);
    }
    if (!hasExplicitEnd) {
      // The JSON store stamped `Date.now()` when a patch left `endedAtMs` unset
      // (or null) and kept an already-recorded end timestamp otherwise. A plain
      // `COALESCE` reproduces exactly that (the whole SET list is evaluated
      // against the pre-update row).
      sets.push("ended_at = COALESCE(ended_at, ?)");
      params.push(Date.now());
    }
    params.push(id);

    const result = prepare(
      "sessions",
      `UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`,
    ).run(...params);
    if (result.changes === 0) return false;

    if (pendingSamples && pendingSamples.length > 0) {
      const existing = prepare(
        "sessions",
        "SELECT 1 AS hit FROM session_samples WHERE session_id = ? LIMIT 1",
      ).get(id);
      if (!existing) insertSampleRows(id, pendingSamples, 0);
    }
    return true;
  });
  return run();
}

/**
 * Append telemetry samples to a session in one transaction.
 *
 * Returns the number of rows written, 0 when the session row is gone (a
 * session deleted while its game was running) or the list is empty. Never
 * touches `metrics_json`.
 */
export function appendSessionSamples(sessionId: number, samples: unknown[]): number {
  if (!Number.isFinite(sessionId) || samples.length === 0) return 0;
  const db = openDb("sessions");
  const run = db.transaction(() => {
    const exists = prepare("sessions", "SELECT 1 AS present FROM sessions WHERE id = ?").get(
      sessionId,
    );
    if (!exists) return 0;

    const row = prepare("sessions", LAST_SAMPLE_IDX_SQL).get(sessionId) as
      | { last?: number | bigint }
      | undefined;
    const last = Number(row?.last ?? -1);
    return insertSampleRows(sessionId, samples, (Number.isFinite(last) ? last : -1) + 1);
  });
  return run();
}

export function appendSessionSample(sessionId: number, sample: unknown): boolean {
  return appendSessionSamples(sessionId, [sample]) > 0;
}

export function deleteSessionRow(id: number): number {
  const db = openDb("sessions");
  const run = db.transaction(() => {
    prepare("sessions", "DELETE FROM session_samples WHERE session_id = ?").run(id);
    return prepare("sessions", "DELETE FROM sessions WHERE id = ?").run(id).changes;
  });
  return run();
}

export function deleteSessionRowsForGame(gameId: string): number {
  if (!gameId) return 0;
  const db = openDb("sessions");
  const run = db.transaction(() => {
    prepare(
      "sessions",
      "DELETE FROM session_samples WHERE session_id IN (SELECT id FROM sessions WHERE game_id = ?)",
    ).run(gameId);
    return prepare("sessions", "DELETE FROM sessions WHERE game_id = ?").run(gameId).changes;
  });
  return run();
}

export function relinkSessionRows(
  oldGameId: string,
  newGameId: string,
  newGameName: string,
): number {
  if (!oldGameId || !newGameId) return 0;
  return prepare(
    "sessions",
    "UPDATE sessions SET game_id = ?, game_name = ? WHERE game_id = ?",
  ).run(newGameId, newGameName, oldGameId).changes;
}

/** Import helper: insert rows with their original ids (idempotent by id). */
export function insertSessionRecords(records: SessionRecord[]): number {
  const db = openDb("sessions");
  const run = db.transaction(() => {
    const insert = prepare("sessions", UPSERT_WITH_ID_SQL);
    let written = 0;
    for (const record of records) {
      insert.run(
        record.id,
        record.gameId,
        record.gameName ?? "",
        record.startedAtMs,
        record.endedAtMs ?? null,
        record.elapsedSeconds ?? null,
        record.avgFps ?? null,
        record.avgCpu ?? null,
        record.avgGpu ?? null,
        record.avgRam ?? null,
        record.metricsJson ?? null,
      );
      written += 1;
    }
    return written;
  });
  return run();
}

/**
 * Import helper: merge rows and skip a row when (game_id, started_at) is
 * already stored — the Rust `insert_batch` merge mode.
 */
export function mergeSessionRecords(records: SessionRecord[]): number {
  const db = openDb("sessions");
  const run = db.transaction(() => {
    const exists = prepare(
      "sessions",
      "SELECT 1 AS hit FROM sessions WHERE game_id = ? AND started_at = ? LIMIT 1",
    );
    const insert = prepare("sessions", INSERT_SQL);
    let written = 0;
    for (const record of records) {
      if (exists.get(record.gameId, record.startedAtMs)) continue;
      insert.run(
        record.gameId,
        record.gameName ?? "",
        record.startedAtMs,
        record.endedAtMs ?? null,
        record.elapsedSeconds ?? null,
        record.avgFps ?? null,
        record.avgCpu ?? null,
        record.avgGpu ?? null,
        record.avgRam ?? null,
        record.metricsJson ?? null,
      );
      written += 1;
    }
    return written;
  });
  return run();
}
