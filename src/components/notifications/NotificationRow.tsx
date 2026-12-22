import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Bell,
  Clock,
  ExternalLink,
  Pin,
  PinOff,
  Radio,
  Terminal,
  X,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import {
  areaLabel,
  formatEntryDateTime,
  notificationIsSnoozed,
  notificationRelativeTime,
} from "../../utils/entryDetail";
import {
  markNotificationRead,
  pinNotification,
  removeNotification,
  snoozeNotification,
  type AppNotification,
  type NotificationAction,
  type NotificationActionKind,
} from "../../state/notificationStore";

const SNOOZE_15M_MS = 15 * 60_000;
const SNOOZE_1H_MS = 60 * 60_000;
const SNOOZE_TOMORROW_MS = 24 * 60 * 60_000;

const EMPTY_ACTIONS: NotificationAction[] = [];

/** Show at most this many persisted action buttons inline; the ledger has all. */
export const MAX_INLINE_NOTIFICATION_ACTIONS = 2;

export interface NotificationRowProps {
  notification: AppNotification;
  /** Current clock (Unix ms) used for relative times and snooze due checks. */
  now: number;
  /** Active UI locale for absolute date/time formatting. */
  locale: string;
  /** Dispatch a persisted route/command/event action. */
  onRunAction: (action: NotificationAction) => void;
}

interface SnoozeMenuPosition {
  top: number;
  right: number;
}

/** Small kind glyph shared by row buttons and ledger entries. */
export function notificationActionIcon(kind: NotificationActionKind): ReactNode {
  if (kind === "route") return <ExternalLink size={11} aria-hidden="true" />;
  if (kind === "command") return <Terminal size={11} aria-hidden="true" />;
  return <Radio size={11} aria-hidden="true" />;
}

function NotificationRowBase({
  notification,
  now,
  locale,
  onRunAction,
}: NotificationRowProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const [menuPos, setMenuPos] = useState<SnoozeMenuPosition | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const snoozeButtonRef = useRef<HTMLButtonElement>(null);

  const read = notification.read === true;
  const pinned = notification.pinned === true;
  const occurrences = notification.occurrences ?? 1;
  const isSnoozed = notificationIsSnoozed(notification, now);
  const isoTime = useMemo(
    () => new Date(notification.at).toISOString(),
    [notification.at],
  );
  const exactTime = useMemo(
    () => formatEntryDateTime(notification.at, locale),
    [notification.at, locale],
  );
  const relativeTime = notificationRelativeTime(notification.at, now, t);
  const notificationActions = notification.actions ?? EMPTY_ACTIONS;
  const visibleActions =
    notificationActions.length > MAX_INLINE_NOTIFICATION_ACTIONS
      ? notificationActions.slice(0, MAX_INLINE_NOTIFICATION_ACTIONS)
      : notificationActions;

  const closeMenu = useCallback(() => setMenuPos(null), []);

  useEffect(() => {
    if (!menuPos) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        menuRef.current?.contains(target) ||
        snoozeButtonRef.current?.contains(target)
      ) {
        return;
      }
      setMenuPos(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Close only the menu; the panel's own Escape handler stays untouched.
      event.stopPropagation();
      setMenuPos(null);
      snoozeButtonRef.current?.focus();
    };
    // The menu is portaled to the body and positioned with fixed coordinates,
    // so any scroll/resize can leave it detached from its trigger.
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
    };
  }, [menuPos, closeMenu]);

  const toggleSnoozeMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (menuPos) {
      setMenuPos(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const estimatedHeight = (isSnoozed ? 4 : 3) * 32 + 10;
    const openUp =
      rect.bottom + estimatedHeight + 8 > window.innerHeight &&
      rect.top - estimatedHeight - 8 > 0;
    setMenuPos({
      top: openUp
        ? Math.max(8, rect.top - estimatedHeight - 4)
        : rect.bottom + 4,
      right: Math.max(8, window.innerWidth - rect.right),
    });
  };

  const applySnooze = (delayMs: number | null) => {
    if (delayMs === null) {
      snoozeNotification(notification.id, null);
      showToast(t("notifications.unsnoozedToast"), "success");
    } else {
      snoozeNotification(notification.id, Date.now() + delayMs);
      showToast(t("notifications.snoozedToast"), "success");
    }
    setMenuPos(null);
  };

  const snoozeBadgeTime = useMemo(
    () =>
      isSnoozed && typeof notification.snoozedUntil === "number"
        ? formatEntryDateTime(notification.snoozedUntil, locale)
        : null,
    [isSnoozed, notification.snoozedUntil, locale],
  );

  return (
    <li
      className="notifications-panel__item notifications-panel__item--notification"
      data-tone={notification.tone}
      data-read={read ? "true" : "false"}
      data-pinned={pinned ? "true" : undefined}
      data-snoozed={isSnoozed ? "true" : undefined}
    >
      <span className="notifications-panel__tone" aria-hidden="true" />
      <div className="notifications-panel__body">
        <div className="notifications-panel__message-line">
          <button
            type="button"
            className="notifications-panel__read-toggle"
            aria-label={read ? t("notifications.markUnread") : t("notifications.markRead")}
            aria-pressed={!read}
            title={read ? t("notifications.markUnread") : t("notifications.markRead")}
            onClick={() => markNotificationRead(notification.id, !read)}
          >
            <span className="notifications-panel__unread-dot" aria-hidden="true" />
          </button>
          <p className="notifications-panel__message">{notification.message}</p>
          {occurrences > 1 && (
            <span
              className="notifications-panel__occurrences"
              title={t("notifications.occurrences", { count: occurrences })}
            >
              ×{occurrences}
            </span>
          )}
        </div>

        <div className="notifications-panel__meta">
          <span className="notifications-panel__area">
            {areaLabel(notification.area, t)}
          </span>
          <span aria-hidden="true">·</span>
          <time
            className="notifications-panel__time"
            dateTime={isoTime}
            title={exactTime}
          >
            {relativeTime}
          </time>
          {snoozeBadgeTime && (
            <span className="notifications-panel__snoozed-badge">
              <Bell size={10} aria-hidden="true" />
              {t("notifications.snoozedBadge", { time: snoozeBadgeTime })}
            </span>
          )}
        </div>

        {visibleActions.length > 0 && (
          <div className="notifications-panel__actions">
            {visibleActions.map((action) => (
              <button
                key={action.id}
                type="button"
                className="notifications-panel__action"
                onClick={() => onRunAction(action)}
              >
                {notificationActionIcon(action.kind)}
                {action.label}
              </button>
            ))}
          </div>
        )}

        <div className="notifications-panel__row-actions">
          <button
            type="button"
            className={`notifications-panel__icon-btn${
              pinned ? " is-active" : ""
            }`}
            aria-label={pinned ? t("notifications.unpin") : t("notifications.pin")}
            aria-pressed={pinned}
            title={pinned ? t("notifications.unpin") : t("notifications.pin")}
            onClick={() => pinNotification(notification.id, !pinned)}
          >
            {pinned ? (
              <PinOff size={12} aria-hidden="true" />
            ) : (
              <Pin size={12} aria-hidden="true" />
            )}
          </button>
          <button
            ref={snoozeButtonRef}
            type="button"
            className="notifications-panel__icon-btn"
            aria-label={t("notifications.snooze")}
            aria-haspopup="menu"
            aria-expanded={menuPos !== null}
            title={t("notifications.snooze")}
            onClick={toggleSnoozeMenu}
          >
            <Clock size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="notifications-panel__icon-btn notifications-panel__icon-btn--danger"
            aria-label={t("entryDetail.dismiss")}
            title={t("entryDetail.dismiss")}
            onClick={() => removeNotification(notification.id)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {menuPos &&
        createPortal(
          <div
            ref={menuRef}
            className="notifications-snooze-menu"
            style={{ top: menuPos.top, right: menuPos.right }}
            role="menu"
            aria-label={t("notifications.snooze")}
          >
            <button
              type="button"
              role="menuitem"
              className="notifications-snooze-menu__item"
              onClick={() => applySnooze(SNOOZE_15M_MS)}
            >
              <Clock size={12} aria-hidden="true" />
              {t("notifications.snooze15m")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="notifications-snooze-menu__item"
              onClick={() => applySnooze(SNOOZE_1H_MS)}
            >
              <Clock size={12} aria-hidden="true" />
              {t("notifications.snooze1h")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="notifications-snooze-menu__item"
              onClick={() => applySnooze(SNOOZE_TOMORROW_MS)}
            >
              <Clock size={12} aria-hidden="true" />
              {t("notifications.snoozeTomorrow")}
            </button>
            {isSnoozed && (
              <button
                type="button"
                role="menuitem"
                className="notifications-snooze-menu__item"
                onClick={() => applySnooze(null)}
              >
                <Bell size={12} aria-hidden="true" />
                {t("notifications.unsnooze")}
              </button>
            )}
          </div>,
          document.body,
        )}
    </li>
  );
}

export const NotificationRow = memo(NotificationRowBase);
export default NotificationRow;
