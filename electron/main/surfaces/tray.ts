/**
 * System tray + close-to-tray support.
 *
 * Menu shape (ported from `src-tauri/src/tray.rs`):
 *
 *   Status line (disabled): "GameIndex — idle" / "Playing: <name>" /
 *     "Recording mm:ss" / "Recording paused mm:ss" / "Replay buffer armed"
 *   ─────────────
 *   Stop recording / Save replay / Stop replay buffer  (only while capturing)
 *   Show GameIndex / Hide to tray
 *   ─────────────
 *   Library · Store · Activity · Friends · Mods · Settings · Downloads
 *   ─────────────
 *   Quit GameIndex
 *
 * Labels arrive from the renderer as the `tray-strings` event
 * (`src/hooks/useTrayStrings.ts`) whenever the UI language changes; English
 * defaults apply until the first emission. Navigation items emit `navigate`
 * with `{ path }`, which `src/hooks/useTrayNavigation.ts` routes.
 *
 * Left-clicking the icon reveals the window; the context menu is the
 * right-click action (Discord/Steam behaviour).
 *
 * Not ported: the Recent Games and Downloads submenus. They are built from the
 * library database and the live download queue, neither of which the Electron
 * main process has yet; adding them later only means extending `buildMenu`.
 */
import { Menu, Tray, app, nativeImage, type MenuItemConstructorOptions } from "electron";
import path from "node:path";
import { emit, onEvent } from "../ipc";
import { getAppSetting, setAppSetting } from "../state/appSettings";
import { markQuitting } from "../quitState";
import { allowMainWindowClose, getMainWindow, revealMainWindow } from "./mainWindow";
import {
  captureStatusText,
  idleCaptureState,
  isCountdownState,
  normalizeCaptureState,
  stateAllowsActions,
  type CaptureTrayState,
} from "./trayCapture";

/** Every user-facing tray string, as emitted by the renderer. */
interface TrayStrings {
  idle: string;
  playing: string;
  show: string;
  hide: string;
  quit: string;
  recent: string;
  noRecent: string;
  downloads: string;
  downloadsActive: string;
  noDownloads: string;
  downloadRow: string;
  downloadStarting: string;
  openDownloads: string;
  library: string;
  store: string;
  activity: string;
  friends: string;
  mods: string;
  settings: string;
  /**
   * Capture labels. Optional so a renderer that does not send them yet keeps
   * working with the English defaults below.
   */
  recording?: string;
  recordingPaused?: string;
  replayArmed?: string;
  stopRecording?: string;
  saveReplay?: string;
  stopReplay?: string;
}

/** English fallback in effect until the renderer's first `tray-strings`. */
const DEFAULT_STRINGS: Required<TrayStrings> = {
  idle: "GameIndex — idle",
  playing: "Playing: {game}",
  show: "Show GameIndex",
  hide: "Hide to tray",
  quit: "Quit GameIndex",
  recent: "Recent Games",
  noRecent: "No recent games",
  downloads: "Downloads",
  downloadsActive: "Downloads: {count} active",
  noDownloads: "No active downloads",
  downloadRow: "{name} — {pct}% ({downloaded} / {total})",
  downloadStarting: "{name} — starting…",
  openDownloads: "Open Downloads",
  library: "Library",
  store: "Store",
  activity: "Activity",
  friends: "Friends",
  mods: "Mods",
  settings: "Settings",
  recording: "Recording {time}",
  recordingPaused: "Recording paused {time}",
  replayArmed: "Replay buffer armed",
  stopRecording: "Stop recording",
  saveReplay: "Save replay",
  stopReplay: "Stop replay buffer",
};

/** Capture action labels, keyed by the controller function they run. */
type CaptureActionKey = "stopRecording" | "saveReplay" | "stopReplay";

/** Pages the tray can route to (`useTrayNavigation` ignores anything else). */
const NAV_ITEMS: Array<{ path: string; key: keyof TrayStrings }> = [
  { path: "/library", key: "library" },
  { path: "/store", key: "store" },
  { path: "/activity", key: "activity" },
  { path: "/friends", key: "friends" },
  { path: "/mods", key: "mods" },
  { path: "/settings", key: "settings" },
];

/** How often the recording label/tooltip is refreshed while a take runs. */
const CAPTURE_TICK_MS = 5_000;

let tray: Tray | null = null;
let strings: TrayStrings = { ...DEFAULT_STRINGS };
/** The menu currently attached to the tray, so its status item can be updated. */
let contextMenu: Electron.Menu | null = null;
/** Currently running game name, from `game-started` / `game-exited`. */
let playing: string | null = null;
/** Unread notification count, from the `set_notification_badge` command. */
let unreadCount = 0;
/** Live capture status, from `capture:state`. */
let capture: CaptureTrayState = idleCaptureState();
/** Single 5 s ticker that keeps the REC label moving; only alive while recording. */
let captureTicker: NodeJS.Timeout | null = null;
/** Last values pushed to the tray so repeated refreshes are no-ops. */
let lastTooltipText: string | null = null;
let lastStatusLabel: string | null = null;
const unsubscribers: Array<() => void> = [];

/** `{key}` substitution, same helper shape the Rust tray used. */
function fill(template: string, pairs: Array<[string, string]>): string {
  let out = template;
  for (const [key, value] of pairs) out = out.split(`{${key}}`).join(value);
  return out;
}

function trayIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "tray.png")
    : path.join(app.getAppPath(), "build", "tray.png");
}

function loadTrayIcon(): Electron.NativeImage {
  const primary = nativeImage.createFromPath(trayIconPath());
  if (!primary.isEmpty()) return primary;
  // Packaged builds without the extraResource, or a dev checkout missing
  // build/tray.png: fall back to the app icon so the tray stays usable.
  const fallback = nativeImage.createFromPath(path.join(app.getAppPath(), "build", "icon.png"));
  if (!fallback.isEmpty()) return fallback;
  console.warn("[tray] icon missing at", trayIconPath());
  return nativeImage.createEmpty();
}

function navLabel(item: { path: string; key: keyof TrayStrings }): string {
  return strings[item.key] || DEFAULT_STRINGS[item.key];
}

function captureLabel(key: CaptureActionKey): string {
  return strings[key] || DEFAULT_STRINGS[key];
}

/**
 * Status precedence: recording/paused (the REC readout) > replay armed >
 * playing > idle.
 */
function currentStatusText(): string {
  const captureText = captureStatusText(capture, strings, DEFAULT_STRINGS);
  if (captureText) return captureText;
  return playing
    ? fill(strings.playing || DEFAULT_STRINGS.playing, [["game", playing]])
    : strings.idle || DEFAULT_STRINGS.idle;
}

/** Tooltip variant that also carries the unread-notification count. */
function tooltipStatusText(base = currentStatusText()): string {
  return unreadCount > 0 ? `${base} — ${unreadCount} unread` : base;
}

function applyTrayTooltip(text: string): void {
  if (!tray || tray.isDestroyed()) return;
  if (lastTooltipText === text) return;
  lastTooltipText = text;
  tray.setToolTip(text);
}

/** Refresh only the tooltip and the existing status item, without a rebuild. */
function refreshStatusText(): void {
  if (!tray || tray.isDestroyed()) return;
  const label = currentStatusText();
  applyTrayTooltip(tooltipStatusText(label));
  if (lastStatusLabel !== label) {
    const item = contextMenu?.getMenuItemById("status");
    if (item) item.label = label;
    lastStatusLabel = label;
  }
}

async function runCaptureAction(action: CaptureActionKey): Promise<void> {
  try {
    // Dynamic import keeps the encoder/controller out of the tray's import
    // graph until the user actually clicks a capture action.
    const controller = await import("../features/capture/controller");
    await controller[action]();
  } catch (error) {
    console.warn(`[tray] ${action} failed:`, error);
  } finally {
    refreshTrayMenu();
  }
}

function captureActionItems(): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (capture.recording || capture.paused) {
    items.push({
      id: "capture:stop-recording",
      label: captureLabel("stopRecording"),
      click: () => {
        void runCaptureAction("stopRecording");
      },
    });
  }
  if (capture.replayBuffering) {
    items.push(
      {
        id: "capture:save-replay",
        label: captureLabel("saveReplay"),
        click: () => {
          void runCaptureAction("saveReplay");
        },
      },
      {
        id: "capture:stop-replay",
        label: captureLabel("stopReplay"),
        click: () => {
          void runCaptureAction("stopReplay");
        },
      },
    );
  }
  return items;
}

function stopCaptureTicker(): void {
  if (!captureTicker) return;
  clearInterval(captureTicker);
  captureTicker = null;
}

/**
 * Keep the REC label accurate while a take is running. Only the tooltip and
 * the status item change; rebuilding the whole menu every 5 s would dismiss it
 * whenever the user has it open.
 */
function syncCaptureTicker(): void {
  const ticking = capture.recording && !capture.paused;
  if (!ticking) {
    stopCaptureTicker();
    return;
  }
  if (captureTicker) return;
  captureTicker = setInterval(() => {
    if (!capture.recording || capture.paused) {
      stopCaptureTicker();
      return;
    }
    refreshStatusText();
  }, CAPTURE_TICK_MS);
  // Never keep the process alive just for the tray readout.
  captureTicker.unref?.();
}

function applyCaptureState(payload: unknown): void {
  const next = normalizeCaptureState(payload);
  // A pre-roll countdown is not a take yet: keep whatever status was shown
  // (idle, or the replay buffer that is about to be replaced).
  if (isCountdownState(next)) return;

  const previous = capture;
  capture = next;
  syncCaptureTicker();

  const transition =
    previous.recording !== next.recording ||
    previous.paused !== next.paused ||
    previous.replayBuffering !== next.replayBuffering ||
    previous.startedAt !== next.startedAt;
  if (transition) buildMenu();
  else refreshStatusText();
}

function buildMenu(): void {
  if (!tray || tray.isDestroyed()) return;
  const visible = getMainWindow()?.isVisible() ?? false;
  const statusText = currentStatusText();

  const actionItems = stateAllowsActions(capture) ? captureActionItems() : [];
  const template: MenuItemConstructorOptions[] = [
    { id: "status", label: statusText, enabled: false },
    ...actionItems,
    { type: "separator" },
    { id: "show", label: strings.show || DEFAULT_STRINGS.show, click: () => { revealMainWindow(); refreshTrayMenu(); } },
    // Hide is pointless when the window is already hidden.
    {
      id: "hide",
      label: strings.hide || DEFAULT_STRINGS.hide,
      enabled: visible,
      click: () => {
        getMainWindow()?.hide();
        refreshTrayMenu();
      },
    },
    { type: "separator" },
    ...NAV_ITEMS.map<MenuItemConstructorOptions>((item) => ({
      id: `nav:${item.path}`,
      label: navLabel(item),
      click: () => {
        revealMainWindow();
        emit("navigate", { path: item.path });
      },
    })),
    {
      id: "nav:/downloads",
      label: strings.openDownloads || DEFAULT_STRINGS.openDownloads,
      click: () => {
        revealMainWindow();
        emit("navigate", { path: "/downloads" });
      },
    },
    { type: "separator" },
    {
      id: "quit",
      label: strings.quit || DEFAULT_STRINGS.quit,
      click: () => {
        markQuitting();
        allowMainWindowClose();
        destroyTray();
        app.quit();
      },
    },
  ];

  contextMenu = Menu.buildFromTemplate(template);
  tray.setContextMenu(contextMenu);
  applyTrayTooltip(tooltipStatusText(statusText));
  lastStatusLabel = statusText;
}

function applyStrings(payload: unknown): void {
  if (!payload || typeof payload !== "object") return;
  const value = payload as Record<string, unknown>;
  const next: TrayStrings = { ...DEFAULT_STRINGS };
  let changed = false;
  for (const key of Object.keys(DEFAULT_STRINGS) as Array<keyof TrayStrings>) {
    if (typeof value[key] === "string") next[key] = value[key] as string;
    if (next[key] !== strings[key]) changed = true;
  }
  if (!changed) return;
  strings = next;
  buildMenu();
}

export function installTray(): void {
  if (tray && !tray.isDestroyed()) return;
  lastTooltipText = null;
  lastStatusLabel = null;
  tray = new Tray(loadTrayIcon());
  tray.setToolTip(DEFAULT_STRINGS.idle);
  lastTooltipText = DEFAULT_STRINGS.idle;
  // Left-click acts as "Show GameIndex" so the user can dismiss the menu
  // without an extra click; the context menu stays on right-click.
  tray.on("click", () => revealMainWindow());
  buildMenu();

  unsubscribers.push(
    onEvent("tray-strings", applyStrings),
    onEvent("capture:state", applyCaptureState),
    onEvent("game-started", (payload) => {
      const value =
        payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
      const name = typeof value.gameName === "string" ? value.gameName : "";
      if (!name) return;
      playing = name;
      buildMenu();
    }),
    onEvent("game-exited", (payload) => {
      const value =
        payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
      const remaining =
        typeof value.remainingGameName === "string" ? value.remainingGameName : "";
      playing = remaining || null;
      buildMenu();
    }),
  );
}

export function isTrayAvailable(): boolean {
  return tray !== null && !tray.isDestroyed();
}

export function isCloseToTrayEnabled(): boolean {
  return Boolean(getAppSetting("close_to_tray"));
}

export function setCloseToTray(enabled: boolean): void {
  setAppSetting("close_to_tray", enabled);
}

/** Rebuild the menu (e.g. after the main window was shown or hidden). */
export function refreshTrayMenu(): void {
  buildMenu();
}

/**
 * Reflect the renderer's unread notification count in the tray tooltip.
 * Additive: never touches click/show behaviour or the menu items.
 */
export function setTrayUnreadCount(count: number): void {
  const next =
    typeof count === "number" && Number.isFinite(count)
      ? Math.max(0, Math.floor(count))
      : 0;
  if (next === unreadCount) return;
  unreadCount = next;
  if (tray && !tray.isDestroyed()) refreshStatusText();
}

export function destroyTray(): void {
  stopCaptureTicker();
  capture = idleCaptureState();
  unreadCount = 0;
  contextMenu = null;
  lastTooltipText = null;
  lastStatusLabel = null;
  for (const unsubscribe of unsubscribers.splice(0)) {
    try {
      unsubscribe();
    } catch {
      /* listener already gone */
    }
  }
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
}
