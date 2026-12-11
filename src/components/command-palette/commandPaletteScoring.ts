import { gameIsVr, parsePlayTime, type Game } from "../../types/game";
import type { ParsedQueryFilters } from "./commandPaletteTypes";
import { foldSearchText, searchTokenMatches } from "../../utils/search";
import { scoreFoldedMatch, scoreMatch, type FoldedLibrarySearchFields } from "./commandPaletteUtils";

export interface GameFilterContext {
  isGameUntracked: (id: string) => boolean;
  runningGameIds: string[];
  wishlistNames: Set<string>;
}

const librarySearchFields = new WeakMap<Game, FoldedLibrarySearchFields>();

/** Fold immutable library search metadata once per game object. */
export function getLibraryGameSearchFields(game: Game): FoldedLibrarySearchFields {
  const cached = librarySearchFields.get(game);
  if (cached) return cached;
  const folderTerms = [game.path, game.romPath].map((path) => {
    if (!path) return "";
    const segments = path.split(/[/\\]/).filter(Boolean);
    segments.pop();
    return segments.slice(-2).join(" ");
  });
  const fields: FoldedLibrarySearchFields = {
    target: foldSearchText(game.name),
    extraTerms: [
      game.developer,
      game.publisher,
      game.platform,
      ...(game.genres ?? []),
      ...(game.themes ?? []),
      game.description,
      game.storyline,
      ...(game.alternativeNames ?? []),
      game.collection,
      game.franchise,
      ...(game.gameModes ?? []),
      game.notes,
      game.compatNotes,
      String(game.steamAppId ?? ""),
      ...folderTerms,
    ]
      .map((value) => foldSearchText(value))
      .filter(Boolean),
  };
  librarySearchFields.set(game, fields);
  return fields;
}

/** Labels explaining why a game matched the query, for the row subtitle. */
export function getGameMatchReasons(game: Game, query: string): string[] {
  const tokens = foldSearchText(query)
    .split(" ")
    .filter((t) => t.length >= 3);
  if (tokens.length === 0) return [];
  const candidates: (string | undefined)[] = [
    ...(game.genres ?? []),
    ...(game.themes ?? []),
    game.developer,
    game.publisher,
    game.platform,
  ];
  const reasons: string[] = [];
  const seen = new Set<string>();
  for (const value of candidates) {
    if (reasons.length >= 2) break;
    if (typeof value !== "string" || !value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    const folded = foldSearchText(value);
    const matched = tokens.some(
      (token) =>
        folded === token ||
        folded.includes(token) ||
        folded.split(" ").some((w) => searchTokenMatches(token, w))
    );
    if (!matched) continue;
    seen.add(key);
    reasons.push(value);
  }
  return reasons;
}

/** Applies every structured power-filter token to a library slice. */
export function applyGameFilters(
  games: Game[],
  filters: ParsedQueryFilters,
  ctx: GameFilterContext
): Game[] {
  let list = games;

  if (filters.isInstalled) list = list.filter((g) => g.installed);
  if (filters.isCloud) list = list.filter((g) => !g.installed);
  if (filters.isFavorite) list = list.filter((g) => g.favorite);
  if (filters.excludeFavorite) list = list.filter((g) => !g.favorite);
  if (filters.isUnplayed) {
    list = list.filter((g) => (!g.playTime || g.playTime === "0h") && !g.lastPlayed);
  }
  if (filters.isRunning) list = list.filter((g) => ctx.runningGameIds.includes(g.id));
  if (filters.isUntracked) list = list.filter((g) => ctx.isGameUntracked(g.id));
  if (filters.isHidden) list = list.filter((g) => g.hidden);
  if (filters.isModded) {
    list = list.filter((g) => g.mo2LaunchEnabled || !!g.mo2Profile || !!g.mo2InstancePath);
  }
  if (filters.isVR) list = list.filter((g) => gameIsVr(g));
  if (filters.platform) {
    const pf = filters.platform.toLowerCase();
    list = list.filter((g) => g.platform?.toLowerCase().includes(pf));
  }
  if (filters.isWishlisted) {
    list = list.filter((g) => ctx.wishlistNames.has(g.name.toLowerCase()));
  }

  if (filters.source) {
    const src = filters.source.toLowerCase();
    list = list.filter((g) => {
      if (src === "steam") return !!g.steamAppId || g.platform?.toLowerCase().includes("steam");
      if (src === "gog") return !!g.gogGameId || g.platform?.toLowerCase().includes("gog");
      if (src === "epic") return !!g.epicNamespace || g.platform?.toLowerCase().includes("epic");
      if (src === "rockstar") return !!g.rockstarTitleId || g.platform?.toLowerCase().includes("rockstar");
      if (src === "ubisoft" || src === "uplay") {
        return !!g.uplayGameId || g.platform?.toLowerCase().includes("ubisoft");
      }
      if (src === "emulated" || src === "emulator") {
        return !!g.emulatorId || g.platform?.toLowerCase().includes("emulator");
      }
      return g.platform?.toLowerCase().includes(src) || g.metadataSource?.toLowerCase().includes(src);
    });
  }

  if (filters.genre) {
    const gen = filters.genre.toLowerCase();
    list = list.filter((g) => g.genres?.some((gn) => gn.toLowerCase().includes(gen)));
  }
  if (filters.tag) {
    const tg = filters.tag.toLowerCase();
    list = list.filter(
      (g) =>
        g.genres?.some((gn) => gn.toLowerCase().includes(tg)) ||
        g.themes?.some((th) => th.toLowerCase().includes(tg))
    );
  }
  if (filters.developer) {
    const dev = filters.developer.toLowerCase();
    list = list.filter((g) => g.developer?.toLowerCase().includes(dev));
  }
  if (filters.publisher) {
    const pub = filters.publisher.toLowerCase();
    list = list.filter((g) => g.publisher?.toLowerCase().includes(pub));
  }
  if (filters.year && filters.yearOp) {
    list = list.filter((g) => {
      if (!g.releaseDate) return false;
      const matchYear = parseInt(g.releaseDate.match(/\b\d{4}\b/)?.[0] || "0", 10);
      if (!matchYear) return false;
      if (filters.yearOp === ">") return matchYear > (filters.year || 0);
      if (filters.yearOp === "<") return matchYear < (filters.year || 0);
      return matchYear === filters.year;
    });
  }
  if (filters.rating && filters.ratingOp) {
    list = list.filter((g) => {
      const r = g.rating || 0;
      if (filters.ratingOp === ">") return r > (filters.rating || 0);
      if (filters.ratingOp === "<") return r < (filters.rating || 0);
      return r === filters.rating;
    });
  }
  if (filters.playtimeHours !== undefined && filters.playtimeOp) {
    list = list.filter((g) => {
      const hours = parsePlayTime(g.playTime || "") / 60;
      if (filters.playtimeOp === ">") return hours > (filters.playtimeHours || 0);
      if (filters.playtimeOp === "<") return hours < (filters.playtimeHours || 0);
      return hours === filters.playtimeHours;
    });
  }
  if (filters.sizeBytes !== undefined && filters.sizeOp) {
    list = list.filter((g) => {
      const sz = g.sizeBytes || 0;
      if (filters.sizeOp === ">") return sz > (filters.sizeBytes || 0);
      if (filters.sizeOp === "<") return sz < (filters.sizeBytes || 0);
      return sz === filters.sizeBytes;
    });
  }

  return list;
}

/** Ranks games by recency (blank query) or fuzzy relevance, then applies sort token. */
export function rankGames(
  list: Game[],
  query: string,
  isBlank: boolean,
  sort?: ParsedQueryFilters["sort"]
): Game[] {
  const sorted = [...list];
  if (sort === "recent") sorted.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
  else if (sort === "playtime") {
    sorted.sort((a, b) => {
      const ha = parsePlayTime(a.playTime || "") / 60;
      const hb = parsePlayTime(b.playTime || "") / 60;
      return hb - ha;
    });
  } else if (sort === "rating") sorted.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  else if (sort === "size") sorted.sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
  else if (sort === "name") sorted.sort((a, b) => a.name.localeCompare(b.name));

  if (isBlank) {
    if (!sort) sorted.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
    return sorted;
  }

  const queryFolded = foldSearchText(query);
  const scored = sorted
    .map((g) => ({
      game: g,
      score: scoreFoldedMatch(queryFolded, getLibraryGameSearchFields(g)),
    }))
    .filter((item) => item.score > 0);

  if (!sort) scored.sort((a, b) => b.score - a.score);
  return scored.map((item) => item.game);
}

/** Counts how many entries of a list match the query (or all of them when blank). */
export function countMatches<T>(
  list: T[],
  query: string,
  isBlank: boolean,
  getTitle: (item: T) => string,
  getExtras?: (item: T) => (string | undefined)[]
): number {
  if (isBlank) return list.length;
  let total = 0;
  for (const item of list) {
    if (scoreMatch(query, getTitle(item), getExtras ? getExtras(item) : []) > 0) total++;
  }
  return total;
}
