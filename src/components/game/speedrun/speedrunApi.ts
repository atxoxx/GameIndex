import { invoke } from "@tauri-apps/api/core";
import type {
  SpeedrunGameBundle,
  SpeedrunGameSearchResult,
  SpeedrunHistory,
  SpeedrunLeaderboard,
  SpeedrunPersonalBest,
  SpeedrunSummary,
} from "../../../types/speedrun";

/**
 * Renderer-side wrappers for the speedrun.com IPC surface.
 *
 * `invoke` is called with an explicit result type: the shared IPC contract is
 * owned by the main-process side and may not list these commands yet, and the
 * explicit generic keeps this module compiling against the plain-string
 * overload. Argument names mirror the command signatures exactly.
 */

export interface SpeedrunSummaryArgs {
  gameName: string;
  steamAppId?: number;
  speedrunGameId?: string;
  username?: string;
  refresh?: boolean;
}

export interface SpeedrunLeaderboardArgs {
  speedrunGameId: string;
  categoryId: string;
  levelId?: string;
  top?: number;
  platform?: string;
  emulators?: boolean;
  timing?: string;
  videoOnly?: boolean;
  refresh?: boolean;
}

export interface SpeedrunHistoryArgs {
  speedrunGameId: string;
  categoryId: string;
  levelId?: string;
  max?: number;
  refresh?: boolean;
}

export function getSpeedrunSummary(args: SpeedrunSummaryArgs): Promise<SpeedrunSummary> {
  return invoke<SpeedrunSummary>("get_speedrun_summary", { ...args });
}

export function getSpeedrunBundle(
  speedrunGameId: string,
  refresh = false,
): Promise<SpeedrunGameBundle> {
  return invoke<SpeedrunGameBundle>("get_speedrun_bundle", {
    speedrunGameId,
    ...(refresh ? { refresh: true } : {}),
  });
}

export function getSpeedrunLeaderboard(
  args: SpeedrunLeaderboardArgs,
): Promise<SpeedrunLeaderboard> {
  return invoke<SpeedrunLeaderboard>("get_speedrun_leaderboard", { ...args });
}

export function getSpeedrunHistory(args: SpeedrunHistoryArgs): Promise<SpeedrunHistory> {
  return invoke<SpeedrunHistory>("get_speedrun_history", { ...args });
}

export function getSpeedrunPersonalBests(
  username: string,
  speedrunGameId: string,
  refresh = false,
): Promise<SpeedrunPersonalBest[]> {
  return invoke<SpeedrunPersonalBest[]>("get_speedrun_personal_bests", {
    username,
    speedrunGameId,
    ...(refresh ? { refresh: true } : {}),
  });
}

export function searchSpeedrunGames(
  query: string,
  max = 10,
): Promise<SpeedrunGameSearchResult[]> {
  return invoke<SpeedrunGameSearchResult[]>("search_speedrun_games", {
    query,
    max,
  });
}

export function setSpeedrunGameLink(
  libraryGameId: string,
  speedrunGameId: string,
): Promise<null> {
  return invoke<null>("set_speedrun_game_link", {
    libraryGameId,
    speedrunGameId,
  });
}
