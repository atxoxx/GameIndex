import { useDeferredValue, useMemo, useRef } from "react";
import type { Game } from "../../types/game";
import {
  deriveHomeLibraryProjections,
  type HomeLibraryProjections,
  type SpotlightItem,
} from "./homeLibraryProjections";

function sameGames(a: Game[], b: Game[]): boolean {
  return a.length === b.length && a.every((game, index) => game === b[index]);
}

function sameStrings(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameSpotlight(a: SpotlightItem[], b: SpotlightItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        item.id === other.id &&
        item.categoryKey === other.categoryKey &&
        item.badgeType === other.badgeType &&
        item.game === other.game
      );
    })
  );
}

/** Keep rail/hero props referentially stable when a patch cannot change them. */
export function useHomeLibraryProjections(
  games: Game[],
  runningGameIds: string[],
): HomeLibraryProjections {
  const deferredGames = useDeferredValue(games);
  const deferredRunningIds = useDeferredValue(runningGameIds);
  const next = useMemo(
    () => deriveHomeLibraryProjections(deferredGames, deferredRunningIds),
    [deferredGames, deferredRunningIds],
  );
  const stableRef = useRef(next);
  const previous = stableRef.current;
  const stable: HomeLibraryProjections = {
    stats:
      previous.stats.total === next.stats.total &&
      previous.stats.totalPlayTime === next.stats.totalPlayTime &&
      previous.stats.recentlyAdded === next.stats.recentlyAdded
        ? previous.stats
        : next.stats,
    spotlightDeck: sameSpotlight(previous.spotlightDeck, next.spotlightDeck)
      ? previous.spotlightDeck
      : next.spotlightDeck,
    collage: sameStrings(previous.collage, next.collage)
      ? previous.collage
      : next.collage,
    continuePlaying: sameGames(previous.continuePlaying, next.continuePlaying)
      ? previous.continuePlaying
      : next.continuePlaying,
    recentlyAdded: sameGames(previous.recentlyAdded, next.recentlyAdded)
      ? previous.recentlyAdded
      : next.recentlyAdded,
    quickLaunch: sameGames(previous.quickLaunch, next.quickLaunch)
      ? previous.quickLaunch
      : next.quickLaunch,
  };
  stableRef.current = stable;
  return stable;
}
