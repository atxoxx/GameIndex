/**
 * Ports page preferences: favourite ports and "new since last visit".
 *
 * Both the page (favourites filter) and the cards (star button, NEW badge)
 * read this store, so it lives on its own instead of in either component.
 * The generic localStorage-backed set lives in `utils/localKeySet`; this file
 * binds it to the Ports storage keys and the names the page uses.
 */
import { createLocalKeySet, createLocalSeenSet } from "../../utils/localKeySet";

const favourites = createLocalKeySet("gamelib.ports.favourites.v1", 500);
const seen = createLocalSeenSet("gamelib.ports.seen.v1", 4000);

export function readFavouritePorts(): Set<string> {
  return favourites.read();
}

export function isFavouritePort(key: string): boolean {
  return favourites.has(key);
}

/** Flip one port and return its new state. */
export function toggleFavouritePort(key: string): boolean {
  return favourites.toggle(key);
}

export interface PortFavouriteState {
  isFavourite: boolean;
  toggle: () => void;
}

/** One card's favourite state, live across every card and the page filter. */
export function usePortFavourite(key: string): PortFavouriteState {
  const membership = favourites.useMembership(key);
  return { isFavourite: membership.isMember, toggle: membership.toggle };
}

/** Live set of favourite port keys, for the page's filter. */
export function useFavouritePorts(): Set<string> {
  return favourites.useSet();
}

/** Keys in this catalog that were not present at the previous visit. */
export function computeNewPortKeys(keys: Iterable<string>): Set<string> {
  return seen.computeNew(keys);
}

/** Remember the current catalog so the next visit starts from a clean slate. */
export function markPortsSeen(keys: Iterable<string>): void {
  seen.mark(keys);
}
