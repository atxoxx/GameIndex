import type {
  GamePassGame,
  Giveaway,
  PlaytesterGame,
} from "../../types/deals";
import { ENDING_SOON_MS, type DealGroup } from "./dealsConstants";
import { endingSoonGiveaways, wishlistGroups } from "./dealsFilters";

export interface StaticDealRails {
  bestDiscounts: DealGroup[];
  newOnGamePass: GamePassGame[];
  playtests: PlaytesterGame[];
  wishlistOnSale: DealGroup[];
}

export interface GiveawayRails {
  freeNow: Giveaway[];
  endingSoon: Giveaway[];
}

function expiryTime(giveaway: Giveaway): number {
  if (!giveaway.expiry) return Infinity;
  const end = new Date(giveaway.expiry).getTime();
  return Number.isFinite(end) ? end : Infinity;
}

/**
 * Clock-free rails. They keep their array identities while a countdown ticks,
 * so memoised cards below them do not rebuild every 30 seconds.
 */
export function buildStaticDealRails(input: {
  dealGroups: DealGroup[];
  gamepass: GamePassGame[];
  playtests: PlaytesterGame[];
  isWishlisted: (slug: string) => boolean;
}): StaticDealRails {
  const { dealGroups, gamepass, playtests, isWishlisted } = input;
  return {
    bestDiscounts: [...dealGroups].sort(
      (a, b) => b.maxDiscount - a.maxDiscount,
    ),
    newOnGamePass: [...gamepass].sort((a, b) => {
      const da = a.releaseDate ? new Date(a.releaseDate).getTime() : 0;
      const db = b.releaseDate ? new Date(b.releaseDate).getTime() : 0;
      return db - da;
    }),
    playtests: playtests
      .filter((game) => game.status.toLowerCase() === "active")
      .sort((a, b) => {
        const da = a.dateAdded ? new Date(a.dateAdded).getTime() : 0;
        const db = b.dateAdded ? new Date(b.dateAdded).getTime() : 0;
        return db - da;
      }),
    wishlistOnSale: wishlistGroups(dealGroups, isWishlisted),
  };
}

/** Only these rails depend on `now`; they are recomputed on the visible tick. */
export function buildGiveawayRails(
  giveaways: Giveaway[],
  now: number,
): GiveawayRails {
  return {
    freeNow: [...giveaways]
      .filter((giveaway) => expiryTime(giveaway) > now)
      .sort((a, b) => expiryTime(a) - expiryTime(b)),
    endingSoon: endingSoonGiveaways(giveaways, now, ENDING_SOON_MS),
  };
}

/**
 * The giveaway filter only needs the clock while expiry itself is filtering.
 * Otherwise a countdown tick must not create a new result array and reset the
 * results grid's mounted page.
 */
export function giveawayFilterClock(
  activeOnly: boolean,
  now: number,
): number {
  return activeOnly ? now : 0;
}
