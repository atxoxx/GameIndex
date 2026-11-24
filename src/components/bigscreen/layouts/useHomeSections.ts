// Shared home-screen data for the five layouts.
//
// Business logic (what belongs in each shelf) is identical across
// layouts - only the composition differs, so it lives here once.

import { useMemo } from "react";
import type { Game } from "../../../types/game";
import { useGames } from "../../../context/GameContext";

export interface HomeSections {
  /** Everything in the library, unchanged. */
  all: Game[];
  /** Most recently played first. */
  continuePlaying: Game[];
  /** Latest additions, newest first. */
  recentlyAdded: Game[];
  /** User favourites (ROM favorite flag). */
  favorites: Game[];
  /** Installed right now, most recently played first. */
  installed: Game[];
  /** Highest reported playtime. */
  mostPlayed: Game[];
  /** A stable hero pool; the first entry is the default selection. */
  pool: Game[];
  /** Whole-library counts for summary strips. */
  installedCount: number;
  favoritesCount: number;
}

function uniqueById(games: Game[]): Game[] {
  const seen = new Set<string>();
  const out: Game[] = [];
  for (const game of games) {
    if (seen.has(game.id)) continue;
    seen.add(game.id);
    out.push(game);
  }
  return out;
}

/** Parse "12h 30m" / "3.5h" / "45m" into minutes for sorting. */
export function playtimeMinutes(game: Game): number {
  if (typeof game.steamPlaytime === "number" && game.steamPlaytime > 0) {
    return game.steamPlaytime;
  }
  if (typeof game.gogPlaytime === "number" && game.gogPlaytime > 0) {
    return game.gogPlaytime;
  }
  const text = game.playTime ?? "";
  const hours = /([\d.]+)\s*h/i.exec(text);
  const minutes = /([\d.]+)\s*m/i.exec(text);
  return (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0);
}

/**
 * Keep the highest-scoring `limit` items without sorting the whole array.
 *
 * The result preserves the source order among equal scores, matching a stable
 * descending sort followed by `slice(0, limit)`.
 */
export function topKBy<T>(
  items: readonly T[],
  limit: number,
  score: (item: T) => number,
): T[] {
  const size = Math.max(0, Math.floor(limit));
  if (size === 0) return [];
  const top: T[] = [];
  for (const item of items) {
    const value = score(item);
    if (top.length < size) {
      let index = top.length;
      while (index > 0 && score(top[index - 1]) < value) index -= 1;
      top.splice(index, 0, item);
      continue;
    }
    if (!(value > score(top[top.length - 1]))) continue;
    let index = size - 1;
    while (index > 0 && score(top[index - 1]) < value) index -= 1;
    top.splice(index, 0, item);
    top.pop();
  }
  return top;
}

/** Build every home shelf in one pass over the library. */
export function buildHomeSections(games: Game[]): HomeSections {
  const playable: Array<{ game: Game; minutes: number }> = [];
  let installedCount = 0;
  let favoritesCount = 0;
  for (const game of games) {
    if (game.installed) installedCount += 1;
    if (game.favorite) favoritesCount += 1;
    playable.push({ game, minutes: playtimeMinutes(game) });
  }

  const continuePlaying = topKBy(
    games.filter((game) => (game.lastPlayed ?? 0) > 0),
    12,
    (game) => game.lastPlayed ?? 0,
  );
  const recentlyAdded = topKBy(games, 16, (game) => game.addedAt ?? 0);
  const favorites = topKBy(
    games.filter((game) => game.favorite),
    16,
    (game) => game.lastPlayed ?? 0,
  );
  const installed = topKBy(
    games.filter((game) => game.installed),
    16,
    (game) => game.lastPlayed ?? 0,
  );
  const mostPlayed = topKBy(
    playable.filter((entry) => entry.minutes > 0),
    16,
    (entry) => entry.minutes,
  ).map((entry) => entry.game);

  const pool = uniqueById([
    ...continuePlaying,
    ...installed,
    ...recentlyAdded,
    ...games,
  ]);

  return {
    all: games,
    continuePlaying,
    recentlyAdded,
    favorites,
    installed,
    mostPlayed,
    pool,
    installedCount,
    favoritesCount,
  };
}

export function useHomeSections(): HomeSections {
  const { games } = useGames();
  return useMemo(() => buildHomeSections(games), [games]);
}
