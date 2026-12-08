/**
 * Pure parsers for the speedrun.com API payloads.
 *
 * Embedded resources arrive in three shapes depending on the endpoint:
 *   - a plain array (`platforms: [...]` on a game search hit),
 *   - `{ data: [...] }` (`categories`, `players` on a leaderboard),
 *   - `{ data: { ... } }` (an embedded `category` on a personal best).
 * Every helper below accepts all three so the client never has to know which
 * endpoint it is reading.
 */
import type {
  SpeedrunCategory,
  SpeedrunGame,
  SpeedrunGameBundle,
  SpeedrunGameSearchResult,
  SpeedrunGameSummary,
  SpeedrunLeaderboard,
  SpeedrunLevel,
  SpeedrunPersonalBest,
  SpeedrunPlatform,
  SpeedrunRegion,
  SpeedrunRuleset,
  SpeedrunRun,
  SpeedrunRunEntry,
  SpeedrunRunPlayer,
  SpeedrunRunTimes,
  SpeedrunUser,
  SpeedrunVariable,
  SpeedrunVariableValue,
  SpeedrunVideo,
} from "../../../../src/types/speedrun";

type Raw = Record<string, unknown>;

/** One category slice of `/games/{id}/records`. */
export interface SpeedrunRecordGroup {
  categoryId: string;
  timing: string;
  platform: SpeedrunPlatform | null;
  emulators: boolean | null;
  videoOnly: boolean;
  values: Record<string, string>;
  runs: SpeedrunRunEntry[];
}

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function booleanOrNull(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

/** Unwrap an array, `{ data: [...] }`, or "nothing" into a list. */
export function embeddedList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.data)) return value.data;
  return [];
}

/** Unwrap `{ data: { ... } }` or a plain object. */
function embeddedObject(value: unknown): Raw | null {
  if (isRecord(value) && isRecord(value.data)) return value.data;
  return isRecord(value) ? value : null;
}

/** Resolve an id from `"id"`, `{ id }` or `{ data: { id } }`. */
function idOf(value: unknown): string {
  if (typeof value === "string") return value;
  const record = embeddedObject(value);
  return record ? text(record.id) ?? "" : "";
}

function namesOf(raw: Raw): string {
  const names = isRecord(raw.names) ? raw.names : null;
  return (
    text(names?.international) ??
    text(names?.japanese) ??
    text(raw.name) ??
    ""
  );
}

function uriOf(value: unknown): string | null {
  if (typeof value === "string") return text(value);
  if (isRecord(value)) return text(value.uri);
  return null;
}

/**
 * Twitch/Twitter/SpeedrunSLive are rendered as `https://host/<handle>` by the
 * UI, so the API's profile URI is reduced back to its final path segment.
 */
function socialHandle(value: unknown): string | null {
  const uri = uriOf(value);
  if (!uri) return null;
  try {
    const segments = new URL(uri).pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    return last ? decodeURIComponent(last) : null;
  } catch {
    return uri;
  }
}

function coverUrlOf(raw: Raw): string | null {
  const assets = isRecord(raw.assets) ? raw.assets : null;
  if (!assets) return null;
  for (const key of ["cover-large", "cover-medium", "cover-small", "cover-tiny"]) {
    const uri = uriOf(assets[key]);
    if (uri) return uri;
  }
  return null;
}

function parseValueMap(value: unknown): Record<string, string> {
  const values: Record<string, string> = {};
  if (!isRecord(value)) return values;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") values[key] = entry;
  }
  return values;
}

function userMapOf(value: unknown): Map<string, SpeedrunUser> {
  const users = new Map<string, SpeedrunUser>();
  for (const entry of embeddedList(value)) {
    const user = parseUser(entry);
    if (user?.id) users.set(user.id, user);
  }
  return users;
}

export function parsePlatform(value: unknown): SpeedrunPlatform | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  const name = text(raw.name);
  if (!id && !name) return null;
  const released = numberOrNull(raw.released);
  return released === null
    ? { id: id ?? "", name: name ?? "" }
    : { id: id ?? "", name: name ?? "", released };
}

export function parseRegion(value: unknown): SpeedrunRegion | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  const name = text(raw.name);
  if (!id && !name) return null;
  return { id: id ?? "", name: name ?? "" };
}

export function parseUser(value: unknown): SpeedrunUser | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  const name = namesOf(raw);
  if (!id && !name) return null;

  const location = isRecord(raw.location) ? raw.location : null;
  const country =
    location && isRecord(location.country) ? text(location.country.code) : null;
  const region =
    location && isRecord(location.region) ? text(location.region.code) : null;
  const assets = isRecord(raw.assets) ? raw.assets : null;
  const role = text(raw.role);

  return {
    id: id ?? "",
    name: name || id || "",
    weblink: text(raw.weblink) ?? "",
    // The embedded moderator list loses the per-game role and only carries the
    // account's global `"user"` role; showing "user" as a badge is misleading.
    role: role && role !== "user" ? role : undefined,
    country,
    region,
    imageUrl: assets ? uriOf(assets.image) : null,
    iconUrl: assets ? uriOf(assets.icon) : null,
    twitch: socialHandle(raw.twitch),
    youtube: uriOf(raw.youtube),
    twitter: socialHandle(raw.twitter),
    speedrunslive: socialHandle(raw.speedrunslive),
  };
}

export function parseRuleset(value: unknown): SpeedrunRuleset {
  const raw: Raw = embeddedObject(value) ?? {};
  const runTimes = Array.isArray(raw["run-times"])
    ? raw["run-times"].filter((entry): entry is string => typeof entry === "string")
    : [];
  return {
    showMilliseconds: booleanOrNull(raw["show-milliseconds"]) ?? false,
    requireVerification: booleanOrNull(raw["require-verification"]) ?? false,
    requireVideo: booleanOrNull(raw["require-video"]) ?? false,
    runTimes,
    defaultTime: text(raw["default-time"]) ?? runTimes[0] ?? "realtime",
    emulatorsAllowed: booleanOrNull(raw["emulators-allowed"]) ?? false,
  };
}

export function parseGameSummary(value: unknown): SpeedrunGameSummary | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  if (!id) return null;
  const name = namesOf(raw);

  return {
    id,
    name: name || id,
    abbreviation: text(raw.abbreviation) ?? "",
    weblink: text(raw.weblink) ?? "",
    released: numberOrNull(raw.released),
    releaseDate: text(raw["release-date"]),
    coverUrl: coverUrlOf(raw),
    platforms: embeddedList(raw.platforms)
      .map(parsePlatform)
      .filter((platform): platform is SpeedrunPlatform => platform !== null),
    ruleset: parseRuleset(raw.ruleset),
  };
}

export function parseGame(value: unknown): SpeedrunGame | null {
  const raw = embeddedObject(value);
  const summary = parseGameSummary(value);
  if (!raw || !summary) return null;

  return {
    ...summary,
    regions: embeddedList(raw.regions)
      .map(parseRegion)
      .filter((region): region is SpeedrunRegion => region !== null),
    moderators: embeddedList(raw.moderators)
      .map(parseUser)
      .filter((user): user is SpeedrunUser => user !== null),
    variables: embeddedList(raw.variables)
      .map(parseVariable)
      .filter((variable): variable is SpeedrunVariable => variable !== null),
    created: text(raw.created),
  };
}

export function parseCategory(value: unknown): SpeedrunCategory | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  const name = text(raw.name);
  if (!id && !name) return null;
  const playersRaw = isRecord(raw.players) ? raw.players : null;

  return {
    id: id ?? "",
    name: name ?? "",
    type: text(raw.type) === "per-level" ? "per-level" : "per-game",
    rules: text(raw.rules),
    players: playersRaw
      ? { type: text(playersRaw.type) ?? "", value: numberOrNull(playersRaw.value) ?? 0 }
      : null,
    miscellaneous: booleanOrNull(raw.miscellaneous) ?? false,
    weblink: text(raw.weblink),
  };
}

export function parseLevel(value: unknown): SpeedrunLevel | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  const name = text(raw.name);
  if (!id && !name) return null;
  return { id: id ?? "", name: name ?? "", weblink: text(raw.weblink) };
}

export function parseVariable(value: unknown): SpeedrunVariable | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  const name = text(raw.name);
  if (!id && !name) return null;

  const valuesRaw = isRecord(raw.values) ? raw.values : null;
  const valueMap = valuesRaw && isRecord(valuesRaw.values) ? valuesRaw.values : {};
  const choices = valuesRaw && isRecord(valuesRaw.choices) ? valuesRaw.choices : {};
  const values: SpeedrunVariableValue[] = Object.entries(valueMap).map(([valueId, entry]) => ({
    id: valueId,
    label: isRecord(entry) ? text(entry.label) ?? valueId : valueId,
  }));
  if (values.length === 0) {
    for (const [valueId, label] of Object.entries(choices)) {
      if (typeof label === "string") values.push({ id: valueId, label });
    }
  }

  return {
    id: id ?? "",
    name: name ?? "",
    category: text(raw.category),
    isSubcategory: booleanOrNull(raw["is-subcategory"]) ?? false,
    mandatory: booleanOrNull(raw.mandatory) ?? false,
    userDefined: booleanOrNull(raw["user-defined"]) ?? false,
    values,
  };
}

export function parseGameBundle(value: unknown): SpeedrunGameBundle | null {
  const raw = embeddedObject(value);
  const game = parseGame(value);
  if (!raw || !game) return null;

  return {
    game,
    categories: embeddedList(raw.categories)
      .map(parseCategory)
      .filter((category): category is SpeedrunCategory => category !== null),
    levels: embeddedList(raw.levels)
      .map(parseLevel)
      .filter((level): level is SpeedrunLevel => level !== null),
  };
}

export function parseRunTimes(value: unknown): SpeedrunRunTimes {
  const raw: Raw = isRecord(value) ? value : {};
  return {
    primary: numberOrNull(raw.primary_t) ?? 0,
    primaryText: text(raw.primary) ?? "",
    realtime: numberOrNull(raw.realtime_t),
    realtimeNoLoads: numberOrNull(raw.realtime_noloads_t),
    ingame: numberOrNull(raw.ingame_t),
  };
}

function parseVideos(value: unknown): SpeedrunVideo[] {
  const entries = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.links)
      ? value.links
      : [];
  const videos: SpeedrunVideo[] = [];
  for (const entry of entries) {
    const uri = uriOf(entry);
    if (uri) videos.push({ uri });
  }
  return videos;
}

function parseRunPlayers(
  value: unknown,
  users?: Map<string, SpeedrunUser>,
): SpeedrunRunPlayer[] {
  return embeddedList(value).map((entry) => {
    const record: Raw = isRecord(entry) ? entry : {};
    const id = text(record.id);
    const relRaw = text(record.rel);
    const rel: SpeedrunRunPlayer["rel"] =
      relRaw === "guest" ? "guest" : relRaw === "user" || id ? "user" : "unknown";

    const embedded = parseUser(record);
    const embeddedIsIdentity =
      embedded !== null &&
      (embedded.weblink !== "" || embedded.name !== (embedded.id || embedded.name));
    const user =
      (embeddedIsIdentity ? embedded : null) ??
      (id ? users?.get(id) ?? null : null) ??
      embedded;

    return {
      rel,
      id,
      name: user?.name || text(record.name) || id || "Unknown player",
      weblink: user?.weblink ?? text(record.weblink),
      user,
    };
  });
}

export function parseRun(
  value: unknown,
  users?: Map<string, SpeedrunUser>,
  platforms?: Map<string, SpeedrunPlatform>,
): SpeedrunRun | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const id = text(raw.id);
  if (!id) return null;

  const system = isRecord(raw.system) ? raw.system : null;
  const statusRaw = isRecord(raw.status) ? raw.status : null;
  const statusText = text(statusRaw?.status) ?? text(raw.status);
  const status =
    statusText === "verified" || statusText === "new" || statusText === "rejected"
      ? statusText
      : null;

  const platform =
    parsePlatform(system?.platform) ??
    platformFor(raw, platforms) ??
    (typeof system?.platform === "string"
      ? platforms?.get(system.platform) ?? null
      : null);

  return {
    id,
    weblink: text(raw.weblink),
    place: numberOrNull(raw.place),
    categoryId: idOf(raw.category),
    levelId: raw.level == null ? null : idOf(raw.level) || null,
    players: parseRunPlayers(raw.players, users),
    times: parseRunTimes(raw.times),
    date: text(raw.date),
    dateTime: text(raw["date-time"]),
    submitted: text(raw.submitted),
    verifyDate: statusRaw ? text(statusRaw["verify-date"]) : null,
    status,
    videos: parseVideos(raw.videos),
    comment: text(raw.comment),
    platform,
    emulated: system ? booleanOrNull(system.emulated) : null,
    values: parseValueMap(raw.values),
  };
}

export function parseRuns(
  value: unknown,
  platforms?: Map<string, SpeedrunPlatform>,
): SpeedrunRun[] {
  return embeddedList(value)
    .map((entry) => parseRun(entry, undefined, platforms))
    .filter((run): run is SpeedrunRun => run !== null);
}

function parseRunEntry(
  value: unknown,
  index: number,
  users?: Map<string, SpeedrunUser>,
  platforms?: Map<string, SpeedrunPlatform>,
): SpeedrunRunEntry | null {
  const record: Raw = isRecord(value) ? value : {};
  const run = parseRun(record.run, users, platforms);
  if (!run) return null;
  const place = numberOrNull(record.place) ?? index + 1;
  // The run payload itself has no placement; mirror the leaderboard entry so
  // `WorldRecord`/PB consumers can render `run.place` directly.
  if (run.place === null) run.place = place;
  return { place, run };
}

function platformFor(
  raw: Raw,
  platforms?: Map<string, SpeedrunPlatform>,
): SpeedrunPlatform | null {
  const embedded = parsePlatform(raw.platform);
  if (embedded) return embedded;
  if (typeof raw.platform === "string") return platforms?.get(raw.platform) ?? null;
  return null;
}

export function parseLeaderboard(
  value: unknown,
  options: {
    timing?: string | null;
    videoOnly?: boolean;
    platforms?: Map<string, SpeedrunPlatform>;
  } = {},
): SpeedrunLeaderboard | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const gameId = idOf(raw.game);
  const categoryId = idOf(raw.category);
  if (!gameId || !categoryId) return null;

  const users = userMapOf(raw.players);
  const runs = Array.isArray(raw.runs)
    ? raw.runs
        .map((entry, index) => parseRunEntry(entry, index, users, options.platforms))
        .filter((entry): entry is SpeedrunRunEntry => entry !== null)
    : [];

  return {
    gameId,
    categoryId,
    levelId: raw.level == null ? null : idOf(raw.level) || null,
    weblink: text(raw.weblink),
    timing: text(raw.timing) ?? options.timing ?? "realtime",
    platform: platformFor(raw, options.platforms),
    emulators: booleanOrNull(raw.emulators),
    videoOnly: booleanOrNull(raw["video-only"]) ?? options.videoOnly ?? false,
    values: parseValueMap(raw.values),
    runs,
    fetchedAt: Date.now(),
  };
}

export function parseRecordGroups(
  value: unknown,
  platforms?: Map<string, SpeedrunPlatform>,
): SpeedrunRecordGroup[] {
  const groups: SpeedrunRecordGroup[] = [];
  for (const entry of embeddedList(value)) {
    const raw = embeddedObject(entry);
    if (!raw) continue;
    const categoryId = idOf(raw.category);
    if (!categoryId) continue;
    const users = userMapOf(raw.players);
    const runs = Array.isArray(raw.runs)
      ? raw.runs
          .map((run, index) => parseRunEntry(run, index, users, platforms))
          .filter((run): run is SpeedrunRunEntry => run !== null)
      : [];

    groups.push({
      categoryId,
      timing: text(raw.timing) ?? "realtime",
      platform: platformFor(raw, platforms),
      emulators: booleanOrNull(raw.emulators),
      videoOnly: booleanOrNull(raw["video-only"]) ?? false,
      values: parseValueMap(raw.values),
      runs,
    });
  }
  return groups;
}

export function parsePersonalBest(
  value: unknown,
  platforms?: Map<string, SpeedrunPlatform>,
): SpeedrunPersonalBest | null {
  const raw = embeddedObject(value);
  if (!raw) return null;
  const users = userMapOf(raw.players);
  const run = parseRun(raw.run, users, platforms);
  if (!run) return null;
  const place = numberOrNull(raw.place) ?? 0;
  if (run.place === null && place > 0) run.place = place;
  return {
    place,
    run,
    category: parseCategory(raw.category),
  };
}

export function parsePersonalBests(
  value: unknown,
  platforms?: Map<string, SpeedrunPlatform>,
): SpeedrunPersonalBest[] {
  return embeddedList(value)
    .map((entry) => parsePersonalBest(entry, platforms))
    .filter((best): best is SpeedrunPersonalBest => best !== null);
}

export function parseGameSearchResult(
  value: unknown,
  similarity: number,
): SpeedrunGameSearchResult | null {
  const game = parseGameSummary(value);
  if (!game) return null;
  return {
    id: game.id,
    name: game.name,
    abbreviation: game.abbreviation,
    weblink: game.weblink,
    released: game.released,
    releaseDate: game.releaseDate,
    coverUrl: game.coverUrl,
    similarity,
  };
}
