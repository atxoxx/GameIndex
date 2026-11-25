/**
 * In-app download resolver window.
 *
 * Ported from `src-tauri/src/downloads/browser_resolver.rs`, reduced to what
 * this build can do without a native webview download handler:
 *
 *  • a dedicated BrowserWindow lets the user clear CAPTCHAs/countdowns,
 *  • navigation to an archive/magnet is intercepted and handed to the
 *    existing downloads command (`direct_download_start` / `torrent_add`),
 *  • `download-intercepted` streams each captured part to the Downloads modal,
 *  • closing the window emits `resolver-session-ended`.
 *
 * The window label is `download-resolver:<sessionId>`, which is exactly what
 * the downloads workstream's existing `close_download_resolver` command closes.
 */
import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, type DownloadItem, type Session } from "electron";

import { emit, setWindowLabel } from "../../ipc";
import { DEFAULT_USER_AGENT } from "../../lib/http";
import { getDownloadManager } from "../downloads/manager";

export interface ResolverSessionStarted {
  sessionId: string;
  ok: boolean;
  message?: string;
}

const sessions = new Map<string, BrowserWindow>();
// Native BrowserWindow chrome cannot read renderer CSS variables.
// eslint-disable-next-line gameindex/no-hardcoded-colors
const RESOLVER_BACKGROUND_COLOR = "#111113";

const DOWNLOAD_EXTENSIONS = [
  ".torrent",
  ".zip",
  ".rar",
  ".7z",
  ".iso",
  ".exe",
  ".bin",
  ".pkg",
  ".tar",
  ".gz",
  ".xz",
  ".zst",
  ".tar.gz",
  ".tar.xz",
  ".tar.zst",
  ".tar.bz2",
  ".tbz2",
  ".bz2",
  ".lzma",
  ".sz",
  ".lz4",
  ".tgz",
  ".dmg",
  ".apk",
  ".nsp",
  ".nsz",
  ".xci",
  ".xcz",
  ".cia",
  ".wua",
  ".rvz",
  ".chd",
  ".cso",
  ".gdi",
  ".cdi",
  ".vpk",
  ".wbfs",
  ".wad",
  ".img",
  ".wim",
  ".swm",
  ".esd",
  ".msi",
  ".appimage",
  ".rpm",
  ".deb",
];

/** True for a direct-download URL or magnet link. */
export function isDownloadableUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("magnet:")) return true;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Not a URL at all (a plain search term, for example): expected.
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const path = parsed.pathname.toLowerCase();
  if (DOWNLOAD_EXTENSIONS.some((extension) => path.endsWith(extension))) return true;
  return /\.(?:r\d{2}|z\d{2}|\d{3})$/.test(path);
}

function filenameFromUrl(url: string, fallback: string): string {
  try {
    const path = new URL(url).pathname;
    const last = decodeURIComponent(path.split("/").filter(Boolean).pop() ?? "");
    if (last) return last;
  } catch {
    // Magnet links and malformed URLs have no pathname: expected fallback.
  }
  return fallback;
}

function safeFilename(value: string): string {
  const cleaned = value
    // Windows filenames cannot contain ASCII control characters.
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "download.bin";
}

function isTorrentDownload(url: string, filename: string): boolean {
  if (url.startsWith("magnet:")) return true;
  const candidates = [filename, url.split("?")[0] ?? url];
  return candidates.some((candidate) => candidate.toLowerCase().endsWith(".torrent"));
}

/**
 * Fetch a gated .torrent through the resolver's own Electron session so the
 * Turnstile/session cookies earned by the BrowserWindow are replayed. The
 * torrent engine accepts local paths, which avoids a second cookie-less fetch
 * through Node/undici.
 */
async function materializeTorrent(
  session: Session,
  url: string,
  filename: string,
  referer: string | null,
): Promise<string> {
  const response = await session.fetch(url, {
    redirect: "follow",
    headers: referer ? { referer } : undefined,
  });
  if (!response.ok) {
    throw new Error(`Torrent download returned HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes[0] !== 0x64) {
    throw new Error("The resolver captured HTML instead of a .torrent file");
  }

  const directory = path.join(app.getPath("temp"), "gameindex-resolver");
  await fs.promises.mkdir(directory, { recursive: true });
  const torrentName = safeFilename(
    filename.toLowerCase().endsWith(".torrent") ? filename : `${filename}.torrent`,
  );
  const target = path.join(
    directory,
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${torrentName}`,
  );
  await fs.promises.writeFile(target, bytes);
  return target;
}

interface ResolverOptions {
  url: string;
  gameName: string;
  gameId: string | null;
  savePath: string | null;
  autoExtract: boolean;
  sourceName: string;
}

async function queueDownload(
  sessionId: string,
  session: Session,
  options: ResolverOptions,
  url: string,
  filename: string,
  parts: { count: number },
  referer: string | null,
): Promise<void> {
  const id = `resolver-${sessionId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const savePath = options.savePath || app.getPath("downloads");
  // Talk to the download feature directly instead of the command layer: a
  // feature importing `commands/*` inverted the main-process dependency graph.
  const manager = getDownloadManager();

  try {
    if (isTorrentDownload(url, filename)) {
      const source = url.startsWith("magnet:")
        ? url
        : await materializeTorrent(session, url, filename, referer);
      await manager.createTorrent({
        magnetUri: source,
        savePath,
        gameId: options.gameId,
        sourceName: options.sourceName,
        autoExtract: options.autoExtract,
        referer,
      });
    } else {
      await manager.createDirect({
        id,
        url,
        savePath: path.join(savePath, safeFilename(filename)),
        gameId: options.gameId,
        sourceName: options.sourceName,
        autoExtract: options.autoExtract,
        referer,
      });
    }
  } catch (error) {
    console.error("[resolver] failed to queue download:", error);
    return;
  }

  parts.count += 1;
  emit("download-intercepted", {
    sessionId,
    gameName: options.gameName,
    url,
    filename: safeFilename(filename),
    partIndex: parts.count,
    partsCaptured: parts.count,
  });
}

/** `open_download_resolver` — returns immediately; parts arrive via events. */
export async function openDownloadResolver(args: {
  url: unknown;
  gameName: unknown;
  gameId: unknown;
  savePath: unknown;
  autoExtract: unknown;
  sourceName: unknown;
}): Promise<ResolverSessionStarted> {
  const url = typeof args.url === "string" ? args.url.trim() : "";
  if (!url) throw new Error("A URL is required to open the browser.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL '${url}'.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Refusing to open a non-HTTP URL in the resolver.");
  }

  // Single active session, like the Rust FR-7 rule: focus the existing window.
  for (const [sessionId, existing] of sessions) {
    if (!existing.isDestroyed()) {
      existing.focus();
      return {
        sessionId,
        ok: false,
        message: "A browser window is already open",
      };
    }
    sessions.delete(sessionId);
  }

  const gameName =
    typeof args.gameName === "string" && args.gameName.trim()
      ? args.gameName.trim()
      : "Download";
  const options: ResolverOptions = {
    url,
    gameName,
    gameId: typeof args.gameId === "string" && args.gameId ? args.gameId : null,
    savePath: typeof args.savePath === "string" && args.savePath ? args.savePath : null,
    autoExtract: args.autoExtract === true,
    sourceName:
      typeof args.sourceName === "string" && args.sourceName.trim()
        ? args.sourceName.trim()
        : "Web Resolver",
  };

  const sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const window = new BrowserWindow({
    title: `GameIndex Browser — ${gameName}`,
    width: 1080,
    height: 740,
    center: true,
    resizable: true,
    show: false,
    backgroundColor: RESOLVER_BACKGROUND_COLOR,
    webPreferences: {
      partition: "persist:download-resolver",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  setWindowLabel(window, `download-resolver:${sessionId}`);
  sessions.set(sessionId, window);

  window.webContents.setUserAgent(DEFAULT_USER_AGENT);
  const parts = { count: 0 };
  let lastPageUrl = url;

  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/i.test(target)) {
      void window.loadURL(target);
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, target) => {
    if (!isDownloadableUrl(target)) return;
    event.preventDefault();
    void queueDownload(
      sessionId,
      session,
      options,
      target,
      filenameFromUrl(target, `${gameName}.bin`),
      parts,
      lastPageUrl,
    );
  });

  window.webContents.on("did-navigate", (_event, target) => {
    if (/^https?:/i.test(target)) lastPageUrl = target;
  });

  const session = window.webContents.session;
  const onWillDownload = (event: Electron.Event, item: DownloadItem) => {
    const itemUrl = item.getURL();
    // blob:/data: cannot be replayed by the HTTP engine; leave those to the
    // webview's native save path instead of cancelling them.
    if (/^(?:blob|data):/i.test(itemUrl)) return;
    event.preventDefault();
    void queueDownload(
      sessionId,
      session,
      options,
      itemUrl,
      item.getFilename() || filenameFromUrl(itemUrl, `${gameName}.bin`),
      parts,
      lastPageUrl,
    );
  };
  session.on("will-download", onWillDownload);

  window.on("closed", () => {
    session.removeListener("will-download", onWillDownload);
    sessions.delete(sessionId);
    emit("resolver-session-ended", {
      sessionId,
      partsCaptured: parts.count,
      cancelled: true,
    });
  });

  try {
    await window.loadURL(url);
    window.show();
  } catch (error) {
    window.destroy();
    throw new Error(
      `Could not open the resolver page — ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { sessionId, ok: true };
}
