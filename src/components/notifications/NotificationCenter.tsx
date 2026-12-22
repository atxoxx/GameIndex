import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlarmClock,
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Copy,
  Eraser,
  ExternalLink,
  List,
  Pin,
  PinOff,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { playTabSound } from "../../utils/soundEffects";
import {
  areaLabel,
  notificationCopyText,
  notificationDayBucket,
  notificationFacts,
  notificationIsSnoozed,
  notificationTimeline,
  toneLabel,
  type NotificationDayBucket,
} from "../../utils/entryDetail";
import {
  clearNotificationHistory,
  clearNotifications,
  clearNotificationsByArea,
  exportNotifications,
  markAllRead,
  markNotificationRead,
  pinNotification,
  removeNotification,
  snoozeNotification,
  useNotifications,
  useUnreadNotificationCount,
  type AppNotification,
  type NotificationAction,
} from "../../state/notificationStore";
import {
  EntryLedgerModal,
  type EntryLedgerAction,
  type EntryLedgerEntry,
} from "./EntryLedgerModal";
import { NotificationRow, notificationActionIcon } from "./NotificationRow";

/** Relative timestamps refresh at most this often while the panel is open. */
const CLOCK_TICK_MS = 30_000;
/** Largest delay `setTimeout` accepts without overflowing to an immediate tick. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** Untagged rows and the "general" producer area share one "General" chip. */
function canonicalAreaKey(area: string | undefined): string {
  return !area || area === "general" ? "" : area;
}

const EMPTY_LEDGER_ENTRIES: EntryLedgerEntry[] = [];
const EMPTY_AREAS: string[] = [];
const EMPTY_GROUPS: NotificationGroup[] = [];
const EMPTY_FILTERED: FilteredNotifications = {
  active: [],
  snoozed: [],
  snoozedTotalCount: 0,
};

interface FilteredNotifications {
  active: AppNotification[];
  snoozed: AppNotification[];
  /** Every currently-snoozed entry, ignoring filters (for the indicator). */
  snoozedTotalCount: number;
}

interface NotificationGroup {
  key: "pinned" | NotificationDayBucket;
  label: string;
  items: AppNotification[];
}

/**
 * Bell + dropdown for the persistent notification log.
 *
 * Mounted next to the search trigger. The panel is a plain absolutely
 * positioned dropdown inside the top nav (same pattern as the compact "More"
 * menu) so it needs no portal positioning. Opening is explicit about read
 * state: entries stay unread until the user toggles a row or presses "Mark all
 * read". Escape closes it and returns focus to the bell, while an outside click
 * closes without stealing focus from whatever the user clicked.
 *
 * The header's global "Details" button opens the ledger dialog, where every
 * entry is listed with its facts, repeat timeline, persisted quick actions and
 * per-entry actions.
 */
export default function NotificationCenter() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const copyToClipboard = useCopyToClipboard();
  const navigate = useNavigate();
  const notifications = useNotifications();
  const unreadCount = useUnreadNotificationCount();
  const [open, setOpen] = useState(false);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [areaFilter, setAreaFilter] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // The ledger is portaled outside the panel; its clicks are not "outside".
  const ledgerOpenRef = useRef(false);
  ledgerOpenRef.current = ledgerOpen;

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    setLedgerOpen(false);
    buttonRef.current?.focus();
  }, []);

  const closeLedger = useCallback(() => setLedgerOpen(false), []);

  const toggle = () => {
    if (!open) {
      setNow(Date.now());
      playTabSound();
    } else {
      setLedgerOpen(false);
    }
    setOpen((current) => !current);
  };

  useEffect(() => {
    if (!open) return;

    // Move focus into the panel so Tab/Escape behave predictably from the
    // first key press.
    panelRef.current?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (ledgerOpenRef.current) return;
      // The ledger backdrop closes the ledger on mousedown itself, which
      // flips the ref before this listener runs — its clicks still are not
      // "outside" clicks for the panel. Snooze menus are portaled to the body
      // for the same reason the panel clips them otherwise.
      if (
        (event.target as Element | null)?.closest?.(
          ".ui-drawer, .notifications-snooze-menu",
        )
      ) {
        return;
      }
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeAndRestoreFocus();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;

      const focusable = panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey) {
        if (document.activeElement === first || document.activeElement === panel) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closeAndRestoreFocus]);

  // Clock ticker only while the panel (or its ledger) is visible. Kept in its
  // own effect so store changes do not reset the tick and the effect never
  // writes `now` itself (which would re-trigger the effect every render).
  useEffect(() => {
    if (!open && !ledgerOpen) return;
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [open, ledgerOpen]);

  // Wake exactly when the next snoozed entry comes due while visible.
  useEffect(() => {
    if (!open && !ledgerOpen) return;
    const current = Date.now();
    let delay = Infinity;
    for (const item of notifications) {
      if (typeof item.snoozedUntil === "number" && item.snoozedUntil > current) {
        delay = Math.min(delay, item.snoozedUntil - current);
      }
    }
    if (!Number.isFinite(delay)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Math.min(delay, MAX_TIMEOUT_MS)),
    );
    return () => window.clearTimeout(timer);
  }, [open, ledgerOpen, notifications, now]);

  const runAction = useCallback(
    (action: NotificationAction) => {
      if (action.kind === "route") {
        // Only route actions navigate and close the panel.
        setOpen(false);
        setLedgerOpen(false);
        navigate(action.target);
        return;
      }
      if (action.kind === "command") {
        const fail = () => showToast(t("notifications.actionFailed"), "error");
        try {
          void Promise.resolve(invoke(action.target)).catch(fail);
        } catch {
          fail();
        }
        return;
      }
      window.dispatchEvent(
        new CustomEvent("gameindex:notification-action", {
          detail: { actionId: action.id, target: action.target },
        }),
      );
    },
    [navigate, showToast, t],
  );

  const areaKeys = useMemo(() => {
    if (!open) return EMPTY_AREAS;
    const keys = new Set<string>();
    for (const notification of notifications) {
      keys.add(canonicalAreaKey(notification.area));
    }
    return Array.from(keys).sort((a, b) => {
      const left = areaLabel(a || undefined, t);
      const right = areaLabel(b || undefined, t);
      return left.localeCompare(right, language) || a.localeCompare(b);
    });
  }, [open, notifications, t, language]);

  // A filter pointing at an area that no longer exists would strand the panel
  // on an empty list; fall back to "All" instead.
  useEffect(() => {
    if (!open || areaFilter === null) return;
    if (!areaKeys.includes(areaFilter)) setAreaFilter(null);
  }, [open, areaFilter, areaKeys]);

  const normalizedSearch = search.trim().toLowerCase();

  const filtered = useMemo<FilteredNotifications>(() => {
    if (!open) return EMPTY_FILTERED;
    const matches = (item: AppNotification) => {
      if (areaFilter !== null && canonicalAreaKey(item.area) !== areaFilter) {
        return false;
      }
      if (unreadOnly && item.read === true) return false;
      if (normalizedSearch) {
        const haystack = [
          item.message,
          item.detail ?? "",
          item.area ?? "",
          areaLabel(item.area, t),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(normalizedSearch)) return false;
      }
      return true;
    };

    const active: AppNotification[] = [];
    const snoozed: AppNotification[] = [];
    let snoozedTotalCount = 0;
    for (const item of notifications) {
      const isSnoozed = notificationIsSnoozed(item, now);
      if (isSnoozed) snoozedTotalCount += 1;
      if (!matches(item)) continue;
      if (isSnoozed) snoozed.push(item);
      else active.push(item);
    }
    return { active, snoozed, snoozedTotalCount };
  }, [
    open,
    notifications,
    areaFilter,
    unreadOnly,
    normalizedSearch,
    now,
    t,
  ]);

  // Pinned entries get their own section first; the rest stay grouped by
  // calendar day. Groups are only built while the panel is open.
  const groups = useMemo<NotificationGroup[]>(() => {
    if (!open) return EMPTY_GROUPS;
    const pinned: AppNotification[] = [];
    const buckets: Record<NotificationDayBucket, AppNotification[]> = {
      today: [],
      yesterday: [],
      earlier: [],
    };
    for (const item of filtered.active) {
      if (item.pinned === true) pinned.push(item);
      else buckets[notificationDayBucket(item.at, now)].push(item);
    }
    const result: NotificationGroup[] = [];
    if (pinned.length > 0) {
      result.push({
        key: "pinned",
        label: t("notifications.groupPinned"),
        items: pinned,
      });
    }
    if (buckets.today.length > 0) {
      result.push({
        key: "today",
        label: t("notifications.groupToday"),
        items: buckets.today,
      });
    }
    if (buckets.yesterday.length > 0) {
      result.push({
        key: "yesterday",
        label: t("notifications.groupYesterday"),
        items: buckets.yesterday,
      });
    }
    if (buckets.earlier.length > 0) {
      result.push({
        key: "earlier",
        label: t("notifications.groupEarlier"),
        items: buckets.earlier,
      });
    }
    return result;
  }, [open, filtered, now, t]);

  const emptyMessage = useMemo(() => {
    if (!open) return "";
    if (notifications.length === 0) return t("notifications.empty");
    if (normalizedSearch) return t("notifications.emptySearch");
    if (unreadOnly) return t("notifications.emptyUnread");
    if (areaFilter !== null) return t("notifications.emptyArea");
    if (filtered.snoozed.length > 0) return t("notifications.emptyAllSnoozed");
    return t("notifications.emptyFiltered");
  }, [
    open,
    notifications.length,
    normalizedSearch,
    unreadOnly,
    areaFilter,
    filtered.snoozed.length,
    t,
  ]);

  const handleClearArea = () => {
    if (areaFilter === null) return;
    const label = areaLabel(areaFilter || undefined, t);
    clearNotificationsByArea(areaFilter === "" ? undefined : areaFilter);
    setAreaFilter(null);
    showToast(t("notifications.areaCleared", { area: label }), "success");
  };

  const ariaLabel =
    unreadCount > 0
      ? t("notifications.unread", { count: unreadCount })
      : t("notifications.open");

  // Built only while the ledger is open: this centre re-renders on every store
  // update, and mapping every entry (facts, timeline, action icons) for a
  // closed dialog is waste.
  const ledgerEntries: EntryLedgerEntry[] = useMemo(() => {
    if (!ledgerOpen) return EMPTY_LEDGER_ENTRIES;
    return notifications.map((notification) => {
      const link = notification.link;
      const read = notification.read === true;
      const pinned = notification.pinned === true;
      const snoozed = notificationIsSnoozed(notification, now);
      const actions: EntryLedgerAction[] = [
        {
          key: "copy",
          label: t("entryDetail.copy"),
          icon: <Copy size={12} aria-hidden="true" />,
          onClick: () => {
            void copyToClipboard(notificationCopyText(notification, t, language));
          },
        },
      ];

      if (link) {
        actions.push({
          key: "open",
          label: link.label,
          icon: <ExternalLink size={12} aria-hidden="true" />,
          onClick: () => {
            setLedgerOpen(false);
            setOpen(false);
            navigate(link.to);
          },
        });
      }

      for (const action of notification.actions ?? []) {
        actions.push({
          key: `action:${action.id}`,
          label: action.label,
          icon: notificationActionIcon(action.kind),
          onClick: () => runAction(action),
        });
      }

      actions.push(
        {
          key: "toggle-read",
          label: read ? t("notifications.markUnread") : t("notifications.markRead"),
          icon: read ? (
            <Bell size={12} aria-hidden="true" />
          ) : (
            <Check size={12} aria-hidden="true" />
          ),
          onClick: () => markNotificationRead(notification.id, !read),
        },
        {
          key: "toggle-pin",
          label: pinned ? t("notifications.unpin") : t("notifications.pin"),
          icon: pinned ? (
            <PinOff size={12} aria-hidden="true" />
          ) : (
            <Pin size={12} aria-hidden="true" />
          ),
          onClick: () => pinNotification(notification.id, !pinned),
        },
      );

      if (snoozed) {
        actions.push({
          key: "unsnooze",
          label: t("notifications.unsnooze"),
          icon: <AlarmClock size={12} aria-hidden="true" />,
          onClick: () => {
            snoozeNotification(notification.id, null);
            showToast(t("notifications.unsnoozedToast"), "success");
          },
        });
      }

      actions.push(
        {
          key: "clear-history",
          label: t("entryDetail.clearHistory"),
          icon: <Eraser size={12} aria-hidden="true" />,
          onClick: () => {
            clearNotificationHistory(notification.id);
            showToast(t("entryDetail.historyCleared"), "success");
          },
          disabled: (notification.events?.length ?? 0) === 0,
        },
        {
          key: "dismiss",
          label: t("entryDetail.dismiss"),
          icon: <Trash2 size={12} aria-hidden="true" />,
          variant: "danger",
          onClick: () => removeNotification(notification.id),
        },
      );

      return {
        id: String(notification.id),
        eyebrow: areaLabel(notification.area, t),
        title: notification.message,
        description: notification.detail,
        tone: notification.tone,
        toneLabel: toneLabel(notification.tone, t),
        facts: notificationFacts(notification, t, language),
        timeline: notificationTimeline(notification, t),
        actions,
      };
    });
  }, [
    ledgerOpen,
    notifications,
    now,
    t,
    language,
    copyToClipboard,
    navigate,
    showToast,
    runAction,
  ]);

  return (
    <div
      ref={containerRef}
      className={`topnav-notifications${open ? " is-open" : ""}`}
    >
      <button
        ref={buttonRef}
        type="button"
        className="topnav-btn topnav-notifications__trigger"
        onClick={toggle}
        aria-label={ariaLabel}
        title={t("notifications.open")}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
      >
        <Bell aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="topnav-notifications__badge" aria-hidden="true">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          className="notifications-panel"
          role="dialog"
          aria-label={t("notifications.title")}
          tabIndex={-1}
        >
          <div className="notifications-panel__header">
            <h2 className="notifications-panel__title">{t("notifications.title")}</h2>
            <div className="notifications-panel__header-actions">
              <button
                type="button"
                className="notifications-panel__clear"
                onClick={() => setLedgerOpen(true)}
                disabled={notifications.length === 0}
              >
                <List size={13} aria-hidden="true" />
                {t("entryDetail.details")}
              </button>
              <button
                type="button"
                className="notifications-panel__clear notifications-panel__clear--icon"
                onClick={markAllRead}
                disabled={unreadCount === 0}
                aria-label={t("notifications.markAllRead")}
                title={t("notifications.markAllRead")}
              >
                <CheckCheck size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="notifications-panel__clear notifications-panel__clear--icon"
                onClick={() => {
                  void copyToClipboard(exportNotifications());
                }}
                disabled={notifications.length === 0}
                aria-label={t("notifications.export")}
                title={t("notifications.export")}
              >
                <Copy size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="notifications-panel__clear"
                onClick={clearNotifications}
                disabled={notifications.length === 0}
              >
                <Trash2 size={13} aria-hidden="true" />
                {t("notifications.clear")}
              </button>
            </div>
          </div>

          {notifications.length > 0 && (
            <div className="notifications-panel__filters">
              <div className="notifications-panel__search-row">
                <div className="notifications-panel__search">
                  <Search
                    size={13}
                    aria-hidden="true"
                    className="notifications-panel__search-icon"
                  />
                  <input
                    type="search"
                    className="notifications-panel__search-input"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t("notifications.searchPlaceholder")}
                    aria-label={t("notifications.searchLabel")}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  {search && (
                    <button
                      type="button"
                      className="notifications-panel__search-clear"
                      aria-label={t("notifications.clearSearch")}
                      title={t("notifications.clearSearch")}
                      onClick={() => setSearch("")}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="notifications-panel__unread-filter"
                  aria-pressed={unreadOnly}
                  onClick={() => setUnreadOnly((current) => !current)}
                >
                  <span className="notifications-panel__unread-dot" aria-hidden="true" />
                  {t("notifications.filterUnread")}
                </button>
              </div>

              <div
                className="notifications-panel__chips"
                role="group"
                aria-label={t("notifications.filterArea")}
              >
                <button
                  type="button"
                  className="notifications-panel__chip"
                  aria-pressed={areaFilter === null}
                  onClick={() => setAreaFilter(null)}
                >
                  {t("notifications.filterAll")}
                </button>
                {areaKeys.map((areaKey) => (
                  <button
                    key={areaKey || "__general"}
                    type="button"
                    className="notifications-panel__chip"
                    aria-pressed={areaFilter === areaKey}
                    onClick={() => setAreaFilter(areaKey)}
                  >
                    {areaLabel(areaKey || undefined, t)}
                  </button>
                ))}
                {areaFilter !== null && (
                  <button
                    type="button"
                    className="notifications-panel__chip notifications-panel__chip--danger"
                    onClick={handleClearArea}
                    title={t("notifications.clearArea", {
                      area: areaLabel(areaFilter || undefined, t),
                    })}
                    aria-label={t("notifications.clearArea", {
                      area: areaLabel(areaFilter || undefined, t),
                    })}
                  >
                    <Trash2 size={11} aria-hidden="true" />
                    {t("notifications.clearArea", {
                      area: areaLabel(areaFilter || undefined, t),
                    })}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="notifications-panel__scroll">
            {filtered.active.length === 0 ? (
              <p className="notifications-panel__empty">{emptyMessage}</p>
            ) : (
              <div className="notifications-panel__groups">
                {groups.map((group) => (
                  <section
                    key={group.key}
                    className="notifications-group"
                    aria-label={group.label}
                  >
                    <h3 className="notifications-group__label">{group.label}</h3>
                    <ul className="notifications-panel__list notifications-panel__list--grouped">
                      {group.items.map((notification) => (
                        <NotificationRow
                          key={notification.id}
                          notification={notification}
                          now={now}
                          locale={language}
                          onRunAction={runAction}
                        />
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}

            {filtered.snoozedTotalCount > 0 && (
              <section className="notifications-panel__snoozed">
                <button
                  type="button"
                  className="notifications-panel__snoozed-toggle"
                  aria-expanded={showSnoozed}
                  onClick={() => setShowSnoozed((current) => !current)}
                >
                  {showSnoozed ? (
                    <ChevronDown size={12} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={12} aria-hidden="true" />
                  )}
                  <AlarmClock size={12} aria-hidden="true" />
                  {t("notifications.snoozedCount", {
                    count: filtered.snoozedTotalCount,
                  })}
                </button>
                {showSnoozed &&
                  (filtered.snoozed.length === 0 ? (
                    <p className="notifications-panel__empty notifications-panel__empty--snoozed">
                      {t("notifications.emptyFiltered")}
                    </p>
                  ) : (
                    <ul className="notifications-panel__list notifications-panel__list--grouped">
                      {filtered.snoozed.map((notification) => (
                        <NotificationRow
                          key={notification.id}
                          notification={notification}
                          now={now}
                          locale={language}
                          onRunAction={runAction}
                        />
                      ))}
                    </ul>
                  ))}
              </section>
            )}
          </div>
        </div>
      )}

      <EntryLedgerModal
        open={ledgerOpen}
        onClose={closeLedger}
        title={t("entryDetail.notificationTitle")}
        entries={ledgerEntries}
        emptyLabel={t("notifications.empty")}
      />
    </div>
  );
}
