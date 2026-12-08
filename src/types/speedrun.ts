/**
 * Renderer-facing speedrun.com contracts.
 *
 * The main-process speedrun client parses the public API into these shapes;
 * cards and modals never see raw API envelopes. All times are seconds unless a
 * field is explicitly a date string.
 */

export interface SpeedrunPlatform {
  id: string;
  name: string;
  released?: number;
}

export interface SpeedrunRegion {
  id: string;
  name: string;
}

export interface SpeedrunUser {
  id: string;
  name: string;
  weblink: string;
  role?: string;
  country?: string | null;
  region?: string | null;
  imageUrl?: string | null;
  iconUrl?: string | null;
  twitch?: string | null;
  youtube?: string | null;
  twitter?: string | null;
  speedrunslive?: string | null;
}

export interface SpeedrunRuleset {
  showMilliseconds: boolean;
  requireVerification: boolean;
  requireVideo: boolean;
  runTimes: string[];
  defaultTime: string;
  emulatorsAllowed: boolean;
}

export interface SpeedrunVariableValue {
  id: string;
  label: string;
}

export interface SpeedrunVariable {
  id: string;
  name: string;
  category?: string | null;
  isSubcategory: boolean;
  mandatory: boolean;
  userDefined: boolean;
  values: SpeedrunVariableValue[];
}

export interface SpeedrunGameSummary {
  id: string;
  name: string;
  abbreviation: string;
  weblink: string;
  released: number | null;
  releaseDate: string | null;
  coverUrl: string | null;
  platforms: SpeedrunPlatform[];
  ruleset: SpeedrunRuleset;
}

export interface SpeedrunGame extends SpeedrunGameSummary {
  regions: SpeedrunRegion[];
  moderators: SpeedrunUser[];
  variables: SpeedrunVariable[];
  created: string | null;
}

export interface SpeedrunCategory {
  id: string;
  name: string;
  type: "per-game" | "per-level";
  rules: string | null;
  players: { type: string; value: number } | null;
  miscellaneous: boolean;
  weblink: string | null;
}

export interface SpeedrunLevel {
  id: string;
  name: string;
  weblink: string | null;
}

export interface SpeedrunGameBundle {
  game: SpeedrunGame;
  categories: SpeedrunCategory[];
  levels: SpeedrunLevel[];
}

export interface SpeedrunRunPlayer {
  rel: "user" | "guest" | "unknown";
  id: string | null;
  name: string;
  weblink: string | null;
  user: SpeedrunUser | null;
}

export interface SpeedrunRunTimes {
  primary: number;
  primaryText: string;
  realtime: number | null;
  realtimeNoLoads: number | null;
  ingame: number | null;
}

export interface SpeedrunVideo {
  uri: string;
}

export interface SpeedrunRun {
  id: string;
  weblink: string | null;
  place: number | null;
  categoryId: string;
  levelId: string | null;
  players: SpeedrunRunPlayer[];
  times: SpeedrunRunTimes;
  date: string | null;
  dateTime: string | null;
  submitted: string | null;
  verifyDate: string | null;
  status: "verified" | "new" | "rejected" | null;
  videos: SpeedrunVideo[];
  comment: string | null;
  platform: SpeedrunPlatform | null;
  emulated: boolean | null;
  values: Record<string, string>;
  /** Derived from the run history: a later run by the same players is faster. */
  obsolete?: boolean;
}

export interface SpeedrunRunEntry {
  place: number;
  run: SpeedrunRun;
}

export interface SpeedrunLeaderboard {
  gameId: string;
  categoryId: string;
  levelId: string | null;
  weblink: string | null;
  timing: string;
  platform: SpeedrunPlatform | null;
  emulators: boolean | null;
  videoOnly: boolean;
  values: Record<string, string>;
  runs: SpeedrunRunEntry[];
  fetchedAt: number;
}

export interface SpeedrunPersonalBest {
  place: number;
  run: SpeedrunRun;
  category: SpeedrunCategory | null;
}

export interface SpeedrunHistoryPoint {
  /** Unix milliseconds from the run date (or submission date when missing). */
  at: number;
  time: number;
  run: SpeedrunRun;
}

export interface SpeedrunHistory {
  runs: SpeedrunRun[];
  progression: SpeedrunHistoryPoint[];
  fetched: number;
  truncated: boolean;
}

export interface SpeedrunGameSearchResult {
  id: string;
  name: string;
  abbreviation: string;
  weblink: string;
  released: number | null;
  releaseDate: string | null;
  coverUrl: string | null;
  similarity: number;
}

export type SpeedrunMatchKind = "manual" | "auto" | "none";

export interface SpeedrunSummary {
  status: "ok" | "not_found" | "error";
  game: SpeedrunGameSummary | null;
  featuredCategory: SpeedrunCategory | null;
  worldRecord: SpeedrunRun | null;
  personalBest: SpeedrunPersonalBest | null;
  topRuns: SpeedrunRunEntry[];
  categoryCount: number;
  recordCount: number;
  lastRecordDate: string | null;
  match: SpeedrunMatchKind;
  error: string | null;
  fetchedAt: number;
}
