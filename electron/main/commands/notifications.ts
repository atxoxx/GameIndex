/**
 * Native desktop notification + unread-badge commands exposed to the renderer.
 *
 * `show_test_notification` (diagnostics tab) remains for the legacy test
 * button; the notification bridge and Settings → Notifications use these
 * commands so click routing and badge updates go through one implementation.
 */
import { registerCommands, type CommandHandler } from "../ipc";
import {
  setNotificationBadge,
  showDesktopNotification,
} from "../features/notifications";

const notificationCommands: Record<string, CommandHandler> = {
  /** Show one native desktop notification. Args: title, body, silent?, route?. */
  show_desktop_notification: (args) =>
    showDesktopNotification({
      title: args.title,
      body: args.body,
      silent: args.silent,
      route: args.route,
    }),

  /** Update unread badges. Args: count, optional iconDataUrl (data:image/...). */
  set_notification_badge: (args) =>
    setNotificationBadge({
      count: args.count,
      iconDataUrl: args.iconDataUrl ?? args.icon_data_url,
    }),
};

export function registerNotificationCommands(): void {
  registerCommands(notificationCommands, { override: true });
}
