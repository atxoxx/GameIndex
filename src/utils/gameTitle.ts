/**
 * Title identity helpers shared by the library, wishlist and deals surfaces.
 *
 * Spreadsheet titles carry punctuation, accents and stray whitespace, so any
 * cross-source comparison (wishlist key, owned check, deal grouping) goes
 * through the same normalisation instead of ad-hoc `toLowerCase()` in each
 * component.
 */

const COMBINING_MARKS = /[\u0300-\u036f]/g;
const NON_ALPHANUMERIC = /[^a-z0-9]+/g;
const WHITESPACE = /\s+/g;

/** Lowercase, accent-stripped, punctuation-free identity string. */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .replace(NON_ALPHANUMERIC, " ")
    .trim();
}

/** URL-safe slug built from the normalised title. */
export function titleToSlug(title: string): string {
  return normalizeTitle(title).replace(WHITESPACE, "-");
}
