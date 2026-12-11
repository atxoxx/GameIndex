import type { Game } from "../types/game";
import { isDetailOnlyGameUpdate } from "../utils/gameDetailFields";
import { compareText } from "../utils/textCompare";
import {
  gameMatchesFilters,
  hasActiveFilters,
  type LibraryFilters,
} from "./libraryFilters";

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
  let changed = false;
  const nextGames = projection.games.map((game) => {
    const refreshed = byId.get(game.id) ?? game;
    if (refreshed !== game) changed = true;
    return refreshed;
  });
  // No projected row changed (e.g. the detail-only update was filtered out):
  // keep the projection identity so downstream memos keyed on `games` bail out
  // instead of re-sorting/re-rendering the whole library for a no-op refresh.
  return changed ? { ...projection, games: nextGames } : projection;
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
  let hasHidden = false;
  for (const game of games) {
    // Tracked here so the hidden-exclusion check below doesn't cost a second
    // full-library scan on top of this facet pass (mirrors the fast path in
    // `filterGames`, including returning the source array untouched).
    if (game.hidden) hasHidden = true;
    if (game.genres) {
      for (const genre of game.genres) {
        if (genre) genres.add(genre);
      }
    }
    if (game.platform) platforms.add(game.platform);
  }

  const needsPass = hasActiveFilters(filters) || hasHidden;
  return {
    games: needsPass
      ? games.filter((g) => gameMatchesFilters(g, filters))
      : games,
    availableGenres: Array.from(genres).sort(compareText),
    availablePlatforms: Array.from(platforms).sort(compareText),
  };
}
