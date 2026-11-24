import type { Game } from "../../types/game";

/** One game's measured install root. */
export interface MeasuredPath {
  id: string;
  path: string;
}

function compareMeasuredPaths(left: MeasuredPath, right: MeasuredPath): number {
  if (left.id !== right.id) return left.id < right.id ? -1 : 1;
  if (left.path === right.path) return 0;
  return left.path < right.path ? -1 : 1;
}

/**
 * Snapshot only the fields the storage probes read. Sorting makes the result
 * independent of library order, so unrelated metadata patches and list
 * reorders do not look like new filesystem work.
 */
export function collectMeasuredPaths(games: readonly Game[]): MeasuredPath[] {
  const paths: MeasuredPath[] = [];
  for (const game of games) {
    const path = game.sizeRootPath?.trim();
    if (path) paths.push({ id: game.id, path });
  }
  return paths.sort(compareMeasuredPaths);
}

/** Stable serialization used as an effect key for measured-path probes. */
export function measuredPathSignature(paths: readonly MeasuredPath[]): string {
  return JSON.stringify(paths.map(({ id, path }) => [id, path]));
}

/** Distinct filesystem roots in library order, without normalizing the paths. */
export function distinctMeasuredPaths(paths: readonly MeasuredPath[]): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const entry of paths) {
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    roots.push(entry.path);
  }
  return roots;
}

/**
 * Paths that need a fresh probe when moving from `previous` roots to `next`.
 * Existing roots keep their cached result; removed roots are simply pruned.
 */
export function addedMeasuredPaths(
  previous: ReadonlySet<string>,
  next: readonly string[],
): string[] {
  return next.filter((path) => !previous.has(path));
}
