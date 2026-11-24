import { invoke } from "@tauri-apps/api/core";
import type { Game } from "../../types/game";

export interface SizeDetectionResult {
  sizeBytes: number;
  rootPath: string;
}

export interface GamePatch {
  id: string;
  patch: Partial<Game>;
}

export interface RemeasureResult {
  patches: GamePatch[];
  measured: number;
  errors: Array<{ game: Game; error: unknown }>;
}

type DetectGameSize = (game: Game) => Promise<SizeDetectionResult>;

/**
 * Detect sizes sequentially (so the user keeps one visible operation and the
 * backend is not hit with a burst), then return one patch per success. The
 * caller applies all patches in a single library update.
 */
export async function remeasureGameSizes(
  games: readonly Game[],
  detect: DetectGameSize = (game) =>
    invoke<SizeDetectionResult>("detect_game_size", {
      exePath: game.path,
      gameName: game.name,
      rootOverride: null,
      steamAppId: game.steamAppId ?? null,
    }),
): Promise<RemeasureResult> {
  const patches: GamePatch[] = [];
  const errors: RemeasureResult["errors"] = [];
  const detectedAt = new Date().toISOString();

  for (const game of games) {
    try {
      const result = await detect(game);
      patches.push({
        id: game.id,
        patch: {
          sizeBytes: result.sizeBytes,
          sizeRootPath: result.rootPath,
          sizeDetectedAt: detectedAt,
        },
      });
    } catch (error) {
      errors.push({ game, error });
    }
  }

  return { patches, measured: patches.length, errors };
}

/** Run a batch detection and hand every successful patch to one update. */
export async function remeasureAndPatchGames(
  games: readonly Game[],
  patchGames: (patches: GamePatch[]) => void,
  detect?: DetectGameSize,
): Promise<RemeasureResult> {
  const result = await remeasureGameSizes(games, detect);
  if (result.patches.length > 0) patchGames(result.patches);
  return result;
}

export interface UninstallBatchResult {
  removedIds: string[];
  freedBytes: number;
  firstName: string | null;
  errors: Array<{ game: Game; error: unknown }>;
}

type UninstallFolder = (game: Game, root: string) => Promise<{ deletedBytes?: number }>;

/** Delete each install folder, collecting successful ids for one removal. */
export async function uninstallGameFolders(
  games: readonly Game[],
  uninstall: UninstallFolder = (_game, rootPath) =>
    invoke<{ deletedBytes?: number }>("uninstall_game", { rootPath }),
  displayName: (game: Game) => string = (game) => game.displayName || game.name,
): Promise<UninstallBatchResult> {
  const removedIds: string[] = [];
  const errors: UninstallBatchResult["errors"] = [];
  let freedBytes = 0;
  let firstName: string | null = null;

  for (const game of games) {
    const root = game.sizeRootPath || game.path;
    if (!root) {
      removedIds.push(game.id);
      firstName ??= displayName(game);
      continue;
    }
    try {
      const result = await uninstall(game, root);
      removedIds.push(game.id);
      freedBytes += result?.deletedBytes ?? 0;
      firstName ??= displayName(game);
    } catch (error) {
      errors.push({ game, error });
    }
  }

  return { removedIds, freedBytes, firstName, errors };
}

