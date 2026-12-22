/**
 * Native notification + badge integration.
 *
 * - Desktop notifications use Electron's `Notification` (guarded by
 *   `Notification.isSupported()`). Nothing is revealed or focused until the
 *   user explicitly clicks a notification; only then do we route the main
 *   window and reveal it.
 * - Unread badges use `app.setBadgeCount` where the platform supports it
 *   (macOS/Linux), a Windows taskbar overlay icon via `setOverlayIcon`, and
 *   the tray tooltip's additive unread suffix.
 */
import { Notification, app, nativeImage, type NativeImage } from "electron";
import zlib from "node:zlib";
import { emitTo } from "../ipc";
import { getMainWindow, revealMainWindow } from "../surfaces/mainWindow";
import { setTrayUnreadCount } from "../surfaces/tray";

const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 500;
const MAX_ROUTE_LENGTH = 512;
const MAX_ACTIVE_NOTIFICATIONS = 32;

/** Keep references so Chromium does not GC a notification before its click fires. */
const activeNotifications = new Set<Notification>();

function cleanText(value: unknown, maxLength: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed || fallback;
}

/** App-relative route (query allowed), same guard as `popout_open_main_at`. */
function sanitizeRoute(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > MAX_ROUTE_LENGTH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (/[\s#\\\u0000-\u001f]/.test(raw)) return null;
  return raw;
}

function rememberNotification(notification: Notification): void {
  activeNotifications.add(notification);
  while (activeNotifications.size > MAX_ACTIVE_NOTIFICATIONS) {
    const oldest = activeNotifications.values().next().value as Notification | undefined;
    if (!oldest) break;
    activeNotifications.delete(oldest);
  }
}

export interface ShowDesktopNotificationArgs {
  title?: unknown;
  body?: unknown;
  silent?: unknown;
  route?: unknown;
}

/**
 * Show one native desktop notification. Returns false when the platform does
 * not support notifications (or Electron rejects the request).
 */
export function showDesktopNotification(args: ShowDesktopNotificationArgs): boolean {
  try {
    if (typeof Notification?.isSupported !== "function" || !Notification.isSupported()) {
      return false;
    }
    const title = cleanText(args.title, MAX_TITLE_LENGTH, "GameIndex");
    const body = cleanText(args.body, MAX_BODY_LENGTH, "");
    if (!body) return false;
    const route = sanitizeRoute(args.route);
    const notification = new Notification({
      title,
      body,
      silent: args.silent !== false,
    });
    rememberNotification(notification);
    const release = () => {
      activeNotifications.delete(notification);
    };
    notification.on("click", () => {
      release();
      try {
        const win = getMainWindow();
        if (route) emitTo(win, "notification:navigate", route);
        // Explicit user click on the OS notification: reveal + focus is expected.
        revealMainWindow();
      } catch (error) {
        console.warn("[notifications] click handling failed:", error);
      }
    });
    notification.on("close", release);
    notification.on("failed", release);
    notification.show();
    return true;
  } catch (error) {
    console.warn("[notifications] could not show desktop notification:", error);
    return false;
  }
}

/* ── Overlay icon (generated 16×16 red dot PNG) ───────────────────── */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

/** Encode a small anti-aliased red disc as a PNG without external deps. */
function buildRedDotPng(size = 16): Buffer {
  const radius = size * 0.42;
  const inner = radius - 1.2;
  const center = (size - 1) / 2;
  const rowLength = 1 + size * 4;
  const raw = Buffer.alloc(rowLength * size);

  for (let y = 0; y < size; y++) {
    const rowStart = y * rowLength;
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const alpha = Math.max(0, Math.min(1, (radius - distance) / Math.max(0.001, radius - inner)));
      const offset = rowStart + 1 + x * 4;
      raw[offset] = 229;
      raw[offset + 1] = 72;
      raw[offset + 2] = 77;
      raw[offset + 3] = Math.round(alpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

let defaultOverlayIcon: NativeImage | null = null;

function getDefaultOverlayIcon(): NativeImage {
  if (!defaultOverlayIcon || defaultOverlayIcon.isEmpty()) {
    defaultOverlayIcon = nativeImage.createFromBuffer(buildRedDotPng(16));
  }
  return defaultOverlayIcon;
}

function resolveOverlayIcon(iconDataUrl: unknown): NativeImage {
  if (typeof iconDataUrl === "string" && iconDataUrl.startsWith("data:image/")) {
    try {
      const custom = nativeImage.createFromDataURL(iconDataUrl);
      if (!custom.isEmpty()) return custom;
    } catch {
      /* malformed data URL — fall back to the generated dot */
    }
  }
  return getDefaultOverlayIcon();
}

function normalizeBadgeCount(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.min(99999, Math.floor(numeric)));
}

export interface NotificationBadgeResult {
  count: number;
  /** Windows taskbar overlay icon updated. */
  overlay: boolean;
  /** `app.setBadgeCount` accepted the update. */
  badge: boolean;
}

/**
 * Update the unread badge across every supported surface:
 *  - `app.setBadgeCount(count)` (macOS dock / Linux launchers)
 *  - Windows taskbar overlay icon (`setOverlayIcon`), cleared at 0
 *  - tray tooltip unread suffix
 */
export function setNotificationBadge(args: {
  count?: unknown;
  iconDataUrl?: unknown;
}): NotificationBadgeResult {
  const count = normalizeBadgeCount(args.count);
  let overlay = false;
  let badge = false;

  const win = getMainWindow();
  if (process.platform === "win32" && win && !win.isDestroyed()) {
    try {
      if (count > 0) {
        win.setOverlayIcon(resolveOverlayIcon(args.iconDataUrl), `${count} unread notifications`);
      } else {
        win.setOverlayIcon(null, "");
      }
      overlay = true;
    } catch (error) {
      console.warn("[notifications] setOverlayIcon failed:", error);
    }
  }

  if (typeof app.setBadgeCount === "function") {
    try {
      badge = app.setBadgeCount(count);
    } catch {
      badge = false;
    }
  }

  try {
    setTrayUnreadCount(count);
  } catch {
    /* tray may not be available in headless/test runs */
  }

  return { count, overlay, badge };
}
