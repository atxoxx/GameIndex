import {
  PLAY_STATUS_DETAILS,
  gameDisplayName,
  type Game,
  type GameSession,
  type PlayStatus,
} from "../../types/game";
import {
  buildDayOfWeekDistribution,
  buildGameCompletionProgress,
  buildTimeOfDayDistribution,
} from "../../components/activity/insights";
import { longestDayStreak, sessionDayKey } from "./sessionTime";

export interface GameComparisonMetrics {
  gameId: string;
  gameName: string;
  iconUrl?: string | null;
  coverArtUrl?: string | null;
  steamAppId?: number | null;
  totalMinutes: number;
  sessionsCount: number;
  avgSessionMinutes: number;
  longestSessionMinutes: number;
  lastPlayed: string | null;
  activeDays: number;
  longestStreak: number;
  favoriteWeekday: string | null;
  favoriteTimeLabelKey: string | null;
  playStatus: PlayStatus | null;
  playStatusLabelKey: string | null;
  hasTimeToBeat: boolean;
  playedHours: number;
  mainStoryHours: number | null;
  remainingMainStoryHours: number | null;
  completionPct: number | null;
  avgFps: number | null;
  avgCpuUsage: number | null;
  avgCpuTemp: number | null;
  avgGpuTemp: number | null;
  telemetrySessions: number;
  purchaseCost: number | null;
  purchaseCurrency: string | null;
  costPerHour: number | null;
  /** Share of all playtime in the compared scope, rounded to one decimal. */
  sharePct: number;
}

export interface GameComparisonResult {
  a: GameComparisonMetrics;
  b: GameComparisonMetrics;
  scopeTotalMinutes: number;
}

export interface BuildGameComparisonOptions {
  sessions: GameSession[];
  games: Game[];
  gameAId: string;
  gameBId: string;
  language: string;
}

function buildMetricsForGame(options: {
  gameId: string;
  gameSessions: GameSession[];
  gameById: Map<string, Game>;
  scopeTotalMinutes: number;
  language: string;
}): GameComparisonMetrics {
  const { gameId, gameSessions, gameById, scopeTotalMinutes, language } = options;
  const game = gameById.get(gameId);
  const fallbackName = gameSessions[0]?.gameName || gameId;
  const gameName = game ? gameDisplayName(game) : fallbackName;

  let totalMinutes = 0;
  let longestSessionMinutes = 0;
  let lastPlayed: string | null = null;
  let lastPlayedTime = -Infinity;
  const activeDaySet = new Set<string>();
  let fpsSum = 0;
  let fpsCount = 0;
  let cpuSum = 0;
  let cpuCount = 0;
  let cpuTempSum = 0;
  let cpuTempCount = 0;
  let gpuTempSum = 0;
  let gpuTempCount = 0;
  let telemetrySessions = 0;

  // Single pass for totals, telemetry and averages instead of filtering the
  // game's session list once per metric.
  for (const session of gameSessions) {
    const duration = Number.isFinite(session.durationMin)
      ? Math.max(0, session.durationMin)
      : 0;
    totalMinutes += duration;
    if (duration > longestSessionMinutes) longestSessionMinutes = duration;
    activeDaySet.add(sessionDayKey(session));
    const time = Date.parse(session.date);
    if (Number.isFinite(time) && time > lastPlayedTime) {
      lastPlayedTime = time;
      lastPlayed = session.date;
    }
    const metrics = session.metrics;
    if (metrics) {
      if (metrics.avgFps > 0 || metrics.avgCpuUsage > 0 || metrics.avgCpuTemp > 0 || metrics.avgGpuTemp > 0) {
        telemetrySessions += 1;
      }
      const fps = metrics.avgFps;
      if (typeof fps === "number" && Number.isFinite(fps) && fps > 0) {
        fpsSum += fps;
        fpsCount += 1;
      }
      const cpu = metrics.avgCpuUsage;
      if (typeof cpu === "number" && Number.isFinite(cpu) && cpu > 0) {
        cpuSum += cpu;
        cpuCount += 1;
      }
      const cpuTemp = metrics.avgCpuTemp;
      if (typeof cpuTemp === "number" && Number.isFinite(cpuTemp) && cpuTemp > 0) {
        cpuTempSum += cpuTemp;
        cpuTempCount += 1;
      }
      const gpuTemp = metrics.avgGpuTemp;
      if (typeof gpuTemp === "number" && Number.isFinite(gpuTemp) && gpuTemp > 0) {
        gpuTempSum += gpuTemp;
        gpuTempCount += 1;
      }
    }
  }

  const sessionsCount = gameSessions.length;
  const avgSessionMinutes = sessionsCount > 0 ? totalMinutes / sessionsCount : 0;
  const dayOfWeek =
    sessionsCount > 0 ? buildDayOfWeekDistribution(gameSessions, language) : null;
  const timeOfDay = sessionsCount > 0 ? buildTimeOfDayDistribution(gameSessions) : null;
  const completion = buildGameCompletionProgress(totalMinutes, game?.timeToBeat);
  const playStatus = game?.playStatus ?? null;

  const purchaseCost =
    typeof game?.purchaseCost === "number" &&
    Number.isFinite(game.purchaseCost) &&
    game.purchaseCost >= 0
      ? game.purchaseCost
      : null;
  const purchaseCurrency =
    purchaseCost != null
      ? (game?.purchaseCurrency || "USD").toUpperCase()
      : null;
  const costPerHour =
    purchaseCost != null && totalMinutes > 0
      ? purchaseCost / (totalMinutes / 60)
      : null;

  return {
    gameId,
    gameName,
    iconUrl: game?.iconUrl ?? null,
    coverArtUrl: game?.coverArtUrl ?? null,
    steamAppId: game?.steamAppId ?? null,
    totalMinutes,
    sessionsCount,
    avgSessionMinutes,
    longestSessionMinutes,
    lastPlayed,
    activeDays: activeDaySet.size,
    longestStreak: longestDayStreak(activeDaySet),
    favoriteWeekday: dayOfWeek?.peakDay?.dayName ?? null,
    favoriteTimeLabelKey: timeOfDay?.peakSlot?.labelKey ?? null,
    playStatus,
    playStatusLabelKey: playStatus
      ? PLAY_STATUS_DETAILS[playStatus].labelKey
      : null,
    hasTimeToBeat: completion.hasTimeToBeat,
    playedHours: completion.playedHours,
    mainStoryHours: completion.mainStoryHours,
    remainingMainStoryHours:
      completion.hasTimeToBeat && completion.mainStoryHours != null
        ? Math.max(
            0,
            Math.round((completion.mainStoryHours - completion.playedHours) * 10) / 10,
          )
        : null,
    completionPct: completion.hasTimeToBeat ? completion.mainStoryPct : null,
    avgFps: fpsCount > 0 ? fpsSum / fpsCount : null,
    avgCpuUsage: cpuCount > 0 ? cpuSum / cpuCount : null,
    avgCpuTemp: cpuTempCount > 0 ? cpuTempSum / cpuTempCount : null,
    avgGpuTemp: gpuTempCount > 0 ? gpuTempSum / gpuTempCount : null,
    telemetrySessions,
    purchaseCost,
    purchaseCurrency,
    costPerHour,
    sharePct:
      scopeTotalMinutes > 0
        ? Math.round((totalMinutes / scopeTotalMinutes) * 1000) / 10
        : 0,
  };
}

/**
 * Build side-by-side metrics for two games within the supplied session scope
 * (range + source + game filters already applied by the caller).
 */
export function buildGameComparison({
  sessions,
  games,
  gameAId,
  gameBId,
  language,
}: BuildGameComparisonOptions): GameComparisonResult {
  const gameById = new Map(games.map((game) => [game.id, game]));
  const sessionsA: GameSession[] = [];
  const sessionsB: GameSession[] = [];
  let scopeTotalMinutes = 0;
  for (const session of sessions) {
    if (Number.isFinite(session.durationMin)) {
      scopeTotalMinutes += Math.max(0, session.durationMin);
    }
    if (session.gameId === gameAId) sessionsA.push(session);
    if (session.gameId === gameBId) sessionsB.push(session);
  }
  return {
    a: buildMetricsForGame({
      gameId: gameAId,
      gameSessions: sessionsA,
      gameById,
      scopeTotalMinutes,
      language,
    }),
    b: buildMetricsForGame({
      gameId: gameBId,
      gameSessions: sessionsB,
      gameById,
      scopeTotalMinutes,
      language,
    }),
    scopeTotalMinutes,
  };
}
