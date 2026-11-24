import type { GameMod } from "../../types/mods";

/** One pass over load order; consumers look rows up by id from then on. */
export function buildModOrderIndex(mods: readonly GameMod[]): Map<string, number> {
  return new Map(mods.map((mod, index) => [mod.id, index]));
}

/** 1-based display position, or null for a mod outside the current order. */
export function modOrderPosition(
  index: ReadonlyMap<string, number>,
  id: string,
): number | null {
  const position = index.get(id);
  return position === undefined ? null : position + 1;
}
