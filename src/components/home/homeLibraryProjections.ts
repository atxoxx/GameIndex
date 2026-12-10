import type { Game } from "../../types/game";
import { parsePlayTime } from "../../types/game";
import { thumbVariantUrl } from "../../utils/artworkUrl";
import { getRecentlyPlayedGames } from "../../hooks/libraryFilters";

export interface SpotlightItem {
  id: string;
  categoryKey: string;
  game: Game;
  badgeType: "running" | "continue" | "topRated" | "backlog" | "mostPlayed" | "surprise";
}

export interface HomeHeroStats {
  total: number;
  totalPlayTime: number;
  recentlyAdded: number;
}

export interface HomeLibraryProjections {
  stats: HomeHeroStats;
  spotlightDeck: SpotlightItem[];
  collage: string[];
  continuePlaying: Game[];
  recentlyAdded: Game[];
  quickLaunch: Game[];
}

/** Stable bounded selection: same comparator/order as a full stable sort. */
export function selectTopGames(
  games: Game[],
  limit: number,
  compare: (a: Game, b: Game) => number,
): Game[] {
  if (limit <= 0 || games.length === 0) return [];
  const selected: Game[] = [];
  for (const game of games) {
    const insertAt = selected.findIndex((existing) => compare(game, existing) < 0);
    if (insertAt === -1) {
      if (selected.length < limit) selected.push(game);
      continue;
    }
    selected.splice(insertAt, 0, game);
    if (selected.length > limit) selected.pop();
  }
  return selected;
}

export function selectContinuePlaying(
  games: Game[],
  now: number,
  maxItems = 12,
  windowDays = 14,
): Game[] {
  // One shared recently-played definition (14 days / 12 games by default).
  return getRecentlyPlayedGames(games, { limit: maxItems, windowDays, now });
}

export function selectRecentlyAdded(games: Game[], maxItems = 12): Game[] {
  return selectTopGames(
    games,
    maxItems,
    (a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0),
  );
}

export function selectQuickLaunchGames(
  games: Game[],
  runningGameIds: readonly string[],
  maxItems = 5,
): Game[] {
  const running = new Set(runningGameIds);
  return selectTopGames(games, maxItems, (a, b) => {
    const runningDiff = Number(running.has(b.id)) - Number(running.has(a.id));
    if (runningDiff !== 0) return runningDiff;
    const lastPlayedDiff = (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0);
    if (lastPlayedDiff !== 0) return lastPlayedDiff;
    return (b.addedAt ?? 0) - (a.addedAt ?? 0);
  });
}

export function buildSpotlightDeck(
  games: Game[],
  runningGameIds: readonly string[],
  excludedGameId?: string,
): SpotlightItem[] {
  if (games.length === 0) return [];
  const deck: SpotlightItem[] = [];
  const seenIds = new Set<string>(excludedGameId ? [excludedGameId] : []);
  const running = new Set(runningGameIds);

  const runningGame = games.find((game) => running.has(game.id));
  if (runningGame && !seenIds.has(runningGame.id)) {
    deck.push({
      id: `running-${runningGame.id}`,
      categoryKey: "home.spotlight.running",
      game: runningGame,
      badgeType: "running",
    });
    seenIds.add(runningGame.id);
  }

  let latestPlayed: Game | null = null;
  for (const game of games) {
    if (!game.lastPlayed || seenIds.has(game.id)) continue;
    if (!latestPlayed || (game.lastPlayed ?? 0) > (latestPlayed.lastPlayed ?? 0)) {
      latestPlayed = game;
    }
  }
  if (latestPlayed) {
    deck.push({
      id: `continue-${latestPlayed.id}`,
      categoryKey: "home.spotlight.continue",
      game: latestPlayed,
      badgeType: "continue",
    });
    seenIds.add(latestPlayed.id);
  }

  let topRated: Game | null = null;
  for (const game of games) {
    if (seenIds.has(game.id) || (game.igdbRating ?? game.criticRating ?? 0) <= 0) continue;
    if (
      !topRated ||
      (game.igdbRating ?? game.criticRating ?? 0) >
        (topRated.igdbRating ?? topRated.criticRating ?? 0)
    ) {
      topRated = game;
    }
  }
  if (topRated) {
    deck.push({
      id: `topRated-${topRated.id}`,
      categoryKey: "home.spotlight.topRated",
      game: topRated,
      badgeType: "topRated",
    });
    seenIds.add(topRated.id);
  }

  const backlog = games.find(
    (game) =>
      (!game.lastPlayed || parsePlayTime(game.playTime) < 60) &&
      !seenIds.has(game.id) &&
      (game.igdbRating ?? game.criticRating ?? 0) >= 70,
  );
  if (backlog) {
    deck.push({
      id: `backlog-${backlog.id}`,
      categoryKey: "home.spotlight.backlog",
      game: backlog,
      badgeType: "backlog",
    });
    seenIds.add(backlog.id);
  }

  let favorite: Game | null = null;
  for (const game of games) {
    if (seenIds.has(game.id)) continue;
    if (!favorite || parsePlayTime(game.playTime) > parsePlayTime(favorite.playTime)) {
      favorite = game;
    }
  }
  if (favorite && parsePlayTime(favorite.playTime) > 0) {
    deck.push({
      id: `mostPlayed-${favorite.id}`,
      categoryKey: "home.spotlight.mostPlayed",
      game: favorite,
      badgeType: "mostPlayed",
    });
    seenIds.add(favorite.id);
  }

  if (deck.length === 0 && !excludedGameId) {
    deck.push({
      id: `default-${games[0].id}`,
      categoryKey: "home.spotlight.continue",
      game: games[0],
      badgeType: "continue",
    });
  }
  return deck;
}

/** Compute every Home library projection from one snapshot. */
export function deriveHomeLibraryProjections(
  games: Game[],
  runningGameIds: readonly string[],
  now = Date.now(),
): HomeLibraryProjections {
  let totalPlayTime = 0;
  let recentlyAdded = 0;
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const collage: string[] = [];
  for (const game of games) {
    totalPlayTime += parsePlayTime(game.playTime);
    if ((game.addedAt ?? 0) >= weekAgo) recentlyAdded += 1;
    if (collage.length < 10 && game.coverArtUrl) {
      collage.push(thumbVariantUrl(game.coverArtUrl) ?? game.coverArtUrl);
    }
  }

  return {
    stats: { total: games.length, totalPlayTime, recentlyAdded },
    spotlightDeck: buildSpotlightDeck(games, runningGameIds),
    collage,
    continuePlaying: selectContinuePlaying(games, now),
    recentlyAdded: selectRecentlyAdded(games),
    quickLaunch: selectQuickLaunchGames(games, runningGameIds),
  };
}
