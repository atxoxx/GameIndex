import {
  gameDisplayName,
  resolveSteamAppId,
  type Game,
  type GameSession,
} from "../../types/game";

export type ImportField =
  | "date"
  | "game"
  | "gameId"
  | "steamAppId"
  | "duration"
  | "source"
  | "notes";

export const IMPORT_FIELDS: readonly ImportField[] = [
  "date",
  "game",
  "steamAppId",
  "duration",
  "gameId",
  "source",
  "notes",
];

export type ImportColumnMapping = Record<ImportField, number>;

export type ImportDelimiter = "," | ";" | "\t" | "|";
export const IMPORT_DELIMITER_OPTIONS: readonly ImportDelimiter[] = [",", ";", "\t", "|"];

export const MAX_IMPORT_ROWS = 5000;
export const MAX_CSV_CHARS = 3_000_000;
export const MAX_IMPORT_DURATION_MIN = 24 * 60;

export interface CsvRow {
  /** 1-based line number in the pasted text (start of the record). */
  line: number;
  cells: string[];
}

export interface CsvTable {
  headers: string[];
  rows: CsvRow[];
  delimiter: ImportDelimiter;
  truncated: boolean;
}

export interface ParseCsvOptions {
  delimiter?: ImportDelimiter | "auto";
  hasHeader?: boolean;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') i += 1;
      else quoted = !quoted;
    } else if (!quoted && ch === delimiter) {
      count += 1;
    }
  }
  return count;
}

/** Pick the delimiter with the most occurrences outside quotes in the first
 *  non-empty lines; ties prefer comma, semicolon, tab, pipe. */
export function detectDelimiter(text: string): ImportDelimiter {
  const clean = stripBom(text);
  const sample = clean.split(/\r?\n/).filter((line) => line.trim()).slice(0, 12);
  let best: ImportDelimiter = ",";
  let bestScore = -1;
  for (const candidate of IMPORT_DELIMITER_OPTIONS) {
    let total = 0;
    for (const line of sample) total += countDelimiterOutsideQuotes(line, candidate);
    if (total > bestScore) {
      bestScore = total;
      best = candidate;
    }
  }
  return best;
}

function parseRecordsWithDelimiter(
  text: string,
  delimiter: string,
): Array<{ line: number; cells: string[] }> {
  const source = stripBom(text);
  const records: Array<{ line: number; cells: string[] }> = [];
  let cells: string[] = [];
  let cell = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let i = 0;

  const pushRecord = () => {
    cells.push(cell);
    cell = "";
    const hasContent = cells.some((entry) => entry.trim() !== "");
    if (hasContent) records.push({ line: recordLine, cells });
    cells = [];
  };

  while (i < source.length) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      if (ch === "\n") line += 1;
      if (ch === "\r") {
        if (source[i + 1] === "\n") i += 1;
        line += 1;
        cell += "\n";
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      pushRecord();
      line += 1;
      recordLine = line;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      cells.push(cell);
      cell = "";
      i += 1;
      continue;
    }
    cell += ch;
    i += 1;
  }
  if (cell !== "" || cells.length > 0) {
    pushRecord();
  }
  return records;
}

/** Parse pasted/loaded CSV text. Handles quotes, escaped quotes and embedded
 *  newlines; caps rows so a huge paste cannot stall the renderer. */
export function parseCsv(text: string, options: ParseCsvOptions = {}): CsvTable {
  const clean = stripBom(text);
  const delimiter =
    options.delimiter && options.delimiter !== "auto"
      ? options.delimiter
      : detectDelimiter(clean);
  const hasHeader = options.hasHeader !== false;
  const records = parseRecordsWithDelimiter(clean, delimiter);
  let truncated = false;

  let headers: string[];
  let dataRecords: Array<{ line: number; cells: string[] }>;
  if (hasHeader) {
    const headerRecord = records[0];
    headers = (headerRecord?.cells ?? []).map((entry, index) => entry.trim() || `Column ${index + 1}`);
    dataRecords = records.slice(1);
  } else {
    let width = 0;
    for (const record of records.slice(0, 50)) width = Math.max(width, record.cells.length);
    width = Math.max(width, 1);
    headers = Array.from({ length: width }, (_, index) => `Column ${index + 1}`);
    dataRecords = records;
  }
  if (dataRecords.length > MAX_IMPORT_ROWS) {
    dataRecords = dataRecords.slice(0, MAX_IMPORT_ROWS);
    truncated = true;
  }
  const width = Math.max(
    headers.length,
    ...dataRecords.slice(0, 200).map((record) => record.cells.length),
  );
  if (headers.length < width) {
    headers = [
      ...headers,
      ...Array.from({ length: width - headers.length }, (_, index) => `Column ${headers.length + index + 1}`),
    ];
  }
  const rows: CsvRow[] = dataRecords.map((record) => ({
    line: record.line,
    cells: record.cells,
  }));
  return { headers, rows, delimiter, truncated };
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const HEADER_ALIASES: Record<ImportField, readonly string[]> = {
  date: [
    "date",
    "datetime",
    "startedat",
    "start",
    "starttime",
    "playedat",
    "played",
    "timestamp",
    "sessiondate",
    "when",
    "time",
    "endedat",
    "end",
  ],
  game: ["game", "gamename", "title", "name", "gametitle"],
  gameId: ["gameid", "librarygameid"],
  steamAppId: ["steamappid", "steamapp", "appid", "steamid", "steam"],
  duration: [
    "durationmin",
    "durationminutes",
    "duration",
    "minutes",
    "mins",
    "min",
    "playtime",
    "playtimeminutes",
    "length",
  ],
  source: ["source", "platform", "store", "launcher", "origin"],
  notes: ["notes", "note", "comment", "comments", "description", "memo"],
};

export function emptyColumnMapping(): ImportColumnMapping {
  return {
    date: -1,
    game: -1,
    gameId: -1,
    steamAppId: -1,
    duration: -1,
    source: -1,
    notes: -1,
  };
}

/** Guess column mapping from header labels. Columns are not reused unless a
 *  field has no alternative. */
export function autoMapColumns(headers: string[]): ImportColumnMapping {
  const mapping = emptyColumnMapping();
  const normalized = headers.map(normalizeHeader);
  const used = new Set<number>();
  for (const field of IMPORT_FIELDS) {
    const aliases = HEADER_ALIASES[field];
    let found = -1;
    for (let index = 0; index < normalized.length; index += 1) {
      if (used.has(index)) continue;
      if (aliases.includes(normalized[index])) {
        found = index;
        break;
      }
    }
    if (found < 0) {
      for (let index = 0; index < normalized.length; index += 1) {
        if (used.has(index)) continue;
        const header = normalized[index];
        if (!header) continue;
        if (aliases.some((alias) => alias.length >= 4 && header.includes(alias))) {
          found = index;
          break;
        }
      }
    }
    if (found >= 0) {
      mapping[field] = found;
      used.add(found);
    }
  }
  return mapping;
}

// ─── Value parsing ───────────────────────────────────────────────────────────

function validDateParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number | null {
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hour) ||
    !Number.isFinite(minute) ||
    !Number.isFinite(second)
  ) {
    return null;
  }
  if (year < 1970 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date.getTime();
}

function parseClock(text: string): { hour: number; minute: number; second: number } | null {
  const trimmed = text.trim();
  if (!trimmed) return { hour: 0, minute: 0, second: 0 };
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*([aApP])\.?[mM]\.?)?$/.exec(trimmed);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] ? Number(match[3]) : 0;
  const meridiem = match[4]?.toLowerCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "a") hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return { hour, minute, second };
}

export interface ParsedImportDate {
  ms: number;
  /** True when the input included an explicit wall-clock time. */
  hasTime: boolean;
}

/** Robust date parser: ISO-8601 with timezone, local `YYYY-MM-DD HH:mm`,
 *  slash/dot variants, US/EU numeric dates (defaults to MM/DD when ambiguous)
 *  and month-name strings via the JS Date parser. */
export function parseImportDate(value: string): ParsedImportDate | null {
  const text = value.trim();
  if (!text) return null;

  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text) && /(?:z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const ms = Date.parse(text);
    if (Number.isFinite(ms)) return { ms, hasTime: true };
    return null;
  }

  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](.+))?$/.exec(text);
  if (iso) {
    const clock = parseClock(iso[4] ?? "");
    if (!clock) return null;
    const ms = validDateParts(
      Number(iso[1]),
      Number(iso[2]),
      Number(iso[3]),
      clock.hour,
      clock.minute,
      clock.second,
    );
    if (ms === null) return null;
    return { ms, hasTime: Boolean(iso[4]) };
  }

  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T](.+))?$/.exec(text);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    const year = Number(dmy[3]);
    let month: number;
    let day: number;
    if (first > 12) {
      day = first;
      month = second;
    } else if (second > 12) {
      month = first;
      day = second;
    } else {
      month = first;
      day = second;
    }
    const clock = parseClock(dmy[4] ?? "");
    if (!clock) return null;
    const ms = validDateParts(year, month, day, clock.hour, clock.minute, clock.second);
    if (ms === null) return null;
    return { ms, hasTime: Boolean(dmy[4]) };
  }

  // Month-name formats ("Nov 18, 2026, 2:32 PM", "18 November 2026 14:00").
  if (/[a-zA-Z]{3,}/.test(text)) {
    const ms = Date.parse(text);
    if (Number.isFinite(ms)) return { ms, hasTime: /\d{1,2}:\d{2}/.test(text) };
  }
  return null;
}

/** Parse a flexible duration column into positive minutes. Accepts plain
 *  minutes, `h:mm`, `h:mm:ss`, `1h 30m`, `90m`, `1.5h` and decimal commas. */
export function parseDurationMinutes(value: string): number | null {
  let text = value.trim();
  if (!text) return null;
  if (/^\d+,\d+$/.test(text)) text = text.replace(",", ".");
  const colon = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(text);
  if (colon) {
    const hours = Number(colon[1]);
    const minutes = Number(colon[2]);
    const seconds = colon[3] ? Number(colon[3]) : 0;
    if (minutes >= 60 || seconds >= 60) return null;
    const total = hours * 60 + minutes + seconds / 60;
    return total > 0 ? Math.max(1, Math.round(total)) : null;
  }
  const hText = /^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*)?(?:(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?\s*)?$/i.exec(text);
  if (hText && (hText[1] !== undefined || hText[2] !== undefined)) {
    const hours = hText[1] ? Number(hText[1]) : 0;
    const minutes = hText[2] ? Number(hText[2]) : 0;
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    const total = hours * 60 + minutes;
    return total > 0 ? Math.max(1, Math.round(total)) : null;
  }
  const plain = /^\d+(?:\.\d+)?$/.exec(text);
  if (plain) {
    const total = Number(text);
    if (!Number.isFinite(total) || total <= 0) return null;
    return Math.max(1, Math.round(total));
  }
  return null;
}

function parseSteamAppId(value: string): number | null {
  const match = /\d+/.exec(value.trim());
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

// ─── Game matching ───────────────────────────────────────────────────────────

export type ImportMatchMethod = "manual" | "id" | "appId" | "name" | "fuzzy" | "none";

export function normalizeGameName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

interface GameLookup {
  byId: Map<string, Game>;
  bySteamApp: Map<number, Game>;
  byName: Map<string, Game>;
  normalized: Array<{ game: Game; key: string }>;
}

function buildGameLookup(games: Game[]): GameLookup {
  const byId = new Map<string, Game>();
  const bySteamApp = new Map<number, Game>();
  const byName = new Map<string, Game>();
  const normalized: Array<{ game: Game; key: string }> = [];
  for (const game of games) {
    byId.set(game.id, game);
    const appId = resolveSteamAppId(game);
    if (appId && !bySteamApp.has(appId)) bySteamApp.set(appId, game);
    if (typeof game.steamAppId === "number" && game.steamAppId > 0 && !bySteamApp.has(game.steamAppId)) {
      bySteamApp.set(game.steamAppId, game);
    }
    for (const link of game.storeLinks ?? []) {
      if (!/steam/i.test(link.store)) continue;
      const numeric = parseSteamAppId(link.storeId);
      if (numeric && !bySteamApp.has(numeric)) bySteamApp.set(numeric, game);
    }
    const key = normalizeGameName(gameDisplayName(game) || game.name);
    if (key) {
      if (!byName.has(key)) byName.set(key, game);
      normalized.push({ game, key });
    }
  }
  return { byId, bySteamApp, byName, normalized };
}

export function matchImportGame(
  lookupInput: { gameName: string; gameId?: string; steamAppId?: number | null },
  games: Game[],
): { game: Game; method: ImportMatchMethod } | null {
  const lookup = buildGameLookup(games);
  return matchWithLookup(lookup, lookupInput);
}

function matchWithLookup(
  lookup: GameLookup,
  input: { gameName: string; gameId?: string; steamAppId?: number | null },
): { game: Game; method: ImportMatchMethod } | null {
  if (input.gameId) {
    const direct = lookup.byId.get(input.gameId);
    if (direct) return { game: direct, method: "id" };
  }
  if (input.steamAppId) {
    const byApp = lookup.bySteamApp.get(input.steamAppId);
    if (byApp) return { game: byApp, method: "appId" };
  }
  const key = normalizeGameName(input.gameName);
  if (!key) return null;
  const exact = lookup.byName.get(key);
  if (exact) return { game: exact, method: "name" };

  // Conservative fuzzy pass: one normalized title contains the other and the
  // shorter title is at least 4 characters. Pick the closest length.
  if (key.length < 4) return null;
  let best: { game: Game; distance: number } | null = null;
  for (const candidate of lookup.normalized) {
    if (candidate.key.length < 4) continue;
    const contains = candidate.key.includes(key) || key.includes(candidate.key);
    if (!contains) continue;
    const distance = Math.abs(candidate.key.length - key.length);
    if (!best || distance < best.distance) best = { game: candidate.game, distance };
  }
  return best ? { game: best.game, method: "fuzzy" } : null;
}

// ─── Preview ─────────────────────────────────────────────────────────────────

export type ImportRowStatus = "ready" | "invalid" | "duplicate" | "unmatched";

export type ImportRowReason =
  | "missingDate"
  | "invalidDate"
  | "missingDuration"
  | "invalidDuration"
  | "durationTooLong"
  | "missingGame"
  | "duplicate";

export interface ImportPreviewRow {
  rowIndex: number;
  line: number;
  raw: string[];
  dateText: string;
  gameName: string;
  steamAppId: number | null;
  source: string;
  notes: string;
  startedAtMs: number | null;
  endedAtMs: number | null;
  durationMin: number | null;
  matchedGameId: string | null;
  matchedGameName: string | null;
  matchMethod: ImportMatchMethod;
  status: ImportRowStatus;
  reason?: ImportRowReason;
}

export interface ImportPreviewSummary {
  total: number;
  ready: number;
  invalid: number;
  duplicate: number;
  unmatched: number;
}

export interface ImportPreviewResult {
  rows: ImportPreviewRow[];
  summary: ImportPreviewSummary;
}

export interface BuildImportPreviewOptions {
  table: CsvTable;
  mapping: ImportColumnMapping;
  games: Game[];
  sessions: GameSession[];
  /** Per-row manual game id overrides. An empty string explicitly clears a match. */
  manualGameIds?: Record<number, string>;
}

function cellAt(cells: string[], index: number): string {
  if (index < 0 || index >= cells.length) return "";
  return (cells[index] ?? "").trim();
}

const MS_PER_MINUTE = 60_000;
const DUPLICATE_WINDOW_MS = 60_000;

interface ImportDedupeEntry {
  gameId: string;
  nameKey: string;
  startMs: number;
  endMs: number;
  durationMin: number;
}

interface ImportDedupeBuckets {
  byStart: Map<number, ImportDedupeEntry[]>;
  byEnd: Map<number, ImportDedupeEntry[]>;
}

function pushBucket(
  map: Map<number, ImportDedupeEntry[]>,
  bucket: number,
  entry: ImportDedupeEntry,
): void {
  const list = map.get(bucket);
  if (list) list.push(entry);
  else map.set(bucket, [entry]);
}

function addDedupeEntry(index: Map<string, ImportDedupeBuckets>, entry: ImportDedupeEntry): void {
  const keys: string[] = [];
  if (entry.gameId) keys.push(`id:${entry.gameId}`);
  if (entry.nameKey) keys.push(`name:${entry.nameKey}`);
  const startBucket = Math.floor(entry.startMs / DUPLICATE_WINDOW_MS);
  const endBucket = Math.floor(entry.endMs / DUPLICATE_WINDOW_MS);
  for (const key of keys) {
    let buckets = index.get(key);
    if (!buckets) {
      buckets = { byStart: new Map(), byEnd: new Map() };
      index.set(key, buckets);
    }
    pushBucket(buckets.byStart, startBucket, entry);
    pushBucket(buckets.byEnd, endBucket, entry);
  }
}

function hasDuplicateInIndex(
  index: Map<string, ImportDedupeBuckets>,
  candidate: ImportDedupeEntry,
  matchedNameKey: string,
  rawNameKey: string,
): boolean {
  const keys: string[] = [];
  if (candidate.gameId) keys.push(`id:${candidate.gameId}`);
  if (matchedNameKey) keys.push(`name:${matchedNameKey}`);
  if (rawNameKey && rawNameKey !== matchedNameKey) keys.push(`name:${rawNameKey}`);
  if (keys.length === 0) return false;
  const startBucket = Math.floor(candidate.startMs / DUPLICATE_WINDOW_MS);
  const endBucket = Math.floor(candidate.endMs / DUPLICATE_WINDOW_MS);
  const sameGame = (entry: ImportDedupeEntry): boolean =>
    entry.gameId === candidate.gameId ||
    (entry.nameKey !== "" && entry.nameKey === matchedNameKey) ||
    (rawNameKey !== "" && entry.nameKey === rawNameKey);
  for (const key of keys) {
    const buckets = index.get(key);
    if (!buckets) continue;
    for (let delta = -1; delta <= 1; delta += 1) {
      const list = buckets.byStart.get(startBucket + delta);
      if (!list) continue;
      for (const entry of list) {
        if (
          sameGame(entry) &&
          Math.abs(entry.startMs - candidate.startMs) <= DUPLICATE_WINDOW_MS
        ) {
          return true;
        }
      }
    }
    for (let delta = -1; delta <= 1; delta += 1) {
      const list = buckets.byEnd.get(endBucket + delta);
      if (!list) continue;
      for (const entry of list) {
        if (
          sameGame(entry) &&
          Math.abs(entry.endMs - candidate.endMs) <= DUPLICATE_WINDOW_MS &&
          entry.durationMin === candidate.durationMin
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Build the validation/matching/dedupe preview for every CSV row. */
export function buildImportPreview({
  table,
  mapping,
  games,
  sessions,
  manualGameIds = {},
}: BuildImportPreviewOptions): ImportPreviewResult {
  const lookup = buildGameLookup(games);
  const dedupeIndex = new Map<string, ImportDedupeBuckets>();
  for (const session of sessions) {
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    const endMs = Date.parse(session.date);
    if (!Number.isFinite(endMs)) continue;
    addDedupeEntry(dedupeIndex, {
      gameId: session.gameId,
      nameKey: normalizeGameName(session.gameName),
      startMs: endMs - session.durationMin * MS_PER_MINUTE,
      endMs,
      durationMin: session.durationMin,
    });
  }

  const rows: ImportPreviewRow[] = [];
  const summary: ImportPreviewSummary = {
    total: table.rows.length,
    ready: 0,
    invalid: 0,
    duplicate: 0,
    unmatched: 0,
  };

  const hasManual = (rowIndex: number) =>
    Object.prototype.hasOwnProperty.call(manualGameIds, rowIndex);
  const matchCache = new Map<string, { game: Game; method: ImportMatchMethod } | null>();

  for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex += 1) {
    const record = table.rows[rowIndex];
    const cells = record.cells;
    const dateText = cellAt(cells, mapping.date);
    const gameName = cellAt(cells, mapping.game);
    const gameIdText = cellAt(cells, mapping.gameId);
    const steamText = cellAt(cells, mapping.steamAppId);
    const durationText = cellAt(cells, mapping.duration);
    const source = cellAt(cells, mapping.source);
    const notes = cellAt(cells, mapping.notes);
    const steamAppId = steamText ? parseSteamAppId(steamText) : null;

    let matchedGame: Game | null = null;
    let matchMethod: ImportMatchMethod = "none";
    if (hasManual(rowIndex)) {
      const manualId = manualGameIds[rowIndex];
      if (manualId) {
        const game = lookup.byId.get(manualId);
        if (game) {
          matchedGame = game;
          matchMethod = "manual";
        }
      }
    } else {
      const cacheKey = `${gameIdText}\u0000${steamAppId ?? ""}\u0000${gameName}`;
      let match = matchCache.get(cacheKey);
      if (match === undefined && !matchCache.has(cacheKey)) {
        match = matchWithLookup(lookup, {
          gameName,
          gameId: gameIdText,
          steamAppId,
        });
        matchCache.set(cacheKey, match);
      }
      if (match) {
        matchedGame = match.game;
        matchMethod = match.method;
      }
    }

    const parsedDate = parseImportDate(dateText);
    const durationMin = parseDurationMinutes(durationText);
    const startedAtMs = parsedDate ? parsedDate.ms : null;
    const endedAtMs =
      startedAtMs !== null && durationMin !== null
        ? startedAtMs + durationMin * 60_000
        : null;

    let status: ImportRowStatus = "ready";
    let reason: ImportRowReason | undefined;

    if (!dateText) {
      status = "invalid";
      reason = "missingDate";
    } else if (!parsedDate) {
      status = "invalid";
      reason = "invalidDate";
    } else if (!durationText) {
      status = "invalid";
      reason = "missingDuration";
    } else if (durationMin === null) {
      status = "invalid";
      reason = "invalidDuration";
    } else if (durationMin > MAX_IMPORT_DURATION_MIN) {
      status = "invalid";
      reason = "durationTooLong";
    } else if (!matchedGame) {
      status = "unmatched";
      reason = "missingGame";
    }

    if (status === "ready" && matchedGame && startedAtMs !== null && endedAtMs !== null && durationMin !== null) {
      const nameKey = normalizeGameName(gameName);
      const matchedNameKey = normalizeGameName(gameDisplayName(matchedGame) || matchedGame.name);
      const duplicate = hasDuplicateInIndex(
        dedupeIndex,
        {
          gameId: matchedGame.id,
          nameKey: nameKey || matchedNameKey,
          startMs: startedAtMs,
          endMs: endedAtMs,
          durationMin,
        },
        matchedNameKey,
        nameKey,
      );
      if (duplicate) {
        status = "duplicate";
        reason = "duplicate";
      }
    }

    if (
      status !== "invalid" &&
      status !== "duplicate" &&
      startedAtMs !== null &&
      endedAtMs !== null &&
      durationMin !== null
    ) {
      addDedupeEntry(dedupeIndex, {
        gameId: matchedGame?.id ?? "",
        nameKey: normalizeGameName(
          gameName || (matchedGame ? gameDisplayName(matchedGame) : ""),
        ),
        startMs: startedAtMs,
        endMs: endedAtMs,
        durationMin,
      });
    }

    if (status === "invalid") summary.invalid += 1;
    else if (status === "duplicate") summary.duplicate += 1;
    else if (status === "unmatched") summary.unmatched += 1;
    else summary.ready += 1;

    rows.push({
      rowIndex,
      line: record.line,
      raw: cells,
      dateText,
      gameName,
      steamAppId,
      source,
      notes,
      startedAtMs,
      endedAtMs,
      durationMin,
      matchedGameId: matchedGame?.id ?? null,
      matchedGameName: matchedGame ? gameDisplayName(matchedGame) || matchedGame.name : null,
      matchMethod,
      status,
      ...(reason ? { reason } : {}),
    });
  }

  return { rows, summary };
}

export interface ImportSessionInput {
  gameId: string;
  gameName: string;
  startedAtMs: number;
  durationMin: number;
}

export interface ImportedSessionId {
  index: number;
  id: number | null;
  reason?: "duplicate" | "invalid";
}

export interface ImportSessionsResult {
  imported: number;
  skipped: number;
  duplicates: number;
  invalid: number;
  records: ImportedSessionId[];
}

export function previewRowToInput(row: ImportPreviewRow): ImportSessionInput | null {
  if (row.status !== "ready" || !row.matchedGameId || row.startedAtMs === null || row.durationMin === null) {
    return null;
  }
  return {
    gameId: row.matchedGameId,
    gameName: row.matchedGameName || row.gameName || row.matchedGameId,
    startedAtMs: row.startedAtMs,
    durationMin: row.durationMin,
  };
}
