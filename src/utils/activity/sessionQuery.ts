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
    if (session.gameName.toLowerCase().includes(q)) return true;
    if (sessionDayKey(session).includes(q)) return true;
    if (note?.note?.toLowerCase().includes(q)) return true;
    if (note?.tags?.some((tag) => tag.toLowerCase().includes(q))) return true;
    if (note?.companions?.toLowerCase().includes(q)) return true;
    return false;
  });
}

export function sortSessions(
  sessions: GameSession[],
  filters: Pick<ActivitySessionFilters, "sort" | "dir">,
): GameSession[] {
  const direction = filters.dir === "asc" ? 1 : -1;
  const score = (session: GameSession): number => {
    switch (filters.sort) {
      case "duration":
        return session.durationMin;
      case "fps":
        return session.metrics?.avgFps ?? 0;
      case "gpuTemp":
        return session.metrics?.avgGpuTemp ?? 0;
      default:
        return new Date(session.date).getTime();
    }
  };
  return [...sessions].sort((a, b) => (score(a) - score(b)) * direction);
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
