import type { AppNotification } from "../state/notificationStore";
import type { AppTask, TaskEventKind, TaskStatus } from "../state/taskStore";
import { getActiveLocale } from "../i18n";
import { formatDateTime } from "./localeFormat";

/**
 * Normalized shape both centres feed to `EntryLedgerModal`.
 *
 * The notification log and the activity centre describe different things, but
 * a detail view should not care which one opened it: callers translate their
 * entry into facts + a timeline, and the modal only renders.
 */
export type EntryDetailTone = "neutral" | "info" | "success" | "warning" | "error";

export interface EntryDetailFact {
  label: string;
  value: string;
}

export interface EntryDetailTimelineItem {
  at: number;
  label: string;
  detail?: string;
  tone?: EntryDetailTone;
}

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

const AREA_KEYS: Record<string, string> = {
  "store-sync": "entryDetail.area.storeSync",
  metadata: "entryDetail.area.metadata",
  import: "entryDetail.area.import",
  emulators: "entryDetail.area.emulators",
  downloads: "entryDetail.area.downloads",
  friends: "entryDetail.area.friends",
  imports: "notifications.area.imports",
  general: "entryDetail.general",
  activity: "notifications.area.activity",
  achievements: "notifications.area.achievements",
  saves: "notifications.area.saves",
  backup: "notifications.area.backup",
  updates: "notifications.area.updates",
  watchdog: "notifications.area.watchdog",
  plugins: "notifications.area.plugins",
  capture: "notifications.area.capture",
  settings: "notifications.area.settings",
  library: "notifications.area.library",
  system: "notifications.area.system",
};

const TONE_KEYS: Record<string, string> = {
  info: "entryDetail.tone.info",
  success: "entryDetail.tone.success",
  warning: "entryDetail.tone.warning",
  error: "entryDetail.tone.error",
};

const STATUS_KEYS: Record<TaskStatus, { key: string; tone: EntryDetailTone }> = {
  running: { key: "entryDetail.taskStatus.running", tone: "info" },
  cancelling: { key: "entryDetail.taskStatus.cancelling", tone: "warning" },
  done: { key: "entryDetail.taskStatus.done", tone: "success" },
  failed: { key: "entryDetail.taskStatus.failed", tone: "error" },
  cancelled: { key: "entryDetail.taskStatus.cancelled", tone: "neutral" },
};

const EVENT_KEYS: Record<TaskEventKind, { key: string; tone: EntryDetailTone }> = {
  started: { key: "entryDetail.event.started", tone: "info" },
  progress: { key: "entryDetail.event.progress", tone: "neutral" },
  completed: { key: "entryDetail.event.completed", tone: "success" },
  failed: { key: "entryDetail.event.failed", tone: "error" },
  cancelled: { key: "entryDetail.event.cancelled", tone: "neutral" },
  "cancel-requested": { key: "entryDetail.event.cancelRequested", tone: "warning" },
  retry: { key: "entryDetail.event.retry", tone: "info" },
};

/** Human label for a feature tag; unknown tags stay readable as-is. */
export function areaLabel(area: string | undefined, t: Translate): string {
  if (!area) return t("entryDetail.general");
  const key = AREA_KEYS[area];
  return key ? t(key) : area;
}

export function toneLabel(tone: EntryDetailTone, t: Translate): string {
  const key = TONE_KEYS[tone];
  return key ? t(key) : tone;
}

export function taskStatusLabel(status: TaskStatus, t: Translate): string {
  return t(STATUS_KEYS[status].key);
}

export function taskStatusTone(status: TaskStatus): EntryDetailTone {
  return STATUS_KEYS[status].tone;
}

/** Compact, localized duration for the "Duration" fact. */
export function formatEntryDuration(ms: number, t: Translate): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return t("entryDetail.durationHours", { hours, minutes });
  if (minutes > 0) return t("entryDetail.durationMinutes", { minutes, seconds });
  return t("entryDetail.durationSeconds", { count: seconds });
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const DATE_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};
const MAX_DATE_TIME_FORMATTERS = 8;
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Cached counterpart of `formatDateTime` for notification rows and details.
 * Building an `Intl.DateTimeFormat` per call is expensive, and these helpers
 * run for every row on every clock tick. Invalid dates still return `""`.
 */
export function formatEntryDateTime(value: number, locale: string): string {
  if (!Number.isFinite(value)) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const key = locale || getActiveLocale();
  let formatter = dateTimeFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(key, DATE_TIME_FORMAT_OPTIONS);
    if (dateTimeFormatters.size >= MAX_DATE_TIME_FORMATTERS) {
      const oldest = dateTimeFormatters.keys().next().value;
      if (oldest !== undefined) dateTimeFormatters.delete(oldest);
    }
    dateTimeFormatters.set(key, formatter);
  }
  return formatter.format(date);
}

export type NotificationDayBucket = "today" | "yesterday" | "earlier";

/** Compact relative timestamp for a notification row ("2m ago"). */
export function notificationRelativeTime(
  at: number,
  now: number,
  t: Translate,
): string {
  if (!Number.isFinite(at) || !Number.isFinite(now)) {
    return t("notifications.relative.justNow");
  }
  const diff = Math.max(0, now - at);
  if (diff < MINUTE_MS) return t("notifications.relative.justNow");
  if (diff < HOUR_MS) {
    return t("notifications.relative.minutesAgo", {
      count: Math.floor(diff / MINUTE_MS),
    });
  }
  if (diff < DAY_MS) {
    return t("notifications.relative.hoursAgo", {
      count: Math.floor(diff / HOUR_MS),
    });
  }
  return t("notifications.relative.daysAgo", {
    count: Math.floor(diff / DAY_MS),
  });
}

let cachedDayBucketsNow = Number.NaN;
let cachedTodayStart = 0;
let cachedYesterdayStart = 0;

/** Calendar-day bucket used to group rows: Today / Yesterday / Earlier. */
export function notificationDayBucket(
  at: number,
  now: number,
): NotificationDayBucket {
  if (!Number.isFinite(at) || !Number.isFinite(now)) return "earlier";
  // Grouping calls this once per row with the same `now`; reuse the local
  // midnight boundaries for that clock value instead of allocating Dates per row.
  if (now !== cachedDayBucketsNow) {
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    cachedTodayStart = today.getTime();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    cachedYesterdayStart = yesterday.getTime();
    cachedDayBucketsNow = now;
  }
  if (at >= cachedTodayStart) return "today";
  if (at >= cachedYesterdayStart) return "yesterday";
  return "earlier";
}

/** Snoozed entries are hidden from the active list until `snoozedUntil`. */
export function notificationIsSnoozed(
  notification: AppNotification,
  now: number = Date.now(),
): boolean {
  return (
    typeof notification.snoozedUntil === "number" &&
    notification.snoozedUntil > now
  );
}

/** Oldest-first timeline for one notification (survives reloads with it). */
export function notificationTimeline(
  notification: AppNotification,
  t: Translate,
): EntryDetailTimelineItem[] {
  const events =
    notification.events && notification.events.length > 0
      ? notification.events
      : [{ at: notification.at, kind: "created" as const }];

  return events.map((event) => ({
    at: event.at,
    label:
      event.kind === "refreshed"
        ? t("entryDetail.event.refreshed")
        : t("entryDetail.event.created"),
    tone: event.kind === "refreshed" ? "info" : "neutral",
  }));
}

/** Normalize one task event; counts are folded into the line's detail. */
export function taskTimeline(task: AppTask, t: Translate): EntryDetailTimelineItem[] {
  return (task.events ?? []).map((event) => {
    const meta = EVENT_KEYS[event.kind];
    const parts: string[] = [];
    if (event.detail) parts.push(event.detail);
    if (typeof event.total === "number" && event.total > 0) {
      parts.push(`${Math.min(event.completed ?? 0, event.total)}/${event.total}`);
    }
    return {
      at: event.at,
      label: t(meta.key),
      ...(parts.length > 0 ? { detail: parts.join(" · ") } : {}),
      tone: meta.tone,
    };
  });
}

export function notificationFacts(
  notification: AppNotification,
  t: Translate,
  locale: string,
): EntryDetailFact[] {
  const events = notification.events ?? [];
  const first = events[0]?.at ?? notification.at;
  const last = events[events.length - 1]?.at ?? notification.at;

  const facts: EntryDetailFact[] = [
    { label: t("entryDetail.source"), value: areaLabel(notification.area, t) },
    { label: t("entryDetail.severity"), value: toneLabel(notification.tone, t) },
    { label: t("entryDetail.logged"), value: formatEntryDateTime(first, locale) },
  ];

  if (last !== first) {
    facts.push({ label: t("entryDetail.updated"), value: formatEntryDateTime(last, locale) });
  }

  facts.push({
    label: t("notifications.fact.readState"),
    value:
      notification.read === true
        ? t("notifications.fact.read")
        : t("notifications.fact.unread"),
  });
  if (notification.pinned === true) {
    facts.push({ label: t("notifications.fact.pinned"), value: t("notifications.fact.yes") });
  }
  if ((notification.occurrences ?? 1) > 1) {
    facts.push({
      label: t("notifications.fact.occurrences"),
      value: `×${notification.occurrences ?? 1}`,
    });
  }
  if (notificationIsSnoozed(notification)) {
    facts.push({
      label: t("notifications.fact.snoozedUntil"),
      value: formatEntryDateTime(notification.snoozedUntil ?? notification.at, locale),
    });
  }
  facts.push({ label: t("entryDetail.reference"), value: `#${notification.id}` });
  return facts;
}

export function taskFacts(task: AppTask, t: Translate, locale: string): EntryDetailFact[] {
  const facts: EntryDetailFact[] = [
    { label: t("entryDetail.status"), value: taskStatusLabel(task.status, t) },
    { label: t("entryDetail.source"), value: areaLabel(task.area, t) },
    { label: t("entryDetail.started"), value: formatDateTime(task.startedAt, locale) },
  ];

  if (task.finishedAt) {
    facts.push({ label: t("entryDetail.finished"), value: formatDateTime(task.finishedAt, locale) });
    facts.push({
      label: t("entryDetail.duration"),
      value: formatEntryDuration(task.finishedAt - task.startedAt, t),
    });
  }

  if (task.total > 0) {
    const done = Math.min(task.completed, task.total);
    const percent = Math.round((done / task.total) * 100);
    facts.push({
      label: t("entryDetail.progress"),
      value: `${done}/${task.total} · ${percent}%`,
    });
  }

  return facts;
}

/** Plain-text export for the modal's copy button. */
export function notificationCopyText(
  notification: AppNotification,
  t: Translate,
  locale: string,
): string {
  const lines = [`${t("entryDetail.notificationTitle")}: ${notification.message}`];
  for (const fact of notificationFacts(notification, t, locale)) {
    lines.push(`${fact.label}: ${fact.value}`);
  }
  if (notification.detail) lines.push("", notification.detail);
  const timeline = notificationTimeline(notification, t);
  if (timeline.length > 0) {
    lines.push("", t("entryDetail.timeline"));
    for (const item of timeline) {
      lines.push(`- ${formatEntryDateTime(item.at, locale)} · ${item.label}`);
    }
  }
  return lines.join("\n");
}

export function taskCopyText(task: AppTask, t: Translate, locale: string): string {
  const lines = [`${t("entryDetail.taskTitle")}: ${task.title}`];
  for (const fact of taskFacts(task, t, locale)) {
    lines.push(`${fact.label}: ${fact.value}`);
  }
  if (task.error) lines.push(`${t("entryDetail.error")}: ${task.error}`);
  const timeline = taskTimeline(task, t);
  if (timeline.length > 0) {
    lines.push("", t("entryDetail.timeline"));
    for (const item of timeline) {
      const detail = item.detail ? ` — ${item.detail}` : "";
      lines.push(`- ${formatDateTime(item.at, locale)} · ${item.label}${detail}`);
    }
  }
  return lines.join("\n");
}
