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

/** How a per-notification quick action is dispatched. */
export type NotificationActionKind = "route" | "command" | "event";

/**
 * Optional one-click action attached to a notification.
 *
 * - `route`: in-app router path (must start with a single `/`).
 * - `command`: Tauri command name invoked through `@tauri-apps/api/core`.
 * - `event`: window event name sent through a `gameindex:notification-action`
 *   CustomEvent with `{ actionId, target }` as detail.
 */
export interface NotificationAction {
  id: string;
  /** Already localized button label. */
  label: string;
  kind: NotificationActionKind;
  target: string;
}

export interface AppNotification {
  /** Monotonic id; also the legacy unit of the read marker. */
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
  /** Optional quick actions (sanitized, at most `MAX_NOTIFICATION_ACTIONS`). */
  actions?: NotificationAction[];
  /**
   * Per-entry read state. Older payloads without it fall back to the legacy
   * `lastReadId` marker (anything with `id > lastReadId` is unread).
   */
  read?: boolean;
  /** Pinned entries sort first in the panel and survive age-based pruning. */
  pinned?: boolean;
  /** Unix milliseconds until which the entry is hidden from the active list. */
  snoozedUntil?: number;
  /** Deduped repeat count (defaults to 1; capped at `MAX_NOTIFICATION_OCCURRENCES`). */
  occurrences?: number;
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
  /** Optional quick actions; only valid, unique actions (max 4) are kept. */
  actions?: NotificationAction[];
}

/**
 * Versioned storage key. `gamelib.notifications.v1` held the v1 schema and is
 * read once as a migration source; new writes always use this v2 key.
 */
export const NOTIFICATION_STORAGE_KEY = "gamelib.notifications.v2";
const LEGACY_NOTIFICATION_STORAGE_KEY = "gamelib.notifications.v1";
export const NOTIFICATION_STORAGE_VERSION = 2;
const LEGACY_STORAGE_VERSION = 1;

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

/** Quick actions are small, bounded affordances on a notification row. */
export const MAX_NOTIFICATION_ACTIONS = 4;
const MAX_ACTION_ID_LENGTH = 64;
const MAX_ACTION_LABEL_LENGTH = 64;
const MAX_ACTION_TARGET_LENGTH = 256;

/** A deduped repeat only roughly needs to say "seen many times". */
export const MAX_NOTIFICATION_OCCURRENCES = 9999;

/**
 * A deduped repeat only needs a handful of "refreshed" markers to tell the
 * story; keeping every occurrence would let one flapping producer bloat the
 * localStorage payload.
 */
export const MAX_NOTIFICATION_EVENTS = 20;

const EVENT_KINDS: readonly NotificationEventKind[] = ["created", "refreshed"];
const ACTION_KINDS: readonly NotificationActionKind[] = ["route", "command", "event"];
const TONES: readonly NotificationTone[] = ["info", "success", "warning", "error"];

const EMPTY_NOTIFICATIONS: AppNotification[] = [];

const MS_PER_DAY = 86_400_000;

interface PersistedNotifications {
  version: number;
  nextId: number;
  lastReadId: number;
  items: AppNotification[];
}

let items: AppNotification[] = [];
let nextId = 1;
/** Legacy read marker: every notification with an id above this is unread. */
let lastReadId = 0;

const listeners = new Set<() => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTone(value: unknown): value is NotificationTone {
  return typeof value === "string" && (TONES as readonly string[]).includes(value);
}

function isActionKind(value: unknown): value is NotificationActionKind {
  return typeof value === "string" && (ACTION_KINDS as readonly string[]).includes(value);
}

function isValidCounter(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

/** Explicit per-entry state wins; legacy rows fall back to the id marker. */
function isItemUnread(item: AppNotification): boolean {
  return item.read === undefined ? item.id > lastReadId : !item.read;
}

function sanitizeOccurrences(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return 1;
  return Math.min(MAX_NOTIFICATION_OCCURRENCES, Math.floor(value));
}

/**
 * Validate one persisted row. Unknown tones, missing text or non-finite
 * timestamps drop the row rather than reaching the UI as "undefined".
 */
function sanitizeItem(value: unknown, legacyLastReadId: number): AppNotification | null {
  if (!isRecord(value)) return null;
  const {
    id,
    at,
    message,
    tone,
    area,
    detail,
    link,
    events,
    actions,
    read,
    pinned,
    snoozedUntil,
    occurrences,
  } = value;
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
    read: typeof read === "boolean" ? read : id <= legacyLastReadId,
    occurrences: sanitizeOccurrences(occurrences),
  };

  const detailText = typeof detail === "string" ? detail.trim() : "";
  if (detailText) item.detail = detailText.slice(0, MAX_DETAIL_LENGTH);

  const cleanLink = sanitizeLink(link);
  if (cleanLink) item.link = cleanLink;

  const cleanActions = sanitizeActions(actions);
  if (cleanActions.length > 0) item.actions = cleanActions;

  if (pinned === true) item.pinned = true;
  if (isValidCounter(snoozedUntil) && snoozedUntil > 0) {
    item.snoozedUntil = Math.floor(snoozedUntil);
  }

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

/** Validate a bounded list of quick actions; invalid entries are dropped. */
function sanitizeActions(value: unknown): NotificationAction[] {
  if (!Array.isArray(value)) return [];
  const cleaned: NotificationAction[] = [];
  const seenIds = new Set<string>();
  for (const candidate of value) {
    if (!isRecord(candidate)) continue;
    const { id, label, kind, target } = candidate;
    if (typeof id !== "string" || typeof label !== "string" || typeof target !== "string") {
      continue;
    }
    if (!isActionKind(kind)) continue;
    const actionId = id.trim().slice(0, MAX_ACTION_ID_LENGTH);
    const actionLabel = label.trim().slice(0, MAX_ACTION_LABEL_LENGTH);
    const actionTarget = target.trim().slice(0, MAX_ACTION_TARGET_LENGTH);
    if (!actionId || !actionLabel || !actionTarget) continue;
    // Routes are navigation targets only: no protocol-relative or external URLs.
    if (kind === "route" && (!actionTarget.startsWith("/") || actionTarget.startsWith("//"))) {
      continue;
    }
    if (seenIds.has(actionId)) continue;
    seenIds.add(actionId);
    cleaned.push({ id: actionId, label: actionLabel, kind, target: actionTarget });
    if (cleaned.length >= MAX_NOTIFICATION_ACTIONS) break;
  }
  return cleaned;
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
  let fromLegacyKey = false;
  try {
    raw = localStorage.getItem(NOTIFICATION_STORAGE_KEY);
    if (!raw) {
      raw = localStorage.getItem(LEGACY_NOTIFICATION_STORAGE_KEY);
      fromLegacyKey = raw !== null;
    }
  } catch {
    /* storage unavailable — start with an empty log */
    return;
  }
  if (!raw) return;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.items)) return;
    const version = parsed.version;
    // Unknown/future schemas are ignored rather than misread; v1 payloads are
    // migrated in place (read flags are materialized from `lastReadId`).
    if (version !== NOTIFICATION_STORAGE_VERSION && version !== LEGACY_STORAGE_VERSION) {
      return;
    }

    const storedLastReadId = isValidCounter(parsed.lastReadId)
      ? Math.floor(parsed.lastReadId)
      : 0;

    // Ids drive the unread marker, so duplicates in a hand-edited payload
    // must not inflate the count or collide in React keys.
    const seenIds = new Set<number>();
    const restored: AppNotification[] = [];
    for (const candidate of parsed.items) {
      const item = sanitizeItem(candidate, storedLastReadId);
      if (!item || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      restored.push(item);
    }
    restored.sort((a, b) => b.at - a.at);
    items = restored.slice(0, MAX_NOTIFICATIONS);

    const maxId = items.reduce((max, item) => Math.max(max, item.id), 0);
    lastReadId = storedLastReadId;
    nextId = Math.max(
      1,
      maxId + 1,
      isValidCounter(parsed.nextId) ? Math.floor(parsed.nextId) : 0,
      // A hand-edited marker past the stored counter must not make every new
      // entry instantly "read".
      lastReadId < Number.MAX_SAFE_INTEGER ? lastReadId + 1 : 1,
    );

    const needsMigration = version !== NOTIFICATION_STORAGE_VERSION || fromLegacyKey;
    if (needsMigration && persist() && fromLegacyKey) {
      try {
        localStorage.removeItem(LEGACY_NOTIFICATION_STORAGE_KEY);
      } catch {
        /* old copy is harmless if it cannot be removed */
      }
    }
  } catch {
    items = [];
    nextId = 1;
    lastReadId = 0;
  }
}

/** @returns true when the write succeeded (storage may be unavailable). */
function persist(): boolean {
  const payload: PersistedNotifications = {
    version: NOTIFICATION_STORAGE_VERSION,
    nextId,
    lastReadId,
    items,
  };
  try {
    localStorage.setItem(NOTIFICATION_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    /* quota/private mode — the in-memory log still works for this session */
    return false;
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
  const areaText =
    typeof input.area === "string" ? input.area.trim().slice(0, MAX_AREA_LENGTH) : "";
  const area = areaText || undefined;
  const detailText =
    typeof input.detail === "string"
      ? input.detail.trim().slice(0, MAX_DETAIL_LENGTH)
      : "";
  const link = sanitizeLink(input.link);
  const actions = sanitizeActions(input.actions);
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
      read: existing.read ?? existing.id <= lastReadId,
      occurrences: Math.min(
        MAX_NOTIFICATION_OCCURRENCES,
        (existing.occurrences ?? 1) + 1,
      ),
      events: [
        ...(existing.events ?? [{ at: existing.at, kind: "created" as const }]),
        { at: now, kind: "refreshed" as const },
      ].slice(-MAX_NOTIFICATION_EVENTS),
    };
    if (detailText) refreshed.detail = detailText;
    if (link) refreshed.link = link;
    if (actions.length > 0) refreshed.actions = actions;
    // Move the refreshed row back to the top without changing its id or read
    // state, so a re-occurring event never becomes unread again after being read.
    items = [refreshed, ...items.filter((item) => item.id !== existing.id)];
  } else {
    const entry: AppNotification = {
      id: nextId++,
      at: now,
      message,
      tone,
      read: false,
      occurrences: 1,
      events: [{ at: now, kind: "created" }],
      ...(area ? { area } : {}),
    };
    if (detailText) entry.detail = detailText;
    if (link) entry.link = link;
    if (actions.length > 0) entry.actions = actions;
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

/**
 * Drop every entry belonging to one feature area. Untagged entries and the
 * "general" area share the UI's "General" bucket, so pass `undefined`/`null`/
 * `""` (or `"general"`) to clear that whole bucket.
 */
export function clearNotificationsByArea(area?: string | null): void {
  const raw =
    typeof area === "string" && area.trim()
      ? area.trim().slice(0, MAX_AREA_LENGTH)
      : undefined;
  const target = raw === "general" ? undefined : raw;
  const next = items.filter((item) => {
    const itemArea = item.area === "general" ? undefined : item.area;
    return itemArea !== target;
  });
  if (next.length === items.length) return;
  items = next;
  persist();
  notify();
}

/** Persist one row's read state (defaults to marking it read). */
export function markNotificationRead(id: number, read = true): void {
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id) return item;
    const current = item.read ?? item.id <= lastReadId;
    if (current === read) return item;
    changed = true;
    return { ...item, read };
  });
  if (!changed) return;
  items = next;
  persist();
  notify();
}

/** Mark every current entry as read (the panel's explicit bulk action). */
export function markAllRead(): void {
  const newestId = items.reduce((max, item) => Math.max(max, item.id), 0);
  let itemsChanged = false;
  const next = items.map((item) => {
    if (item.read === true) return item;
    itemsChanged = true;
    return { ...item, read: true };
  });
  const markerChanged = newestId > lastReadId;
  if (!itemsChanged && !markerChanged) return;
  if (itemsChanged) items = next;
  if (markerChanged) lastReadId = newestId;
  persist();
  notify();
}

/** Mark every current entry as unread again (including previously read rows). */
export function markAllUnread(): void {
  const itemsChanged = items.some((item) => item.read !== false);
  const markerChanged = lastReadId !== 0;
  if (!itemsChanged && !markerChanged) return;
  if (itemsChanged) {
    items = items.map((item) => (item.read === false ? item : { ...item, read: false }));
  }
  lastReadId = 0;
  persist();
  notify();
}

/** Pin/unpin one entry so it sorts first and survives age-based pruning. */
export function pinNotification(id: number, pinned = true): void {
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id) return item;
    const current = item.pinned === true;
    if (current === pinned) return item;
    changed = true;
    const updated: AppNotification = { ...item };
    if (pinned) updated.pinned = true;
    else delete updated.pinned;
    return updated;
  });
  if (!changed) return;
  items = next;
  persist();
  notify();
}

/**
 * Hide one entry from the active list until `until` (Unix ms). Pass `null` to
 * clear an existing snooze (the entry is active again immediately). Due times
 * are evaluated by the UI against the clock, so a snooze reappears on its own.
 */
export function snoozeNotification(id: number, until: number | null): void {
  const target =
    typeof until === "number" && Number.isFinite(until) && until > 0
      ? Math.min(Math.floor(until), Number.MAX_SAFE_INTEGER)
      : null;
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id) return item;
    const current = item.snoozedUntil ?? null;
    if (current === target) return item;
    changed = true;
    const updated: AppNotification = { ...item };
    if (target === null) delete updated.snoozedUntil;
    else updated.snoozedUntil = target;
    return updated;
  });
  if (!changed) return;
  items = next;
  persist();
  notify();
}

/**
 * Age-based retention. Drops unpinned entries older than `maxAgeDays`; pinned
 * entries are always kept. `null` (or a negative/non-finite value) disables
 * age pruning. Returns how many entries were removed.
 */
export function pruneNotifications(maxAgeDays: number | null): number {
  if (maxAgeDays === null || !Number.isFinite(maxAgeDays) || maxAgeDays < 0) return 0;
  const cutoff = Date.now() - maxAgeDays * MS_PER_DAY;
  const next = items.filter((item) => item.pinned === true || item.at >= cutoff);
  if (next.length === items.length) return 0;
  const removed = items.length - next.length;
  items = next;
  persist();
  notify();
  return removed;
}

/** Pretty-printed JSON of the current log (for clipboard/file export). */
export function exportNotifications(): string {
  return JSON.stringify(items, null, 2);
}

/** Test hook: wipe both the in-memory log and its persisted copies. */
export function resetNotificationsForTest(): void {
  items = [];
  nextId = 1;
  lastReadId = 0;
  try {
    localStorage.removeItem(NOTIFICATION_STORAGE_KEY);
    localStorage.removeItem(LEGACY_NOTIFICATION_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  notify();
}

/** Current log, newest first (also used by the store's tests). */
export function getNotificationsSnapshot(): AppNotification[] {
  return items;
}

/** Number of unread entries (explicit flag, or legacy id marker). */
export function getUnreadNotificationCount(): number {
  return items.reduce((count, item) => (isItemUnread(item) ? count + 1 : count), 0);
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
