import type { GameSession } from "../../types/game";
import { sessionDayKey } from "./sessionTime";

export type TelemetryFilter = "all" | "telemetry" | "notes";
export type DurationFilter = "all" | "quick" | "medium" | "long";
export type SessionSortField = "date" | "duration" | "fps" | "gpuTemp";
export type SortDirection = "asc" | "desc";
export type SessionDensity = "comfortable" | "compact";
export type RatingFilter = "all" | "1" | "2" | "3" | "4" | "5";

export interface ActivitySessionFilters {
  telemetry: TelemetryFilter;
  duration: DurationFilter;
  sort: SessionSortField;
  dir: SortDirection;
  density: SessionDensity;
  /** Note tag (exact, case-insensitive). Empty string means any tag. */
  tag?: string;
  /** Minimum star rating; sessions without a rating are excluded when set. */
  minRating?: RatingFilter;
  /** Optional persisted search text; the list's search box also works locally. */
  query?: string;
}

export const TELEMETRY_FILTERS: readonly TelemetryFilter[] = ["all", "telemetry", "notes"];
export const DURATION_FILTERS: readonly DurationFilter[] = ["all", "quick", "medium", "long"];
export const SESSION_SORT_FIELDS: readonly SessionSortField[] = [
  "date",
  "duration",
  "fps",
  "gpuTemp",
];
export const SORT_DIRECTIONS: readonly SortDirection[] = ["asc", "desc"];
export const SESSION_DENSITIES: readonly SessionDensity[] = ["comfortable", "compact"];
export const RATING_FILTERS: readonly RatingFilter[] = ["all", "1", "2", "3", "4", "5"];

export const DEFAULT_SESSION_FILTERS: ActivitySessionFilters = {
  telemetry: "all",
  duration: "all",
  sort: "date",
  dir: "desc",
  density: "comfortable",
  tag: "",
  minRating: "all",
  query: "",
};

const MAX_FILTER_TAG_LENGTH = 40;
const MAX_FILTER_QUERY_LENGTH = 200;

interface SessionNoteLike {
  note: string;
  tags: string[];
  rating?: number;
  mood?: string;
  companions?: string;
  screenshots?: string[];
}

export type SessionNoteIndex = Record<string, SessionNoteLike | undefined>;

function pick<T extends string>(
  value: string | null | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function sanitizeTag(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_FILTER_TAG_LENGTH) : "";
}

function sanitizeQuery(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_FILTER_QUERY_LENGTH) : "";
}

/** Validate a filter payload from the URL, localStorage or a saved view. */
export function sanitizeSessionFilters(
  raw: Partial<Record<keyof ActivitySessionFilters, unknown>> | null | undefined,
): ActivitySessionFilters {
  if (!raw) return { ...DEFAULT_SESSION_FILTERS };
  const clean: ActivitySessionFilters = {
    telemetry: pick(raw.telemetry as string | undefined, TELEMETRY_FILTERS, "all"),
    duration: pick(raw.duration as string | undefined, DURATION_FILTERS, "all"),
    sort: pick(raw.sort as string | undefined, SESSION_SORT_FIELDS, "date"),
    dir: pick(raw.dir as string | undefined, SORT_DIRECTIONS, "desc"),
    density: pick(raw.density as string | undefined, SESSION_DENSITIES, "comfortable"),
  };
  // Additive fields stay absent when the payload never supplied them, so
  // callers/tests built against the original five-field shape stay identical.
  if (raw.tag !== undefined) clean.tag = sanitizeTag(raw.tag);
  if (raw.minRating !== undefined) {
    clean.minRating = pick(raw.minRating as string | undefined, RATING_FILTERS, "all");
  }
  if (raw.query !== undefined) clean.query = sanitizeQuery(raw.query);
  return clean;
}

export function countActiveSessionFilters(filters: ActivitySessionFilters): number {
  let count = 0;
  if (filters.telemetry !== "all") count += 1;
  if (filters.duration !== "all") count += 1;
  if (filters.tag && filters.tag.trim()) count += 1;
  if (filters.minRating && filters.minRating !== "all") count += 1;
  return count;
}

export function matchesDuration(minutes: number, filter: DurationFilter): boolean {
  if (filter === "all") return true;
  if (filter === "quick") return minutes < 30;
  if (filter === "medium") return minutes >= 30 && minutes <= 120;
  return minutes > 120;
}

interface SessionSearchFields {
  gameNameLower: string;
  dayKey: string;
}

const sessionSearchCache = new WeakMap<GameSession, SessionSearchFields>();

function sessionSearchFields(session: GameSession): SessionSearchFields {
  let cached = sessionSearchCache.get(session);
  if (!cached) {
    cached = {
      gameNameLower: session.gameName.toLowerCase(),
      dayKey: sessionDayKey(session),
    };
    sessionSearchCache.set(session, cached);
  }
  return cached;
}

interface NoteSearchFields {
  noteLower: string;
  tagsLower: string[];
  companionsLower: string;
}

const noteSearchCache = new WeakMap<SessionNoteLike, NoteSearchFields>();

function noteSearchFields(note: SessionNoteLike): NoteSearchFields {
  let cached = noteSearchCache.get(note);
  if (!cached) {
    cached = {
      noteLower: (note.note ?? "").toLowerCase(),
      tagsLower: (note.tags ?? []).map((tag) => tag.toLowerCase()),
      companionsLower: (note.companions ?? "").toLowerCase(),
    };
    noteSearchCache.set(note, cached);
  }
  return cached;
}

function noteHasContent(note: SessionNoteLike | undefined): boolean {
  if (!note) return false;
  return Boolean(
    note.note ||
      (note.tags && note.tags.length > 0) ||
      note.rating !== undefined ||
      note.mood ||
      note.companions ||
      (note.screenshots && note.screenshots.length > 0),
  );
}

export interface FilterSessionsOptions {
  query?: string;
  filters: ActivitySessionFilters;
  notes?: SessionNoteIndex;
}

/**
 * Search + filter. Search covers the game name, the local date, session notes
 * and note tags, so the same box works on the library-wide list and inside a
 * single game's tab. Tag and minimum-rating filters are optional additive
 * fields on the filter object.
 */
export function filterSessions(
  sessions: GameSession[],
  { query = "", filters, notes = {} }: FilterSessionsOptions,
): GameSession[] {
  const q = (query.trim() || (filters.query ?? "").trim()).toLowerCase();
  const wantedTag = (filters.tag ?? "").trim().toLowerCase();
  const minRating =
    filters.minRating && filters.minRating !== "all" ? Number(filters.minRating) : null;
  return sessions.filter((session) => {
    if (!matchesDuration(session.durationMin, filters.duration)) return false;

    const note = notes[session.id];
    if (filters.telemetry === "telemetry") {
      if (!session.metrics || session.metrics.avgCpuUsage <= 0) return false;
    }
    if (filters.telemetry === "notes") {
      if (!noteHasContent(note)) return false;
    }
    if (wantedTag) {
      if (!note || !note.tags.some((tag) => tag.toLowerCase() === wantedTag)) return false;
    }
    if (minRating !== null) {
      if (!note || typeof note.rating !== "number" || note.rating < minRating) return false;
    }

    if (!q) return true;
    const search = sessionSearchFields(session);
    if (search.gameNameLower.includes(q)) return true;
    if (search.dayKey.includes(q)) return true;
    if (note) {
      const noteSearch = noteSearchFields(note);
      if (noteSearch.noteLower.includes(q)) return true;
      if (noteSearch.tagsLower.some((tag) => tag.includes(q))) return true;
      if (noteSearch.companionsLower.includes(q)) return true;
    }
    return false;
  });
}

export function sortSessions(
  sessions: GameSession[],
  filters: Pick<ActivitySessionFilters, "sort" | "dir">,
): GameSession[] {
  const direction = filters.dir === "asc" ? 1 : -1;
  const sort = filters.sort;
  // Decorate once so each session's date is parsed (or metric read) once
  // instead of on every O(n log n) comparator call.
  const scored = new Array<{ session: GameSession; score: number }>(sessions.length);
  for (let index = 0; index < sessions.length; index += 1) {
    const session = sessions[index];
    let score: number;
    switch (sort) {
      case "duration":
        score = session.durationMin;
        break;
      case "fps":
        score = session.metrics?.avgFps ?? 0;
        break;
      case "gpuTemp":
        score = session.metrics?.avgGpuTemp ?? 0;
        break;
      default:
        score = new Date(session.date).getTime();
        break;
    }
    scored[index] = { session, score };
  }
  scored.sort((a, b) => (a.score - b.score) * direction);
  const out = new Array<GameSession>(scored.length);
  for (let index = 0; index < scored.length; index += 1) {
    out[index] = scored[index].session;
  }
  return out;
}

/** Tags used by any session note, for the filter menu's tag picker. */
export function collectNoteTags(notes: SessionNoteIndex): string[] {
  const seen = new Map<string, string>();
  for (const note of Object.values(notes)) {
    if (!note?.tags) continue;
    for (const raw of note.tags) {
      const tag = raw.trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export interface ActiveFilterChip {
  key: "telemetry" | "duration" | "tag" | "minRating";
  labelKey: string;
  vars?: Record<string, unknown>;
}

/** Stable label keys for the active filter chips (\`activitySessions.*\`). */
export function activeFilterChips(filters: ActivitySessionFilters): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];
  if (filters.telemetry === "telemetry") {
    chips.push({ key: "telemetry", labelKey: "activitySessions.filterWithTelemetry" });
  } else if (filters.telemetry === "notes") {
    chips.push({ key: "telemetry", labelKey: "activitySessions.filterWithNotes" });
  }
  if (filters.duration === "quick") {
    chips.push({ key: "duration", labelKey: "activityInsights.sessionBucket.quick" });
  } else if (filters.duration === "medium") {
    chips.push({ key: "duration", labelKey: "activityInsights.sessionBucket.short" });
  } else if (filters.duration === "long") {
    chips.push({ key: "duration", labelKey: "activityInsights.sessionBucket.long" });
  }
  if (filters.tag && filters.tag.trim()) {
    chips.push({
      key: "tag",
      labelKey: "activitySessions.filterTag",
      vars: { tag: filters.tag.trim() },
    });
  }
  if (filters.minRating && filters.minRating !== "all") {
    chips.push({
      key: "minRating",
      labelKey: "activitySessions.filterMinRating",
      vars: { n: filters.minRating },
    });
  }
  return chips;
}
