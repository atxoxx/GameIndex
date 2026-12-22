import {
  PLAY_STATUS_DETAILS,
  formatPlayTime,
  gameDisplayName,
  type Game,
  type GameSession,
  type PlayStatus,
} from "../../types/game";
import {
  buildMilestoneLadders,
  buildRecords,
  type MilestoneKind,
} from "../../components/activity/insights";
import {
  isDayInRange,
  localDayKey,
  parseLocalDayKey,
  type ActivityRange,
} from "./range";
import { sessionDayKey } from "./sessionTime";

/** Event families shown as filter chips in the journal feed. */
export type JournalEventType = "session" | "milestone" | "record" | "note" | "game";

export const JOURNAL_EVENT_TYPES: readonly JournalEventType[] = [
  "session",
  "milestone",
  "record",
  "note",
  "game",
];

export type JournalEventIcon =
  | "session"
  | "firstPlay"
  | "status"
  | "milestone"
  | "record"
  | "note"
  | "tags";

export interface JournalNoteLike {
  note: string;
  tags: string[];
}

/**
 * A single row in the journal feed. `titleKey`/`descriptionKey` stay
 * locale-neutral so the same derived list can be rendered in any language.
 */
export interface JournalEvent {
  id: string;
  type: JournalEventType;
  /** Milliseconds since epoch; the session's recorded end time. */
  timestamp: number;
  /** Local `YYYY-MM-DD` day used for grouping. */
  day: string;
  titleKey: string;
  descriptionKey: string;
  params: Record<string, string | number>;
  /** Optional i18n key substituted for the `{status}` param by the view. */
  statusKey?: string;
  sessionId?: string;
  gameId?: string;
  gameName: string;
  icon: JournalEventIcon;
}

export interface JournalSummary {
  total: number;
  dayCount: number;
  counts: Record<JournalEventType, number>;
}

export interface BuildJournalEventsOptions {
  /** Sessions already scoped by range/source/game. */
  sessions: GameSession[];
  /**
   * Same source/game scope ignoring the date range. Used to find true first
   * plays and to detect milestone/record crossings that happen inside the
   * visible range even when history predates it. Defaults to `sessions`.
   */
  historySessions?: GameSession[];
  games: Game[];
  notes?: Record<string, JournalNoteLike | undefined>;
  range: ActivityRange;
  language: string;
  /** `game` scope omits library-wide milestone/record kinds. */
  scope?: "all" | "game";
}

const EMPTY_NOTES: Record<string, JournalNoteLike | undefined> = {};

const MILESTONE_COUNT_KIND: Record<MilestoneKind, "count" | "hours"> = {
  hours: "count",
  sessions: "count",
  games: "count",
  streak: "count",
  longSession: "hours",
  days: "count",
};

function milestoneCount(kind: MilestoneKind, target: number): number {
  return MILESTONE_COUNT_KIND[kind] === "hours" ? Math.round(target / 60) : target;
}

function timestampOf(session: GameSession): number {
  const parsed = Date.parse(session.date);
  return Number.isFinite(parsed) ? parsed : 0;
}

function safeDuration(session: GameSession): number {
  return Number.isFinite(session.durationMin) ? Math.max(0, session.durationMin) : 0;
}

function isNextCalendarDay(previousDay: string, day: string): boolean {
  const previous = parseLocalDayKey(previousDay);
  const current = parseLocalDayKey(day);
  if (!previous || !current) return false;
  return Math.round((current.getTime() - previous.getTime()) / 86_400_000) === 1;
}

function weekStartKey(day: string): string {
  const date = parseLocalDayKey(day);
  if (!date) return day;
  date.setDate(date.getDate() - date.getDay());
  return localDayKey(date);
}

function notePreview(note: string): string {
  const clean = note.trim().replace(/\s+/g, " ");
  if (clean.length <= 120) return clean;
  return `${clean.slice(0, 117)}…`;
}

/**
 * Derive the chronological activity journal for the current scope. Every event
 * is anchored to a real session timestamp so "new since last visit" and day
 * grouping need no extra timestamps in storage.
 */
export function buildJournalEvents({
  sessions,
  historySessions,
  games,
  notes = EMPTY_NOTES,
  range,
  language,
  scope = "all",
}: BuildJournalEventsOptions): JournalEvent[] {
  const history = historySessions ?? sessions;
  if (history.length === 0 && sessions.length === 0) return [];

  const events: JournalEvent[] = [];
  const gameById = new Map(games.map((game) => [game.id, game]));
  const resolvedNames = new Map<string, string>();
  const resolveGameName = (gameId: string, fallback?: string): string => {
    const game = gameById.get(gameId);
    if (game) {
      const cached = resolvedNames.get(gameId);
      if (cached !== undefined) return cached;
      const name = gameDisplayName(game);
      resolvedNames.set(gameId, name);
      return name;
    }
    return fallback || gameId;
  };

  // Sessions are touched by several passes below (sorting, first/last play,
  // milestones, records); cache date parsing and day keys per session object
  // so large histories are not re-parsed over and over.
  const timestamps = new Map<GameSession, number>();
  const days = new Map<GameSession, string>();
  const tsOf = (session: GameSession): number => {
    const cached = timestamps.get(session);
    if (cached !== undefined) return cached;
    const parsed = timestampOf(session);
    timestamps.set(session, parsed);
    return parsed;
  };
  const dayOf = (session: GameSession): string => {
    const cached = days.get(session);
    if (cached !== undefined) return cached;
    const day = sessionDayKey(session);
    days.set(session, day);
    return day;
  };

  const visibleIds = new Set(sessions.map((session) => session.id));
  const compareSessions = (a: GameSession, b: GameSession) => {
    const diff = tsOf(a) - tsOf(b);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  };
  const historyAsc = [...history].sort(compareSessions);
  const sortedScoped = history === sessions ? historyAsc : [...sessions].sort(compareSessions);

  // ── Session + note events ───────────────────────────────────────────────
  for (const session of sortedScoped) {
    const day = dayOf(session);
    if (!isDayInRange(day, range)) continue;
    const timestamp = tsOf(session);
    const name = resolveGameName(session.gameId, session.gameName);

    events.push({
      id: `session:${session.id}`,
      type: "session",
      timestamp,
      day,
      titleKey: "activityJournal.event.session.title",
      descriptionKey: "activityJournal.event.session.desc",
      params: { duration: formatPlayTime(session.durationMin), game: name },
      sessionId: session.id,
      gameId: session.gameId,
      gameName: name,
      icon: "session",
    });

    const entry = notes[session.id];
    if (!entry) continue;
    const note = typeof entry.note === "string" ? entry.note.trim() : "";
    const tags = Array.isArray(entry.tags)
      ? entry.tags.map((tag) => String(tag).trim()).filter(Boolean)
      : [];
    if (!note && tags.length === 0) continue;
    const tagText = tags.join(", ");
    if (note && tags.length > 0) {
      events.push({
        id: `note:${session.id}`,
        type: "note",
        timestamp,
        day,
        titleKey: "activityJournal.event.note.title",
        descriptionKey: "activityJournal.event.note.descWithTags",
        params: { note: notePreview(note), tags: tagText },
        sessionId: session.id,
        gameId: session.gameId,
        gameName: name,
        icon: "note",
      });
    } else if (note) {
      events.push({
        id: `note:${session.id}`,
        type: "note",
        timestamp,
        day,
        titleKey: "activityJournal.event.note.title",
        descriptionKey: "activityJournal.event.note.desc",
        params: { note: notePreview(note) },
        sessionId: session.id,
        gameId: session.gameId,
        gameName: name,
        icon: "note",
      });
    } else {
      events.push({
        id: `note:${session.id}`,
        type: "note",
        timestamp,
        day,
        titleKey: "activityJournal.event.tags.title",
        descriptionKey: "activityJournal.event.tags.desc",
        params: { tags: tagText },
        sessionId: session.id,
        gameId: session.gameId,
        gameName: name,
        icon: "tags",
      });
    }
  }

  // ── First play per game ─────────────────────────────────────────────────
  const firstByGame = new Map<string, GameSession>();
  for (const session of historyAsc) {
    if (!firstByGame.has(session.gameId)) firstByGame.set(session.gameId, session);
  }
  for (const [gameId, first] of firstByGame) {
    if (!visibleIds.has(first.id)) continue;
    const day = dayOf(first);
    if (!isDayInRange(day, range)) continue;
    const name = resolveGameName(gameId, first.gameName);
    events.push({
      id: `firstPlay:${gameId}`,
      type: "game",
      timestamp: tsOf(first),
      day,
      titleKey: "activityJournal.event.firstPlay.title",
      descriptionKey: "activityJournal.event.firstPlay.desc",
      params: { game: name },
      sessionId: first.id,
      gameId,
      gameName: name,
      icon: "firstPlay",
    });
  }

  // ── Game status events (completed / abandoned / on hold) ────────────────
  const lastByGame = new Map<string, GameSession>();
  for (const session of historyAsc) lastByGame.set(session.gameId, session);
  const statuses: PlayStatus[] = ["completed", "abandoned", "on_hold"];
  for (const [gameId, lastSession] of lastByGame) {
    if (!visibleIds.has(lastSession.id)) continue;
    const game = gameById.get(gameId);
    const status = game?.playStatus;
    if (!status || !statuses.includes(status)) continue;
    const day = dayOf(lastSession);
    if (!isDayInRange(day, range)) continue;
    const name = resolveGameName(gameId, lastSession.gameName);
    events.push({
      id: `status:${gameId}:${status}`,
      type: "game",
      timestamp: tsOf(lastSession),
      day,
      titleKey: "activityJournal.event.status.title",
      descriptionKey: "activityJournal.event.status.desc",
      params: { game: name },
      statusKey: PLAY_STATUS_DETAILS[status].labelKey,
      sessionId: lastSession.id,
      gameId,
      gameName: name,
      icon: "status",
    });
  }

  // ── Milestones crossed within the range ─────────────────────────────────
  const ladders = buildMilestoneLadders(history, scope);
  const thresholds = new Map<MilestoneKind, number[]>();
  for (const ladder of ladders) {
    const list = thresholds.get(ladder.kind) ?? [];
    for (const step of ladder.steps) list.push(step.target);
    list.sort((a, b) => a - b);
    thresholds.set(ladder.kind, list);
  }

  let totalMinutes = 0;
  let sessionCount = 0;
  let longestSoFar = 0;
  let runStreak = 0;
  let previousActiveDay: string | null = null;
  const seenGames = new Set<string>();
  const seenDays = new Set<string>();
  const firedMilestones = new Set<string>();

  const pushMilestone = (
    kind: MilestoneKind,
    target: number,
    session: GameSession,
    day: string,
    visible: boolean,
  ) => {
    const key = `${kind}:${target}`;
    if (firedMilestones.has(key)) return;
    firedMilestones.add(key);
    if (!visible || !isDayInRange(day, range)) return;
    events.push({
      id: `milestone:${kind}:${target}:${session.id}`,
      type: "milestone",
      timestamp: tsOf(session),
      day,
      titleKey: "activityJournal.event.milestone.title",
      descriptionKey: `activityInsights.milestone.${kind}`,
      params: { count: milestoneCount(kind, target) },
      sessionId: session.id,
      gameId: session.gameId,
      gameName: resolveGameName(session.gameId, session.gameName),
      icon: "milestone",
    });
  };

  const hoursThresholds = thresholds.get("hours") ?? [];
  const sessionThresholds = thresholds.get("sessions") ?? [];
  const gameThresholds = thresholds.get("games") ?? [];
  const longSessionThresholds = thresholds.get("longSession") ?? [];
  const dayThresholds = thresholds.get("days") ?? [];
  const streakThresholds = thresholds.get("streak") ?? [];

  for (const session of historyAsc) {
    const day = dayOf(session);
    const visible = visibleIds.has(session.id);
    const duration = safeDuration(session);

    const previousMinutes = totalMinutes;
    const previousSessionCount = sessionCount;
    const previousGameCount = seenGames.size;
    const previousDayCount = seenDays.size;
    const dayIsNew = !seenDays.has(day);
    const previousStreak = runStreak;
    if (dayIsNew) {
      if (previousActiveDay && isNextCalendarDay(previousActiveDay, day)) {
        runStreak += 1;
      } else {
        runStreak = 1;
      }
      previousActiveDay = day;
      seenDays.add(day);
    }

    totalMinutes += duration;
    sessionCount += 1;
    seenGames.add(session.gameId);

    for (const target of hoursThresholds) {
      const threshold = target * 60;
      if (previousMinutes < threshold && totalMinutes >= threshold) {
        pushMilestone("hours", target, session, day, visible);
      }
    }
    for (const target of sessionThresholds) {
      if (previousSessionCount < target && sessionCount >= target) {
        pushMilestone("sessions", target, session, day, visible);
      }
    }
    for (const target of gameThresholds) {
      if (previousGameCount < target && seenGames.size >= target) {
        pushMilestone("games", target, session, day, visible);
      }
    }
    for (const target of longSessionThresholds) {
      if (longestSoFar < target && duration >= target) {
        pushMilestone("longSession", target, session, day, visible);
      }
    }
    for (const target of dayThresholds) {
      if (dayIsNew && previousDayCount < target && seenDays.size >= target) {
        pushMilestone("days", target, session, day, visible);
      }
    }
    for (const target of streakThresholds) {
      if (dayIsNew && previousStreak < target && runStreak >= target) {
        pushMilestone("streak", target, session, day, visible);
      }
    }
    longestSoFar = Math.max(longestSoFar, duration);
  }

  // ── Personal records broken within the range ────────────────────────────
  const currentRecordIds = new Set(
    buildRecords({ sessions: history, games, language, scope }).map((record) => record.id),
  );
  const canLongest = currentRecordIds.has("longestSession");
  const canBiggestDay = currentRecordIds.has("biggestDay");
  const canMostGamesDay = currentRecordIds.has("mostGamesDay");

  const pushRecord = (
    recordId: string,
    anchor: GameSession,
    day: string,
    descriptionKey: string,
    params: Record<string, string | number>,
  ) => {
    if (!visibleIds.has(anchor.id)) return;
    if (!isDayInRange(day, range)) return;
    events.push({
      id: `record:${recordId}:${anchor.id}`,
      type: "record",
      timestamp: tsOf(anchor),
      day,
      titleKey: "activityJournal.event.record.title",
      descriptionKey,
      params,
      sessionId: anchor.id,
      gameId: anchor.gameId,
      gameName: resolveGameName(anchor.gameId, anchor.gameName),
      icon: "record",
    });
  };

  const dayGroups = new Map<string, GameSession[]>();
  for (const session of historyAsc) {
    const day = dayOf(session);
    const list = dayGroups.get(day);
    if (list) list.push(session);
    else dayGroups.set(day, [session]);
  }
  const sortedDays = [...dayGroups.keys()].sort();
  const weekKeys = new Map<string, string>();
  const weekKeyOf = (day: string): string => {
    const cached = weekKeys.get(day);
    if (cached !== undefined) return cached;
    const key = weekStartKey(day);
    weekKeys.set(day, key);
    return key;
  };

  let bestLongest = 0;
  let bestDayMinutes = 0;
  let bestGamesInDay = 0;
  let currentWeekKey = "";
  let currentWeekMinutes = 0;
  let bestWeekMinutes = 0;
  let weekRecordBroken = false;

  for (const day of sortedDays) {
    const daySessions = dayGroups.get(day) ?? [];
    let dayTotal = 0;
    const dayGameIds = new Set<string>();
    for (const session of daySessions) {
      const duration = safeDuration(session);
      dayTotal += duration;
      dayGameIds.add(session.gameId);

      if (canLongest && duration > bestLongest && bestLongest > 0) {
        pushRecord(
          "longestSession",
          session,
          day,
          "activityJournal.record.longestSession",
          {
            value: formatPlayTime(duration),
            game: resolveGameName(session.gameId, session.gameName),
          },
        );
      }
      if (duration > bestLongest) bestLongest = duration;

      const weekKey = weekKeyOf(day);
      if (weekKey !== currentWeekKey) {
        currentWeekKey = weekKey;
        currentWeekMinutes = 0;
        weekRecordBroken = false;
      }
      currentWeekMinutes += duration;
      if (currentWeekMinutes > bestWeekMinutes) {
        if (bestWeekMinutes > 0 && !weekRecordBroken) {
          weekRecordBroken = true;
          pushRecord(
            "weeklyTotal",
            session,
            day,
            "activityJournal.record.weeklyTotal",
            { value: formatPlayTime(currentWeekMinutes) },
          );
        }
        bestWeekMinutes = currentWeekMinutes;
      }
    }

    let anchor: GameSession | undefined;
    for (let i = daySessions.length - 1; i >= 0; i--) {
      if (visibleIds.has(daySessions[i].id)) {
        anchor = daySessions[i];
        break;
      }
    }
    const distinctGames = dayGameIds.size;
    if (anchor) {
      if (canBiggestDay && dayTotal > bestDayMinutes && bestDayMinutes > 0) {
        pushRecord("biggestDay", anchor, day, "activityJournal.record.biggestDay", {
          value: formatPlayTime(dayTotal),
        });
      }
      if (canMostGamesDay && distinctGames > bestGamesInDay && bestGamesInDay > 0) {
        pushRecord(
          "mostGamesDay",
          anchor,
          day,
          "activityJournal.record.mostGamesDay",
          { count: distinctGames },
        );
      }
    }
    if (dayTotal > bestDayMinutes) bestDayMinutes = dayTotal;
    if (distinctGames > bestGamesInDay) bestGamesInDay = distinctGames;
  }

  const iconOrder: Record<JournalEventIcon, number> = {
    firstPlay: 0,
    status: 1,
    milestone: 2,
    record: 3,
    note: 4,
    tags: 4,
    session: 5,
  };
  events.sort((a, b) => {
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    const priority = iconOrder[a.icon] - iconOrder[b.icon];
    if (priority !== 0) return priority;
    return a.id.localeCompare(b.id);
  });
  return events;
}

export function summarizeJournalEvents(events: JournalEvent[]): JournalSummary {
  const counts: Record<JournalEventType, number> = {
    session: 0,
    milestone: 0,
    record: 0,
    note: 0,
    game: 0,
  };
  const days = new Set<string>();
  for (const event of events) {
    counts[event.type] += 1;
    days.add(event.day);
  }
  return { total: events.length, dayCount: days.size, counts };
}

export const JOURNAL_LAST_SEEN_KEY = "gamelib.activity.journal.lastSeen.v1";

function resolveStorage(provided?: Storage): Storage | undefined {
  if (provided) return provided;
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function readJournalLastSeen(storage?: Storage): number | null {
  const target = resolveStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(JOURNAL_LAST_SEEN_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeJournalLastSeen(timestamp: number, storage?: Storage): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(JOURNAL_LAST_SEEN_KEY, String(Math.max(0, Math.round(timestamp))));
  } catch {
    /* Storage may be unavailable or full; the feed still works in memory. */
  }
}
