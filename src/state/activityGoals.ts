import { useMemo, useSyncExternalStore } from "react";
import {
  ACTIVITY_GOALS_VERSION,
  MAX_MONTHLY_COMPLETED_TARGET,
  MAX_PER_GAME_GOALS,
  MAX_STREAK_TARGET,
  appendGoalHistory,
  createDefaultActivityGoals,
  sanitizeActivityGoals,
  sanitizeDeadline,
  sanitizeTargetInt,
  type ActivityGoals,
  type GoalAchievementInput,
  type PerGameGoal,
  type StreakUnit,
} from "../utils/activity/goals";
import {
  WEEKLY_GOAL_KEY,
  readWeeklyGoal,
  sanitizeWeeklyGoal,
  writeWeeklyGoal,
} from "../utils/activity/weeklyGoal";

/** Versioned localStorage key for the expanded goals model. The legacy weekly
 *  goal key remains the source of truth for the weekly number so the existing
 *  `useWeeklyGoal` / `ActivityGoalRing` stay in sync in both directions. */
export const ACTIVITY_GOALS_KEY = "gamelib.activity.goals.v1";

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function readRaw(storage: Storage | undefined, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function computeGoals(storage: Storage | undefined): ActivityGoals {
  if (!storage) return createDefaultActivityGoals();
  const raw = readRaw(storage, ACTIVITY_GOALS_KEY);
  let goals = createDefaultActivityGoals();
  if (raw) {
    try {
      goals = sanitizeActivityGoals(JSON.parse(raw) as unknown);
    } catch {
      goals = createDefaultActivityGoals();
    }
  }
  // Legacy weekly target wins when it differs, so edits made by the existing
  // ActivityGoalRing popover (which only knows the old key) are not lost.
  const legacyWeekly = readWeeklyGoal(storage);
  if (goals.weeklyTargetMin !== legacyWeekly) {
    goals = { ...goals, weeklyTargetMin: legacyWeekly };
  }
  return goals;
}

export function readActivityGoals(storage?: Storage): ActivityGoals {
  const target = storage ?? defaultStorage();
  return computeGoals(target);
}

let cachedGoals: ActivityGoals | null = null;
let cachedRaw: string | null = null;
let cachedLegacyRaw: string | null = null;
const EMPTY_GOALS = createDefaultActivityGoals(0);
const listeners = new Set<() => void>();
let watcherTimer: number | null = null;
let storageListenerAttached = false;

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* one bad subscriber must not block the rest */
    }
  }
}

function getActivityGoalsSnapshot(): ActivityGoals {
  const storage = defaultStorage();
  if (!storage) return cachedGoals ?? EMPTY_GOALS;
  const raw = readRaw(storage, ACTIVITY_GOALS_KEY);
  const legacyRaw = readRaw(storage, WEEKLY_GOAL_KEY);
  if (cachedGoals && raw === cachedRaw && legacyRaw === cachedLegacyRaw) {
    return cachedGoals;
  }
  const next = computeGoals(storage);
  cachedGoals = next;
  cachedRaw = raw;
  cachedLegacyRaw = legacyRaw;
  return next;
}

function hasExternalChange(): boolean {
  const storage = defaultStorage();
  if (!storage) return false;
  const raw = readRaw(storage, ACTIVITY_GOALS_KEY);
  const legacyRaw = readRaw(storage, WEEKLY_GOAL_KEY);
  return raw !== cachedRaw || legacyRaw !== cachedLegacyRaw;
}

function syncFromExternal(): void {
  // Polling is a fallback for same-window writes through the legacy weekly
  // key (storage events only fire in other windows). Skip while the window is
  // hidden and resync when it becomes visible/focused.
  if (typeof document !== "undefined" && document.hidden) return;
  if (!hasExternalChange()) return;
  getActivityGoalsSnapshot();
  emit();
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key !== null && event.key !== ACTIVITY_GOALS_KEY && event.key !== WEEKLY_GOAL_KEY) {
    return;
  }
  syncFromExternal();
}

function handleWake(): void {
  syncFromExternal();
}

function attachWatchers(): void {
  if (typeof window === "undefined") return;
  if (watcherTimer === null) {
    watcherTimer = window.setInterval(syncFromExternal, 1500);
  }
  if (!storageListenerAttached) {
    window.addEventListener("storage", handleStorageEvent);
    window.addEventListener("focus", handleWake);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleWake);
    }
    storageListenerAttached = true;
  }
}

function detachWatchers(): void {
  if (typeof window === "undefined") return;
  if (watcherTimer !== null) {
    window.clearInterval(watcherTimer);
    watcherTimer = null;
  }
  if (storageListenerAttached) {
    window.removeEventListener("storage", handleStorageEvent);
    window.removeEventListener("focus", handleWake);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleWake);
    }
    storageListenerAttached = false;
  }
}

export function subscribeActivityGoals(listener: () => void): () => void {
  listeners.add(listener);
  attachWatchers();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) detachWatchers();
  };
}

export function writeActivityGoals(
  goals: ActivityGoals,
  storage?: Storage,
): ActivityGoals {
  const target = storage ?? defaultStorage();
  const next = sanitizeActivityGoals({
    ...goals,
    version: ACTIVITY_GOALS_VERSION,
    updatedAt: goals.updatedAt > 0 ? goals.updatedAt : Date.now(),
  });
  if (!target) return next;
  const raw = JSON.stringify(next);
  const previousRaw = readRaw(target, ACTIVITY_GOALS_KEY);
  if (previousRaw !== raw) {
    try {
      target.setItem(ACTIVITY_GOALS_KEY, raw);
    } catch {
      /* quota/private mode — in-memory store below still notifies consumers */
    }
  }
  const legacyDesired = next.weeklyTargetMin > 0 ? String(Math.round(next.weeklyTargetMin)) : null;
  if (readRaw(target, WEEKLY_GOAL_KEY) !== legacyDesired) {
    writeWeeklyGoal(next.weeklyTargetMin, target);
  }
  const legacyRaw = readRaw(target, WEEKLY_GOAL_KEY);
  const isDefault = target === defaultStorage();
  if (isDefault) {
    const changed =
      cachedGoals === null || cachedRaw !== raw || cachedLegacyRaw !== legacyRaw;
    cachedGoals = next;
    cachedRaw = raw;
    cachedLegacyRaw = legacyRaw;
    if (changed) emit();
  }
  return next;
}

export function updateActivityGoals(
  updater: (current: ActivityGoals) => ActivityGoals,
  storage?: Storage,
): ActivityGoals {
  const target = storage ?? defaultStorage();
  const current = computeGoals(target);
  const next = updater(current);
  if (next === current) return current;
  return writeActivityGoals({ ...next, updatedAt: Date.now() }, target);
}

export function refreshActivityGoals(): void {
  syncFromExternal();
}

export function setWeeklyTarget(value: number, storage?: Storage): void {
  const target = sanitizeWeeklyGoal(String(value));
  const current = computeGoals(storage ?? defaultStorage());
  if (current.weeklyTargetMin === target) return;
  updateActivityGoals((goals) => ({ ...goals, weeklyTargetMin: target }), storage);
}

export interface PerGameGoalInput {
  gameId: string;
  gameName?: string;
  targetMinutes: number;
  deadline?: string;
}

export function addPerGameGoal(input: PerGameGoalInput, storage?: Storage): void {
  const gameId = input.gameId.trim().slice(0, 120);
  const targetMinutes = sanitizeTargetInt(input.targetMinutes, 100_000);
  if (!gameId || targetMinutes <= 0) return;
  const gameName = input.gameName?.trim().slice(0, 200);
  const deadline = sanitizeDeadline(input.deadline);
  updateActivityGoals((goals) => {
    const existingIndex = goals.perGame.findIndex((goal) => goal.gameId === gameId);
    if (existingIndex >= 0) {
      const perGame = goals.perGame.slice();
      perGame[existingIndex] = {
        ...perGame[existingIndex],
        gameName: gameName || perGame[existingIndex].gameName,
        targetMinutes,
        ...(deadline ? { deadline } : {}),
      };
      if (!deadline) delete perGame[existingIndex].deadline;
      return { ...goals, perGame };
    }
    if (goals.perGame.length >= MAX_PER_GAME_GOALS) return goals;
    const goal: PerGameGoal = {
      id: `pg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      gameId,
      ...(gameName ? { gameName } : {}),
      targetMinutes,
      ...(deadline ? { deadline } : {}),
      createdAt: Date.now(),
    };
    return { ...goals, perGame: [...goals.perGame, goal] };
  }, storage);
}

export function updatePerGameGoal(
  id: string,
  patch: { targetMinutes?: number; deadline?: string | null; gameName?: string },
  storage?: Storage,
): void {
  updateActivityGoals((goals) => {
    let changed = false;
    const perGame = goals.perGame.map((goal) => {
      if (goal.id !== id) return goal;
      changed = true;
      const next: PerGameGoal = { ...goal };
      if (patch.targetMinutes !== undefined) {
        const target = sanitizeTargetInt(patch.targetMinutes, 100_000);
        if (target > 0) next.targetMinutes = target;
      }
      if (patch.gameName !== undefined) {
        const name = patch.gameName.trim().slice(0, 200);
        if (name) next.gameName = name;
      }
      if (patch.deadline !== undefined) {
        const deadline = patch.deadline === null ? undefined : sanitizeDeadline(patch.deadline);
        if (deadline) next.deadline = deadline;
        else delete next.deadline;
      }
      return next;
    });
    return changed ? { ...goals, perGame } : goals;
  }, storage);
}

export function removePerGameGoal(id: string, storage?: Storage): void {
  updateActivityGoals((goals) => {
    if (!goals.perGame.some((goal) => goal.id === id)) return goals;
    return { ...goals, perGame: goals.perGame.filter((goal) => goal.id !== id) };
  }, storage);
}

export function setMonthlyCompletedTarget(count: number, storage?: Storage): void {
  const target = storage ?? defaultStorage();
  const next = sanitizeTargetInt(count, MAX_MONTHLY_COMPLETED_TARGET);
  const current = computeGoals(target);
  if (current.monthlyCompletedTarget === next) return;
  updateActivityGoals((goals) => ({ ...goals, monthlyCompletedTarget: next }), target);
}

export function setStreakTarget(unit: StreakUnit, target: number, storage?: Storage): void {
  const storageTarget = storage ?? defaultStorage();
  const cleanUnit: StreakUnit = unit === "weekly" ? "weekly" : "daily";
  const cleanTarget = sanitizeTargetInt(target, MAX_STREAK_TARGET);
  const current = computeGoals(storageTarget);
  const nextUnit = cleanTarget > 0 ? cleanUnit : current.streakTarget.unit;
  if (current.streakTarget.unit === nextUnit && current.streakTarget.target === cleanTarget) {
    return;
  }
  updateActivityGoals(
    (goals) => ({
      ...goals,
      streakTarget: { unit: nextUnit, target: cleanTarget },
    }),
    storageTarget,
  );
}

/** Append achieved goals to the bounded history log (deduped per goal/period). */
export function recordGoalHistory(
  achievements: GoalAchievementInput[],
  storage?: Storage,
): number {
  const target = storage ?? defaultStorage();
  const current = computeGoals(target);
  const { goals: next, added } = appendGoalHistory(current, achievements);
  if (added === 0) return 0;
  writeActivityGoals({ ...next, updatedAt: Date.now() }, target);
  return added;
}

export function clearGoalHistory(storage?: Storage): void {
  const target = storage ?? defaultStorage();
  const current = computeGoals(target);
  if (current.history.length === 0) return;
  writeActivityGoals({ ...current, history: [], updatedAt: Date.now() }, target);
}

export interface ActivityGoalsStore {
  goals: ActivityGoals;
  setWeeklyTarget: (value: number) => void;
  addPerGameGoal: (input: PerGameGoalInput) => void;
  updatePerGameGoal: (
    id: string,
    patch: { targetMinutes?: number; deadline?: string | null; gameName?: string },
  ) => void;
  removePerGameGoal: (id: string) => void;
  setMonthlyCompletedTarget: (count: number) => void;
  setStreakTarget: (unit: StreakUnit, target: number) => void;
  recordGoalHistory: (achievements: GoalAchievementInput[]) => number;
  clearGoalHistory: () => void;
  refresh: () => void;
}

export function useActivityGoals(): ActivityGoalsStore {
  const goals = useSyncExternalStore(
    subscribeActivityGoals,
    getActivityGoalsSnapshot,
    getActivityGoalsSnapshot,
  );
  return useMemo<ActivityGoalsStore>(
    () => ({
      goals,
      setWeeklyTarget: (value) => setWeeklyTarget(value),
      addPerGameGoal: (input) => addPerGameGoal(input),
      updatePerGameGoal: (id, patch) => updatePerGameGoal(id, patch),
      removePerGameGoal: (id) => removePerGameGoal(id),
      setMonthlyCompletedTarget: (count) => setMonthlyCompletedTarget(count),
      setStreakTarget: (unit, target) => setStreakTarget(unit, target),
      recordGoalHistory: (achievements) => recordGoalHistory(achievements),
      clearGoalHistory: () => clearGoalHistory(),
      refresh: () => refreshActivityGoals(),
    }),
    [goals],
  );
}
