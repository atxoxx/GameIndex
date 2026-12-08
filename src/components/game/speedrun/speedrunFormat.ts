import type {
  SpeedrunCategory,
  SpeedrunLevel,
  SpeedrunPersonalBest,
  SpeedrunRun,
  SpeedrunVariable,
} from "../../../types/speedrun";

/**
 * Pure helpers for the speedrun card and details modal: time/date formatting,
 * category ordering, personal-best matching and run-variable labels.
 */

export type SpeedrunTabId = "leaderboard" | "history" | "rules" | "players";

/**
 * `h:mm:ss.mmm` / `m:ss.mmm` (or the second-precision forms) for a duration in
 * seconds. Milliseconds follow the game ruleset, not the run payload.
 */
export function formatSpeedrunTime(
  seconds: number | null | undefined,
  showMilliseconds: boolean,
): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const total = Math.max(0, seconds);
  let whole = Math.floor(total);
  let ms = Math.round((total - whole) * 1000);
  if (ms >= 1000) {
    whole += 1;
    ms -= 1000;
  }
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = String(whole % 60).padStart(2, "0");
  const fraction = showMilliseconds ? `.${String(ms).padStart(3, "0")}` : "";
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${secs}${fraction}`;
  }
  return `${minutes}:${secs}${fraction}`;
}

function parseDateValue(value: string): Date {
  // Date-only run dates are calendar dates, not UTC instants: pin them to
  // local noon so a negative timezone cannot shift them to the previous day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T12:00:00`);
  return new Date(value);
}

export function formatSpeedrunDate(
  value: string | null | undefined,
  language: string,
  withTime = false,
): string {
  if (!value) return "";
  const date = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(language || "en", {
      year: "numeric",
      month: "short",
      day: "numeric",
      ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
    }).format(date);
  } catch {
    return value;
  }
}

function categoryRank(category: SpeedrunCategory): number {
  if (category.type === "per-game" && !category.miscellaneous) return 0;
  if (category.type === "per-game") return 1;
  if (category.type === "per-level" && !category.miscellaneous) return 2;
  return 3;
}

/** Prefer the summary's category, then a clean full-game category. */
export function pickFeaturedCategory(
  categories: SpeedrunCategory[],
  preferredId?: string | null,
): SpeedrunCategory | null {
  if (preferredId) {
    const preferred = categories.find((category) => category.id === preferredId);
    if (preferred) return preferred;
  }
  const sorted = [...categories].sort(
    (a, b) => categoryRank(a) - categoryRank(b) || a.name.localeCompare(b.name),
  );
  return sorted[0] ?? null;
}

export interface SpeedrunCategoryGroups {
  fullGame: SpeedrunCategory[];
  perLevel: SpeedrunCategory[];
}

/** Full-game categories first, individual-level categories second. */
export function groupSpeedrunCategories(
  categories: SpeedrunCategory[],
): SpeedrunCategoryGroups {
  const sort = (a: SpeedrunCategory, b: SpeedrunCategory) =>
    Number(a.miscellaneous) - Number(b.miscellaneous) || a.name.localeCompare(b.name);
  return {
    fullGame: categories.filter((category) => category.type === "per-game").sort(sort),
    perLevel: categories.filter((category) => category.type === "per-level").sort(sort),
  };
}

export function defaultLevelForCategory(
  category: SpeedrunCategory | null | undefined,
  levels: SpeedrunLevel[],
): SpeedrunLevel | null {
  if (!category || category.type !== "per-level") return null;
  return levels[0] ?? null;
}

/** Match a personal best to the selected category/level, category-only last. */
export function findPersonalBest(
  personalBests: SpeedrunPersonalBest[],
  categoryId: string | null | undefined,
  levelId: string | null | undefined,
): SpeedrunPersonalBest | null {
  if (!categoryId) return null;
  const wantedLevel = levelId || null;
  const exact = personalBests.find(
    (pb) =>
      pb.run.categoryId === categoryId && (pb.run.levelId || null) === wantedLevel,
  );
  if (exact) return exact;
  if (wantedLevel) {
    return personalBests.find(
      (pb) => pb.run.categoryId === categoryId && !pb.run.levelId,
    ) ?? null;
  }
  return null;
}

export function runPlayerNames(run: SpeedrunRun | null | undefined): string {
  if (!run) return "";
  return run.players.map((player) => player.name).filter(Boolean).join(", ");
}

/** Human labels for a run's subcategory values, in bundle variable order. */
export function runVariableLabels(
  run: SpeedrunRun | null | undefined,
  variables: SpeedrunVariable[],
): string[] {
  if (!run) return [];
  const labels: string[] = [];
  for (const variable of variables) {
    const valueId = run.values?.[variable.id];
    if (!valueId) continue;
    const value = variable.values.find((entry) => entry.id === valueId);
    if (value?.label) labels.push(value.label);
  }
  return labels;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

export function isRateLimitError(message: string | null | undefined): boolean {
  if (!message) return false;
  const value = message.toLowerCase();
  return (
    value.includes("rate limit") ||
    value.includes("rate-limit") ||
    value.includes("too many requests") ||
    value.includes("429")
  );
}

const TIMING_KEYS: Record<string, string> = {
  realtime: "speedrun.timingRealtime",
  realtime_noloads: "speedrun.timingRealtimeNoLoads",
  ingame: "speedrun.timingIngame",
};

export function speedrunTimingLabel(
  timing: string,
  t: (key: string) => string,
): string {
  const key = TIMING_KEYS[timing];
  if (key) return t(key);
  return timing.replace(/_/g, " ").replace(/^\w/, (char) => char.toUpperCase());
}

export function speedrunPlayerMatchesUsername(
  run: SpeedrunRun,
  username: string,
): boolean {
  const wanted = username.trim().toLowerCase();
  if (!wanted) return false;
  return run.players.some(
    (player) =>
      player.name?.toLowerCase() === wanted ||
      player.user?.name?.toLowerCase() === wanted,
  );
}
