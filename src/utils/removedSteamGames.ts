/**
 * Tombstones for Steam games removed from the library.
 *
 * Thin compatibility wrappers over the generalized store tombstones in
 * `removedStoreGames` (`store="steam"`), keeping the original
 * appid-keyed exports working for their existing callers
 * (`GameContext` removal paths, the Steam sync apply pass).
 *
 * Tombstones saved by older builds under the legacy
 * `gamelib.removed_steam_games_v1` record are migrated into the generic
 * store on first read so a pending Steam restore is never lost.
 */
import { resolveSteamAppId, type Game } from "../types/game";
import { readJson, writeJson } from "./persistedJson";
import {
  clearRemoved,
  getRemovedSnapshot,
  listRemoved,
  snapshotRemovedGames,
  type RemovedStoreGameSnapshot,
} from "./removedStoreGames";

const REMOVED_STEAM_GAMES_KEY = "gamelib.removed_steam_games_v1";
const STEAM_STORE = "steam";

export interface RemovedSteamGame {
  appid: number;
  /** The row as it was when removed (custom fields intact). */
  game: Game;
  removedAt: number;
}

function loadLegacyRemovedSteamGames(): Record<string, RemovedSteamGame> {
  return readJson<Record<string, RemovedSteamGame>>(REMOVED_STEAM_GAMES_KEY, {});
}

/** Move any legacy-key tombstones into generic Steam storage (best effort). */
function migrateLegacyRemovedSteamGames(): void {
  try {
    const legacy = loadLegacyRemovedSteamGames();
    const games = Object.values(legacy)
      .filter((entry) => entry && typeof entry.game?.id === "string" && entry.game.id)
      .map((entry) => entry.game);
    if (games.length === 0) return;
    snapshotRemovedGames(STEAM_STORE, games);
    writeJson(REMOVED_STEAM_GAMES_KEY, {});
  } catch {
    /* best effort — legacy entries are re-read on the next access */
  }
}

function toRemovedSteamGame(entry: RemovedStoreGameSnapshot): RemovedSteamGame | null {
  const appid = resolveSteamAppId(entry.snapshot);
  if (appid == null) return null;
  return { appid, game: entry.snapshot, removedAt: entry.removedAt ?? 0 };
}

function findSteamEntry(appid: number): RemovedStoreGameSnapshot | null {
  migrateLegacyRemovedSteamGames();
  const byGameId = listRemoved(STEAM_STORE).find(
    (entry) => resolveSteamAppId(entry.snapshot) === appid,
  );
  if (byGameId) return byGameId;
  // Defensive: a snapshot taken under its row id resolves through the
  // generic getter too (covers rows whose id no longer parses to appid).
  return getRemovedSnapshot(STEAM_STORE, String(appid));
}

/**
 * Snapshot a game about to be removed, keyed by its Steam appid. Returns
 * false when the game has no resolvable Steam appid (nothing to tombstone).
 */
export function saveRemovedSteamGame(game: Game): boolean {
  const appid = resolveSteamAppId(game);
  if (appid == null) return false;
  try {
    snapshotRemovedGames(STEAM_STORE, [game]);
    return getRemovedSnapshot(STEAM_STORE, game.id) !== null;
  } catch {
    return false;
  }
}

export function getRemovedSteamGame(appid: number): RemovedSteamGame | null {
  const entry = findSteamEntry(appid);
  if (!entry) return null;
  const converted = toRemovedSteamGame(entry);
  if (!converted || converted.appid !== appid || typeof converted.game?.id !== "string") return null;
  return converted;
}

export function clearRemovedSteamGame(appid: number): void {
  try {
    const entry = findSteamEntry(appid);
    if (entry) clearRemoved(STEAM_STORE, entry.snapshot.id);
  } catch {
    /* best effort — a stale tombstone only delays a future restore */
  }
}
