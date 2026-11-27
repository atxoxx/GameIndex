import type { Game } from "../types/game";
import { isDetailOnlyGameUpdate } from "../utils/gameDetailFields";
import { compareText } from "../utils/textCompare";
import { filterGames, type LibraryFilters } from "./libraryFilters";

export interface LibraryProjection {
  /** Filtered games in source order. Consumer-specific sorting is applied later. */
  games: Game[];
  availableGenres: string[];
  availablePlatforms: string[];
}

/**
 * Detail loads/evictions replace row objects but do not change any field the
 * library filters, facets or search inspect. Reuse the expensive projection in
 * that case and only refresh the row references so cards still receive new
 * artwork/media.
 */
export function canReuseLibraryProjection(
  previousGames: readonly Game[],
  nextGames: readonly Game[],
): boolean {
  if (previousGames.length !== nextGames.length) return false;
  for (let index = 0; index < nextGames.length; index += 1) {
    const previous = previousGames[index];
    const next = nextGames[index];
    if (previous.id !== next.id) return false;
    if (previous !== next && !isDetailOnlyGameUpdate(previous, next)) return false;
  }
  return true;
}

export function refreshLibraryProjectionGames(
  projection: LibraryProjection,
  games: readonly Game[],
): LibraryProjection {
  const byId = new Map(games.map((game) => [game.id, game] as const));
  return {
    ...projection,
    games: projection.games.map((game) => byId.get(game.id) ?? game),
  };
}

/**
 * Derive the expensive library-wide filter/facet work once. Keeping this pure
 * lets the shared provider and the hook's isolated fallback use exactly the
 * same semantics.
 */
export function deriveLibraryProjection(
  games: Game[],
  filters: LibraryFilters,
): LibraryProjection {
  const genres = new Set<string>();
  const platforms = new Set<string>();
  for (const game of games) {
    if (game.genres) {
      for (const genre of game.genres) {
        if (genre) genres.add(genre);
      }
    }
    if (game.platform) platforms.add(game.platform);
  }

  return {
    games: filterGames(games, filters),
    availableGenres: Array.from(genres).sort(compareText),
    availablePlatforms: Array.from(platforms).sort(compareText),
  };
}
