import type { StoreGameSummary } from "../types/game";
import { foldSearchText, searchTokenMatches, tokenizeSearchQuery } from "./search";
import { compareText } from "./textCompare";

export interface StoreGameSearchIndex {
  name: string;
  nameWords: string[];
  genres: string[];
  platforms: string[];
  expanded: string[];
  all: string[];
}

/**
 * Store summaries are immutable snapshots, so their folded search fields can
 * be computed once per object and reused by every deferred query.
 */
const storeGameSearchIndexes = new WeakMap<StoreGameSummary, StoreGameSearchIndex>();

export function getStoreGameSearchIndex(game: StoreGameSummary): StoreGameSearchIndex {
  const cached = storeGameSearchIndexes.get(game);
  if (cached) return cached;

  const add = (values: string[], value: unknown): void => {
    if (value == null) return;
    const folded = foldSearchText(String(value));
    if (folded) values.push(folded);
  };

  const name = foldSearchText(game.name || "");
  const genres: string[] = [];
  const platforms: string[] = [];
  const expanded: string[] = [];
  for (const genre of game.genres ?? []) add(genres, genre);
  for (const platform of game.platforms ?? []) add(platforms, platform);
  add(expanded, game.summary);

  const record = game as unknown as Record<string, unknown>;
  for (const key of ["themes", "gameModes", "alternativeNames", "tags"]) {
    const value = record[key];
    if (Array.isArray(value)) for (const item of value) add(expanded, item);
  }
  add(expanded, record["collection"]);
  add(expanded, record["franchise"]);

  const index: StoreGameSearchIndex = {
    name,
    nameWords: name.split(" ").filter(Boolean),
    genres,
    platforms,
    expanded,
    all: [name, ...expanded.slice(0, 1), ...genres, ...platforms, ...expanded.slice(1)].filter(
      Boolean
    ),
  };
  storeGameSearchIndexes.set(game, index);
  return index;
}

/** True when a folded token hits a folded field (word-equivalent or substring). */
function foldedFieldHasToken(field: string, token: string): boolean {
  if (field.includes(token)) return true;
  return field.split(" ").some((word) => searchTokenMatches(token, word));
}

/** True when every query token matches somewhere across the fields (AND). */
function allTokensInFields(tokens: string[], fields: string[]): boolean {
  if (tokens.length === 0) return false;
  return tokens.every((token) => fields.some((field) => foldedFieldHasToken(field, token)));
}

/** Fuzzy title match: every query token matches some word of the title. */
function titleTokenMatch(index: StoreGameSearchIndex, tokens: string[]): boolean {
  if (!index.name || tokens.length === 0 || index.nameWords.length === 0) return false;
  return tokens.every((token) =>
    index.nameWords.some((word) => searchTokenMatches(token, word))
  );
}

/**
 * Tier score for a store game given its precomputed fields and folded query.
 * 0 exact title → 1 prefix → 2 substring → 3 genre → 4 platform → 5 summary/expanded → 6 fuzzy
 */
function getStoreRelevanceScore(
  index: StoreGameSearchIndex,
  queryFolded: string,
  tokens: string[]
): number {
  if (queryFolded && index.name === queryFolded) return 0;
  if (queryFolded && index.name.startsWith(queryFolded)) return 1;
  if (queryFolded && index.name.includes(queryFolded)) return 2;
  if (allTokensInFields(tokens, index.genres)) return 3;
  if (allTokensInFields(tokens, index.platforms)) return 4;
  if (allTokensInFields(tokens, index.expanded)) return 5;
  if (titleTokenMatch(index, tokens)) return 6;
  // Cross-field fallback keeps tokenized AND filtering inclusive.
  if (allTokensInFields(tokens, index.all)) return 5;
  return 999;
}

/**
 * Local relevance search over an in-memory game list. Tokenized AND across
 * expanded fields, sorted by relevance tier (0 exact → 6 fuzzy).
 */
export function localSearchGames(
  games: StoreGameSummary[],
  query: string
): StoreGameSummary[] {
  const tokens = tokenizeSearchQuery(query);
  const queryFolded = foldSearchText(query);
  if (!queryFolded || tokens.length === 0) return [];

  const scored: { game: StoreGameSummary; score: number; idx: number }[] = [];
  for (let idx = 0; idx < games.length; idx++) {
    const game = games[idx];
    const index = getStoreGameSearchIndex(game);
    const everyTokenMatches = allTokensInFields(tokens, index.all);
    const fuzzyOk = !everyTokenMatches && titleTokenMatch(index, tokens);
    if (!everyTokenMatches && !fuzzyOk) continue;
    const score = getStoreRelevanceScore(index, queryFolded, tokens);
    if (score === 999) continue;
    scored.push({ game, score, idx });
  }

  scored.sort(
    (a, b) =>
      a.score - b.score ||
      compareText(a.game.name || "", b.game.name || "") ||
      a.idx - b.idx
  );
  return scored.map((entry) => entry.game);
}
