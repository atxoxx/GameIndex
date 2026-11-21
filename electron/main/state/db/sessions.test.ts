/**
 * `session_samples` repository tests against a temporary sessions database.
 *
 * The append path is the hot one (one INSERT per telemetry sample instead of a
 * `metrics_json` parse/rewrite), so these pin the row layout, the read-back
 * order, the legacy `metrics_json.samples` fallback and cascade deletes.
 */
import fs from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { app } from "electron";
import {
  appendSessionSample,
  appendSessionSamples,
  deleteSessionRow,
  deleteSessionRowsForGame,
  finishSessionRow,
  getSessionSamples,
  startSessionRow,
} from "./sessions";
import { closeAllDatabases, prepare } from "./sqlite";

// `sqlite.ts` registers an Electron before-quit listener and resolves every
// database under `getPath("userData")`; give it a throwaway directory.
vi.mock("electron", async () => {
  const fsModule = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fsModule.mkdtempSync(path.join(os.tmpdir(), "gameindex-sessions-"));
  return { app: { on: vi.fn(), getPath: vi.fn(() => dir) } };
});

function sampleCount(sessionId: number): number {
  const row = prepare(
    "sessions",
    "SELECT COUNT(*) AS n FROM session_samples WHERE session_id = ?",
  ).get(sessionId) as { n?: number | bigint } | undefined;
  return Number(row?.n ?? 0);
}

function storedMetrics(sessionId: number): string | null {
  const row = prepare("sessions", "SELECT metrics_json FROM sessions WHERE id = ?").get(
    sessionId,
  ) as { metrics_json?: string | null } | undefined;
  return typeof row?.metrics_json === "string" ? row.metrics_json : null;
}

afterAll(() => {
  closeAllDatabases();
  fs.rmSync(app.getPath("userData"), { recursive: true, force: true });
});

describe("session samples", () => {
  it("inserts one row per sample and reads them back in index order", () => {
    const id = startSessionRow({ gameId: "samples-order", startedAtMs: 1 });

    expect(appendSessionSamples(id, [{ fps: 1 }, { fps: 2 }, { fps: 3 }])).toBe(3);
    // A later batch continues the sequence rather than restarting at 0.
    expect(appendSessionSample(id, { fps: 4 })).toBe(true);

    expect(getSessionSamples([id])).toEqual([
      { id, samples: [{ fps: 1 }, { fps: 2 }, { fps: 3 }, { fps: 4 }] },
    ]);
    expect(sampleCount(id)).toBe(4);
    // The append path never rewrites the aggregate blob.
    expect(storedMetrics(id)).toBeNull();
  });

  it("returns 0 for an unknown session or an empty batch", () => {
    const id = startSessionRow({ gameId: "samples-missing", startedAtMs: 2 });
    expect(appendSessionSamples(id, [])).toBe(0);
    expect(appendSessionSamples(-12345, [{ fps: 1 }])).toBe(0);
    expect(appendSessionSample(-12345, { fps: 1 })).toBe(false);
  });

  it("omits ids that have neither child rows nor legacy samples", () => {
    const id = startSessionRow({ gameId: "samples-empty", startedAtMs: 3 });
    expect(getSessionSamples([id, -1])).toEqual([]);
  });

  it("still reads metrics_json.samples for rows written before v3", () => {
    const legacyId = startSessionRow({
      gameId: "samples-legacy",
      startedAtMs: 4,
      metricsJson: JSON.stringify({ avgFps: 60, samples: [{ fps: 30 }, { fps: 40 }] }),
    });
    const corruptId = startSessionRow({
      gameId: "samples-corrupt",
      startedAtMs: 5,
      metricsJson: "{not json",
    });

    expect(getSessionSamples([legacyId])).toEqual([
      { id: legacyId, samples: [{ fps: 30 }, { fps: 40 }] },
    ]);
    // Invalid JSON stays tolerated (treated as no curves).
    expect(getSessionSamples([corruptId])).toEqual([]);
  });

  it("moves finish-snapshot samples into the child table and strips the blob", () => {
    const id = startSessionRow({ gameId: "samples-finish", startedAtMs: 6 });

    expect(
      finishSessionRow(id, {
        metricsJson: JSON.stringify({ avgFps: 55, samples: [{ fps: 50 }, { fps: 60 }] }),
      }),
    ).toBe(true);

    expect(getSessionSamples([id])).toEqual([
      { id, samples: [{ fps: 50 }, { fps: 60 }] },
    ]);
    const blob = storedMetrics(id);
    expect(blob).not.toBeNull();
    expect(JSON.parse(blob as string)).toEqual({ avgFps: 55 });
  });

  it("does not duplicate a series that was already streamed", () => {
    const id = startSessionRow({ gameId: "samples-streamed", startedAtMs: 7 });
    appendSessionSamples(id, [{ fps: 10 }]);

    finishSessionRow(id, {
      metricsJson: JSON.stringify({ avgFps: 20, samples: [{ fps: 10 }, { fps: 20 }] }),
    });

    expect(getSessionSamples([id])).toEqual([{ id, samples: [{ fps: 10 }] }]);
    expect(JSON.parse(storedMetrics(id) as string)).toEqual({ avgFps: 20 });
  });

  it("deletes samples with their session", () => {
    const id = startSessionRow({ gameId: "samples-delete", startedAtMs: 8 });
    appendSessionSamples(id, [{ fps: 1 }, { fps: 2 }]);

    expect(deleteSessionRow(id)).toBe(1);
    expect(sampleCount(id)).toBe(0);
    expect(getSessionSamples([id])).toEqual([]);
  });

  it("deletes samples for every session of a game", () => {
    const a = startSessionRow({ gameId: "samples-bulk", startedAtMs: 9 });
    const b = startSessionRow({ gameId: "samples-bulk", startedAtMs: 10 });
    appendSessionSamples(a, [{ fps: 1 }]);
    appendSessionSamples(b, [{ fps: 2 }]);

    expect(deleteSessionRowsForGame("samples-bulk")).toBe(2);
    expect(sampleCount(a)).toBe(0);
    expect(sampleCount(b)).toBe(0);
    expect(getSessionSamples([a, b])).toEqual([]);
  });
});
