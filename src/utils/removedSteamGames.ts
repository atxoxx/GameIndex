/**
 * Tombstones for Steam games removed from the library.
 *
 * Removing a Steam entry (uninstall detected by the watcher or a sync, the
 * in-app Storage uninstall, or a manual library delete) deletes its row —
 * including every manually added field on it (tags, collection, custom
 * edits). The next Steam sync then re-adds the still-owned game as a
 * brand-new row built only from Steam data, so the manual data looked gone
 * for good.
 *
 * To break that cycle, removal first saves a snapshot of the row here,
 * keyed by Steam appid. The Steam sync apply pass consults it:
 *   • game still not installed → skip it (no resurrection);
 *   • game installed again → restore the snapshot (original id included,
 *     so shelf memberships, sessions and notes keyed by that id reattach)
 *     merged with the fresh Steam fields, then clear the tombstone.
 *
 * Renderer-local storage is enough: both the removal paths and every sync
 * apply pass run here, and the snapshot only ever holds summary-shaped rows.
 */
import { resolveSteamAppId, type Game } from "../types/game";
import { readJson, writeJson } from "./persistedJson";

const REMOVED_STEAM_GAMES_KEY = "gamelib.removed_steam_games_v1";

export interface RemovedSteamGame {
  appid: number;
  /** The row as it was when removed (custom fields intact). */
  game: Game;
  removedAt: number;
}

function loadRemovedSteamGames(): Record<string, RemovedSteamGame> {
  return readJson<Record<string, RemovedSteamGame>>(REMOVED_STEAM_GAMES_KEY, {});
}

/**
 * Snapshot a game about to be removed, keyed by its Steam appid. Returns
 * false when the game has no resolvable Steam appid (nothing to tombstone).
 */
export function saveRemovedSteamGame(game: Game): boolean {
  const appid = resolveSteamAppId(game);
  if (appid == null) return false;
  try {
    const removed = loadRemovedSteamGames();
    removed[String(appid)] = { appid, game: { ...game }, removedAt: Date.now() };
    writeJson(REMOVED_STEAM_GAMES_KEY, removed);
    return true;
  } catch {
    return false;
  }
}

export function getRemovedSteamGame(appid: number): RemovedSteamGame | null {
  const entry = loadRemovedSteamGames()[String(appid)];
  if (!entry || entry.appid !== appid || typeof entry.game?.id !== "string") return null;
  return entry;
}

export function clearRemovedSteamGame(appid: number): void {
  try {
    const removed = loadRemovedSteamGames();
    if (!(String(appid) in removed)) return;
    delete removed[String(appid)];
    writeJson(REMOVED_STEAM_GAMES_KEY, removed);
  } catch {
    /* best effort — a stale tombstone only delays a future restore */
  }
}
