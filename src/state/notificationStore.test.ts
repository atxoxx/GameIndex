import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_NOTIFICATIONS,
  NOTIFICATION_DEDUPE_MS,
  NOTIFICATION_STORAGE_KEY,
  clearNotifications,
  getNotificationsSnapshot,
  getUnreadNotificationCount,
  markAllRead,
  pushNotification,
  removeNotification,
  clearNotificationHistory,
  resetNotificationsForTest,
} from "./notificationStore";

beforeEach(() => {
  resetNotificationsForTest();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("notificationStore", () => {
  it("keeps the newest notification first and exposes it to unread counting", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));

    pushNotification({ message: "Steam sync failed", tone: "error", area: "steam" });
    vi.advanceTimersByTime(1000);
    pushNotification({ message: "Download blocked", tone: "warning" });

    const items = getNotificationsSnapshot();
    expect(items.map((item) => item.message)).toEqual([
      "Download blocked",
      "Steam sync failed",
    ]);
    expect(items[1]).toMatchObject({
      tone: "error",
      area: "steam",
      message: "Steam sync failed",
    });
  });

  it("refreshes a duplicate inside the dedupe window instead of appending it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));

    pushNotification({ message: "Steam sync failed", tone: "warning", area: "steam" });
    const first = getNotificationsSnapshot()[0];
    vi.advanceTimersByTime(NOTIFICATION_DEDUPE_MS - 1);
    pushNotification({ message: "Steam sync failed", tone: "warning", area: "steam" });

    const items = getNotificationsSnapshot();
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(first.id);
    expect(items[0].at).toBe(Date.now());
  });

  it("appends the same event again once the dedupe window has passed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));

    pushNotification({ message: "Steam sync failed", tone: "warning", area: "steam" });
    vi.advanceTimersByTime(NOTIFICATION_DEDUPE_MS + 1);
    pushNotification({ message: "Steam sync failed", tone: "warning", area: "steam" });

    expect(getNotificationsSnapshot()).toHaveLength(2);
  });

  it("treats the same message with a different tone or area as distinct", () => {
    pushNotification({ message: "Sync failed", tone: "warning", area: "steam" });
    pushNotification({ message: "Sync failed", tone: "error", area: "steam" });
    pushNotification({ message: "Sync failed", tone: "warning", area: "epic" });

    expect(getNotificationsSnapshot()).toHaveLength(3);
    expect(getUnreadNotificationCount()).toBe(3);
  });

  it("caps the log at the newest MAX_NOTIFICATIONS entries", () => {
    for (let index = 0; index < MAX_NOTIFICATIONS + 5; index += 1) {
      pushNotification({ message: `note ${index}`, tone: "info" });
    }

    const items = getNotificationsSnapshot();
    expect(items).toHaveLength(MAX_NOTIFICATIONS);
    expect(items[0].message).toBe(`note ${MAX_NOTIFICATIONS + 4}`);
    expect(items[items.length - 1].message).toBe("note 5");
  });

  it("clears unread state on markAllRead and counts only newer entries afterwards", () => {
    pushNotification({ message: "first", tone: "warning" });
    pushNotification({ message: "second", tone: "error" });
    expect(getUnreadNotificationCount()).toBe(2);

    markAllRead();
    expect(getUnreadNotificationCount()).toBe(0);

    pushNotification({ message: "third", tone: "error" });
    expect(getUnreadNotificationCount()).toBe(1);

    markAllRead();
    expect(getUnreadNotificationCount()).toBe(0);
  });

  it("clearNotifications empties the log without making future entries read", () => {
    pushNotification({ message: "first", tone: "warning" });
    markAllRead();
    clearNotifications();
    expect(getNotificationsSnapshot()).toEqual([]);
    expect(getUnreadNotificationCount()).toBe(0);

    pushNotification({ message: "second", tone: "error" });
    expect(getNotificationsSnapshot()).toHaveLength(1);
    expect(getUnreadNotificationCount()).toBe(1);
  });

  it("persists entries and the read marker across a module reload", async () => {
    pushNotification({ message: "kept across reload", tone: "warning", area: "downloads" });
    markAllRead();
    pushNotification({ message: "still unread", tone: "error" });

    vi.resetModules();
    const fresh = await import("./notificationStore");

    expect(fresh.getNotificationsSnapshot().map((item) => item.message)).toEqual([
      "still unread",
      "kept across reload",
    ]);
    expect(fresh.getUnreadNotificationCount()).toBe(1);
    expect(fresh.getNotificationsSnapshot()[1]).toMatchObject({ area: "downloads" });
  });

  it("caps the persisted payload as well", () => {
    for (let index = 0; index < MAX_NOTIFICATIONS + 2; index += 1) {
      pushNotification({ message: `persisted ${index}`, tone: "info" });
    }

    const raw = localStorage.getItem(NOTIFICATION_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw ?? "{}") as { items?: unknown[] };
    expect(parsed.items).toHaveLength(MAX_NOTIFICATIONS);
  });

  it("starts empty when the persisted payload is not valid JSON", async () => {
    localStorage.setItem(NOTIFICATION_STORAGE_KEY, "{not json");
    vi.resetModules();
    const fresh = await import("./notificationStore");
    expect(fresh.getNotificationsSnapshot()).toEqual([]);
  });

  it("drops malformed rows and duplicate ids from a persisted payload", async () => {
    localStorage.setItem(
      NOTIFICATION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        nextId: 10,
        lastReadId: 1,
        items: [
          { id: 2, at: 2_000, message: "valid newest", tone: "error" },
          { id: 2, at: 1_900, message: "duplicate id", tone: "warning" },
          { id: 3, at: 1_800, message: "bad tone", tone: "shout" },
          { id: 4, at: Number.NaN, message: "bad timestamp", tone: "info" },
          { id: 5, at: 1_700, message: "   ", tone: "info" },
          { id: 1, at: 1_500, message: "valid oldest", tone: "warning" },
        ],
      }),
    );

    vi.resetModules();
    const fresh = await import("./notificationStore");

    expect(fresh.getNotificationsSnapshot().map((item) => item.message)).toEqual([
      "valid newest",
      "valid oldest",
    ]);
    expect(fresh.getUnreadNotificationCount()).toBe(1);
  });

  it("ignores a payload written by an older or unknown schema version", async () => {
    localStorage.setItem(
      NOTIFICATION_STORAGE_KEY,
      JSON.stringify({ version: 99, items: [{ id: 1, at: 1, message: "x", tone: "info" }] }),
    );
    vi.resetModules();
    const fresh = await import("./notificationStore");
    expect(fresh.getNotificationsSnapshot()).toEqual([]);
  });

  it("truncates and trims message text before storing it", () => {
    pushNotification({ message: `   ${"x".repeat(600)}   `, tone: "error" });
    const [item] = getNotificationsSnapshot();
    expect(item.message).toHaveLength(500);
    expect(item.message.startsWith("x")).toBe(true);
  });

  it("keeps a per-entry timeline, detail and in-app link", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));

    pushNotification({
      message: "Steam sync failed",
      tone: "error",
      area: "store-sync",
      detail: "Network unavailable",
      link: { to: "/settings/integrations", label: "Open integrations" },
    });
    vi.advanceTimersByTime(1000);
    pushNotification({
      message: "Steam sync failed",
      tone: "error",
      area: "store-sync",
      detail: "Still unavailable",
    });

    const [item] = getNotificationsSnapshot();
    expect(item.events?.map((event) => event.kind)).toEqual(["created", "refreshed"]);
    expect(item.events?.[1].at).toBe(Date.now());
    // A refresh without a link must not erase the one already stored.
    expect(item.detail).toBe("Still unavailable");
    expect(item.link).toEqual({
      to: "/settings/integrations",
      label: "Open integrations",
    });
  });

  it("drops unsafe links and backfills timelines for pre-timeline rows", async () => {
    localStorage.setItem(
      NOTIFICATION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        nextId: 3,
        lastReadId: 0,
        items: [
          {
            id: 2,
            at: 2_000,
            message: "bad link",
            tone: "info",
            link: { to: "javascript:alert(1)", label: "x" },
            events: [{ at: 2_000, kind: "created" }],
          },
          { id: 1, at: 1_000, message: "legacy row", tone: "info" },
        ],
      }),
    );

    vi.resetModules();
    const fresh = await import("./notificationStore");
    const [newest, oldest] = fresh.getNotificationsSnapshot();

    expect(newest.link).toBeUndefined();
    expect(oldest.events).toEqual([{ at: 1_000, kind: "created" }]);
  });

  it("removes one entry or clears only its history", () => {
    pushNotification({ message: "older", tone: "info" });
    pushNotification({ message: "newer", tone: "warning" });
    const target = getNotificationsSnapshot()[0];

    clearNotificationHistory(target.id);
    expect(getNotificationsSnapshot()[0].events).toEqual([]);
    expect(getNotificationsSnapshot()).toHaveLength(2);

    removeNotification(target.id);
    expect(getNotificationsSnapshot().map((item) => item.message)).toEqual([
      "older",
    ]);
  });
});
