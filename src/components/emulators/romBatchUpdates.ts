import type { Game } from "../../types/game";

/**
 * Scan rows are full records, but an upsert must preserve any field the scan
 * did not return. Build the final rows through one id map so the library can
 * commit them in a single `mergeGames` pass instead of N update/add calls.
 */
export function mergeScannedRomRows(
  existing: readonly Game[],
  scanned: readonly Game[],
): Game[] {
  if (scanned.length === 0) return [];
  const existingById = new Map(existing.map((game) => [game.id, game]));
  return scanned.map((game) => {
    const current = existingById.get(game.id);
    return current ? { ...current, ...game } : game;
  });
}

/**
 * Recalculation only changes measured size fields. Send those as partial
 * patches so the library does not promote or rewrite every ROM record.
 */
export function buildRomSizePatches(
  existing: readonly Game[],
  updated: readonly Game[],
): Array<{ id: string; patch: Partial<Game> }> {
  // Index the rows themselves instead of allocating a size-only copy per
  // ROM in the library just to read the two fields back.
  const sizeById = new Map(existing.map((game) => [game.id, game]));

  const patches: Array<{ id: string; patch: Partial<Game> }> = [];
  for (const game of updated) {
    const previous = sizeById.get(game.id);
    const patch: Partial<Game> = {};
    if (!previous || previous.sizeBytes !== game.sizeBytes) {
      patch.sizeBytes = game.sizeBytes;
    }
    if (
      game.modsSizeBytes !== undefined &&
      (!previous || previous.modsSizeBytes !== game.modsSizeBytes)
    ) {
      patch.modsSizeBytes = game.modsSizeBytes;
    }
    if (Object.keys(patch).length > 0) patches.push({ id: game.id, patch });
  }
  return patches;
}
