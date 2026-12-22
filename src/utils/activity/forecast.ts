import type { Game, GameSession } from "../../types/game";
import { gameDisplayName, parsePlayTime } from "../../types/game";
import type { PeriodComparison } from "../../components/activity/insights";
import { buildRangeComparison } from "./comparison";
import {
  addLocalDays,
  filterSessionsToRange,
  localDayKey,
  parseLocalDayKey,
  startOfLocalDay,
  type ActivityRange,
} from "./range";
import {
  sessionEndDate,
  sessionDayKey,
  sessionStartDate,
} from "./sessionTime";
import {
  startOfWeek,
  weekWindow,
} from "./weeklyGoal";
import {
  completedGamesInMonth,
  monthKey,
  type ActivityGoals,
  type CompletedGameEvidence,
} from "./goals";

export type ForecastDaypart = "morning" | "afternoon" | "evening" | "night";

export function forecastDaypartForHour(hour: number): ForecastDaypart {
  if (hour >= 6 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

const RECENT_WINDOW_DAYS = 30;
const PROJECTION_DAYS_CAP = 730;

/** Main-story target in minutes from `timeToBeat` (seconds) or raw HLTB
 *  stats, or `null` when the game has no usable time-to-beat data. */
export function resolveTargetMinutes(game: Game): number | null {
  const ttb = game.timeToBeat;
  const hltbMain = ttb?.hltb?.mainStory?.average ?? ttb?.hltb?.mainStory?.median;
  const seconds =
    ttb?.normally ||
    ttb?.hastily ||
    ttb?.mainExtra ||
    ttb?.completely ||
    hltbMain ||
    0;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const minutes = Math.round(seconds / 60);
  // HLTB serves seconds; guard against a manually entered hours value so the
  // forecast never claims a multi-year target from a unit mismatch.
  if (minutes < 10 || minutes > 1_000_000) return null;
  return minutes;
}

export interface TimeToBeatForecast {
  gameId: string;
  gameName: string;
  targetMinutes: number;
  playedMinutes: number;
  remainingMinutes: number;
  progressPct: number;
  averageSessionMinutes: number | null;
  sessionsNeeded: number | null;
  recentSessions: number;
  recentMinutes: number;
  recentDailyMinutes: number;
  projectedDays: number | null;
  projectedDate: string | null;
  status: "onTrack" | "limited" | "noPace";
}

interface GameSessionIndexEntry {
  minutes: number;
  count: number;
  recentMinutes: number;
  recentCount: number;
}

function buildGameSessionIndex(
  sessions: GameSession[],
  recentCutoff: number,
): Map<string, GameSessionIndexEntry> {
  const map = new Map<string, GameSessionIndexEntry>();
  for (const session of sessions) {
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    const endMs = sessionEndDate(session).getTime();
    if (!Number.isFinite(endMs)) continue;
    let entry = map.get(session.gameId);
    if (!entry) {
      entry = { minutes: 0, count: 0, recentMinutes: 0, recentCount: 0 };
      map.set(session.gameId, entry);
    }
    entry.minutes += session.durationMin;
    entry.count += 1;
    if (endMs >= recentCutoff) {
      entry.recentMinutes += session.durationMin;
      entry.recentCount += 1;
    }
  }
  return map;
}

/** Per-game time-to-beat estimates. All numbers are rounded and projections
 *  are only produced with enough recent play data (at least 2 sessions and 30
 *  minutes inside the last 30 days). */
export function buildTimeToBeatForecasts(
  allSessions: GameSession[],
  games: Game[],
  now = new Date(),
): TimeToBeatForecast[] {
  const nowMs = now.getTime();
  const recentCutoff = nowMs - RECENT_WINDOW_DAYS * 86_400_000;
  const today = startOfLocalDay(now);
  const index = buildGameSessionIndex(allSessions, recentCutoff);
  const out: TimeToBeatForecast[] = [];

  for (const game of games) {
    if (game.playStatus === "completed" || game.playStatus === "abandoned") continue;
    const targetMinutes = resolveTargetMinutes(game);
    if (targetMinutes === null) continue;
    const entry = index.get(game.id);
    const sessionMinutes = entry?.minutes ?? 0;
    const syncedMinutes = parsePlayTime(game.playTime || "0h");
    const playedMinutes = Math.max(sessionMinutes, syncedMinutes);
    const remainingMinutes = Math.round(targetMinutes - playedMinutes);
    if (remainingMinutes <= 0) continue;

    const averageSessionMinutes =
      entry && entry.count > 0 ? Math.max(1, Math.round(entry.minutes / entry.count)) : null;
    const sessionsNeeded =
      averageSessionMinutes && averageSessionMinutes > 0
        ? Math.max(1, Math.min(999, Math.ceil(remainingMinutes / averageSessionMinutes)))
        : null;

    const recentCount = entry?.recentCount ?? 0;
    const recentMinutes = Math.round(entry?.recentMinutes ?? 0);
    const recentDailyMinutes = recentMinutes / RECENT_WINDOW_DAYS;
    const enoughData = recentCount >= 2 && recentMinutes >= 30 && recentDailyMinutes > 0;
    let projectedDays: number | null = null;
    let projectedDate: string | null = null;
    if (enoughData) {
      const days = Math.ceil(remainingMinutes / recentDailyMinutes);
      if (Number.isFinite(days) && days > 0 && days <= PROJECTION_DAYS_CAP) {
        projectedDays = days;
        projectedDate = localDayKey(addLocalDays(today, days));
      }
    }
    const status: TimeToBeatForecast["status"] = enoughData
      ? "onTrack"
      : recentCount > 0
        ? "limited"
        : "noPace";

    out.push({
      gameId: game.id,
      gameName: gameDisplayName(game),
      targetMinutes: Math.round(targetMinutes),
      playedMinutes: Math.round(playedMinutes),
      remainingMinutes,
      progressPct: Math.min(100, Math.round((playedMinutes / targetMinutes) * 100)),
      averageSessionMinutes,
      sessionsNeeded,
      recentSessions: recentCount,
      recentMinutes,
      recentDailyMinutes: Math.round(recentDailyMinutes * 10) / 10,
      projectedDays,
      projectedDate,
      status,
    });
  }

  return out.sort((a, b) => {
    const aPlaying = a.playedMinutes > 0 ? 1 : 0;
    const bPlaying = b.playedMinutes > 0 ? 1 : 0;
    if (aPlaying !== bPlaying) return bPlaying - aPlaying;
    if (a.status !== b.status) {
      const order = { onTrack: 0, limited: 1, noPace: 2 } as const;
      return order[a.status] - order[b.status];
    }
    if (a.remainingMinutes !== b.remainingMinutes) return a.remainingMinutes - b.remainingMinutes;
    return a.gameName.localeCompare(b.gameName);
  });
}

// ─── Genre & routine insights ────────────────────────────────────────────────

export interface GenreInsight {
  genre: string;
  minutes: number;
  pct: number;
}

export function buildGenreInsight(sessions: GameSession[], games: Game[]): GenreInsight | null {
  if (sessions.length === 0 || games.length === 0) return null;
  const genresByGame = new Map<string, string[]>();
  for (const game of games) {
    const genres = game.genres;
    if (!genres || genres.length === 0) continue;
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const raw of genres) {
      const label = raw.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push(label);
    }
    if (cleaned.length > 0) genresByGame.set(game.id, cleaned);
  }
  const totals = new Map<string, number>();
  let periodMinutes = 0;
  for (const session of sessions) {
    const minutes = Number.isFinite(session.durationMin) ? Math.max(0, session.durationMin) : 0;
    if (minutes <= 0) continue;
    periodMinutes += minutes;
    const genres = genresByGame.get(session.gameId);
    if (!genres) continue;
    for (const label of genres) {
      totals.set(label, (totals.get(label) ?? 0) + minutes);
    }
  }
  if (totals.size === 0 || periodMinutes <= 0) return null;
  let best: GenreInsight | null = null;
  for (const [genre, minutes] of totals) {
    if (!best || minutes > best.minutes) {
      best = {
        genre,
        minutes: Math.round(minutes),
        pct: Math.min(100, Math.round((minutes / periodMinutes) * 100)),
      };
    }
  }
  return best;
}

export interface RoutineInsight {
  minutes: number;
  sharePct: number;
  /** Monday-first weekday index 0..6 (null for dayparts). */
  weekday?: number;
  daypart?: ForecastDaypart;
}

function buildRoutineStats(sessions: GameSession[]): {
  bestDay: RoutineInsight | null;
  bestDaypart: RoutineInsight | null;
  bestHour: { hour: number; minutes: number; sharePct: number } | null;
} {
  const weekdayMinutes = [0, 0, 0, 0, 0, 0, 0];
  const daypartMinutes: Record<ForecastDaypart, number> = {
    morning: 0,
    afternoon: 0,
    evening: 0,
    night: 0,
  };
  const hourMinutes = new Array<number>(24).fill(0);
  let total = 0;
  for (const session of sessions) {
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    const start = sessionStartDate(session);
    if (Number.isNaN(start.getTime())) continue;
    const minutes = session.durationMin;
    total += minutes;
    const weekday = (start.getDay() + 6) % 7;
    weekdayMinutes[weekday] += minutes;
    daypartMinutes[forecastDaypartForHour(start.getHours())] += minutes;
    hourMinutes[start.getHours()] += minutes;
  }
  if (total <= 0) return { bestDay: null, bestDaypart: null, bestHour: null };

  let bestDay: RoutineInsight | null = null;
  let bestWeekday = 0;
  for (let i = 0; i < weekdayMinutes.length; i += 1) {
    if (!bestDay || weekdayMinutes[i] > bestDay.minutes) {
      bestDay = {
        weekday: i,
        minutes: Math.round(weekdayMinutes[i]),
        sharePct: Math.round((weekdayMinutes[i] / total) * 100),
      };
      bestWeekday = i;
    }
  }
  if (bestDay && weekdayMinutes[bestWeekday] <= 0) bestDay = null;

  let bestDaypart: RoutineInsight | null = null;
  let bestPartKey: ForecastDaypart = "morning";
  for (const key of ["morning", "afternoon", "evening", "night"] as ForecastDaypart[]) {
    if (!bestDaypart || daypartMinutes[key] > bestDaypart.minutes) {
      bestDaypart = {
        daypart: key,
        minutes: Math.round(daypartMinutes[key]),
        sharePct: Math.round((daypartMinutes[key] / total) * 100),
      };
      bestPartKey = key;
    }
  }
  if (bestDaypart && daypartMinutes[bestPartKey] <= 0) bestDaypart = null;

  let bestHour: { hour: number; minutes: number; sharePct: number } | null = null;
  for (let hour = 0; hour < 24; hour += 1) {
    if (!bestHour || hourMinutes[hour] > bestHour.minutes) {
      bestHour = {
        hour,
        minutes: Math.round(hourMinutes[hour]),
        sharePct: Math.round((hourMinutes[hour] / total) * 100),
      };
    }
  }
  if (bestHour && bestHour.minutes <= 0) bestHour = null;
  return { bestDay, bestDaypart, bestHour };
}

// ─── Pace vs goals ───────────────────────────────────────────────────────────

export interface WeeklyPace {
  minutes: number;
  targetMin: number;
  percent: number;
  remainingMin: number;
  reached: boolean;
  recentDailyAverage: number;
  /** This week's total so far plus recent daily average for remaining days. */
  projectedMinutes: number | null;
  daysLeftAfterToday: number;
  neededPerDay: number | null;
  weekStart: string;
  weekEnd: string;
}

export interface MonthlyPace {
  month: string;
  minutes: number;
  sessions: number;
  activeDays: number;
  dailyAverage: number;
  projectedMinutes: number | null;
  daysLeftAfterToday: number;
  completedGames: number;
  completedTarget: number;
  completedPercent: number;
  completedReached: boolean;
  completedList: CompletedGameEvidence[];
}

const EMPTY_FORECAST_SESSIONS: GameSession[] = [];

interface PaceScan {
  weekMinutes: number;
  /** Recent (last 28 days) minutes per day. */
  recentDailyMinutes: number;
  monthMinutes: number;
  monthSessionCount: number;
  monthDays: Set<string>;
  latestSessionByGame: Map<string, number>;
}

/** Single pass over history for everything the weekly/monthly pace cards and
 *  completed-games list need, parsing each session date once. */
function scanPaceSessions(
  allSessions: GameSession[],
  now: Date,
  weekStart: string,
  weekEnd: string,
  monthPrefix: string,
): PaceScan {
  const nowMs = now.getTime();
  const cutoff = nowMs - 28 * 86_400_000;
  const recentUpperBound = nowMs + 60_000;
  const scan: PaceScan = {
    weekMinutes: 0,
    recentDailyMinutes: 0,
    monthMinutes: 0,
    monthSessionCount: 0,
    monthDays: new Set<string>(),
    latestSessionByGame: new Map<string, number>(),
  };
  for (const session of allSessions) {
    const end = sessionEndDate(session);
    const endMs = end.getTime();
    if (!Number.isFinite(endMs)) continue;
    if (endMs > 0) {
      const previous = scan.latestSessionByGame.get(session.gameId);
      if (previous === undefined || endMs > previous) {
        scan.latestSessionByGame.set(session.gameId, endMs);
      }
    }
    const durationValid = Number.isFinite(session.durationMin) && session.durationMin > 0;
    if (durationValid && endMs >= cutoff && endMs <= recentUpperBound) {
      scan.recentDailyMinutes += session.durationMin;
    }
    const day = localDayKey(end);
    if (day >= weekStart && day <= weekEnd) {
      scan.weekMinutes += session.durationMin;
    }
    if (durationValid && day.startsWith(monthPrefix)) {
      scan.monthMinutes += session.durationMin;
      scan.monthSessionCount += 1;
      scan.monthDays.add(day);
    }
  }
  scan.recentDailyMinutes /= 28;
  return scan;
}

function buildWeeklyPace(
  weeklyTargetMin: number,
  now: Date,
  scan: PaceScan,
): WeeklyPace {
  const week = weekWindow(now);
  const minutes = Math.max(0, Math.round(scan.weekMinutes));
  const target = Math.max(0, Math.round(weeklyTargetMin));
  const remaining = target > 0 ? Math.max(0, target - minutes) : 0;
  const reached = target > 0 && minutes >= target;
  const recentDaily = scan.recentDailyMinutes;
  const dayIndex = (now.getDay() + 6) % 7;
  const daysLeft = 6 - dayIndex;
  const projectedMinutes =
    recentDaily > 0 || minutes > 0
      ? Math.round(minutes + recentDaily * daysLeft)
      : null;
  return {
    minutes,
    targetMin: target,
    percent: target > 0 ? Math.min(100, Math.round((minutes / target) * 100)) : 0,
    remainingMin: remaining,
    reached,
    recentDailyAverage: Math.round(recentDaily * 10) / 10,
    projectedMinutes,
    daysLeftAfterToday: daysLeft,
    neededPerDay: target > 0 && !reached ? Math.ceil(remaining / (daysLeft + 1)) : null,
    weekStart: week.startDate,
    weekEnd: week.endDate,
  };
}

function buildMonthlyPace(
  games: Game[],
  goals: ActivityGoals | undefined,
  now: Date,
  scan: PaceScan,
): MonthlyPace {
  const month = monthKey(now);
  const minutes = scan.monthMinutes;
  const sessionCount = scan.monthSessionCount;
  const daysElapsed = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysLeft = Math.max(0, daysInMonth - daysElapsed);
  const recentDaily = scan.recentDailyMinutes;
  const projectedMinutes =
    recentDaily > 0 || minutes > 0
      ? Math.round(minutes + recentDaily * daysLeft)
      : null;
  const completedList = completedGamesInMonth(
    games,
    EMPTY_FORECAST_SESSIONS,
    month,
    scan.latestSessionByGame,
  );
  const completedTarget = goals?.monthlyCompletedTarget ?? 0;
  const completedGames = completedList.length;
  return {
    month,
    minutes: Math.round(minutes),
    sessions: sessionCount,
    activeDays: scan.monthDays.size,
    dailyAverage: Math.round(minutes / Math.max(1, daysElapsed)),
    projectedMinutes,
    daysLeftAfterToday: daysLeft,
    completedGames,
    completedTarget,
    completedPercent:
      completedTarget > 0
        ? Math.min(100, Math.round((completedGames / completedTarget) * 100))
        : 0,
    completedReached: completedTarget > 0 && completedGames >= completedTarget,
    completedList,
  };
}

// ─── Telemetry correlations ──────────────────────────────────────────────────

export interface FpsByDaypart {
  key: ForecastDaypart;
  avgFps: number;
  sessions: number;
  minutes: number;
}

export interface SessionLengthTelemetry {
  longCount: number;
  shortCount: number;
  longAvgFps: number;
  shortAvgFps: number;
  longAvgGpuTemp: number | null;
  shortAvgGpuTemp: number | null;
  longThresholdMin: number;
}

function buildFpsByDaypart(sessions: GameSession[]): FpsByDaypart[] {
  interface Bucket {
    fpsWeighted: number;
    minutes: number;
    sessions: number;
  }
  const buckets = new Map<ForecastDaypart, Bucket>();
  for (const session of sessions) {
    const fps = session.metrics?.avgFps;
    if (typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0) continue;
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    const hour = sessionStartDate(session).getHours();
    if (!Number.isFinite(hour)) continue;
    const key = forecastDaypartForHour(hour);
    const bucket = buckets.get(key) ?? { fpsWeighted: 0, minutes: 0, sessions: 0 };
    bucket.fpsWeighted += fps * session.durationMin;
    bucket.minutes += session.durationMin;
    bucket.sessions += 1;
    buckets.set(key, bucket);
  }
  const out: FpsByDaypart[] = [];
  for (const [key, bucket] of buckets) {
    if (bucket.minutes <= 0) continue;
    out.push({
      key,
      avgFps: Math.round(bucket.fpsWeighted / bucket.minutes),
      sessions: bucket.sessions,
      minutes: Math.round(bucket.minutes),
    });
  }
  return out.sort((a, b) => b.avgFps - a.avgFps);
}

function buildSessionLengthTelemetry(
  sessions: GameSession[],
  thresholdMin = 90,
): SessionLengthTelemetry | null {
  let longCount = 0;
  let shortCount = 0;
  let longFpsSum = 0;
  let shortFpsSum = 0;
  let longGpuSum = 0;
  let shortGpuSum = 0;
  let longGpuCount = 0;
  let shortGpuCount = 0;
  for (const session of sessions) {
    const metrics = session.metrics;
    const fps = metrics?.avgFps;
    if (!metrics || typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0) continue;
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    const isLong = session.durationMin >= thresholdMin;
    if (isLong) {
      longCount += 1;
      longFpsSum += fps;
      const temp = metrics.avgGpuTemp;
      if (typeof temp === "number" && Number.isFinite(temp) && temp > 0) {
        longGpuSum += temp;
        longGpuCount += 1;
      }
    } else {
      shortCount += 1;
      shortFpsSum += fps;
      const temp = metrics.avgGpuTemp;
      if (typeof temp === "number" && Number.isFinite(temp) && temp > 0) {
        shortGpuSum += temp;
        shortGpuCount += 1;
      }
    }
  }
  if (longCount < 2 || shortCount < 2) return null;
  return {
    longCount,
    shortCount,
    longAvgFps: Math.round(longFpsSum / longCount),
    shortAvgFps: Math.round(shortFpsSum / shortCount),
    longAvgGpuTemp: longGpuCount > 0 ? Math.round(longGpuSum / longGpuCount) : null,
    shortAvgGpuTemp: shortGpuCount > 0 ? Math.round(shortGpuSum / shortGpuCount) : null,
    longThresholdMin: thresholdMin,
  };
}

// ─── Aggregate ───────────────────────────────────────────────────────────────

export interface ForecastInsightsInput {
  /** Period-scoped sessions (source/game scope already applied if desired). */
  sessions: GameSession[];
  /** History used for per-game forecasts, pace, completion and comparison. */
  allSessions: GameSession[];
  games: Game[];
  range: ActivityRange;
  goals?: ActivityGoals;
  now?: Date;
}

export interface ForecastPeriodInsightsInput {
  sessions: GameSession[];
  allSessions: GameSession[];
  games: Game[];
  range: ActivityRange;
}

export interface ForecastTimeInsightsInput {
  allSessions: GameSession[];
  games: Game[];
  goals?: ActivityGoals;
  now?: Date;
}

export interface ForecastPeriodInsights {
  genre: GenreInsight | null;
  bestDay: RoutineInsight | null;
  bestDaypart: RoutineInsight | null;
  bestHour: { hour: number; minutes: number; sharePct: number } | null;
  comparison: PeriodComparison | null;
  fpsByDaypart: FpsByDaypart[];
  sessionLengthTelemetry: SessionLengthTelemetry | null;
  periodSessions: number;
  periodMinutes: number;
}

export interface ForecastTimeInsights {
  timeToBeat: TimeToBeatForecast[];
  weeklyPace: WeeklyPace;
  monthlyPace: MonthlyPace;
}

export interface ForecastInsights extends ForecastPeriodInsights, ForecastTimeInsights {}

/** Range-scoped insights that do not depend on the current clock. */
export function buildForecastPeriodInsights(
  input: ForecastPeriodInsightsInput,
): ForecastPeriodInsights {
  const periodSessions = filterSessionsToRange(input.sessions, input.range);
  const routine = buildRoutineStats(periodSessions);
  const genre = buildGenreInsight(periodSessions, input.games);
  let comparison: PeriodComparison | null = null;
  try {
    comparison = buildRangeComparison(input.allSessions, input.range);
  } catch {
    comparison = null;
  }
  return {
    genre,
    bestDay: routine.bestDay,
    bestDaypart: routine.bestDaypart,
    bestHour: routine.bestHour,
    comparison,
    fpsByDaypart: buildFpsByDaypart(periodSessions),
    sessionLengthTelemetry: buildSessionLengthTelemetry(periodSessions),
    periodSessions: periodSessions.length,
    periodMinutes: Math.round(
      periodSessions.reduce(
        (sum, session) =>
          sum + (Number.isFinite(session.durationMin) ? Math.max(0, session.durationMin) : 0),
        0,
      ),
    ),
  };
}

/** Clock-dependent projections and pace cards. */
export function buildForecastTimeInsights(
  input: ForecastTimeInsightsInput,
): ForecastTimeInsights {
  const now = input.now ?? new Date();
  const week = weekWindow(now);
  const scan = scanPaceSessions(
    input.allSessions,
    now,
    week.startDate,
    week.endDate,
    `${monthKey(now)}-`,
  );
  return {
    timeToBeat: buildTimeToBeatForecasts(input.allSessions, input.games, now),
    weeklyPace: buildWeeklyPace(input.goals?.weeklyTargetMin ?? 0, now, scan),
    monthlyPace: buildMonthlyPace(input.games, input.goals, now, scan),
  };
}

export function buildForecastInsights(input: ForecastInsightsInput): ForecastInsights {
  return {
    ...buildForecastPeriodInsights(input),
    ...buildForecastTimeInsights(input),
  };
}

/** Default 30-day window ending today, for callers without an explicit range. */
export function defaultForecastRange(now = new Date()): ActivityRange {
  const end = startOfLocalDay(now);
  const start = addLocalDays(end, -29);
  return {
    key: "30d",
    startDate: localDayKey(start),
    endDate: localDayKey(end),
  };
}

/** Build a concrete `ActivityRange` from loose start/end props. */
export function resolveForecastRange(
  range: { startDate?: string; endDate?: string; key?: ActivityRange["key"] } | undefined,
  now = new Date(),
): ActivityRange {
  const fallback = defaultForecastRange(now);
  if (!range) return fallback;
  const parsedStart = range.startDate ? parseLocalDayKey(range.startDate) : null;
  const parsedEnd = range.endDate ? parseLocalDayKey(range.endDate) : null;
  const endDate = parsedEnd ? localDayKey(parsedEnd) : fallback.endDate;
  const startDate = parsedStart && parsedStart <= (parsedEnd ?? startOfLocalDay(now))
    ? localDayKey(parsedStart)
    : fallback.startDate;
  return { key: range.key ?? "custom", startDate, endDate };
}

/** Exported for tests/consumers that need the same week anchor as goals. */
export function forecastWeekStart(date = new Date()): Date {
  return startOfWeek(date);
}

/** Exported for callers that need a local day key relative to a forecast date. */
export function forecastDayKeyFor(date: Date): string {
  return localDayKey(date);
}

/** Small helper kept public for the panel: "Monday" indices → localized name. */
export function forecastWeekdayLabel(weekday: number, language: string): string {
  const safe = ((Math.round(weekday) % 7) + 7) % 7;
  return new Date(2026, 0, 5 + safe).toLocaleDateString(language, { weekday: "long" });
}

/** Ensure the session date is a valid local day key (helper for UI previews). */
export function safeSessionDayKey(session: Pick<GameSession, "date">): string | null {
  const date = new Date(session.date);
  if (Number.isNaN(date.getTime())) return null;
  return sessionDayKey(session);
}
