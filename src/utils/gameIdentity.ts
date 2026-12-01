/**
 * Cross-device game identity.
 *
 * A library id is generated per device (`game-<timestamp>-<n>`), so it cannot
 * identify the same title on a friend's machine. Steam's app id can, and the
 * normalized name is the fallback for everything else.
 */

import type { Game } from "../types/game";

export interface SharedGameIdentity {
  id?: string;
  name?: string;
  steamAppId?: number;
}

/** Every key a shared game can be matched on. */
export function sharedGameIdentityKeys(game: SharedGameIdentity): string[] {
  const keys: string[] = [];
  if (game.id) keys.push(`id:${game.id}`);
  const name = game.name?.trim().toLowerCase();
  if (name) keys.push(`name:${name}`);
  if (game.steamAppId) keys.push(`steam:${game.steamAppId}`);
  return keys;
}

/** A stable key for de-duplicating the same title across friends. */
export function sharedGameCanonicalKey(game: SharedGameIdentity): string | null {
  if (game.steamAppId) return `steam:${game.steamAppId}`;
  const name = game.name?.trim().toLowerCase();
  if (name) return `name:${name}`;
  if (game.id) return `id:${game.id}`;
  return null;
}

/** Set of identity keys for the local library. */
export function libraryGameKeys(games: Game[]): Set<string> {
  const keys = new Set<string>();
  for (const game of games) {
    for (const key of sharedGameIdentityKeys(game)) keys.add(key);
  }
  return keys;
}

export function ownsSharedGame(
  game: SharedGameIdentity,
  libraryKeys: Set<string>,
): boolean {
  return sharedGameIdentityKeys(game).some((key) => libraryKeys.has(key));
}
