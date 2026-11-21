import { useSyncExternalStore } from "react";

/**
 * Persistent, app-wide notification log.
 *
 * Toasts are transient by design: they disappear after a few seconds, so a
 * warning raised by a background sync can vanish while the user is on another
 * page. This module keeps the small subset of events users need to re-read
 * (warnings/errors by default, plus anything a feature pushes explicitly) in a
 * bounded, localStorage-backed list that is shared through
 * `useSyncExternalStore` — no Provider is required.
 *
 * Everything here is defensive: storage can be unavailable (private mode,
 * cleared quota) or hold an older/garbled payload. A failed read must never
 * take the shell down, so parsing rejects the bad payload and starts empty.
 */

export type NotificationTone = "info" | "success" | "warning" | "error";

export interface AppNotification {
  /** Monotonic id; also the unit of the read marker. */
  id: number;
  /** Unix milliseconds. */
  at: number;
  message: string;
  tone: NotificationTone;
  /** Optional feature tag ("store-sync", "downloads", …) for filtering. */
  area?: string;
}

export interface PushNotificationInput {
  message: string;
  tone: NotificationTone;
  /** Optional feature tag, stored verbatim (trimmed). */
  area?: string;
}

/** Versioned so a future shape change can be ignored instead of misread. */
export const NOTIFICATION_STORAGE_KEY = "gamelib.notifications.v1";
const STORAGE_VERSION = 1;

/** Keep the log small enough to stay cheap to parse and render. */
export const MAX_NOTIFICATIONS = 100;

/**
 * A repeat of the same event inside this window refreshes the existing row
 * (and moves it back to the top) instead of appending a duplicate. Background
 * syncs often retry, and a hundred identical warnings are not more useful
 * than one.
 */
export const NOTIFICATION_DEDUPE_MS = 30_000;

/** Messages are user-facing one-liners, not arbitrary detail blobs. */
const MAX_MESSAGE_LENGTH = 500;
const MAX_AREA_LENGTH = 64;

const TONES: readonly NotificationTone[] = ["info", "success", "warning", "error"];

const EMPTY_NOTIFICATIONS: AppNotification[] = [];

interface PersistedNotifications {
  version: number;
  nextId: number;
  lastReadId: number;
  items: AppNotification[];
}

let items: AppNotification[] = [];
let nextId = 1;
/** Every notification with an id above this is unread. */
let lastReadId = 0;

const listeners = new Set<() => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTone(value: unknown): value is NotificationTone {
  return typeof value === "string" && (TONES as readonly string[]).includes(value);
}

function isValidCounter(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

/**
 * Validate one persisted row. Unknown tones, missing text or non-finite
 * timestamps drop the row rather than reaching the UI as "undefined".
 */
function sanitizeItem(value: unknown): AppNotification | null {
  if (!isRecord(value)) return null;
  const { id, at, message, tone, area } = value;
  if (!isValidCounter(id) || id === 0) return null;
  if (!isValidCounter(at) || at === 0) return null;
  if (typeof message !== "string") return null;
  const text = message.trim();
  if (!text) return null;
  if (!isTone(tone)) return null;
  if (area !== undefined && typeof area !== "string") return null;
  const tag = typeof area === "string" ? area.trim().slice(0, MAX_AREA_LENGTH) : "";
  return {
    id,
    at,
    message: text.slice(0, MAX_MESSAGE_LENGTH),
    tone,
    ...(tag ? { area: tag } : {}),
  };
}

function hydrate(): void {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(NOTIFICATION_STORAGE_KEY);
  } catch {
    /* storage unavailable — start with an empty log */
    return;
  }
  if (!raw) return;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed.version !== STORAGE_VERSION ||
      !Array.isArray(parsed.items)
    ) {
      return;
    }

    // Ids drive the unread marker, so duplicates in a hand-edited payload
    // must not inflate the count or collide in React keys.
    const seenIds = new Set<number>();
    const restored: AppNotification[] = [];
    for (const candidate of parsed.items) {
      const item = sanitizeItem(candidate);
      if (!item || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      restored.push(item);
    }
    restored.sort((a, b) => b.at - a.at);
    items = restored.slice(0, MAX_NOTIFICATIONS);

    const maxId = items.reduce((max, item) => Math.max(max, item.id), 0);
    lastReadId = isValidCounter(parsed.lastReadId) ? Math.floor(parsed.lastReadId) : 0;
    nextId = Math.max(
      1,
      maxId + 1,
      isValidCounter(parsed.nextId) ? Math.floor(parsed.nextId) : 0,
      // A hand-edited marker past the stored counter must not make every new
      // entry instantly "read".
      lastReadId < Number.MAX_SAFE_INTEGER ? lastReadId + 1 : 1,
    );
  } catch {
    items = [];
    nextId = 1;
    lastReadId = 0;
  }
}

function persist(): void {
  const payload: PersistedNotifications = {
    version: STORAGE_VERSION,
    nextId,
    lastReadId,
    items,
  };
  try {
    localStorage.setItem(NOTIFICATION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* quota/private mode — the in-memory log still works for this session */
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AppNotification[] {
  return items;
}

function getEmptySnapshot(): AppNotification[] {
  return EMPTY_NOTIFICATIONS;
}

/** Add a notification, collapsing a recent duplicate into a refresh. */
export function pushNotification(input: PushNotificationInput): void {
  if (!input || typeof input.message !== "string") return;
  const message = input.message.trim().slice(0, MAX_MESSAGE_LENGTH);
  if (!message) return;
  const tone: NotificationTone = isTone(input.tone) ? input.tone : "info";
  const areaText = typeof input.area === "string" ? input.area.trim().slice(0, MAX_AREA_LENGTH) : "";
  const area = areaText || undefined;
  const now = Date.now();

  const duplicateIndex = items.findIndex(
    (item) =>
      item.message === message &&
      item.tone === tone &&
      item.area === area &&
      now - item.at <= NOTIFICATION_DEDUPE_MS,
  );

  if (duplicateIndex !== -1) {
    const existing = items[duplicateIndex];
    const refreshed: AppNotification = { ...existing, at: now };
    // Move the refreshed row back to the top without changing its id, so a
    // re-occurring event never becomes unread again after being read.
    items = [refreshed, ...items.filter((item) => item.id !== existing.id)];
  } else {
    const entry: AppNotification = {
      id: nextId++,
      at: now,
      message,
      tone,
      ...(area ? { area } : {}),
    };
    items = [entry, ...items].slice(0, MAX_NOTIFICATIONS);
  }

  persist();
  notify();
}

/** Drop every entry. The read marker is kept so future ids stay unread. */
export function clearNotifications(): void {
  if (items.length === 0) return;
  items = [];
  persist();
  notify();
}

/** Mark every current entry as read (the bell panel does this on open). */
export function markAllRead(): void {
  const newestId = items.reduce((max, item) => Math.max(max, item.id), 0);
  if (newestId <= lastReadId) return;
  lastReadId = newestId;
  persist();
  notify();
}

/** Test hook: wipe both the in-memory log and its persisted copy. */
export function resetNotificationsForTest(): void {
  items = [];
  nextId = 1;
  lastReadId = 0;
  try {
    localStorage.removeItem(NOTIFICATION_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  notify();
}

/** Current log, newest first (also used by the store's tests). */
export function getNotificationsSnapshot(): AppNotification[] {
  return items;
}

/** Number of entries newer than the read marker. */
export function getUnreadNotificationCount(): number {
  return items.reduce((count, item) => (item.id > lastReadId ? count + 1 : count), 0);
}

/** Newest-first notification list; re-renders only this consumer on change. */
export function useNotifications(): AppNotification[] {
  return useSyncExternalStore(subscribe, getSnapshot, getEmptySnapshot);
}

/** Unread badge count (a primitive snapshot, so comparisons stay cheap). */
export function useUnreadNotificationCount(): number {
  return useSyncExternalStore(
    subscribe,
    getUnreadNotificationCount,
    getUnreadNotificationCount,
  );
}

hydrate();
