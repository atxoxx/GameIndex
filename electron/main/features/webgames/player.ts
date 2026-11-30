/**
 * The shared web-game player window.
 *
 * Every portal is played the same way: a dedicated window with a fixed control
 * bar above the game, hosting the bare game URL in an isolated `<webview>`.
 * The host document is a local `file://` page (see `playerShell.ts`) and owns
 * the volume slider, navigation, the failure panel and the copy action.
 *
 * The guest is untrusted third-party content: it gets its own session
 * partition, no preload, no Node, and every popup goes to the system browser.
 *
 * The main process keeps the machine awake while a player is open and remembers
 * each source's last window bounds, clamped back onto a visible display.
 */
import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  powerSaveBlocker,
  screen,
  session,
  shell,
  type OnCompletedListenerDetails,
  type WebContents,
} from "electron";
import type { WebGameSource } from "../../../../src/types/webgames";
import { getWindowByLabel } from "../../ipc";
import { playerShellHtml } from "./playerShell";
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
 * before the control bar could bind its handlers.
 */
let shellPath: string | null = null;
function playerShellPath(): string {
  if (shellPath) return shellPath;
  const file = path.join(app.getPath("temp"), SHELL_FILE);
  fs.writeFileSync(file, playerShellHtml(), "utf8");
  shellPath = file;
  return file;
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

    window.once("ready-to-show", () => window.show());
    window.on("closed", () => {
      partition.webRequest.onCompleted(null);
      releaseAwake(gameKey);
      topLevelGames.delete(source);
      if (players.get(gameKey) === window) players.delete(gameKey);
    });
    players.set(gameKey, window);

    void window.loadURL(playUrl).catch((error: unknown) => {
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
    // The shell sets the partition from its query; keep a source fallback.
    if (!params.partition) params.partition = `persist:webgames-${source}`;
  });

  window.webContents.on("did-attach-webview", (_event, contents) => {
    guardGuest(contents);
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

  const volume = volumes.get(source) ?? DEFAULT_VOLUME;
  volumes.set(source, volume);
  void window
    .loadFile(playerShellPath(), {
      query: {
        source,
        title: request.title || "Web game",
        play: playUrl,
        page: request.pageUrl,
        volume: String(volume),
      },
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

/** Guest window: no popups inside the app, only the system browser. */
function guardGuest(contents: WebContents): void {  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!/^https?:/i.test(url) && !/^about:blank/i.test(url)) {
      event.preventDefault();
    }
  });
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
