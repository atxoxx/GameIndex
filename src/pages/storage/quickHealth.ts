import type { Game } from "../../types/game";
import {
  findBacklogIssues,
  findDuplicates,
  findMetadataIssues,
  findSizeIssues,
} from "./health";

/**
 * A cheap health pass for surfaces outside the Storage page.
 *
 * The full health centre also walks the disk (stale paths, orphan artwork),
 * which is far too expensive to run on every Library render. This selector
 * only runs the pure, in-memory detectors so a banner can say "there is
 * something to review" without turning the library into a scanner.
 */
export interface QuickHealthSummary {
  total: number;
  duplicates: number;
  metadata: number;
  sizes: number;
  backlog: number;
}

/** Below this the sample is too small to be worth a nudge — a fresh import
 *  with three placeholder rows should not greet the user with a warning. */
const MIN_LIBRARY_SIZE = 5;

const NO_ISSUES: QuickHealthSummary = {
  total: 0,
  duplicates: 0,
  metadata: 0,
  sizes: 0,
  backlog: 0,
};

/**
 * Count the pure-check issues in `games`.
 *
 * `duplicates` counts duplicate groups (the same unit the health centre
 * reports), while metadata/size/backlog count affected games. Never throws:
 * a banner is decoration, and a malformed row should not take the page down.
 */
export function quickLibraryHealth(games: Game[]): QuickHealthSummary {
  try {
    if (!Array.isArray(games) || games.length < MIN_LIBRARY_SIZE) {
      return NO_ISSUES;
    }

    const duplicates = findDuplicates(games).length;
    const metadata = findMetadataIssues(games).length;
    const sizes = findSizeIssues(games).length;
    const backlog = findBacklogIssues(games).length;

    return {
      duplicates,
      metadata,
      sizes,
      backlog,
      total: duplicates + metadata + sizes + backlog,
    };
  } catch {
    return NO_ISSUES;
  }
}
