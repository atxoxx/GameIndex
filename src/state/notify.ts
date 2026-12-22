import * as notificationStore from "./notificationStore";
import type {
  NotificationAction,
  NotificationLink,
  NotificationTone,
} from "./notificationStore";
import {
  getNotificationPreferences,
  getRuntimeNotificationState,
  normalizeNotificationArea,
  type NotificationArea,
  type NotificationPreferences,
  type RetentionDays,
} from "./notificationPreferences";
import { playNotificationSound } from "../utils/soundEffects";

/**
 * Preference-aware notification producer helper.
 *
 * `pushNotification` is the low-level store writer; callers should normally go
 * through `notify()` so the area tag is attached consistently and the area's
 * Bell / Sound channels are honoured. Desktop delivery is handled separately
 * by `NotificationBridge` using `shouldShowDesktop(area)`.
 */
export interface NotifyInput {
  message: string;
  tone: NotificationTone;
  /** Feature area; defaults to "general". */
  area?: NotificationArea;
  detail?: string;
  link?: NotificationLink;
  /** Optional quick actions (max 4 are kept by the store). */
  actions?: NotificationAction[];
}

export interface NotifyOptions {
  /** Set false to suppress the chime even when the area's Sound channel is on. */
  sound?: boolean;
}

/**
 * Push a persistent notification through the user's channel preferences.
 * Returns true when the entry was written to the bell log.
 */
export function notify(input: NotifyInput, options: NotifyOptions = {}): boolean {
  if (!input || typeof input.message !== "string") return false;
  const prefs = getNotificationPreferences();
  const area = normalizeNotificationArea(input.area);
  const channels = prefs.areas[area];

  if (options.sound !== false && channels.sound && !isQuietHoursNow(prefs)) {
    playNotificationSound();
  }
  if (!channels.bell) return false;

  const payload: NotifyInput = {
    message: input.message,
    tone: input.tone,
    area,
    ...(input.detail ? { detail: input.detail } : {}),
    ...(input.link ? { link: input.link } : {}),
    ...(input.actions && input.actions.length > 0
      ? { actions: input.actions.slice(0, 4) }
      : {}),
  };
  if (typeof notificationStore.pushNotification !== "function") return false;
  notificationStore.pushNotification(payload);
  return true;
}

/** Parse a local `HH:MM` time into minutes since midnight, or null when invalid. */
function parseTimeMinutes(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Whether the current local time falls inside the configured quiet-hours
 * window. Overnight windows (start > end, e.g. 22:00 → 07:00) wrap midnight.
 */
export function isQuietHoursNow(
  prefs: NotificationPreferences = getNotificationPreferences(),
  date: Date = new Date(),
): boolean {
  const quiet = prefs.quietHours;
  if (!quiet.enabled) return false;
  const start = parseTimeMinutes(quiet.start);
  const end = parseTimeMinutes(quiet.end);
  if (start === null || end === null || start === end) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  if (start < end) return now >= start && now < end;
  return now >= start || now < end;
}

/** True when the area's Sound channel is enabled and quiet hours are not active. */
export function shouldPlaySound(area?: string | null): boolean {
  const prefs = getNotificationPreferences();
  const key = normalizeNotificationArea(area);
  return prefs.areas[key].sound && !isQuietHoursNow(prefs);
}

/**
 * True when a native desktop notification should be shown right now for this
 * area: master + area switches on, outside quiet hours, and not suppressed by
 * a running game or fullscreen window.
 */
export function shouldShowDesktop(area?: string | null): boolean {
  const prefs = getNotificationPreferences();
  const key = normalizeNotificationArea(area);
  if (!prefs.desktopEnabled || !prefs.areas[key].desktop) return false;
  if (isQuietHoursNow(prefs)) return false;
  const runtime = getRuntimeNotificationState();
  if (prefs.suppressWhileGameRunning && runtime.gameRunning) return false;
  const fullscreen =
    runtime.fullscreen ||
    (typeof document !== "undefined" && Boolean(document.fullscreenElement));
  if (prefs.suppressWhileFullscreen && fullscreen) return false;
  return true;
}

/**
 * Apply the configured retention window to the notification log. Uses the core
 * store's `pruneNotifications` (which preserves pinned entries); 0 disables.
 */
export function enforceNotificationRetention(
  days: RetentionDays = getNotificationPreferences().retentionDays,
): number {
  if (!days || days <= 0) return 0;
  if (typeof notificationStore.pruneNotifications !== "function") return 0;
  return notificationStore.pruneNotifications(days);
}

/** Total log size, for retention tests/debugging helpers. */
export function notificationLogSize(): number {
  if (typeof notificationStore.getNotificationsSnapshot !== "function") return 0;
  return notificationStore.getNotificationsSnapshot().length;
}
