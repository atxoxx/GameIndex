/**
 * Library -> shared per-game stats.
 *
 * The friends page already derives the same fields for its own compare /
 * achievement-race view (`selfSharedGames` in `useFriendsSocial` and
 * `useFriendsPageController`). The sync engine needs the identical mapping so a
 * peer's Compare surface and our own local one can never disagree about what a
 * game's playtime is.
 *
 * Kept out of the engine and the adapter so neither has to know about `Game`,
 * and out of `friendsStorage` so importing it never pulls nostr-tools.
 */

import { parsePlayTime, type Game } from "../../types/game";
import type { SharedGameStatInput } from "./engine";

/** The subset of an achievement summary the shared stats need. */
export interface SharedAchievementSummary {
  unlocked: number;
  total: number;
}

/**
 * A cover the peer can actually load. Base64 and `giasset://` paths are
 * device-local, so only a public https source or the Steam CDN is shared.
 */
export function transferableCoverUrl(game: Game): string | undefined {
  const source = game.coverSourceUrl?.trim();
  if (source && /^https:\/\//i.test(source)) return source;
  if (game.steamAppId) {
    return `https://cdn.akamai.steamstatic.com/steam/apps/${game.steamAppId}/library_600x900.jpg`;
  }
  return undefined;
}

/** Maps the library onto the wire shape the adapter's `setSharedGames` expects. */
export function toSharedGameInputs(
  games: Game[],
  summaries: Record<string, SharedAchievementSummary | undefined> = {},
): SharedGameStatInput[] {
  return games.map((game) => {
    const achievement = summaries[game.id];
    const total = achievement?.total ?? 0;
    const unlocked = achievement?.unlocked ?? 0;
    const playTimeMin = Math.max(
      parsePlayTime(game.playTime ?? ""),
      game.steamPlaytime ?? 0,
    );
    return {
      id: game.id,
      name: game.name,
      playTimeMin,
      achievementPercent: total > 0 ? Math.round((unlocked / total) * 100) : 0,
      achievementsUnlocked: unlocked,
      achievementsTotal: total,
      genres: game.genres ?? [],
      platform: game.platform || undefined,
      steamAppId: game.steamAppId,
      coverUrl: transferableCoverUrl(game),
      lastPlayed: game.lastPlayed,
    };
  });
}
