/**
 * VR Mods preferences: favourite games and "new since last visit".
 *
 * The VR tab is a separate catalog from the Ports page, so it gets its own
 * storage keys. Sharing them would make starring a port also star the VR mod
 * of the same game. The generic set implementation is shared.
 */
import { createLocalKeySet, createLocalSeenSet } from "../../../utils/localKeySet";

const favourites = createLocalKeySet("gamelib.vrMods.favourites.v1", 500);
const seen = createLocalSeenSet("gamelib.vrMods.seen.v1", 6000);

export interface VrModFavouriteState {
  isFavourite: boolean;
  toggle: () => void;
}

/** One card's favourite state, live across every card and the page filter. */
export function useVrModFavourite(key: string): VrModFavouriteState {
  const membership = favourites.useMembership(key);
  return { isFavourite: membership.isMember, toggle: membership.toggle };
}

/** Live set of favourite game keys, for the tab's filter. */
export function useFavouriteVrMods(): Set<string> {
  return favourites.useSet();
}

export function isFavouriteVrMod(key: string): boolean {
  return favourites.has(key);
}

export function toggleFavouriteVrMod(key: string): boolean {
  return favourites.toggle(key);
}

/** Keys in this catalog that were not present at the previous visit. */
export function computeNewVrModKeys(keys: Iterable<string>): Set<string> {
  return seen.computeNew(keys);
}

/** Remember the current catalog so the next visit starts from a clean slate. */
export function markVrModsSeen(keys: Iterable<string>): void {
  seen.mark(keys);
}
