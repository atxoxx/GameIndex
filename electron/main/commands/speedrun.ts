/**
 * speedrun.com commands for the game-detail Speedrun card/modal.
 *
 * Reads are fully cached inside `features/speedrun/queries.ts`; a manual
 * refresh clears only the keys that command owns. Linking a game persists
 * `Game.speedrunGameId` through the existing sparse patch path, so it lands in
 * `extra_json` and needs no schema migration.
 */
import type {
  SpeedrunGameBundle,
  SpeedrunGameSearchResult,
  SpeedrunHistory,
  SpeedrunLeaderboard,
  SpeedrunPersonalBest,
  SpeedrunSummary,
} from "../../../src/types/speedrun";
import { registerCommands, type CommandHandler } from "../ipc";
import { readKeyNumber, readKeyString } from "../lib/args";
import { patchGameRecord } from "../state/libraryStore";
import {
  getSpeedrunBundle,
  getSpeedrunHistory,
  getSpeedrunLeaderboard,
  getSpeedrunPersonalBests,
  getSpeedrunSummary,
  searchSpeedrunGames,
} from "../features/speedrun";

function optionalBoolean(
  args: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = args[key];
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

function requiredString(
  args: Record<string, unknown>,
  key: string,
  message: string,
): string {
  const value = readKeyString(args, key)?.trim() ?? "";
  if (!value) throw new Error(message);
  return value;
}

export const speedrunCommands: Record<string, CommandHandler> = {
  get_speedrun_summary: (args): Promise<SpeedrunSummary> =>
    getSpeedrunSummary({
      gameName: readKeyString(args, "gameName")?.trim() ?? "",
      steamAppId: readKeyNumber(args, "steamAppId") ?? null,
      speedrunGameId: readKeyString(args, "speedrunGameId")?.trim() || null,
      username: readKeyString(args, "username")?.trim() || null,
      refresh: optionalBoolean(args, "refresh") ?? false,
    }),

  get_speedrun_bundle: (args): Promise<SpeedrunGameBundle> =>
    getSpeedrunBundle(
      requiredString(
        args,
        "speedrunGameId",
        "Speedrun game id is required — link a game first",
      ),
      optionalBoolean(args, "refresh") ?? false,
    ),

  get_speedrun_leaderboard: (args): Promise<SpeedrunLeaderboard> =>
    getSpeedrunLeaderboard({
      gameId: requiredString(
        args,
        "speedrunGameId",
        "Speedrun game id is required — link a game first",
      ),
      categoryId: requiredString(
        args,
        "categoryId",
        "Speedrun category id is required — pick a category",
      ),
      levelId: readKeyString(args, "levelId")?.trim() || null,
      top: readKeyNumber(args, "top") ?? null,
      platform: readKeyString(args, "platform")?.trim() || null,
      emulators: optionalBoolean(args, "emulators") ?? null,
      timing: readKeyString(args, "timing")?.trim() || null,
      videoOnly: optionalBoolean(args, "videoOnly") ?? null,
      refresh: optionalBoolean(args, "refresh") ?? false,
    }),

  get_speedrun_history: (args): Promise<SpeedrunHistory> =>
    getSpeedrunHistory({
      gameId: requiredString(
        args,
        "speedrunGameId",
        "Speedrun game id is required — link a game first",
      ),
      categoryId: requiredString(
        args,
        "categoryId",
        "Speedrun category id is required — pick a category",
      ),
      levelId: readKeyString(args, "levelId")?.trim() || null,
      max: readKeyNumber(args, "max") ?? null,
      refresh: optionalBoolean(args, "refresh") ?? false,
    }),

  get_speedrun_personal_bests: (args): Promise<SpeedrunPersonalBest[]> =>
    getSpeedrunPersonalBests(
      requiredString(
        args,
        "username",
        "A speedrun.com username is required — add one in settings",
      ),
      requiredString(
        args,
        "speedrunGameId",
        "Speedrun game id is required — link a game first",
      ),
      optionalBoolean(args, "refresh") ?? false,
    ),

  search_speedrun_games: (args): Promise<SpeedrunGameSearchResult[]> =>
    searchSpeedrunGames(
      readKeyString(args, "query")?.trim() ?? "",
      readKeyNumber(args, "max") ?? 20,
    ),

  set_speedrun_game_link: (args) => {
    const libraryGameId = requiredString(
      args,
      "libraryGameId",
      "A library game id is required — reopen the game and try again",
    );
    const speedrunGameId = readKeyString(args, "speedrunGameId")?.trim() ?? "";
    // An empty value clears the manual link; `null` round-trips extra_json.
    patchGameRecord(libraryGameId, { speedrunGameId: speedrunGameId || null });
    return null;
  },
};

export function registerSpeedrunCommands(): void {
  registerCommands(speedrunCommands, { override: true });
}
