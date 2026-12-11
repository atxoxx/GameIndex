// Controller-first landing-page cycle.
//
// The canonical `LandingPage` union lives in SettingsContext (owned by the
// settings lane). This neutral module holds the *ordered value list* so a
// leaf component can step through every valid landing page without casting
// to `any` or inventing a page that does not exist (e.g. "settings").
//
// Keep LANDING_PAGE_CYCLE in sync with `LandingPage`; the `satisfies` check
// rejects typos and `landingCycle.test.ts` asserts full coverage.

import type { LandingPage } from "../context/SettingsContext";

/** Every valid landing page, in the order a cycle button steps through. */
export const LANDING_PAGE_CYCLE = [
  "home",
  "library",
  "store",
  "wishlist",
  "deals",
  "activity",
  "achievements",
  "downloads",
  "storage",
  "news",
  "emulators",
  "ports",
  "mods",
  "saves",
  "community",
  "friends",
] as const satisfies readonly LandingPage[];

/**
 * The page after `current`, wrapping at the end. Unknown values (e.g. a
 * stale persisted value) restart at the first valid page.
 */
export function nextInCycle(current: LandingPage): LandingPage {
  const index = LANDING_PAGE_CYCLE.indexOf(current);
  return LANDING_PAGE_CYCLE[(index + 1) % LANDING_PAGE_CYCLE.length] ?? "home";
}
