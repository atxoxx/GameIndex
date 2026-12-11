/**
 * GOG / Epic achievement batch sync.
 *
 * Real network fetches against the launcher-token endpoints (Epic GraphQL in
 * `integrations/epicLibrary.ts`, `gameplay.gog.com` in
 * `integrations/gogLibrary.ts`), merged into the exact `GameAchievementData`
 * row shape the Steam handler produces (`steam.ts`): `Achievement` rows with
 * apiName/displayName/description/icon/iconGray/achieved/unlockTime/percent,
 * sorted unlocked-first, counters recomputed. `steamAppId` is 0 for non-Steam
 * sources; `providerId` carries the store-side id (GOG product id, Epic
 * namespace).
 *
 * Targets arrive as `AchievementSyncTarget`: `gameId` is GameIndex's own id
 * (the cache/result key), `storeId` the provider id (GOG numeric product id,
 * Epic AppName) and `namespace` the Epic sandbox id. Epic targets without a
 * namespace resolve it from the AppName via the launcher assets list.
 *
 * Any per-game failure (signed out, endpoint down, missing ids) degrades to
 * the cached row for that game when one exists for the same source, else an
 * honest error — never invented achievements, never a fake success.
 */
import type {
  Achievement,
  AchievementSource,
  AchievementSyncTarget,
  BatchSyncResult,
  GameAchievementData,
} from "../../../../src/types/game";
import { getCachedGame } from "./store";
import { sortAchievements } from "./util";
import {
  fetchEpicAchievementsForGame,
  resolveEpicNamespace,
  type EpicAchievementRow,
} from "../integrations/epicLibrary";
import { fetchGogAchievementsForGame, type GogAchievementRow } from "../integrations/gogLibrary";

type AchievementRow = EpicAchievementRow | GogAchievementRow;

function toGameData(
  source: AchievementSource,
  providerId: string,
  rows: AchievementRow[],
): GameAchievementData {
  const achievements: Achievement[] = rows.map((row) => ({
    apiName: row.apiName,
    displayName: row.displayName,
    description: row.description,
    icon: row.icon,
    iconGray: row.iconGray,
    achieved: row.achieved,
    unlockTime: row.unlockTime,
    percent: row.percent,
  }));
  sortAchievements(achievements);
  const unlocked = achievements.reduce((count, a) => count + (a.achieved ? 1 : 0), 0);
  return {
    steamAppId: 0,
    achievements,
    total: achievements.length,
    unlocked,
    locked: achievements.length - unlocked,
    lastSynced: Date.now(),
    source,
    providerId,
  };
}

function cachedOrError(
  gameId: string,
  source: AchievementSource,
  fallbackError: string,
): BatchSyncResult {
  const cached: GameAchievementData | null = getCachedGame(gameId);
  if (cached && cached.source === source) {
    return { gameId, data: cached, error: null };
  }
  return { gameId, data: null, error: fallbackError };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function syncGogTarget(target: AchievementSyncTarget): Promise<BatchSyncResult> {
  const gameId = String(target?.gameId ?? "");
  if (!gameId) {
    return { gameId, data: null, error: "Missing game id in the GOG sync request." };
  }
  const storeId = String(target?.storeId ?? "").trim();
  if (!storeId) {
    return cachedOrError(
      gameId,
      "gog",
      "GOG achievements need the game's GOG product id — re-sync the GOG library, then try again.",
    );
  }
  try {
    const rows = await fetchGogAchievementsForGame(storeId);
    return { gameId, data: toGameData("gog", storeId, rows), error: null };
  } catch (error) {
    return cachedOrError(gameId, "gog", `GOG achievements could not be fetched: ${errorMessage(error)}`);
  }
}

async function syncEpicTarget(target: AchievementSyncTarget): Promise<BatchSyncResult> {
  const gameId = String(target?.gameId ?? "");
  if (!gameId) {
    return { gameId, data: null, error: "Missing game id in the Epic Games sync request." };
  }
  const storeId = String(target?.storeId ?? "").trim();
  let namespace = String(target?.namespace ?? "").trim();
  if (!namespace && storeId) {
    namespace = (await resolveEpicNamespace(storeId)) ?? "";
  }
  if (!namespace) {
    return cachedOrError(
      gameId,
      "epic",
      "Epic achievements need the game's namespace — re-sync the Epic library, then try again.",
    );
  }
  try {
    const rows = await fetchEpicAchievementsForGame(namespace);
    return { gameId, data: toGameData("epic", namespace, rows), error: null };
  } catch (error) {
    return cachedOrError(
      gameId,
      "epic",
      `Epic achievements could not be fetched: ${errorMessage(error)}`,
    );
  }
}

/** `gog_fetch_achievements`: live fetch per target, cached fallback on failure. */
export function fetchGogAchievements(
  targets: AchievementSyncTarget[],
): Promise<BatchSyncResult[]> {
  const list = Array.isArray(targets) ? targets : [];
  return Promise.all(list.map((target) => syncGogTarget(target)));
}

/** `epic_fetch_achievements`: live fetch per target, cached fallback on failure. */
export function fetchEpicAchievements(
  targets: AchievementSyncTarget[],
): Promise<BatchSyncResult[]> {
  const list = Array.isArray(targets) ? targets : [];
  return Promise.all(list.map((target) => syncEpicTarget(target)));
}
