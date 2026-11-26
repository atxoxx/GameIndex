import type { Game } from "../types/game";
import { compareText } from "../utils/textCompare";
import { filterGames, type LibraryFilters } from "./libraryFilters";

export interface LibraryProjection {
  /** Filtered games in source order. Consumer-specific sorting is applied later. */
  games: Game[];
  availableGenres: string[];
  availablePlatforms: string[];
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
