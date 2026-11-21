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

/** How an entry was created/refreshed again (the detail modal timeline). */
export type NotificationEventKind = "created" | "refreshed";

export interface NotificationEvent {
  /** Unix milliseconds. */
  at: number;
  kind: NotificationEventKind;
}

/** Optional in-app destination the detail modal can jump to. */
export interface NotificationLink {
  /** Router path, e.g. "/settings/integrations". */
  to: string;
  /** Already localized button label. */
  label: string;
}

export interface AppNotification {
  /** Monotonic id; also the unit of the read marker. */
  id: number;
  /** Unix milliseconds of the most recent occurrence. */
  at: number;
  message: string;
  tone: NotificationTone;
  /** Optional feature tag ("store-sync", "downloads", …) for filtering. */
  area?: string;
  /** Optional longer explanation, shown only in the detail modal. */
  detail?: string;
  /** Optional destination offered by the detail modal. */
  link?: NotificationLink;
  /** Bounded lifecycle timeline, oldest first. */
  events?: NotificationEvent[];
}

export interface PushNotificationInput {
  message: string;
  tone: NotificationTone;
  /** Optional feature tag, stored verbatim (trimmed). */
  area?: string;
  /** Optional longer explanation, shown only in the detail modal. */
  detail?: string;
  /** Optional destination offered by the detail modal. */
  link?: NotificationLink;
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
const MAX_DETAIL_LENGTH = 1000;
const MAX_LINK_ROUTE_LENGTH = 512;
const MAX_LINK_LABEL_LENGTH = 64;

/**
 * A deduped repeat only needs a handful of "refreshed" markers to tell the
 * story; keeping every occurrence would let one flapping producer bloat the
 * localStorage payload.
 */
export const MAX_NOTIFICATION_EVENTS = 20;

const EVENT_KINDS: readonly NotificationEventKind[] = ["created", "refreshed"];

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
  const { id, at, message, tone, area, detail, link, events } = value;
  if (!isValidCounter(id) || id === 0) return null;
  if (!isValidCounter(at) || at === 0) return null;
  if (typeof message !== "string") return null;
  const text = message.trim();
  if (!text) return null;
  if (!isTone(tone)) return null;
  if (area !== undefined && typeof area !== "string") return null;
  const tag = typeof area === "string" ? area.trim().slice(0, MAX_AREA_LENGTH) : "";

  const item: AppNotification = {
    id,
    at,
    message: text.slice(0, MAX_MESSAGE_LENGTH),
    tone,
    ...(tag ? { area: tag } : {}),
  };

  const detailText = typeof detail === "string" ? detail.trim() : "";
  if (detailText) item.detail = detailText.slice(0, MAX_DETAIL_LENGTH);

  const cleanLink = sanitizeLink(link);
  if (cleanLink) item.link = cleanLink;

  // Rows persisted before timelines existed still get a "created" marker so
  // the detail modal has something honest to show.
  item.events = sanitizeEvents(events) ?? [{ at, kind: "created" }];

  return item;
}

/** Persisted links are navigation targets, so keep only usable routes. */
function sanitizeLink(value: unknown): NotificationLink | null {
  if (!isRecord(value)) return null;
  const { to, label } = value;
  if (typeof to !== "string" || typeof label !== "string") return null;
  const route = to.trim();
  const text = label.trim();
  if (!route.startsWith("/") || !text) return null;
  return {
    to: route.slice(0, MAX_LINK_ROUTE_LENGTH),
    label: text.slice(0, MAX_LINK_LABEL_LENGTH),
  };
}

/** `null` means "the payload had no usable timeline", not "empty timeline". */
function sanitizeEvents(value: unknown): NotificationEvent[] | null {
  if (!Array.isArray(value)) return null;
  const cleaned: NotificationEvent[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)) continue;
    const { at, kind } = candidate;
    if (!isValidCounter(at) || at === 0) continue;
    if (typeof kind !== "string") continue;
    if (!(EVENT_KINDS as readonly string[]).includes(kind)) continue;
    cleaned.push({ at, kind: kind as NotificationEventKind });
  }
  cleaned.sort((a, b) => a.at - b.at);
  return cleaned.slice(-MAX_NOTIFICATION_EVENTS);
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
  const detailText =
    typeof input.detail === "string"
      ? input.detail.trim().slice(0, MAX_DETAIL_LENGTH)
      : "";
  const link = sanitizeLink(input.link);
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
    const refreshed: AppNotification = {
      ...existing,
      at: now,
      events: [
        ...(existing.events ?? [{ at: existing.at, kind: "created" as const }]),
        { at: now, kind: "refreshed" as const },
      ].slice(-MAX_NOTIFICATION_EVENTS),
    };
    if (detailText) refreshed.detail = detailText;
    if (link) refreshed.link = link;
    // Move the refreshed row back to the top without changing its id, so a
    // re-occurring event never becomes unread again after being read.
    items = [refreshed, ...items.filter((item) => item.id !== existing.id)];
  } else {
    const entry: AppNotification = {
      id: nextId++,
      at: now,
      message,
      tone,
      events: [{ at: now, kind: "created" }],
      ...(area ? { area } : {}),
    };
    if (detailText) entry.detail = detailText;
    if (link) entry.link = link;
    items = [entry, ...items].slice(0, MAX_NOTIFICATIONS);
  }

  persist();
  notify();
}

/** Remove one entry (the detail modal's "Dismiss"). */
export function removeNotification(id: number): void {
  const next = items.filter((item) => item.id !== id);
  if (next.length === items.length) return;
  items = next;
  persist();
  notify();
}

/**
 * Drop one entry's timeline while keeping the entry itself. The row still
 * answers "what happened", just without the repeat history.
 */
export function clearNotificationHistory(id: number): void {
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id || (item.events?.length ?? 0) === 0) return item;
    changed = true;
    return { ...item, events: [] };
  });
  if (!changed) return;
  items = next;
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
