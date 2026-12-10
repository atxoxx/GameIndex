/**
 * The shared web-game player window.
 *
 * Every portal is played the same way: a dedicated window with a fixed control
 * bar above the game, hosting the bare game URL in an isolated `<webview>`.
 * The host document is a local `file://` page (see `playerShell.ts`) and owns
 * the volume slider, navigation, the failure panel and the copy action.
 *
 * The guest is untrusted third-party content: it gets its own session
 * partition, no preload, no Node, framed popups are denied outright, and
 * downloads are blocked (see `guardGuest`).
 *
 * The main process keeps the machine awake while a player is open and remembers
 * each source's last window bounds, clamped back onto a visible display.
 */
import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  powerSaveBlocker,
  screen,
  session,
  shell,
  type OnCompletedListenerDetails,
  type WebContents,
} from "electron";
import type { WebGamePlayerPrefs, WebGameSource } from "../../../../src/types/webgames";
import { getWindowByLabel } from "../../ipc";
import { preloadPath } from "../../surfaces/renderer";
import { createSqliteStore } from "../../state/sqliteStore";
import { PLAYER_PARTITIONS, playerShellHtml } from "./playerShell";
import {
  isTopLevelPopupAllowed,
  isTopLevelWebGameSource,
  shouldHandOffToBrowser,
  supportsWebGameCreator,
  webGamePlayerKey,
} from "./playerPolicy";

const players = new Map<string, BrowserWindow>();
const creators = new Map<WebGameSource, BrowserWindow>();
const volumes = new Map<WebGameSource, number>();
/** The game currently loaded in each top-level (one-window-per-source) player. */
const topLevelGames = new Map<WebGameSource, string>();
/** One display-sleep blocker per open player window. */
const blockers = new Map<string, number>();
const DEFAULT_VOLUME = 0.7;
const SHELL_FILE = "gi-webgame-player-v1.html";
const CREATOR_URL = "https://www.spawn.co/create";

const BOUNDS_FILE = "webgame-player-windows.json";
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 820;
const MIN_WIDTH = 640;
const MIN_HEIGHT = 480;

interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Write the static shell once. A real `file://` document is required: `data:`
 * URLs cannot use localStorage, and setting the player's volume there threw
 * before the control bar could bind its handlers. The temp file can vanish
 * under a live path (temp cleaners), so existence is re-checked every call
 * and the shell regenerated when missing.
 */
let shellPath: string | null = null;
function playerShellPath(): string {
  const file = shellPath ?? path.join(app.getPath("temp"), SHELL_FILE);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, playerShellHtml(), "utf8");
  }
  shellPath = file;
  return file;
}

/* -------------------------------------------------------------------------- */
/* Player preferences + per-source session helpers                            */
/* -------------------------------------------------------------------------- */

/** Session partition for a source (one per source; see clearWebGameStorage). */
function partitionFor(source: WebGameSource): string {
  return PLAYER_PARTITIONS[source] ?? `persist:webgames-${source}`;
}

function sanitisePrefs(value: unknown): WebGamePlayerPrefs {
  const out: WebGamePlayerPrefs = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const record = value as Record<string, unknown>;
  if (typeof record.defaultVolume === "number" && Number.isFinite(record.defaultVolume)) {
    out.defaultVolume = Math.min(1, Math.max(0, record.defaultVolume));
  }
  if (typeof record.fullscreenOnOpen === "boolean") out.fullscreenOnOpen = record.fullscreenOnOpen;
  if (typeof record.pauseWhenMinimised === "boolean") {
    out.pauseWhenMinimised = record.pauseWhenMinimised;
  }
  if (typeof record.blockTrackers === "boolean") out.blockTrackers = record.blockTrackers;
  return out;
}

const prefsStore = createSqliteStore<WebGamePlayerPrefs>({
  domain: "kv",
  document: "webgame-player-prefs",
  createDefault: () => ({}),
  normalize: sanitisePrefs,
});

/** Stored player prefs (kv document `webgame-player-prefs`); `{}` on failure. */
export function getWebGamePlayerPrefs(): WebGamePlayerPrefs {
  try {
    return sanitisePrefs(prefsStore.read());
  } catch {
    return {};
  }
}

/** Merge + sanitise + persist prefs; returns the stored document. */
export function setWebGamePlayerPrefs(rawPrefs: unknown): WebGamePlayerPrefs {
  const incoming =
    rawPrefs && typeof rawPrefs === "object" && !Array.isArray(rawPrefs)
      ? (rawPrefs as Record<string, unknown>)
      : {};
  const next = sanitisePrefs({ ...getWebGamePlayerPrefs(), ...incoming });
  try {
    prefsStore.write(next);
  } catch (error) {
    console.warn("[webgames] failed to save player prefs:", error);
  }
  applyBlockTrackersPreference(next);
  return next;
}

/**
 * Clear a source's player storage (cookies, localStorage, caches).
 *
 * Partitions are per-source — splitting per game would break portal login
 * sharing — so `gameId` is accepted for the command contract but cannot
 * scope the wipe: clearing always clears the whole source partition. This
 * is deliberate; do not split partitions per game in this pass.
 */
export async function clearWebGameStorage(
  rawSource: unknown,
  rawGameId?: unknown,
): Promise<{ source: string; gameId: string | null; cleared: true }> {
  const source = typeof rawSource === "string" ? rawSource.trim() : "";
  if (!source) throw new Error("A web-game source is required.");
  const gameId =
    typeof rawGameId === "string" && rawGameId.trim() ? rawGameId.trim() : null;
  const ses = session.fromPartition(partitionFor(source as WebGameSource));
  await ses.clearStorageData();
  try {
    const cookies = await ses.cookies.get({});
    for (const cookie of cookies) {
      const domain = (cookie.domain ?? "").replace(/^\./, "");
      if (!domain || !cookie.name) continue;
      try {
        await ses.cookies.remove(`https://${domain}${cookie.path ?? "/"}`, cookie.name);
      } catch {
        // One stubborn cookie does not fail the clear.
      }
    }
  } catch {
    // clearStorageData already ran; cookie scrubbing is best-effort.
  }
  return { source, gameId, cleared: true };
}

const TRACKER_HOST =
  /(^|\.)(doubleclick\.net|google-analytics\.com|googletagmanager\.com|facebook\.net|hotjar\.com|scorecardresearch\.com)$/i;
const trackerBlockedPartitions = new Set<string>();

function isTrackerHost(url: string): boolean {
  try {
    return TRACKER_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * When the `blockTrackers` pref is on, cancel known tracker requests on the
 * source partition. Installed once per partition (the set guards stacking);
 * turning the pref off removes the handler. Main-frame navigations are
 * never tracker hosts, so portal/game pages are unaffected.
 */
function applyTrackerBlocking(source: WebGameSource, enabled: boolean): void {
  const partition = partitionFor(source);
  try {
    const ses = session.fromPartition(partition);
    if (enabled) {
      if (trackerBlockedPartitions.has(partition)) return;
      trackerBlockedPartitions.add(partition);
      ses.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (details, callback) => {
        callback(isTrackerHost(details.url) ? { cancel: true } : {});
      });
    } else if (trackerBlockedPartitions.has(partition)) {
      trackerBlockedPartitions.delete(partition);
      ses.webRequest.onBeforeRequest(null);
    }
  } catch (error) {
    console.warn("[webgames] failed to apply tracker blocking:", error);
  }
}

function applyBlockTrackersPreference(prefs: WebGamePlayerPrefs): void {
  for (const source of Object.keys(PLAYER_PARTITIONS) as WebGameSource[]) {
    applyTrackerBlocking(source, prefs.blockTrackers === true);
  }
}

/**
 * Toggle a player window's fullscreen (the shell's ⛶ button via the bridge).
 * `target` is the commanding window (ctx.window); falls back to any open
 * player. Returns the resulting fullscreen state.
 */
export function setWebGamePlayerFullscreen(
  rawFullscreen?: unknown,
  target?: BrowserWindow | null,
): boolean {
  const win =
    target && !target.isDestroyed()
      ? target
      : ([...players.values()].find((candidate) => !candidate.isDestroyed()) ?? null);
  if (!win) return false;
  win.setFullScreen(typeof rawFullscreen === "boolean" ? rawFullscreen : !win.isFullScreen());
  return win.isFullScreen();
}

/* -------------------------------------------------------------------------- */
/* Remembered window bounds                                                   */
/* -------------------------------------------------------------------------- */

let savedBounds: Record<string, WindowBounds> | null = null;
let boundsWriteTimer: ReturnType<typeof setTimeout> | null = null;

function boundsFile(): string {
  return path.join(app.getPath("userData"), BOUNDS_FILE);
}

/** Accept only complete, sane rectangles; the JSON file is user-writable. */
function readBounds(value: unknown): WindowBounds | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const numbers = [record.x, record.y, record.width, record.height].map(Number);
  if (numbers.some((number) => !Number.isFinite(number))) return null;
  const [x, y, width, height] = numbers.map((number) => Math.round(number));
  if (width < 320 || height < 240) return null;
  return { x, y, width, height };
}

function loadSavedBounds(): Record<string, WindowBounds> {
  if (savedBounds) return savedBounds;
  const bounds: Record<string, WindowBounds> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(boundsFile(), "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [source, value] of Object.entries(parsed as Record<string, unknown>)) {
        const rect = readBounds(value);
        if (rect) bounds[source] = rect;
      }
    }
  } catch {
    // Missing or malformed: every source starts from the default size.
  }
  savedBounds = bounds;
  return bounds;
}

function persistSavedBounds(): void {
  if (!savedBounds) return;
  try {
    const file = boundsFile();
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(savedBounds), "utf8");
    fs.renameSync(temp, file);
  } catch (error) {
    // Window geometry is a nicety; never fail a player over it.
    console.warn("[webgames] failed to save player window bounds:", error);
  }
}

function scheduleBoundsWrite(): void {
  if (boundsWriteTimer) clearTimeout(boundsWriteTimer);
  boundsWriteTimer = setTimeout(() => {
    boundsWriteTimer = null;
    persistSavedBounds();
  }, 500);
  (boundsWriteTimer as unknown as { unref?: () => void }).unref?.();
}

/** Clamp saved geometry onto the display it belongs to (or the nearest one). */
function visibleBounds(saved: WindowBounds): WindowBounds {
  let area = { x: 0, y: 0, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  try {
    area = screen.getDisplayMatching(saved).workArea;
  } catch {
    try {
      area = screen.getPrimaryDisplay().workArea;
    } catch {
      // Headless / no display: keep the fallback box.
    }
  }
  const width = Math.min(Math.max(saved.width, MIN_WIDTH), Math.max(MIN_WIDTH, area.width));
  const height = Math.min(Math.max(saved.height, MIN_HEIGHT), Math.max(MIN_HEIGHT, area.height));
  return {
    width,
    height,
    x: Math.min(Math.max(saved.x, area.x), Math.max(area.x, area.x + area.width - width)),
    y: Math.min(Math.max(saved.y, area.y), Math.max(area.y, area.y + area.height - height)),
  };
}

function initialBounds(key: string): {
  width: number;
  height: number;
  x?: number;
  y?: number;
} {
  const saved = loadSavedBounds()[key];
  if (!saved) return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  return visibleBounds(saved);
}

/** Remember bounds per key; a destroyed window is simply skipped. */
function rememberBounds(key: string, window: BrowserWindow): void {
  const save = () => {
    if (window.isDestroyed()) return;
    const rect = readBounds(window.getNormalBounds());
    if (!rect) return;
    loadSavedBounds()[key] = rect;
    scheduleBoundsWrite();
  };
  window.on("resize", save);
  window.on("move", save);
  window.on("close", () => {
    save();
    // Flush on close so quitting right after moving a window still persists it.
    persistSavedBounds();
  });
}

/* -------------------------------------------------------------------------- */
/* Power save blocker                                                         */
/* -------------------------------------------------------------------------- */

function keepAwake(gameKey: string): void {
  try {
    const id = powerSaveBlocker.start("prevent-display-sleep");
    blockers.set(gameKey, id);
  } catch (error) {
    // Not fatal: the game still runs, the display may just sleep.
    console.warn("[webgames] could not start the power save blocker:", error);
  }
}

function releaseAwake(gameKey: string): void {
  const id = blockers.get(gameKey);
  if (id === undefined) return;
  blockers.delete(gameKey);
  try {
    if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
  } catch {
    // Already stopped or the process is shutting down.
  }
}

/* -------------------------------------------------------------------------- */
/* Window                                                                     */
/* -------------------------------------------------------------------------- */

export interface WebGamePlayerRequest {
  source: WebGameSource;
  gameId: string;
  title: string;
  playUrl: string;
  pageUrl: string;
}

/**
 * Minimal floating controls injected into top-level (Spawn) pages, which
 * have no shell bar of their own. Idempotent via the element id; built with
 * DOM APIs only (no page-derived markup), sent via executeJavaScript.
 */
const SPAWN_CONTROLS_SCRIPT = `(() => {
  if (document.getElementById("__giSpawnControls")) return;
  if (!document.body) return;
  const bar = document.createElement("div");
  bar.id = "__giSpawnControls";
  bar.style.cssText = "position:fixed;top:10px;right:10px;z-index:2147483647;display:flex;gap:6px;padding:6px;background:rgba(20,20,26,.92);border:1px solid #33333f;border-radius:8px;font:12px system-ui,sans-serif;";
  const make = (label, title, action) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.style.cssText = "padding:5px 9px;border-radius:6px;border:1px solid #33333f;background:#1c1c24;color:#e8e8ee;cursor:pointer;font:inherit;";
    button.addEventListener("click", (event) => { event.preventDefault(); action(); });
    return button;
  };
  bar.appendChild(make("⟳ Reload", "Reload", () => location.reload()));
  bar.appendChild(make("⛶ Fullscreen", "Fullscreen", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
  }));
  bar.appendChild(make("⧉ Copy URL", "Copy URL", () => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(location.href).catch(() => undefined);
    }
  }));
  bar.appendChild(make("✕ Close", "Close window", () => window.close()));
  document.body.appendChild(bar);
})();`;

/** Drive the framed shell's failure panel from a guest guard. Best-effort. */
function showShellFailure(host: BrowserWindow, message: string): void {
  if (host.isDestroyed()) return;
  void host.webContents
    .executeJavaScript(
      `window.__giShowFailure && window.__giShowFailure(${JSON.stringify(message)})`,
    )
    .catch(() => undefined);
}

function hideShellFailure(host: BrowserWindow): void {
  if (host.isDestroyed()) return;
  void host.webContents
    .executeJavaScript(`window.__giHideFailure && window.__giHideFailure()`)
    .catch(() => undefined);
}

/** Sessions that already carry the download guard (per partition session). */
const downloadGuardedSessions = new WeakSet<object>();

/**
 * Block downloads inside a player session: framed guests surface the shell
 * failure panel; top-level (shell-less) pages just get the cancel + log.
 * Installed once per session — the first host/shared session wins.
 */
function installDownloadGuard(
  ses: WebContents["session"],
  notify: ((message: string) => void) | null,
): void {
  if (downloadGuardedSessions.has(ses)) return;
  downloadGuardedSessions.add(ses);
  ses.on("will-download", (event, item) => {
    event.preventDefault();
    try {
      item.cancel();
    } catch {
      // Already gone; preventing the default is what stops the download.
    }
    console.warn("[webgames] blocked a download inside the player:", item.getFilename?.());
    notify?.("Downloads are blocked inside the player. Open the game on its portal to download.");
  });
}

/**
 * Popups: a browser-like top-level surface keeps portal/auth flows in the same
 * persistent session; framed players and unknown destinations go external.
 */
function installPopupPolicy(
  window: BrowserWindow,
  source: WebGameSource,
  inSession: boolean,
): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (inSession && isTopLevelPopupAllowed(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: window,
          autoHideMenuBar: true,
          webPreferences: {
            partition: `persist:webgames-${source}`,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webviewTag: false,
            spellcheck: false,
          },
        },
      };
    }
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

export function openWebGamePlayer(request: WebGamePlayerRequest): null {
  const source = request.source;
  const topLevel = isTopLevelWebGameSource(source);
  const gameKey = webGamePlayerKey(source, request.gameId);
  const playUrl = String(request.playUrl ?? "").trim();
  if (!/^https?:\/\//i.test(playUrl)) {
    throw new Error("This game has no playable URL.");
  }

  const prefs = getWebGamePlayerPrefs();
  applyTrackerBlocking(source, prefs.blockTrackers === true);
  // `pauseWhenMinimised` mapping: Electron's setBackgroundThrottling(true)
  // is what throttles a backgrounded page (the "pausing" behaviour the pref
  // asks for), so pref=true → throttling enabled. Unset/false keeps the
  // historical exemption (games keep running while minimised).
  const backgroundThrottling = prefs.pauseWhenMinimised === true;

  const existing = players.get(gameKey);
  if (existing && !existing.isDestroyed()) {
    // Top-level sources keep one window per source; a new game navigates it.
    if (topLevel && topLevelGames.get(source) !== request.gameId) {
      topLevelGames.set(source, request.gameId);
      existing.setTitle(`${request.title || "Web game"} — ${source}`);
      void existing.loadURL(playUrl).catch((error: unknown) => {
        console.error(`[webgames] failed to navigate ${source} player:`, error);
      });
    }
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return null;
  }

  const bounds = initialBounds(source);
  const owner = getWindowByLabel("main");
  const window = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: `${request.title || "Web game"} — ${source}`,
    backgroundColor: "black",
    autoHideMenuBar: true,
    show: false,
    parent: owner && !owner.isDestroyed() ? owner : undefined,
    webPreferences: topLevel
      ? {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webviewTag: false,
          spellcheck: false,
          backgroundThrottling: false,
          partition: `persist:webgames-${source}`,
        }
      : {
          // The host shell is our own local file page; it gets the app
          // preload bridge (fullscreen command etc.). The guest webview's
          // preload is stripped in will-attach-webview below.
          preload: preloadPath(),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webviewTag: true,
          spellcheck: false,
          backgroundThrottling: false,
        },
  });

  window.removeMenu();

  installPopupPolicy(window, source, topLevel);

  rememberBounds(source, window);
  keepAwake(gameKey);

  if (topLevel) {
    topLevelGames.set(source, request.gameId);
    const partition = session.fromPartition(`persist:webgames-${source}`);
    const onCompleted = (details: OnCompletedListenerDetails) => {
      if (details.resourceType !== "mainFrame") return;
      if (!shouldHandOffToBrowser(details.statusCode)) return;
      // Spawn's guest fence answers 403. Detach first so closing the window
      // cannot re-enter this handler, then hand the game to the real browser.
      partition.webRequest.onCompleted(null);
      if (!window.isDestroyed()) window.close();
      void shell.openExternal(playUrl);
    };
    partition.webRequest.onCompleted(
      { urls: ["https://www.spawn.co/*", "https://spawn.co/*"] },
      onCompleted,
    );

    // Top-level pages may navigate for login/creator flows; only non-web
    // schemes are blocked. Popups already go to the system browser above.
    window.webContents.on("will-navigate", (event, url) => {
      if (!/^https?:\/\//i.test(url) && !/^about:blank/i.test(url)) {
        event.preventDefault();
      }
    });

    try {
      window.webContents.setBackgroundThrottling(backgroundThrottling);
    } catch {
      // Preference stays at its creation-time default.
    }
    installDownloadGuard(partition, null);

    // Shell-less top-level pages get the minimal floating controls injected
    // after every load (idempotent inside the page).
    window.webContents.on("dom-ready", () => {
      if (window.isDestroyed()) return;
      void window.webContents
        .executeJavaScript(SPAWN_CONTROLS_SCRIPT)
        .catch(() => undefined);
    });

    // A crashed top-level renderer has no shell failure panel to show; offer
    // a reload dialog instead (one at a time, destroyed-window safe).
    let crashDialogOpen = false;
    window.webContents.on("render-process-gone", (_event, details) => {
      console.warn(
        `[webgames] ${source} player render process gone:`,
        details?.reason ?? "unknown",
      );
      if (crashDialogOpen || window.isDestroyed()) return;
      crashDialogOpen = true;
      void dialog
        .showMessageBox(window, {
          type: "warning",
          buttons: ["Reload", "Close"],
          defaultId: 0,
          cancelId: 1,
          title: "Web game crashed",
          message: "The game crashed.",
          detail: `${details?.reason ?? "render process gone"} — reload the page or close the player.`,
        })
        .then((result) => {
          crashDialogOpen = false;
          if (window.isDestroyed()) return;
          if (result.response === 0) {
            void window.webContents
              .loadURL(window.webContents.getURL() || playUrl)
              .catch(() => undefined);
          } else {
            window.close();
          }
        })
        .catch(() => {
          crashDialogOpen = false;
        });
    });

    window.once("ready-to-show", () => window.show());
    window.on("closed", () => {
      partition.webRequest.onCompleted(null);
      releaseAwake(gameKey);
      topLevelGames.delete(source);
      if (players.get(gameKey) === window) players.delete(gameKey);
    });
    players.set(gameKey, window);

    void window
      .loadURL(playUrl)
      .then(() => {
        if (prefs.fullscreenOnOpen && !window.isDestroyed()) window.setFullScreen(true);
      })
      .catch((error: unknown) => {
        console.error(`[webgames] failed to open ${source} player:`, error);
      });
    return null;
  }

  window.webContents.on("will-attach-webview", (_event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.backgroundThrottling = backgroundThrottling;
    // The shell sets the partition from its query; keep a source fallback.
    if (!params.partition) params.partition = `persist:webgames-${source}`;
  });

  window.webContents.on("did-attach-webview", (_event, contents) => {
    guardGuest(contents, window);
  });

  // Keep the shell itself from navigating anywhere.
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("file://") && !url.startsWith("data:text/html")) {
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });

  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    releaseAwake(gameKey);
    if (players.get(gameKey) === window) players.delete(gameKey);
  });
  players.set(gameKey, window);

  const volume =
    typeof prefs.defaultVolume === "number"
      ? prefs.defaultVolume
      : (volumes.get(source) ?? DEFAULT_VOLUME);
  volumes.set(source, volume);
  void window
    .loadFile(playerShellPath(), {
      query: {
        source,
        title: request.title || "Web game",
        play: playUrl,
        page: request.pageUrl,
        volume: String(volume),
        ...(typeof prefs.defaultVolume === "number"
          ? { defaultVolume: String(prefs.defaultVolume) }
          : {}),
      },
    })
    .then(() => {
      if (prefs.fullscreenOnOpen && !window.isDestroyed()) window.setFullScreen(true);
    })
    .catch((error: unknown) => {
      console.error(`[webgames] failed to open ${source} player:`, error);
    });

  return null;
}

/**
 * Dedicated, reusable builder window for portals with a hosted creation mode.
 * It shares the portal's player session, so signing in here also signs in for
 * play, but never replaces a running game window.
 */
export function openWebGameCreator(source: WebGameSource): null {
  if (!supportsWebGameCreator(source)) {
    throw new Error(`This portal has no creator: ${source}`);
  }

  const existing = creators.get(source);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return null;
  }

  const boundsKey = `${source}:creator`;
  const bounds = initialBounds(boundsKey);
  const owner = getWindowByLabel("main");
  const window = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: "Spawn — Create a game",
    backgroundColor: "black",
    autoHideMenuBar: true,
    show: false,
    parent: owner && !owner.isDestroyed() ? owner : undefined,
    webPreferences: {
      partition: `persist:webgames-${source}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  window.removeMenu();
  installPopupPolicy(window, source, true);
  applyTrackerBlocking(source, getWebGamePlayerPrefs().blockTrackers === true);

  // The builder is a normal top-level site; only non-web schemes are blocked.
  window.webContents.on("will-navigate", (event, url) => {
    if (!/^https?:\/\//i.test(url) && !/^about:blank/i.test(url)) {
      event.preventDefault();
    }
  });

  rememberBounds(boundsKey, window);
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (creators.get(source) === window) creators.delete(source);
  });
  creators.set(source, window);

  void window.loadURL(CREATOR_URL).catch((error: unknown) => {
    console.error(`[webgames] failed to open ${source} creator:`, error);
  });

  return null;
}

/**
 * Framed guest guard. Popups are denied outright (logged, never handed to
 * the system browser — games abused that as a redirect advert channel); the
 * shell's own "open on portal" button is a host-page action and unaffected.
 * Crashes/hangs surface the shell failure panel; downloads are cancelled;
 * F11 toggles the host window fullscreen (the guest has focus, so the
 * shell's keydown never sees it).
 */
function guardGuest(contents: WebContents, host: BrowserWindow): void {
  contents.setWindowOpenHandler(({ url }) => {
    let hostLabel = url;
    try {
      hostLabel = new URL(url).hostname || url;
    } catch {
      // Keep the raw value for the log line.
    }
    console.warn(`[webgames] blocked a framed guest popup: ${hostLabel}`);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!/^https?:/i.test(url) && !/^about:blank/i.test(url)) {
      event.preventDefault();
    }
  });
  contents.on("dom-ready", () => {
    try {
      contents.focus();
    } catch {
      // Guest already gone.
    }
    try {
      // Fresh read: prefs may have changed since attach.
      contents.setBackgroundThrottling(getWebGamePlayerPrefs().pauseWhenMinimised === true);
    } catch {
      // Guest already gone.
    }
  });
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "F11") return;
    event.preventDefault();
    if (!host.isDestroyed()) host.setFullScreen(!host.isFullScreen());
  });
  contents.on("render-process-gone", (_event, details) => {
    console.warn("[webgames] framed guest render process gone:", details?.reason ?? "unknown");
    showShellFailure(
      host,
      `The game crashed (${details?.reason ?? "render process gone"}). Retry, or open it on the portal.`,
    );
  });
  contents.on("unresponsive", () => {
    showShellFailure(host, "The game stopped responding. Retry, or open it on the portal.");
  });
  contents.on("responsive", () => {
    hideShellFailure(host);
  });
  installDownloadGuard(contents.session, (message) => showShellFailure(host, message));
}

export function closeWebGamePlayer(rawSource?: unknown, rawGameId?: unknown): null {
  const source = typeof rawSource === "string" ? rawSource : "";
  const gameId = String(rawGameId ?? "").trim();
  if (!source || !gameId) {
    for (const window of players.values()) {
      if (!window.isDestroyed()) window.close();
    }
    players.clear();
    topLevelGames.clear();
    for (const key of Array.from(blockers.keys())) releaseAwake(key);
    return null;
  }
  const key = webGamePlayerKey(source as WebGameSource, gameId);
  const window = players.get(key);
  if (window && !window.isDestroyed()) window.close();
  players.delete(key);
  topLevelGames.delete(source as WebGameSource);
  releaseAwake(key);
  return null;
}

export function setWebGameVolume(rawSource: unknown, rawVolume: unknown): number {
  const source = String(rawSource ?? "") as WebGameSource;
  const value = Number(rawVolume);
  const current = volumes.get(source) ?? DEFAULT_VOLUME;
  if (!Number.isFinite(value)) return current;
  const clamped = Math.min(1, Math.max(0, value));
  volumes.set(source, clamped);
  return clamped;
}
