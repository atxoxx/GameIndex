import type { MostPlayedGame } from "../../types/mostPlayed";

export interface MostPlayedOwnership {
  owned: boolean;
  wishlisted: boolean;
  libraryGameId?: string;
}

export interface MostPlayedDelta {
  currentDelta: number;
  /** Percentage change against the previous snapshot; null without a baseline. */
  percent: number | null;
  /** Positive when the game moved up the chart since the snapshot. */
  rankDelta: number;
}

export interface MostPlayedSnapshot {
  at: number;
  games: Record<string, { current: number; rank: number }>;
}

const SNAPSHOT_KEY = "gamelib.store.mostPlayed.snapshot.v1";
const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function readMostPlayedSnapshot(): MostPlayedSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MostPlayedSnapshot> | null;
    if (
      !parsed ||
      typeof parsed.at !== "number" ||
      !Number.isFinite(parsed.at) ||
      !parsed.games ||
      typeof parsed.games !== "object" ||
      Array.isArray(parsed.games)
    ) {
      return null;
    }
    return { at: parsed.at, games: parsed.games };
  } catch {
    return null;
  }
}

export function isValidMostPlayedSnapshot(
  snapshot: MostPlayedSnapshot | null,
  now = Date.now(),
): snapshot is MostPlayedSnapshot {
  return Boolean(
    snapshot &&
      snapshot.at > 0 &&
      snapshot.at <= now &&
      now - snapshot.at <= SNAPSHOT_MAX_AGE_MS,
  );
}

export function saveMostPlayedSnapshot(
  games: MostPlayedGame[],
): MostPlayedSnapshot | null {
  if (typeof window === "undefined") return null;
  const snapshot: MostPlayedSnapshot = {
    at: Date.now(),
    games: {},
  };
  for (const game of games) {
    snapshot.games[String(game.appId)] = {
      current: game.currentPlayers,
      rank: game.rank,
    };
  }
  try {
    window.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    /* Storage can be unavailable in hardened webviews. */
  }
  return snapshot;
}

export function computeMostPlayedDeltas(
  games: MostPlayedGame[],
  previous: MostPlayedSnapshot | null,
): Record<number, MostPlayedDelta> {
  if (!previous) return {};
  const deltas: Record<number, MostPlayedDelta> = {};
  for (const game of games) {
    const prior = previous.games[String(game.appId)];
    if (!prior || typeof prior.current !== "number") continue;
    const currentDelta = game.currentPlayers - prior.current;
    const percent =
      prior.current > 0
        ? Math.round((currentDelta / prior.current) * 100)
        : null;
    const priorRank = typeof prior.rank === "number" ? prior.rank : game.rank;
    deltas[game.appId] = {
      currentDelta,
      percent,
      rankDelta: priorRank - game.rank,
    };
  }
  return deltas;
}
