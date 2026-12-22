import type { Game, GameSession } from "../../types/game";
import { gameDisplayName } from "../../types/game";
import { normalizeGameName } from "./importSessions";

export type DataQualityIssueType =
  | "missingGame"
  | "invalidDuration"
  | "implausibleDuration"
  | "overlap"
  | "duplicate";

export interface DataQualityIssue {
  id: string;
  type: DataQualityIssueType;
  sessionIds: string[];
  gameId: string;
  gameName: string;
  severity: "error" | "warning";
  /** Overlap amount in minutes for `overlap` issues. */
  overlapMinutes?: number;
  /** Session duration in minutes for duration/double issues. */
  durationMin?: number;
  /** Useful range for sorting/display (epoch ms). */
  startMs?: number;
  endMs?: number;
}

export interface DataQualityCounts {
  total: number;
  missingGame: number;
  invalidDuration: number;
  implausibleDuration: number;
  overlap: number;
  duplicate: number;
  affectedSessions: number;
}

export interface DataQualityReport {
  counts: DataQualityCounts;
  issues: DataQualityIssue[];
  /** True when the issue list hit the safety cap. */
  truncated: boolean;
}

export const IMPLAUSIBLE_DURATION_MIN = 24 * 60;
export const MAX_QUALITY_ISSUES = 300;
export const DUPLICATE_WINDOW_MS = 60_000;

interface IntervalEntry {
  session: GameSession;
  startMs: number;
  endMs: number;
  gameName: string;
}

/**
 * Scan session history for cleanup candidates. Runs in O(n log n) plus the
 * number of overlapping pairs per game; the issue list is capped so a badly
 * corrupted import cannot create thousands of DOM rows.
 */
export function analyzeDataQuality(sessions: GameSession[], games: Game[]): DataQualityReport {
  const gameById = new Map(games.map((game) => [game.id, game]));
  const issues: DataQualityIssue[] = [];
  let truncated = false;

  const pushIssue = (issue: DataQualityIssue): boolean => {
    if (issues.length >= MAX_QUALITY_ISSUES) {
      truncated = true;
      return false;
    }
    issues.push(issue);
    return true;
  };

  const groups = new Map<string, IntervalEntry[]>();
  const gameNameFor = (session: GameSession): string => {
    const game = gameById.get(session.gameId);
    if (game) return gameDisplayName(game) || game.name;
    return session.gameName || session.gameId || "—";
  };
  const groupKeyFor = (session: GameSession): string => {
    if (gameById.has(session.gameId)) return `id:${session.gameId}`;
    const normalized = normalizeGameName(session.gameName || "");
    if (normalized) return `name:${normalized}`;
    return `id:${session.gameId}`;
  };

  for (const session of sessions) {
    const gameName = gameNameFor(session);
    if (!gameById.has(session.gameId)) {
      pushIssue({
        id: `missing:${session.id}`,
        type: "missingGame",
        sessionIds: [session.id],
        gameId: session.gameId,
        gameName,
        severity: "warning",
      });
    }
    const durationValid = typeof session.durationMin === "number" && Number.isFinite(session.durationMin);
    if (!durationValid || session.durationMin <= 0) {
      pushIssue({
        id: `invalid:${session.id}`,
        type: "invalidDuration",
        sessionIds: [session.id],
        gameId: session.gameId,
        gameName,
        severity: "error",
        durationMin: durationValid ? session.durationMin : 0,
      });
      continue;
    }
    if (session.durationMin > IMPLAUSIBLE_DURATION_MIN) {
      pushIssue({
        id: `implausible:${session.id}`,
        type: "implausibleDuration",
        sessionIds: [session.id],
        gameId: session.gameId,
        gameName,
        severity: "warning",
        durationMin: Math.round(session.durationMin),
      });
    }
    const endDate = new Date(session.date);
    const endMs = endDate.getTime();
    if (!Number.isFinite(endMs)) continue;
    const startMs = endMs - session.durationMin * 60_000;
    const key = groupKeyFor(session);
    const list = groups.get(key);
    const entry: IntervalEntry = { session, startMs, endMs, gameName };
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }

  // Detect overlaps and duplicate candidates per game group.
  const sortedGroups = [...groups.values()];
  for (const entries of sortedGroups) {
    if (issues.length >= MAX_QUALITY_ISSUES) {
      truncated = true;
      break;
    }
    entries.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    const active: IntervalEntry[] = [];
    for (const current of entries) {
      // Drop intervals that end at/before this one starts (adjacent is fine).
      for (let i = active.length - 1; i >= 0; i -= 1) {
        if (active[i].endMs <= current.startMs) active.splice(i, 1);
      }
      for (const previous of active) {
        if (issues.length >= MAX_QUALITY_ISSUES) {
          truncated = true;
          break;
        }
        const sameDuration =
          Math.round(previous.session.durationMin) === Math.round(current.session.durationMin);
        const sameStartMinute = Math.abs(previous.startMs - current.startMs) <= DUPLICATE_WINDOW_MS;
        const gameName = current.gameName;
        if (sameDuration && sameStartMinute) {
          pushIssue({
            id: `duplicate:${previous.session.id}:${current.session.id}`,
            type: "duplicate",
            sessionIds: [previous.session.id, current.session.id],
            gameId: current.session.gameId,
            gameName,
            severity: "warning",
            durationMin: Math.round(current.session.durationMin),
            startMs: current.startMs,
            endMs: current.endMs,
          });
          continue;
        }
        const overlapEnd = Math.min(previous.endMs, current.endMs);
        const overlapMs = overlapEnd - current.startMs;
        if (overlapMs > 0) {
          pushIssue({
            id: `overlap:${previous.session.id}:${current.session.id}`,
            type: "overlap",
            sessionIds: [previous.session.id, current.session.id],
            gameId: current.session.gameId,
            gameName,
            severity: "warning",
            overlapMinutes: Math.max(1, Math.round(overlapMs / 60_000)),
            startMs: current.startMs,
            endMs: current.endMs,
          });
        }
      }
      if (truncated && issues.length >= MAX_QUALITY_ISSUES) break;
      active.push(current);
    }
    if (truncated && issues.length >= MAX_QUALITY_ISSUES) break;
  }

  const counts: DataQualityCounts = {
    total: sessions.length,
    missingGame: 0,
    invalidDuration: 0,
    implausibleDuration: 0,
    overlap: 0,
    duplicate: 0,
    affectedSessions: 0,
  };
  const affected = new Set<string>();
  for (const issue of issues) {
    counts[issue.type] += 1;
    for (const id of issue.sessionIds) affected.add(id);
  }
  counts.affectedSessions = affected.size;

  const typeOrder: Record<DataQualityIssueType, number> = {
    missingGame: 0,
    overlap: 1,
    duplicate: 2,
    invalidDuration: 3,
    implausibleDuration: 4,
  };
  issues.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
    const order = typeOrder[a.type] - typeOrder[b.type];
    if (order !== 0) return order;
    return a.id.localeCompare(b.id);
  });

  return { counts, issues, truncated };
}

export function qualityIssueKey(issue: Pick<DataQualityIssue, "id">): string {
  return issue.id;
}
