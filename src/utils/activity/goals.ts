import type { Game, GameSession } from "../../types/game";
import { gameDisplayName } from "../../types/game";
import { addLocalDays, localDayKey, parseLocalDayKey } from "./range";
import { currentDayStreak, sessionDayKey, sessionEndDate } from "./sessionTime";
import {
  MAX_WEEKLY_GOAL_MIN,
  minutesThisWeek,
  startOfWeek,
  weekWindow,
  weeklyGoalProgress,
  type WeeklyGoalProgress,
} from "./weeklyGoal";

export const ACTIVITY_GOALS_VERSION = 1 as const;
export const MAX_PER_GAME_GOALS = 30;
export const MAX_GOAL_HISTORY = 60;
export const MAX_PER_GAME_TARGET_MIN = 100_000;
export const MAX_MONTHLY_COMPLETED_TARGET = 100;
export const MAX_STREAK_TARGET = 365;
export const MAX_DEADLINE_YEAR = 2100;

export type GoalHistoryKind = "weekly" | "perGame" | "monthlyCompleted" | "streak";
export type GoalUnit = "minutes" | "games" | "days" | "weeks";
export type StreakUnit = "daily" | "weekly";

export interface PerGameGoal {
  id: string;
  gameId: string;
  gameName?: string;
  /** Positive integer minutes. */
  targetMinutes: number;
  /** Optional local `YYYY-MM-DD` deadline (inclusive). */
  deadline?: string;
  createdAt: number;
}

export interface StreakGoal {
  unit: StreakUnit;
  /** 0 disables the streak goal. */
  target: number;
}

export interface GoalHistoryEntry {
  id: string;
  kind: GoalHistoryKind;
  goalId?: string;
  gameId?: string;
  gameName?: string;
  unit: GoalUnit;
  target: number;
  achieved: number;
  periodKey: string;
  achievedAt: number;
}

export interface ActivityGoals {
  version: typeof ACTIVITY_GOALS_VERSION;
  weeklyTargetMin: number;
  perGame: PerGameGoal[];
  monthlyCompletedTarget: number;
  streakTarget: StreakGoal;
  history: GoalHistoryEntry[];
  updatedAt: number;
}

export interface GoalAchievementInput {
  kind: GoalHistoryKind;
  goalId?: string;
  gameId?: string;
  gameName?: string;
  unit: GoalUnit;
  target: number;
  achieved: number;
  periodKey: string;
  achievedAt: number;
}

export type GoalProgressKind = GoalHistoryKind;

export interface GoalProgressCard {
  id: string;
  kind: GoalProgressKind;
  goalId?: string;
  gameId?: string;
  gameName?: string;
  unit: GoalUnit;
  target: number;
  current: number;
  percent: number;
  reached: boolean;
  overdue: boolean;
  deadline?: string;
  periodKey: string;
  achievedAt?: number;
}

export interface CompletedGameEvidence {
  gameId: string;
  gameName: string;
  day: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function sanitizeTargetInt(value: unknown, max: number): number {
  const n = finiteNumber(value);
  if (n === null || n <= 0) return 0;
  return Math.min(max, Math.max(1, Math.round(n)));
}

export function sanitizeDeadline(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim();
  const parsed = parseLocalDayKey(key);
  if (!parsed || parsed.getFullYear() > MAX_DEADLINE_YEAR || parsed.getFullYear() < 2000) {
    return undefined;
  }
  return key;
}

export function createDefaultActivityGoals(now = Date.now()): ActivityGoals {
  return {
    version: ACTIVITY_GOALS_VERSION,
    weeklyTargetMin: 0,
    perGame: [],
    monthlyCompletedTarget: 0,
    streakTarget: { unit: "daily", target: 0 },
    history: [],
    updatedAt: now,
  };
}

export function sanitizeGoalHistoryEntry(value: unknown): GoalHistoryEntry | null {
  if (!isRecord(value)) return null;
  const kinds: readonly GoalHistoryKind[] = ["weekly", "perGame", "monthlyCompleted", "streak"];
  const units: readonly GoalUnit[] = ["minutes", "games", "days", "weeks"];
  if (typeof value.kind !== "string" || !(kinds as readonly string[]).includes(value.kind)) {
    return null;
  }
  if (typeof value.unit !== "string" || !(units as readonly string[]).includes(value.unit)) {
    return null;
  }
  const target = finiteNumber(value.target);
  const achieved = finiteNumber(value.achieved);
  const achievedAt = finiteNumber(value.achievedAt);
  const periodKey = typeof value.periodKey === "string" ? value.periodKey.trim().slice(0, 80) : "";
  if (target === null || achieved === null || achievedAt === null || achievedAt <= 0 || !periodKey) {
    return null;
  }
  const entry: GoalHistoryEntry = {
    id:
      typeof value.id === "string" && value.id
        ? value.id.slice(0, 80)
        : `${value.kind}-${periodKey}-${Math.round(achievedAt)}`,
    kind: value.kind as GoalHistoryKind,
    unit: value.unit as GoalUnit,
    target: Math.max(1, Math.round(target)),
    achieved: Math.max(0, Math.round(achieved)),
    periodKey,
    achievedAt: Math.round(achievedAt),
  };
  if (typeof value.goalId === "string" && value.goalId) entry.goalId = value.goalId.slice(0, 80);
  if (typeof value.gameId === "string" && value.gameId) entry.gameId = value.gameId.slice(0, 120);
  if (typeof value.gameName === "string" && value.gameName) {
    entry.gameName = value.gameName.slice(0, 200);
  }
  return entry;
}

function sanitizePerGameGoal(value: unknown, index: number): PerGameGoal | null {
  if (!isRecord(value)) return null;
  const gameId = typeof value.gameId === "string" ? value.gameId.trim().slice(0, 120) : "";
  if (!gameId) return null;
  const targetMinutes = sanitizeTargetInt(value.targetMinutes, MAX_PER_GAME_TARGET_MIN);
  if (targetMinutes <= 0) return null;
  const createdAtRaw = finiteNumber(value.createdAt);
  const createdAt =
    createdAtRaw !== null && createdAtRaw > 0 ? Math.min(createdAtRaw, 4_102_444_800_000) : Date.now();
  const id =
    typeof value.id === "string" && value.id.trim()
      ? value.id.trim().slice(0, 80)
      : `pg-${gameId.slice(0, 40)}-${index}`;
  const goal: PerGameGoal = { id, gameId, targetMinutes, createdAt };
  if (typeof value.gameName === "string" && value.gameName.trim()) {
    goal.gameName = value.gameName.trim().slice(0, 200);
  }
  const deadline = sanitizeDeadline(value.deadline);
  if (deadline) goal.deadline = deadline;
  return goal;
}

export function sanitizeActivityGoals(value: unknown): ActivityGoals {
  const defaults = createDefaultActivityGoals();
  if (!isRecord(value)) return defaults;

  const weeklyRaw = finiteNumber(value.weeklyTargetMin);
  const weeklyTargetMin =
    weeklyRaw !== null && weeklyRaw > 0
      ? Math.min(MAX_WEEKLY_GOAL_MIN, Math.max(1, Math.round(weeklyRaw)))
      : 0;

  const perGame: PerGameGoal[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(value.perGame)) {
    for (let i = 0; i < value.perGame.length && perGame.length < MAX_PER_GAME_GOALS; i += 1) {
      const goal = sanitizePerGameGoal(value.perGame[i], i);
      if (!goal || seenIds.has(goal.id)) continue;
      seenIds.add(goal.id);
      perGame.push(goal);
    }
  }

  const monthlyCompletedTarget = sanitizeTargetInt(
    value.monthlyCompletedTarget,
    MAX_MONTHLY_COMPLETED_TARGET,
  );

  let streakTarget: StreakGoal = { unit: "daily", target: 0 };
  if (isRecord(value.streakTarget)) {
    const unit: StreakUnit = value.streakTarget.unit === "weekly" ? "weekly" : "daily";
    const target = sanitizeTargetInt(value.streakTarget.target, MAX_STREAK_TARGET);
    streakTarget = { unit, target };
  }

  const history: GoalHistoryEntry[] = [];
  const seenHistory = new Set<string>();
  if (Array.isArray(value.history)) {
    for (const candidate of value.history) {
      const entry = sanitizeGoalHistoryEntry(candidate);
      if (!entry) continue;
      const dedupeKey = `${entry.kind}:${entry.goalId ?? ""}:${entry.periodKey}`;
      if (seenHistory.has(dedupeKey)) continue;
      seenHistory.add(dedupeKey);
      history.push(entry);
    }
  }
  history.sort((a, b) => b.achievedAt - a.achievedAt);

  const updatedRaw = finiteNumber(value.updatedAt);
  return {
    version: ACTIVITY_GOALS_VERSION,
    weeklyTargetMin,
    perGame,
    monthlyCompletedTarget,
    streakTarget,
    history: history.slice(0, MAX_GOAL_HISTORY),
    updatedAt: updatedRaw !== null && updatedRaw > 0 ? updatedRaw : Date.now(),
  };
}

export function goalHistoryDedupeKey(entry: Pick<GoalHistoryEntry, "kind" | "goalId" | "periodKey">): string {
  return `${entry.kind}:${entry.goalId ?? ""}:${entry.periodKey}`;
}

export function appendGoalHistory(
  goals: ActivityGoals,
  achievements: GoalAchievementInput[],
): { goals: ActivityGoals; added: number } {
  if (achievements.length === 0) return { goals, added: 0 };
  const seen = new Set(goals.history.map(goalHistoryDedupeKey));
  const additions: GoalHistoryEntry[] = [];
  for (const candidate of achievements) {
    const entry = sanitizeGoalHistoryEntry({
      ...candidate,
      id: `${candidate.kind}-${candidate.goalId ?? candidate.gameId ?? ""}-${candidate.periodKey}`,
    });
    if (!entry) continue;
    const key = goalHistoryDedupeKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    additions.push(entry);
  }
  if (additions.length === 0) return { goals, added: 0 };
  const history = [...additions, ...goals.history]
    .sort((a, b) => b.achievedAt - a.achievedAt)
    .slice(0, MAX_GOAL_HISTORY);
  return {
    goals: { ...goals, history, updatedAt: Date.now() },
    added: additions.length,
  };
}

// ─── Completion evidence & progress ─────────────────────────────────────────

function completionTimestamp(game: Game): number | null {
  const extra = game as Game & { completedAt?: unknown };
  if (typeof extra.completedAt === "number" && Number.isFinite(extra.completedAt) && extra.completedAt > 0) {
    return extra.completedAt;
  }
  if (typeof extra.completedAt === "string") {
    const parsed = Date.parse(extra.completedAt);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * Best available completion date for a game marked completed. The schema has
 * no dedicated completion timestamp yet, so this falls back through: a runtime
 * `completedAt` if present → `lastPlayed` → newest session end → `addedAt`.
 * That last resort is an estimate and the UI labels the metric accordingly.
 */
export function inferCompletionDay(
  game: Game,
  latestSessionByGame?: Map<string, number>,
): string | null {
  const explicit = completionTimestamp(game);
  let time = explicit;
  if (time === null && typeof game.lastPlayed === "number" && Number.isFinite(game.lastPlayed) && game.lastPlayed > 0) {
    time = game.lastPlayed;
  }
  if (time === null && latestSessionByGame) {
    time = latestSessionByGame.get(game.id) ?? null;
  }
  if (time === null && typeof game.addedAt === "number" && Number.isFinite(game.addedAt) && game.addedAt > 0) {
    time = game.addedAt;
  }
  if (time === null) return null;
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return null;
  return localDayKey(date);
}

export function monthKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function buildLatestSessionByGame(sessions: GameSession[]): Map<string, number> {
  const latestSessionByGame = new Map<string, number>();
  for (const session of sessions) {
    const time = sessionEndDate(session).getTime();
    if (!Number.isFinite(time) || time <= 0) continue;
    const previous = latestSessionByGame.get(session.gameId);
    if (previous === undefined || time > previous) latestSessionByGame.set(session.gameId, time);
  }
  return latestSessionByGame;
}

export function completedGamesInMonth(
  games: Game[],
  sessions: GameSession[],
  month: string = monthKey(),
  latestSessionByGame?: Map<string, number>,
): CompletedGameEvidence[] {
  const latest = latestSessionByGame ?? buildLatestSessionByGame(sessions);
  const out: CompletedGameEvidence[] = [];
  for (const game of games) {
    if (game.playStatus !== "completed") continue;
    const day = inferCompletionDay(game, latest);
    if (!day || !day.startsWith(`${month}-`)) continue;
    out.push({ gameId: game.id, gameName: gameDisplayName(game), day });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

function activeDayKeys(sessions: GameSession[]): Set<string> {
  const days = new Set<string>();
  for (const session of sessions) {
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    const date = sessionEndDate(session);
    if (Number.isNaN(date.getTime())) continue;
    days.add(sessionDayKey(session));
  }
  return days;
}

function currentWeekStreakFromDays(days: Set<string>, today: Date): number {
  const activeWeeks = new Set<number>();
  for (const day of days) {
    const parsed = parseLocalDayKey(day);
    if (!parsed) continue;
    activeWeeks.add(startOfWeek(parsed).getTime());
  }
  if (activeWeeks.size === 0) return 0;
  let cursor = startOfWeek(today);
  if (!activeWeeks.has(cursor.getTime())) {
    cursor = addLocalDays(cursor, -7);
    if (!activeWeeks.has(cursor.getTime())) return 0;
  }
  let run = 0;
  for (let guard = 0; guard < 600; guard += 1) {
    if (!activeWeeks.has(cursor.getTime())) break;
    run += 1;
    cursor = addLocalDays(cursor, -7);
  }
  return run;
}

/** Consecutive weeks with at least one played day, counting the current week
 *  if active or otherwise the week before it. */
export function currentWeekStreak(sessions: GameSession[], today = new Date()): number {
  return currentWeekStreakFromDays(activeDayKeys(sessions), today);
}

function progressPercent(current: number, target: number): number {
  if (target <= 0) return 0;
  return Math.min(100, Math.round((current / target) * 100));
}

function clampElapsed(minutes: number): number {
  return Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
}

export function weeklyGoalCard(
  goals: ActivityGoals,
  sessions: GameSession[],
  now = new Date(),
): GoalProgressCard | null {
  if (goals.weeklyTargetMin <= 0) return null;
  const current = clampElapsed(minutesThisWeek(sessions, now));
  const progress = weeklyGoalProgress(current, goals.weeklyTargetMin);
  const week = weekWindow(now);
  return {
    id: "weekly",
    kind: "weekly",
    unit: "minutes",
    target: progress.targetMin,
    current: progress.minutes,
    percent: progress.percent,
    reached: progress.reached,
    overdue: false,
    periodKey: week.startDate,
    achievedAt: progress.reached ? now.getTime() : undefined,
  };
}

export function perGameGoalCards(
  goals: ActivityGoals,
  sessions: GameSession[],
  now = new Date(),
): GoalProgressCard[] {
  if (goals.perGame.length === 0) return [];
  const nowMs = now.getTime();
  // Index sessions per game once (sorted by end time) so each goal scans only
  // its own game's sessions instead of filtering the whole history per goal.
  const entriesByGame = new Map<string, Array<{ endMs: number; durationMin: number }>>();
  for (const session of sessions) {
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    const endMs = sessionEndDate(session).getTime();
    if (!Number.isFinite(endMs)) continue;
    let list = entriesByGame.get(session.gameId);
    if (!list) {
      list = [];
      entriesByGame.set(session.gameId, list);
    }
    list.push({ endMs, durationMin: session.durationMin });
  }
  for (const list of entriesByGame.values()) {
    list.sort((a, b) => a.endMs - b.endMs);
  }

  const cards: GoalProgressCard[] = [];
  for (const goal of goals.perGame) {
    const deadlineEnd = goal.deadline
      ? (() => {
          const parsed = parseLocalDayKey(goal.deadline!);
          if (!parsed) return Number.POSITIVE_INFINITY;
          const end = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 23, 59, 59, 999);
          return end.getTime();
        })()
      : Number.POSITIVE_INFINITY;

    const entries = entriesByGame.get(goal.gameId);
    let current = 0;
    let crossedAt: number | undefined;
    if (entries) {
      for (const entry of entries) {
        if (entry.endMs < goal.createdAt) continue;
        if (entry.endMs > deadlineEnd) break;
        current += entry.durationMin;
        if (crossedAt === undefined && current >= goal.targetMinutes) {
          crossedAt = entry.endMs;
        }
      }
    }
    current = Math.round(current);
    const reached = current >= goal.targetMinutes;
    const overdue = !reached && deadlineEnd < nowMs;
    const card: GoalProgressCard = {
      id: goal.id,
      kind: "perGame",
      goalId: goal.id,
      gameId: goal.gameId,
      gameName: goal.gameName,
      unit: "minutes",
      target: goal.targetMinutes,
      current,
      percent: progressPercent(current, goal.targetMinutes),
      reached,
      overdue,
      periodKey: goal.id,
      achievedAt: reached ? crossedAt ?? nowMs : undefined,
    };
    if (goal.deadline) card.deadline = goal.deadline;
    cards.push(card);
  }
  return cards;
}

function buildMonthlyCompletedCard(
  goals: ActivityGoals,
  sessions: GameSession[],
  games: Game[],
  now: Date,
  latestSessionByGame: Map<string, number>,
): GoalProgressCard | null {
  if (goals.monthlyCompletedTarget <= 0) return null;
  const month = monthKey(now);
  const current = completedGamesInMonth(games, sessions, month, latestSessionByGame).length;
  const reached = current >= goals.monthlyCompletedTarget;
  return {
    id: "monthlyCompleted",
    kind: "monthlyCompleted",
    unit: "games",
    target: goals.monthlyCompletedTarget,
    current,
    percent: progressPercent(current, goals.monthlyCompletedTarget),
    reached,
    overdue: false,
    periodKey: month,
    achievedAt: reached ? now.getTime() : undefined,
  };
}

export function monthlyCompletedCard(
  goals: ActivityGoals,
  sessions: GameSession[],
  games: Game[],
  now = new Date(),
): GoalProgressCard | null {
  if (goals.monthlyCompletedTarget <= 0) return null;
  return buildMonthlyCompletedCard(goals, sessions, games, now, buildLatestSessionByGame(sessions));
}

function buildStreakGoalCard(
  goals: ActivityGoals,
  activeDays: Set<string>,
  now: Date,
): GoalProgressCard | null {
  if (goals.streakTarget.target <= 0) return null;
  const unit: StreakUnit = goals.streakTarget.unit;
  const current =
    unit === "weekly" ? currentWeekStreakFromDays(activeDays, now) : currentDayStreak(activeDays, now);
  const reached = current >= goals.streakTarget.target;
  let periodKey = `${unit}:${localDayKey(now)}`;
  if (reached) {
    const steps = Math.max(0, current - 1);
    const start = addLocalDays(
      new Date(now.getFullYear(), now.getMonth(), now.getDate()),
      unit === "weekly" ? -steps * 7 : -steps,
    );
    const runStart = unit === "weekly" ? startOfWeek(start) : start;
    periodKey = `${unit}:${localDayKey(runStart)}`;
  }
  return {
    id: "streak",
    kind: "streak",
    unit: unit === "weekly" ? "weeks" : "days",
    target: goals.streakTarget.target,
    current,
    percent: progressPercent(current, goals.streakTarget.target),
    reached,
    overdue: false,
    periodKey,
    achievedAt: reached ? now.getTime() : undefined,
  };
}

export function streakGoalCard(
  goals: ActivityGoals,
  sessions: GameSession[],
  now = new Date(),
): GoalProgressCard | null {
  if (goals.streakTarget.target <= 0) return null;
  return buildStreakGoalCard(goals, activeDayKeys(sessions), now);
}

export function buildGoalProgress(
  goals: ActivityGoals,
  sessions: GameSession[],
  games: Game[],
  now = new Date(),
): GoalProgressCard[] {
  const cards: GoalProgressCard[] = [];
  const weekly = weeklyGoalCard(goals, sessions, now);
  if (weekly) cards.push(weekly);
  for (const card of perGameGoalCards(goals, sessions, now)) cards.push(card);
  if (goals.monthlyCompletedTarget > 0) {
    const monthly = buildMonthlyCompletedCard(
      goals,
      sessions,
      games,
      now,
      buildLatestSessionByGame(sessions),
    );
    if (monthly) cards.push(monthly);
  }
  if (goals.streakTarget.target > 0) {
    const streak = buildStreakGoalCard(goals, activeDayKeys(sessions), now);
    if (streak) cards.push(streak);
  }
  return cards;
}

export function achievementsFromProgress(cards: GoalProgressCard[]): GoalAchievementInput[] {
  const out: GoalAchievementInput[] = [];
  for (const card of cards) {
    if (!card.reached || card.overdue) continue;
    out.push({
      kind: card.kind,
      ...(card.goalId ? { goalId: card.goalId } : {}),
      ...(card.gameId ? { gameId: card.gameId } : {}),
      ...(card.gameName ? { gameName: card.gameName } : {}),
      unit: card.unit,
      target: card.target,
      achieved: card.current,
      periodKey: card.periodKey,
      achievedAt: card.achievedAt ?? Date.now(),
    });
  }
  return out;
}

export function weeklyProgressFromGoals(
  goals: ActivityGoals,
  sessions: GameSession[],
  now = new Date(),
): WeeklyGoalProgress {
  const minutes = minutesThisWeek(sessions, now);
  return weeklyGoalProgress(minutes, goals.weeklyTargetMin);
}
