import type { Game } from "../../types/game";

/** One game's fields in the Rust GameWatcher's passive-detection index. */
export interface WatcherGameRef {
  gameId: string;
  gameName: string;
  platform: string;
  exePath: string;
  steamAppId: number | null;
  installed: boolean;
  emulatorId: string | null;
}

/**
 * Build the entries for the Rust GameWatcher's passive-detection index from a
 * set of games. Kept in a neutral module so both the React hook and the sync
 * helper can use the projection without importing each other.
 */
export function toWatcherRefs(
  games: Game[],
  untrackedIds?: Set<string>,
): WatcherGameRef[] {
  return games
    .filter((game) => !untrackedIds?.has(game.id))
    .map((game) => ({
      gameId: game.id,
      gameName: game.name,
      platform: game.platform,
      exePath: game.path || "",
      steamAppId: game.steamAppId ?? null,
      // The Rust watcher seeds its install/uninstall baseline from this flag,
      // so installs/uninstalls that happened while the app was closed are
      // reconciled on the next scan instead of staying stale.
      installed: game.installed,
      // Emulator ROMs share the emulator exe as their path; the backend excludes
      // them from passive detection so one running emulator cannot record a
      // phantom session for every imported ROM.
      emulatorId: game.emulatorId ?? null,
    }));
}
