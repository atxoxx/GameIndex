import { readJson, writeJson } from "./persistedJson";

export interface GameMo2Config {
  enabled?: boolean;
  profile?: string;
  executable?: string;
  instancePath?: string;
}

const STORAGE_PREFIX = "gamelib_mo2_launch_";

/**
 * Retrieve saved MO2 launch configuration for a specific game.
 */
export function getGameMo2Config(gameId: string): GameMo2Config | null {
  return readJson<GameMo2Config | null>(`${STORAGE_PREFIX}${gameId}`, null);
}

/**
 * Persist MO2 launch configuration for a specific game (merges partial updates).
 */
export function saveGameMo2Config(gameId: string, cfg: Partial<GameMo2Config>): void {
  const key = `${STORAGE_PREFIX}${gameId}`;
  const existing = getGameMo2Config(gameId) || {};
  const merged: GameMo2Config = { ...existing, ...cfg };
  writeJson(key, merged);
}
