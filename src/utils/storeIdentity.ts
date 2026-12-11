import type { Game, StoreLink } from "../types/game";
import { formatPlayTime, parsePlayTime, slugify } from "../types/game";
import { readJson } from "./persistedJson";

/**
 * Store identity helpers — one game owned on several launchers should be one
 * library row, not one row per store.
 *
 * These helpers are pure so the same rules drive import-time linking
 * (`useSteamIntegration`, `useEpicIntegration`, `useGogIntegration`) and the
 * Storage health duplicate cleanup. Import linking only ever runs for rows
 * that have no id for the store being synced, so the rules never merge a
 * store's own entries with each other.
 */

/** `Game` does not declare `tags`, but metadata records can carry them.
 *  Treat the field structurally so a tagged game keeps its tags on merge. */
type TaggedGame = Game & { tags?: string[] };
type StoreMergePatch = Partial<Game> & { tags?: string[] };

/** localStorage key for user import exclusions: a JSON array of
 *  `{ store, storeId }` entries the syncs must never import. */
export const IMPORT_EXCLUSIONS_KEY = "gamelib-import-exclusions";

function storeNameKey(store: string): string {
  return store.trim().toLowerCase();
}

/**
 * Insert or replace one store link, keyed by (`store`, `storeId`).
 * Playtime is monotonic: when both the existing link and the incoming
 * link carry `playtimeMinutes`, the greater value wins so a stale sync
 * payload can never lower a store's recorded playtime. `lastSeenAt`
 * defaults to now when the caller does not supply one.
 */
export function upsertStoreLink(
  links: StoreLink[] | undefined,
  link: StoreLink,
): StoreLink[] {
  const next: StoreLink[] = [];
  let replaced = false;
  for (const existing of links ?? []) {
    if (
      !replaced &&
      storeNameKey(existing.store) === storeNameKey(link.store) &&
      existing.storeId === link.storeId
    ) {
      replaced = true;
      const playtimeMinutes =
        existing.playtimeMinutes !== undefined && link.playtimeMinutes !== undefined
          ? Math.max(existing.playtimeMinutes, link.playtimeMinutes)
          : (link.playtimeMinutes ?? existing.playtimeMinutes);
      next.push({
        store: link.store,
        storeId: link.storeId,
        ...(playtimeMinutes !== undefined ? { playtimeMinutes } : {}),
        lastSeenAt: link.lastSeenAt ?? existing.lastSeenAt ?? Date.now(),
      });
    } else {
      next.push(existing);
    }
  }
  if (!replaced) {
    next.push({
      ...link,
      lastSeenAt: link.lastSeenAt ?? Date.now(),
    });
  }
  return next;
}

/** Drop every link for one store (case-insensitive). */
export function removeStoreLink(
  links: StoreLink[] | undefined,
  store: string,
): StoreLink[] {
  const key = storeNameKey(store);
  return (links ?? []).filter((link) => storeNameKey(link.store) !== key);
}

/** Synthesize a link from a row's legacy per-store id fields, for rows
 *  synced before `storeLinks` existed. */
function legacyStoreLink(game: Game, store: string): StoreLink | undefined {
  switch (storeNameKey(store)) {
    case "steam": {
      const appid =
        typeof game.steamAppId === "number" && Number.isFinite(game.steamAppId)
          ? game.steamAppId
          : undefined;
      return appid === undefined
        ? undefined
        : { store: "steam", storeId: String(appid), playtimeMinutes: game.steamPlaytime };
    }
    case "epic":
      return game.epicNamespace && game.epicCatalogItemId
        ? {
            store: "epic",
            storeId: `${game.epicNamespace}/${game.epicCatalogItemId}`,
            playtimeMinutes: game.epicPlaytime,
          }
        : undefined;
    case "gog":
      return game.gogGameId
        ? { store: "gog", storeId: String(game.gogGameId), playtimeMinutes: game.gogPlaytime }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * The link for `store` on a row, from `storeLinks` when present and
 * otherwise synthesized from the row's legacy store id fields (so
 * pre-`storeLinks` rows still resolve). Store matching is
 * case-insensitive.
 */
export function findStoreLink(game: Game, store: string): StoreLink | undefined {
  const key = storeNameKey(store);
  const explicit = (game.storeLinks ?? []).find(
    (link) => storeNameKey(link.store) === key,
  );
  return explicit ?? legacyStoreLink(game, store);
}

/**
 * Whether importing `storeId` from `store` is excluded by the user.
 * Reads `gamelib-import-exclusions` (a JSON array of `{ store, storeId }`)
 * and tolerates missing/malformed storage and malformed entries — a
 * broken exclusion list must never block (or crash) a sync. Entries may
 * also be `"store:storeId"` strings for forward compatibility.
 */
export function isImportExcluded(store: string, storeId: string): boolean {
  const raw = readJson<unknown>(IMPORT_EXCLUSIONS_KEY, []);
  if (!Array.isArray(raw) || !storeId) return false;
  const wantedStore = storeNameKey(store);
  const wantedId = String(storeId);
  for (const entry of raw) {
    if (typeof entry === "string") {
      const sep = entry.indexOf(":");
      if (sep > 0 && storeNameKey(entry.slice(0, sep)) === wantedStore && entry.slice(sep + 1) === wantedId) {
        return true;
      }
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { store?: unknown; storeId?: unknown; id?: unknown };
    const entryStore = typeof record.store === "string" ? record.store : undefined;
    const entryId = record.storeId ?? record.id;
    if (
      entryStore !== undefined &&
      storeNameKey(entryStore) === wantedStore &&
      entryId !== undefined &&
      entryId !== null &&
      String(entryId) === wantedId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Normalized title key used to recognise the same store title across
 * launchers. Lowercase alphanumeric words, the same normalisation the health
 * duplicate scan applies (`slugify`). Digits and edition words stay in the
 * key, so "Portal 2" never collides with "Portal" and a "Deluxe Edition"
 * stays distinct from the base release.
 */
export function normalizedTitleKey(name: string): string {
  return slugify(name);
}

/** First 4-digit year in a free-form release date, or `null` when the value
 *  is missing/not a date. Handles "2023-05-15", "May 15, 2023" and "2023". */
function releaseYear(value: string | undefined): number | null {
  const match = value?.match(/\b(19|20)\d{2}\b/);
  if (!match) return null;
  const year = Number.parseInt(match[0], 10);
  return Number.isFinite(year) ? year : null;
}

/**
 * Whether two rows' release years allow them to be the same title. A missing
 * (or unparseable) year on either side is not evidence against a match, so it
 * allows the merge; two different years are a remake/remaster, never a merge.
 */
export function hasCompatibleYears(a: Game, b: Game): boolean {
  const yearA = releaseYear(a.releaseDate);
  const yearB = releaseYear(b.releaseDate);
  if (yearA === null || yearB === null) return true;
  return yearA === yearB;
}

function isRomRow(game: Game): boolean {
  return Boolean(game.emulatorId) || Boolean(game.romPath);
}

/**
 * Whether an incoming store entry describes the same title as an existing
 * library row: equal normalized titles, compatible release years, and
 * neither row is an emulated/ROM entry (a ROM dump of a store title must
 * keep its console identity and is never store-linked).
 */
export function isSameStoreTitle(a: Game, b: Game): boolean {
  if (isRomRow(a) || isRomRow(b)) return false;
  const key = normalizedTitleKey(a.name);
  if (!key || key !== normalizedTitleKey(b.name)) return false;
  return hasCompatibleYears(a, b);
}

/**
 * How complete a library row is. Used to pick the row a store sync links to
 * (and, in the health scan, the row a duplicate group keeps). Higher is
 * better; the weights mirror the previous health `duplicateRank` so the
 * cleanup's default keeper does not change.
 */
export function completenessScore(game: Game): number {
  let score = 0;
  if (game.installed) score += 8;
  if (game.coverArtUrl) score += 2;
  if (game.description) score += 1;
  if (game.metadataSource) score += 1;
  if (game.lastPlayed) score += 2;
  if (game.sizeBytes && game.sizeBytes > 0) score += 1;
  return score;
}

/**
 * Pick the library row a newly synced store entry should link to.
 *
 * `hasStoreId` is the caller's "already has an id for this store" predicate:
 * a row that is already linked is never a candidate. The most complete
 * candidate wins, and the id breaks ties so repeated syncs are deterministic.
 */
export function pickSameTitleCandidate(
  games: Game[],
  incoming: Game,
  hasStoreId: (game: Game) => boolean,
): Game | null {
  let best: Game | null = null;
  let bestScore = -1;
  for (const game of games) {
    if (game.id === incoming.id) continue;
    if (hasStoreId(game)) continue;
    if (!isSameStoreTitle(game, incoming)) continue;
    const score = completenessScore(game);
    if (score > bestScore || (score === bestScore && best && game.id < best.id)) {
      best = game;
      bestScore = score;
    }
  }
  return best;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

/** Union of string lists, preserving first-seen order and casing while
 *  ignoring case-only repeats. */
function unionList(...lists: (string[] | undefined)[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const item of list ?? []) {
      const key = item.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/** Greater positive number among the current value and any candidates. */
function greaterNumber(
  current: number | undefined,
  candidates: (number | undefined)[],
): number | undefined {
  let best = current;
  for (const value of candidates) {
    if (value === undefined || !Number.isFinite(value) || value <= 0) continue;
    if (best === undefined || value > best) best = value;
  }
  return best;
}

/** Explicit link playtime for one store on a row (no legacy synthesis —
 *  the legacy numeric field is already a candidate on its own). */
function linkPlaytimeMinutes(game: Game, store: string): number | undefined {
  const key = storeNameKey(store);
  return (game.storeLinks ?? []).find((link) => storeNameKey(link.store) === key)
    ?.playtimeMinutes;
}

function storeLinksEqual(a: StoreLink[] | undefined, b: StoreLink[]): boolean {
  const left = a ?? [];
  if (left.length !== b.length) return false;
  return left.every((link, index) => {
    const other = b[index];
    return (
      link.store === other.store &&
      link.storeId === other.storeId &&
      link.playtimeMinutes === other.playtimeMinutes &&
      link.lastSeenAt === other.lastSeenAt
    );
  });
}

/**
 * Combine the shared merge with a store's own sync patch when linking a row
 * to a new store.
 *
 * A row can be installed through its existing store while the incoming store
 * reports the title as owned-but-not-installed (a GOG install linked by an
 * Epic sync, for example). The incoming store must not downgrade that: the
 * candidate's installed state and install path stay as they are. An
 * uninstalled candidate can still be flipped to installed by the new store,
 * and the store's real install data (path/size) is still applied when it has
 * some. Store-id-matched refreshes do not use this helper — there the store
 * owns the row and its install state is authoritative.
 */
export function applyLinkedStorePatch(
  keep: Game,
  merge: Partial<Game>,
  storePatch: Partial<Game>,
): Partial<Game> {
  const patch: Partial<Game> = { ...merge, ...storePatch };
  if (keep.installed && patch.installed === false) {
    delete patch.installed;
  }
  return patch;
}

/**
 * Compute the patch that folds `others` into `keep`. Pure and shared by
 * import-time linking and the health cleanup, so both migrate the same
 * fields:
 *
 * - Store ids are filled in only from a source that actually has them, and
 *   an id already on `keep` always wins. Epic's namespace and catalog item
 *   move as a pair.
 * - An installed source donates its install path, exe, size and measurement
 *   when `keep` is not installed; an installed `keep` never gets downgraded.
 * - Artwork and metadata fill gaps on `keep` but never overwrite it.
 * - `genres` and `tags` are unioned (case-insensitively, `keep` first).
 * - The newest `lastPlayed` is taken from the sources. Playtime is
 *   monotonic: `steamPlaytime`/`gogPlaytime`/`epicPlaytime` take the
 *   greatest value any input carries (explicit link playtimes count
 *   too), and the display `playTime` becomes the formatted max of the
 *   locally tracked minutes and every per-store numeric field present —
 *   a sync can raise `playTime` but never lower it. `storeLinks` are
 *   unioned by (store, storeId) with the same monotonic playtime rule.
 * - `familySharedBy` moves only when `keep` has none.
 *
 * The caller's own fields — notes, rating, play history, launch settings —
 * are never touched.
 */
export function mergeStoreFields(keep: Game, others: Game[]): Partial<Game> {
  const patch: StoreMergePatch = {};
  const sources = others.filter((source) => source.id !== keep.id);

  if (keep.steamAppId === undefined) {
    const source = sources.find((game) => game.steamAppId !== undefined);
    if (source) patch.steamAppId = source.steamAppId;
  }

  if (!keep.epicNamespace || !keep.epicCatalogItemId) {
    const source = sources.find((game) => game.epicNamespace && game.epicCatalogItemId);
    if (source) {
      patch.epicNamespace = source.epicNamespace;
      patch.epicCatalogItemId = source.epicCatalogItemId;
    }
  }

  if (!keep.gogGameId) {
    const source = sources.find((game) => game.gogGameId);
    if (source) patch.gogGameId = source.gogGameId;
  }

  if (!keep.installed) {
    const source = sources.find((game) => game.installed);
    if (source) {
      patch.installed = true;
      if (source.path?.trim()) patch.path = source.path;
      const detectedExe = nonEmpty(source.detectedExe);
      if (detectedExe) patch.detectedExe = detectedExe;
      if (source.sizeBytes !== undefined) patch.sizeBytes = source.sizeBytes;
      if (source.sizeRootPath?.trim()) patch.sizeRootPath = source.sizeRootPath;
      if (source.sizeDetectedAt) patch.sizeDetectedAt = source.sizeDetectedAt;
    }
  }

  if (!nonEmpty(keep.coverArtUrl)) {
    const source = sources.find((game) => nonEmpty(game.coverArtUrl));
    if (source?.coverArtUrl) patch.coverArtUrl = source.coverArtUrl;
  }
  if (!nonEmpty(keep.bannerUrl)) {
    const source = sources.find((game) => nonEmpty(game.bannerUrl));
    if (source?.bannerUrl) patch.bannerUrl = source.bannerUrl;
  }
  if (!nonEmpty(keep.logoUrl)) {
    const source = sources.find((game) => nonEmpty(game.logoUrl));
    if (source?.logoUrl) patch.logoUrl = source.logoUrl;
  }
  if (!nonEmpty(keep.iconUrl)) {
    const source = sources.find((game) => nonEmpty(game.iconUrl));
    if (source?.iconUrl) patch.iconUrl = source.iconUrl;
  }
  if (!nonEmpty(keep.description)) {
    const source = sources.find((game) => nonEmpty(game.description));
    if (source?.description) patch.description = source.description;
  }
  if (!nonEmpty(keep.developer)) {
    const source = sources.find((game) => nonEmpty(game.developer));
    if (source?.developer) patch.developer = source.developer;
  }
  if (!nonEmpty(keep.publisher)) {
    const source = sources.find((game) => nonEmpty(game.publisher));
    if (source?.publisher) patch.publisher = source.publisher;
  }
  if (!nonEmpty(keep.releaseDate)) {
    const source = sources.find((game) => nonEmpty(game.releaseDate));
    if (source?.releaseDate) patch.releaseDate = source.releaseDate;
  }

  const genres = unionList(keep.genres, ...sources.map((game) => game.genres));
  if (genres.length > (keep.genres?.length ?? 0)) patch.genres = genres;

  const keepTags = (keep as TaggedGame).tags;
  const tags = unionList(keepTags, ...sources.map((game) => (game as TaggedGame).tags));
  if (tags.length > (keepTags?.length ?? 0)) patch.tags = tags;

  const lastPlayed = greaterNumber(keep.lastPlayed, sources.map((game) => game.lastPlayed));
  if (lastPlayed !== undefined && lastPlayed !== keep.lastPlayed) patch.lastPlayed = lastPlayed;

  const steamPlaytime = greaterNumber(keep.steamPlaytime, [
    ...sources.map((game) => game.steamPlaytime),
    ...sources.map((game) => linkPlaytimeMinutes(game, "steam")),
    linkPlaytimeMinutes(keep, "steam"),
  ]);
  if (steamPlaytime !== undefined && steamPlaytime !== keep.steamPlaytime) {
    patch.steamPlaytime = steamPlaytime;
  }

  const epicPlaytime = greaterNumber(keep.epicPlaytime, [
    ...sources.map((game) => game.epicPlaytime),
    ...sources.map((game) => linkPlaytimeMinutes(game, "epic")),
    linkPlaytimeMinutes(keep, "epic"),
  ]);
  if (epicPlaytime !== undefined && epicPlaytime !== keep.epicPlaytime) {
    patch.epicPlaytime = epicPlaytime;
  }

  const gogPlaytime = greaterNumber(keep.gogPlaytime, [
    ...sources.map((game) => game.gogPlaytime),
    ...sources.map((game) => linkPlaytimeMinutes(game, "gog")),
    linkPlaytimeMinutes(keep, "gog"),
  ]);
  if (gogPlaytime !== undefined && gogPlaytime !== keep.gogPlaytime) {
    patch.gogPlaytime = gogPlaytime;
  }

  // Per-store links union onto the kept row (monotonic playtime per link).
  let mergedLinks: StoreLink[] = [...(keep.storeLinks ?? [])];
  for (const source of sources) {
    for (const link of source.storeLinks ?? []) {
      mergedLinks = upsertStoreLink(mergedLinks, link);
    }
  }
  if (!storeLinksEqual(keep.storeLinks, mergedLinks)) {
    patch.storeLinks = mergedLinks;
  }

  // Display playtime never goes backwards: it is the formatted max of the
  // locally tracked minutes and every per-store numeric field present
  // (after this merge). A source's bare formatted `playTime` string only
  // counts when the kept row tracked none — it carries no store authority
  // over a real local history.
  const localMinutes = parsePlayTime(keep.playTime ?? "");
  let displayMinutes = localMinutes;
  for (const minutes of [
    keep.steamPlaytime,
    keep.gogPlaytime,
    keep.epicPlaytime,
    patch.steamPlaytime,
    patch.gogPlaytime,
    patch.epicPlaytime,
    ...sources.flatMap((game) => [
      game.steamPlaytime,
      game.gogPlaytime,
      game.epicPlaytime,
      linkPlaytimeMinutes(game, "steam"),
      linkPlaytimeMinutes(game, "gog"),
      linkPlaytimeMinutes(game, "epic"),
    ]),
    linkPlaytimeMinutes(keep, "steam"),
    linkPlaytimeMinutes(keep, "gog"),
    linkPlaytimeMinutes(keep, "epic"),
  ]) {
    if (minutes !== undefined && Number.isFinite(minutes) && minutes > displayMinutes) {
      displayMinutes = minutes;
    }
  }
  if (localMinutes <= 0) {
    for (const source of sources) {
      const minutes = parsePlayTime(source.playTime?.trim() ?? "");
      if (minutes > displayMinutes) displayMinutes = minutes;
    }
  }
  if (displayMinutes > localMinutes) {
    const formatted = formatPlayTime(displayMinutes);
    if (formatted !== keep.playTime) patch.playTime = formatted;
  }

  if (!keep.familySharedBy) {
    const source = sources.find((game) => game.familySharedBy);
    if (source?.familySharedBy) patch.familySharedBy = source.familySharedBy;
  }

  return patch;
}
