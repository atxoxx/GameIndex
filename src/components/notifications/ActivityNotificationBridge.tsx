import { useEffect, useMemo, useRef, useState } from "react";

import { useActivity } from "../../context/ActivityContext";
import {
  useGames,
  useLiveElapsedFor,
  useRunningGames,
} from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { notify } from "../../state/notify";
import {
  formatPlayTime,
  gameDisplayName,
  type GameSession,
} from "../../types/game";
import { readJson, writeJson } from "../../utils/persistedJson";
import { afterShellRevealed } from "../../utils/reveal";
import {
  addLocalDays,
  localDayKey,
} from "../../utils/activity/range";
import {
  currentDayStreak,
  longestDayStreak,
  sessionDayKey,
} from "../../utils/activity/sessionTime";
import {
  minutesThisWeek,
  readWeeklyGoal,
  startOfWeek,
  weekWindow,
  weeklyGoalProgress,
} from "../../utils/activity/weeklyGoal";

const GOAL_STORAGE_KEY = "gamelib.notifications.activity.goals.v1";
const RECORDS_STORAGE_KEY = "gamelib.notifications.activity.records.v1";
const RECAP_STORAGE_KEY = "gamelib.notifications.activity.recap.v1";
const STREAK_RISK_STORAGE_KEY = "gamelib.notifications.activity.streakRisk.v1";

/** Two continuous hours of play triggers the break reminder (once per session). */
const BREAK_REMINDER_SECONDS = 2 * 60 * 60;

interface GoalRecord {
  week?: unknown;
  half?: unknown;
  full?: unknown;
}

interface SessionRecords {
  longestSessionMin: number;
  bestDayMin: number;
  longestStreak: number;
}

interface SessionStats extends SessionRecords {
  activeDays: Set<string>;
}

function computeSessionStats(sessions: GameSession[]): SessionStats {
  let longestSessionMin = 0;
  const byDay = new Map<string, number>();
  const activeDays = new Set<string>();
  for (const session of sessions) {
    if (!session || !Number.isFinite(session.date)) continue;
    const duration = Number.isFinite(session.durationMin)
      ? Math.max(0, session.durationMin)
      : 0;
    if (duration > longestSessionMin) longestSessionMin = duration;
    const day = sessionDayKey(session);
    activeDays.add(day);
    byDay.set(day, (byDay.get(day) ?? 0) + duration);
  }
  let bestDayMin = 0;
  for (const minutes of byDay.values()) {
    if (minutes > bestDayMin) bestDayMin = minutes;
  }
  return {
    longestSessionMin,
    bestDayMin,
    longestStreak: longestDayStreak(activeDays),
    activeDays,
  };
}

function parseRecords(raw: unknown): SessionRecords | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const longestSessionMin = value.longestSessionMin;
  const bestDayMin = value.bestDayMin;
  const longestStreak = value.longestStreak;
  if (
    typeof longestSessionMin !== "number" ||
    !Number.isFinite(longestSessionMin) ||
    typeof bestDayMin !== "number" ||
    !Number.isFinite(bestDayMin) ||
    typeof longestStreak !== "number" ||
    !Number.isFinite(longestStreak)
  ) {
    return null;
  }
  return {
    longestSessionMin: Math.max(0, longestSessionMin),
    bestDayMin: Math.max(0, bestDayMin),
    longestStreak: Math.max(0, Math.floor(longestStreak)),
  };
}

interface BreakWatcherProps {
  gameId: string;
  gameName: string;
}

/**
 * Per-running-game break reminder. Using a child component keyed by gameId
 * means "once per running session" falls out of the mount lifecycle: closing
 * the game unmounts the watcher and a later launch gets a fresh reminder.
 */
function RunningGameBreakWatcher({ gameId, gameName }: BreakWatcherProps) {
  // Live elapsed re-renders only this tiny leaf (null output); the effect does
  // not re-arm on every tick, only the ref is updated.
  const elapsedSeconds = useLiveElapsedFor(gameId) ?? 0;
  const elapsedRef = useRef(elapsedSeconds);
  elapsedRef.current = elapsedSeconds;
  const { t } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;
  const gameNameRef = useRef(gameName);
  gameNameRef.current = gameName;

  useEffect(() => {
    if (elapsedRef.current >= BREAK_REMINDER_SECONDS) {
      const translate = tRef.current;
      notify({
        message: translate("notifications.producer.breakReminder", {
          name: gameNameRef.current,
        }),
        tone: "info",
        area: "activity",
        detail: translate("notifications.producer.breakReminderDetail"),
        link: { to: "/activity", label: translate("nav.activity") },
      });
      return;
    }
    const remainingMs = Math.max(
      1000,
      (BREAK_REMINDER_SECONDS - elapsedRef.current) * 1000,
    );
    const timer = window.setTimeout(() => {
      const translate = tRef.current;
      notify({
        message: translate("notifications.producer.breakReminder", {
          name: gameNameRef.current,
        }),
        tone: "info",
        area: "activity",
        detail: translate("notifications.producer.breakReminderDetail"),
        link: { to: "/activity", label: translate("nav.activity") },
      });
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [gameId]);

  return null;
}

interface ActivityNotificationBridgeProps {
  /** Internal test seam: evaluate immediately instead of waiting for reveal. */
  eager?: boolean;
}

/**
 * Activity-driven notifications: weekly goal milestones, all-time records,
 * Monday recap, evening streak-at-risk reminder and the 2-hour break reminder.
 *
 * Milestones are persisted in localStorage (per week / all-time / per day) so
 * they fire once and never spam. Must sit inside ActivityProvider + GameProvider.
 */
export default function ActivityNotificationBridge({
  eager = false,
}: ActivityNotificationBridgeProps) {
  const { sessions } = useActivity();
  const { games } = useGames();
  const runningIds = useRunningGames();
  const { t } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;

  const [ready, setReady] = useState(eager);
  const [boundaryTick, setBoundaryTick] = useState(0);

  const gameNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const game of games) map.set(game.id, gameDisplayName(game));
    return map;
  }, [games]);
  // Session history is the expensive part of the evaluation; only recompute
  // when sessions change, not on evening/midnight boundaries or window focus.
  const stats = useMemo(() => computeSessionStats(sessions), [sessions]);

  // Wait until the shell is visible AND ActivityContext's deferred session
  // load has had a moment to land, so first-run baselines seed from history
  // instead of announcing the existing library as "new records".
  useEffect(() => {
    if (eager) return;
    let timer: number | null = null;
    const cancel = afterShellRevealed(() => {
      timer = window.setTimeout(() => setReady(true), 2000);
    });
    return () => {
      cancel();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [eager]);

  // Single boundary timer: evening (20:00) for the streak reminder, then local
  // midnight for the Monday recap / new-day key. Re-armed on each boundary.
  useEffect(() => {
    if (!ready) return;
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (now.getHours() < 20) {
      next.setHours(20, 0, 0, 0);
    } else {
      next.setDate(next.getDate() + 1);
    }
    const delay = Math.max(1000, next.getTime() - now.getTime() + 250);
    const timer = window.setTimeout(
      () => setBoundaryTick((tick) => tick + 1),
      delay,
    );
    return () => window.clearTimeout(timer);
  }, [ready, boundaryTick]);

  useEffect(() => {
    if (!ready) return;
    if (typeof localStorage === "undefined") return;

    const evaluate = () => {
      const translate = tRef.current;
      const now = new Date();
      const today = localDayKey(now);
      const activityLink = { to: "/activity", label: translate("nav.activity") };

      // 1) Weekly goal: 50% and 100% milestones, seeded silently per week.
      const targetMin = readWeeklyGoal();
      if (targetMin > 0) {
        const minutes = minutesThisWeek(sessions, now);
        const progress = weeklyGoalProgress(minutes, targetMin);
        const week = weekWindow(now).startDate;
        const stored = readJson<GoalRecord>(GOAL_STORAGE_KEY, {});
        if (stored.week !== week) {
          writeJson(GOAL_STORAGE_KEY, {
            week,
            half: progress.percent >= 50 || progress.reached,
            full: progress.reached,
          });
        } else if (progress.reached) {
          if (stored.full !== true) {
            writeJson(GOAL_STORAGE_KEY, { week, half: true, full: true });
            notify({
              message: translate("notifications.producer.weeklyGoalReached", {
                target: formatPlayTime(progress.targetMin),
              }),
              tone: "success",
              area: "activity",
              detail: translate("notifications.producer.weeklyGoalDetail", {
                minutes: formatPlayTime(progress.minutes),
                target: formatPlayTime(progress.targetMin),
              }),
              link: activityLink,
            });
          } else if (stored.half !== true) {
            writeJson(GOAL_STORAGE_KEY, { week, half: true, full: true });
          }
        } else if (progress.percent >= 50 && stored.half !== true) {
          writeJson(GOAL_STORAGE_KEY, { week, half: true, full: false });
          notify({
            message: translate("notifications.producer.weeklyGoalHalf", {
              percent: progress.percent,
            }),
            tone: "info",
            area: "activity",
            detail: translate("notifications.producer.weeklyGoalDetail", {
              minutes: formatPlayTime(progress.minutes),
              target: formatPlayTime(progress.targetMin),
            }),
            link: activityLink,
          });
        }
      }

      // 2) All-time records: longest session / best day / longest streak.
      const storedRecords = parseRecords(
        readJson<unknown>(RECORDS_STORAGE_KEY, null),
      );
      const currentRecords: SessionRecords = {
        longestSessionMin: stats.longestSessionMin,
        bestDayMin: stats.bestDayMin,
        longestStreak: stats.longestStreak,
      };
      if (!storedRecords) {
        writeJson(RECORDS_STORAGE_KEY, currentRecords);
      } else {
        let recordKind: "session" | "day" | "streak" | null = null;
        let previous = 0;
        if (currentRecords.longestSessionMin > storedRecords.longestSessionMin) {
          recordKind = "session";
          previous = storedRecords.longestSessionMin;
        } else if (currentRecords.bestDayMin > storedRecords.bestDayMin) {
          recordKind = "day";
          previous = storedRecords.bestDayMin;
        } else if (currentRecords.longestStreak > storedRecords.longestStreak) {
          recordKind = "streak";
          previous = storedRecords.longestStreak;
        }
        const nextRecords: SessionRecords = {
          longestSessionMin: Math.max(
            storedRecords.longestSessionMin,
            currentRecords.longestSessionMin,
          ),
          bestDayMin: Math.max(
            storedRecords.bestDayMin,
            currentRecords.bestDayMin,
          ),
          longestStreak: Math.max(
            storedRecords.longestStreak,
            currentRecords.longestStreak,
          ),
        };
        if (
          nextRecords.longestSessionMin !== storedRecords.longestSessionMin ||
          nextRecords.bestDayMin !== storedRecords.bestDayMin ||
          nextRecords.longestStreak !== storedRecords.longestStreak
        ) {
          writeJson(RECORDS_STORAGE_KEY, nextRecords);
        }
        if (recordKind) {
          const message =
            recordKind === "session"
              ? translate("notifications.producer.recordSession", {
                  minutes: formatPlayTime(currentRecords.longestSessionMin),
                })
              : recordKind === "day"
                ? translate("notifications.producer.recordBestDay", {
                    minutes: formatPlayTime(currentRecords.bestDayMin),
                  })
                : translate("notifications.producer.recordStreak", {
                    days: currentRecords.longestStreak,
                  });
          const previousText =
            recordKind === "streak"
              ? String(previous)
              : formatPlayTime(previous);
          notify({
            message,
            tone: "success",
            area: "activity",
            detail:
              previous > 0
                ? translate("notifications.producer.recordPrevious", {
                    previous: previousText,
                  })
                : translate("notifications.producer.recordFirst"),
            link: activityLink,
          });
        }
      }

      // 3) Weekly recap ready: once per day on Mondays, only if last week had playtime.
      if (now.getDay() === 1) {
        const recapSeen = readJson<string>(RECAP_STORAGE_KEY, "");
        if (recapSeen !== today) {
          writeJson(RECAP_STORAGE_KEY, today);
          const weekStart = startOfWeek(now);
          const previousEnd = addLocalDays(weekStart, -1);
          const previousStart = addLocalDays(previousEnd, -6);
          const startKey = localDayKey(previousStart);
          const endKey = localDayKey(previousEnd);
          let previousMinutes = 0;
          for (const session of sessions) {
            if (!session || !Number.isFinite(session.date)) continue;
            const key = sessionDayKey(session);
            if (key >= startKey && key <= endKey) {
              previousMinutes += Math.max(0, session.durationMin || 0);
            }
          }
          if (previousMinutes > 0) {
            notify({
              message: translate("notifications.producer.weeklyRecap", {
                minutes: formatPlayTime(previousMinutes),
              }),
              tone: "info",
              area: "activity",
              link: activityLink,
            });
          }
        }
      }

      // 4) Streak at risk: evening reminder, once per day, only when a streak
      // exists and today has no recorded session yet.
      if (now.getHours() >= 20 && !stats.activeDays.has(today)) {
        const streak = currentDayStreak(stats.activeDays, now);
        if (streak >= 1) {
          const riskSeen = readJson<string>(STREAK_RISK_STORAGE_KEY, "");
          if (riskSeen !== today) {
            writeJson(STREAK_RISK_STORAGE_KEY, today);
            notify({
              message: translate("notifications.producer.streakAtRisk", {
                count: streak,
              }),
              tone: "info",
              area: "activity",
              link: activityLink,
            });
          }
        }
      }
    };

    evaluate();

    const onResume = () => {
      if (!document.hidden) evaluate();
    };
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("focus", onResume);
    return () => {
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("focus", onResume);
    };
  }, [ready, sessions, stats, boundaryTick]);

  if (runningIds.length === 0) return null;
  return (
    <>
      {runningIds.map((gameId) => (
        <RunningGameBreakWatcher
          key={gameId}
          gameId={gameId}
          gameName={
            gameNames.get(gameId) ?? t("notifications.producer.unknownGame")
          }
        />
      ))}
    </>
  );
}
