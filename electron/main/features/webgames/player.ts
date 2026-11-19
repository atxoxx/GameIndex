/**
 * The shared web-game player window.
 *
 * Every portal is played the same way: a dedicated window with a fixed control
 * bar above the game, hosting the bare game URL in an isolated `<webview>`.
 * The host document is a local `data:` page (see `playerShell.ts`) and owns the
 * volume slider, applying the level inside the guest by patching media elements
 * and Web Audio gains.
 *
 * The guest is untrusted third-party content: it gets its own session
 * partition, no preload, no Node, and every popup goes to the system browser.
 */
import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, shell, type WebContents } from "electron";
import type { WebGameSource } from "../../../../src/types/webgames";
import { getWindowByLabel } from "../../ipc";
import { playerShellHtml } from "./playerShell";

const players = new Map<string, BrowserWindow>();
const volumes = new Map<WebGameSource, number>();
const DEFAULT_VOLUME = 0.7;
const SHELL_FILE = "gi-webgame-player-v1.html";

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

export interface WebGamePlayerRequest {
  source: WebGameSource;
  gameId: string;
  title: string;
  playUrl: string;
  pageUrl: string;
}

export function openWebGamePlayer(request: WebGamePlayerRequest): null {
  const source = request.source;
  const gameKey = `${source}:${request.gameId}`;
  const existing = players.get(gameKey);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return null;
  }

  const playUrl = String(request.playUrl ?? "").trim();
  if (!/^https?:\/\//i.test(playUrl)) {
    throw new Error("This game has no playable URL.");
  }

  const volume = volumes.get(source) ?? DEFAULT_VOLUME;
  volumes.set(source, volume);

  const owner = getWindowByLabel("main");
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 640,
    minHeight: 480,
    title: `${request.title || "Web game"} — ${source}`,
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    show: false,
    parent: owner && !owner.isDestroyed() ? owner : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  window.removeMenu();

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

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
    if (players.get(gameKey) === window) players.delete(gameKey);
  });
  players.set(gameKey, window);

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

/** Guest window: no popups inside the app, only the system browser. */
function guardGuest(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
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
    return null;
  }
  const key = `${source}:${gameId}`;
  const window = players.get(key);
  if (window && !window.isDestroyed()) window.close();
  players.delete(key);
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
