import type { Game } from "../types/game";

/**
 * Heavy IGDB/media arrays fetched on demand by `get_game_detail`. Mirrors the
 * backend's `HEAVY_GAME_FIELDS`; stripped from an evicted detail record so the
 * in-memory library doesn't pin every game's screenshots/trailers/reviews for
 * the whole session.
 */
export const DETAIL_GAME_FIELDS = [
  "screenshots",
  "videos",
  "similarGames",
  "releases",
  "igdbReviews",
  "languageSupports",
  "steamAchievements",
] as const;

const DETAIL_FIELD_SET = new Set<string>(DETAIL_GAME_FIELDS);

export function stripHeavyGameFields(game: Game): Game {
  const next = { ...game };
  for (const field of DETAIL_GAME_FIELDS) next[field] = undefined;
  return next;
}

/**
 * A cold detail load copies heavy arrays from SQLite over an unchanged summary
 * row. That is not a user mutation: the arrays are already durable, so writing
 * the full record back only serializes/clones the same payload again. Any
 * scalar/metadata change makes this false and keeps the normal save path.
 */
export function isDetailOnlyGameUpdate(previous: Game, next: Game): boolean {
  const before = previous as unknown as Record<string, unknown>;
  const after = next as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (DETAIL_FIELD_SET.has(key)) continue;
    if (!Object.is(before[key], after[key])) return false;
  }
  return true;
}
