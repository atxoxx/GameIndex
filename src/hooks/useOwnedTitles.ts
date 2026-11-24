import { useCallback, useMemo } from "react";
import { useLibraryTitleIndex } from "../context/GameContext";
import { normalizeTitle } from "../utils/gameTitle";

/**
 * useOwnedTitles - one normalised title lookup backed by the shared library
 * index.
 *
 * Deal, giveaway and game-pass cards all need the same "do I already own
 * this?" check. Building a Set from the full library inside every card cost a
 * 300-card grid 300 full-library scans on each library change. The provider
 * already publishes a stable title index, so cards subscribe to that instead
 * and only normalise the title they are about to test.
 */
export function useOwnedTitles(): (title: string) => boolean {
  const { byTitle } = useLibraryTitleIndex();

  const lookup = useCallback(
    (title: string) => byTitle.has(normalizeTitle(title)),
    [byTitle],
  );

  return useMemo(() => lookup, [lookup]);
}
