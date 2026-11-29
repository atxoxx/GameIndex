/**
 * In-app GameIndex Browser and download capture resolver.
 *
 * Remote pages stay in a sandboxed BrowserWindow. An isolated preload owns
 * the lightweight chrome and capture tray; this module owns native session
 * downloads, staging, and the explicit handoff into GameIndex Downloads.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  shell,
  session as electronSession,
  type DownloadItem,
} from "electron";

import { emit, emitTo, setWindowLabel } from "../../ipc";
import { resolverPreloadPath } from "../../surfaces/renderer";
import { configureChallengeSession } from "../../surfaces/authWindow";
import {
  WEBVIEW_CONSENT_SCRIPT,
  WEBVIEW_CONTENT_FILTER_SCRIPT,
} from "../../surfaces/webviewScripts";
import { getDownloadManager } from "../downloads/manager";
import {
  DEFAULT_MAX_CAPTURES,
  boundCaptureList,
  captureDedupeKey,
  classifyCapture,
  createCapture,
  deduplicateCaptures,
  extractCaptureFilename,
  groupMultipartCaptures,
  isCapturableUrl,
  isRetryEligible,
  markCaptureConfirmed,
  normalizeCaptureUrl,
  sanitizeCaptureFilename,
  transitionCapture,
  updateCaptureProgress,
  type ResolverCapture,
} from "./resolverCapture";
import type {
  ResolverBrowserState,
  ResolverCaptureConfirmationRequest,
  ResolverCaptureKind,
  ResolverCaptureView,
  ResolverTorrentSelectionRequest,
} from "../../../../shared/resolver";

export interface ResolverSessionStarted {
  sessionId: string;
  ok: boolean;
  reused?: boolean;
  navigated?: boolean;
  partsCaptured?: number;
  message?: string;
}

interface ResolverOptions {
  url: string;
  gameName: string;
  gameId: string | null;
  gamePoster?: string | null;
  savePath: string | null;
  autoExtract: boolean;
  sourceName: string;
  /** Run the cosmetic ad / cookie-banner filter on every page of this browser. */
  contentFilter: boolean;
}

interface ResolverSession {
  id: string;
  scopeKey: string;
  window: BrowserWindow;
  ownerWindow: BrowserWindow | null;
  options: ResolverOptions;
  contentFilterInstalled: boolean;
  savePath: string;
  tempDir: string;
  captures: Map<string, ResolverCapture>;
  downloads: Map<DownloadItem, string>;
  downloadListener: (event: Electron.Event, item: DownloadItem) => void;
  browserSession: Electron.Session;
  lastPageUrl: string;
  lastOwnerCaptureSnapshot: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

const sessions = new Map<string, ResolverSession>();
const sessionsByWindow = new Map<number, ResolverSession>();
const resolverScopeLocks = new Map<string, Promise<void>>();
const resolverContents = new WeakSet<Electron.WebContents>();
let creatingResolverWindow = 0;
// Native BrowserWindow chrome cannot read renderer CSS variables.
// eslint-disable-next-line gameindex/no-hardcoded-colors
const RESOLVER_BACKGROUND_COLOR = "#111113";

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function sessionForWindow(window: BrowserWindow | null): ResolverSession | null {
  return window ? sessionsByWindow.get(window.id) ?? null : null;
}

/** True while a GameIndex Browser window is being constructed. */
export function isResolverWindowCreationInProgress(): boolean {
  return creatingResolverWindow > 0;
}

/** True for WebContents that install the resolver's own navigation policy. */
export function isResolverWindowContents(contents: Electron.WebContents): boolean {
  return resolverContents.has(contents);
}

function refererOrigin(sourcePage: string | null): string | null {
  if (!sourcePage) return null;
  try {
    const origin = new URL(sourcePage).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

function formatBytes(bytes: number | null): string {
  if (bytes == null || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

function groupState(captures: ResolverCapture[]): ResolverCapture["state"] {
  if (captures.some((capture) => capture.state === "importing")) return "importing";
  if (captures.some((capture) => capture.state === "staging")) return "staging";
  if (captures.some((capture) => capture.state === "failed")) return "failed";
  if (captures.every((capture) => capture.state === "imported")) return "imported";
  if (captures.every((capture) => capture.state === "completed" || capture.state === "imported")) return "completed";
  if (captures.every((capture) => capture.state === "completed")) return "completed";
  return "available";
}

function captureViews(session: ResolverSession): ResolverCaptureView[] {
  const grouped = groupMultipartCaptures(Array.from(session.captures.values()));
  grouped.captures.forEach((capture) => session.captures.set(capture.id, capture));
  const leaderByGroup = new Map<string, string>();
  grouped.groups.forEach((group) => leaderByGroup.set(group.id, group.captures[0].id));
  const membersByLeader = new Map<string, ResolverCapture[]>();
  grouped.groups.forEach((group) => {
    membersByLeader.set(leaderByGroup.get(group.id)!, group.captures);
  });

  return grouped.captures
    .filter((capture) => !capture.groupId || leaderByGroup.get(capture.groupId) === capture.id)
    .map((capture) => {
      const members = membersByLeader.get(capture.id);
      const kind: ResolverCaptureKind = members ? "multipart" : capture.kind;
      const totalBytes = members
        ? members.reduce((sum, member) => sum + member.expectedBytes, 0)
        : capture.expectedBytes;
      const receivedBytes = members
        ? members.reduce((sum, member) => sum + member.receivedBytes, 0)
        : capture.receivedBytes;
      const speedBytesPerSecond = members
        ? members.reduce((sum, member) => sum + member.speedBytesPerSecond, 0)
        : capture.speedBytesPerSecond;
      return {
        id: capture.id,
        groupId: capture.groupId ? capture.id : undefined,
        groupKey: capture.groupId ?? undefined,
        url: capture.url,
        filename: capture.filename,
        host: capture.host ?? "",
        kind,
        state: members ? groupState(members) : capture.state,
        receivedBytes,
        totalBytes: totalBytes > 0 ? totalBytes : null,
        mimeType: capture.mimeType,
        retryable: members
          ? members.some((member) => isRetryEligible(member))
          : isRetryEligible(capture),
        confirmed: members
          ? members.every((member) => member.confirmed)
          : capture.confirmed,
        sourcePage: capture.sourcePage,
        speedBytesPerSecond,
        error: members?.find((member) => member.lastError)?.lastError ?? capture.lastError,
        downloadId: capture.importedDownloadId,
        partCount: members?.length,
      };
    });
}

function browserState(session: ResolverSession): ResolverBrowserState {
  return {
    sessionId: session.id,
    url: session.lastPageUrl,
    title: session.title,
    canGoBack: session.canGoBack,
    canGoForward: session.canGoForward,
    loading: session.loading,
    savePath: session.savePath,
    autoExtract: session.options.autoExtract,
    captures: captureViews(session),
  };
}

function publishState(session: ResolverSession): void {
  if (session.window.isDestroyed()) return;
  const state = browserState(session);
  emitTo(session.window, "resolver-state-changed", state);
  const snapshot = JSON.stringify({
    captures: state.captures,
    savePath: state.savePath,
    autoExtract: state.autoExtract,
  });
  if (
    session.ownerWindow &&
    !session.ownerWindow.isDestroyed() &&
    snapshot !== session.lastOwnerCaptureSnapshot
  ) {
    session.lastOwnerCaptureSnapshot = snapshot;
    emitTo(session.ownerWindow, "resolver-capture-updated", {
      sessionId: session.id,
      captures: state.captures,
      savePath: state.savePath,
      autoExtract: state.autoExtract,
    });
  }
}

function focusOwnerWindow(session: ResolverSession): void {
  const owner = session.ownerWindow;
  if (!owner || owner.isDestroyed()) return;
  if (owner.isMinimized()) owner.restore();
  owner.show();
  owner.focus();
}

function requestCaptureConfirmation(
  session: ResolverSession,
  captureId: string,
  options: { started?: boolean; paused?: boolean } = {},
): void {
  const capture = session.captures.get(captureId);
  if (!capture || capture.confirmed) return;
  const view = captureView(session, captureId);
  if (!view) return;
  const payload: ResolverCaptureConfirmationRequest = {
    sessionId: session.id,
    capture: view,
    savePath: session.savePath,
    gameName: session.options.gameName,
    autoExtract: session.options.autoExtract,
    started: options.started === true,
    paused: options.paused === true,
  };
  focusOwnerWindow(session);
  if (session.ownerWindow && !session.ownerWindow.isDestroyed()) {
    emitTo(session.ownerWindow, "resolver-capture-confirmation-requested", payload);
  }
}

function putCapture(session: ResolverSession, capture: ResolverCapture): ResolverCapture {
  const existing = Array.from(session.captures.values()).find(
    (candidate) => captureDedupeKey(candidate) === captureDedupeKey(capture),
  );
  const next = existing
    ? deduplicateCaptures([existing, capture])[0]
    : capture;
  session.captures.set(next.id, next);
  const bounded = boundCaptureList(Array.from(session.captures.values()), DEFAULT_MAX_CAPTURES);
  const kept = new Set(bounded.map((capture) => capture.id));
  session.captures.forEach((_capture, id) => {
    if (!kept.has(id)) session.captures.delete(id);
  });
  publishState(session);
  return session.captures.get(next.id) ?? next;
}

function registerLink(
  session: ResolverSession,
  url: string,
  filename?: string,
  assumeDownload = false,
): ResolverCapture | null {
  if (!isCapturableUrl(url, filename) && !(assumeDownload && /^https?:/i.test(url))) return null;
  const key = normalizeCaptureUrl(url);
  const existing = Array.from(session.captures.values()).find(
    (capture) => normalizeCaptureUrl(capture.url) === key,
  );
  if (existing) return existing;
  return putCapture(session, createCapture({
    id: newId("capture"),
    url,
    createdAt: Date.now(),
    initialState: "available",
    filename: filename || extractCaptureFilename(url),
    sourcePage: session.lastPageUrl,
  }));
}

function updateNavigation(session: ResolverSession): void {
  const contents = session.window.webContents;
  session.canGoBack = contents.canGoBack();
  session.canGoForward = contents.canGoForward();
  session.loading = contents.isLoading();
  session.title = contents.getTitle() || session.options.gameName;
  publishState(session);
}

function startNativeDownload(session: ResolverSession, item: DownloadItem): void {
  const id = newId("download");
  const filename = sanitizeCaptureFilename(
    item.getFilename() || extractCaptureFilename(item.getURL()) || "download.bin",
  );
  const tempPath = path.join(session.tempDir, `${id}-${filename}`);
  item.setSavePath(tempPath);
  const capture = putCapture(session, createCapture({
    id,
    url: item.getURL(),
    createdAt: Date.now(),
    initialState: "staging",
    filename,
    mimeType: item.getMimeType(),
    sourcePage: session.lastPageUrl,
    tempPath,
    expectedBytes: item.getTotalBytes(),
    receivedBytes: item.getReceivedBytes(),
    speedBytesPerSecond: item.getCurrentBytesPerSecond?.(),
    retryAvailable: /^https?:/i.test(item.getURL()),
  }));
  session.downloads.set(item, capture.id);

  item.on("updated", () => {
    const current = session.captures.get(capture.id);
    if (!current) return;
    session.captures.set(capture.id, updateCaptureProgress(current, {
      now: Date.now(),
      receivedBytes: item.getReceivedBytes(),
      expectedBytes: item.getTotalBytes(),
      speedBytesPerSecond: item.getCurrentBytesPerSecond?.(),
      mimeType: item.getMimeType(),
      tempPath: item.getSavePath(),
    }));
    publishState(session);
  });

  item.on("done", (_event, state) => {
    session.downloads.delete(item);
    const current = session.captures.get(capture.id);
    if (!current) return;
    const settled = updateCaptureProgress(current, {
      now: Date.now(),
      speedBytesPerSecond: 0,
    });
    if (state === "completed") {
      const completed = transitionCapture(settled, "completed", { now: Date.now() });
      session.captures.set(completed.id, completed);
      publishState(session);
      if (completed.confirmed) void importCapture(session, completed.id);
      return;
    }
    const failed = transitionCapture(settled, "failed", {
      now: Date.now(),
      error: state === "cancelled" ? "Download cancelled" : "Download interrupted",
      retryAvailable: /^https?:/i.test(current.url) && item.canResume(),
    });
    session.captures.set(failed.id, failed);
    publishState(session);
  });

  if (!capture.confirmed) {
    let paused = false;
    try {
      item.pause();
      paused = true;
    } catch {
      // Some download types cannot pause immediately; confirmation still
      // gates import, and the tray remains available as a fallback.
    }
    requestCaptureConfirmation(session, capture.id, { started: true, paused });
  }
}

function capturesForConfirm(session: ResolverSession, captureId: string): ResolverCapture[] {
  const capture = session.captures.get(captureId);
  if (!capture) return [];
  if (!capture.groupId) return [capture];
  return Array.from(session.captures.values())
    .filter((candidate) => candidate.groupId === capture.groupId)
    .sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }));
}

async function confirmCapture(session: ResolverSession, captureId: string): Promise<void> {
  const captures = capturesForConfirm(session, captureId);
  for (const capture of captures) {
    if (capture.state === "staging" && !capture.confirmed) {
      const confirmed = markCaptureConfirmed(capture);
      session.captures.set(confirmed.id, confirmed);
      publishState(session);
      for (const [item, downloadId] of session.downloads) {
        if (downloadId === confirmed.id) item.resume();
      }
      continue;
    }
    if (capture.state === "available" && capture.kind !== "magnet") {
      const staging = transitionCapture(capture, "staging", { now: Date.now() });
      session.captures.set(staging.id, staging);
      publishState(session);
      const referer = refererOrigin(capture.sourcePage);
      session.window.webContents.downloadURL(
        capture.url,
        referer ? { headers: { Referer: referer } } : undefined,
      );
      continue;
    }
    if (capture.state === "available" || capture.state === "completed") {
      const importing = transitionCapture(capture, "importing", { now: Date.now() });
      session.captures.set(importing.id, importing);
      publishState(session);
      await importCapture(session, importing.id);
    }
  }
}

async function importCapture(session: ResolverSession, captureId: string): Promise<void> {
  let capture = session.captures.get(captureId);
  if (!capture || !capture.confirmed) return;
  if (capture.state === "completed") {
    capture = transitionCapture(capture, "importing", { now: Date.now() });
    session.captures.set(capture.id, capture);
    publishState(session);
  }
  try {
    if (capture.kind === "file") {
      if (!capture.tempPath) throw new Error("The staged file is missing");
      const record = await getDownloadManager().importCompletedFile({
        captureId: capture.id,
        tempPath: capture.tempPath,
        filename: capture.filename,
        destinationDirectory: session.savePath,
        sourceUrl: capture.url,
        gameId: session.options.gameId,
        gamePoster: session.options.gamePoster,
        sourceName: session.options.sourceName,
        autoExtract: session.options.autoExtract,
        referer: refererOrigin(capture.sourcePage),
      });
      const current = session.captures.get(capture.id);
      if (!current || current.state !== "importing") return;
      session.captures.set(current.id, transitionCapture(current, "imported", {
        now: Date.now(),
        importedDownloadId: record.id,
      }));
    } else {
      await handoffTorrent(session, capture);
    }
  } catch (error) {
    const current = session.captures.get(capture.id);
    if (!current || current.state !== "importing") return;
    session.captures.set(current.id, transitionCapture(current, "failed", {
      now: Date.now(),
      error: error instanceof Error ? error.message : String(error),
    }));
  }
  publishState(session);
}

async function handoffTorrent(session: ResolverSession, capture: ResolverCapture): Promise<void> {
  const source = capture.kind === "magnet" ? capture.url : capture.tempPath;
  if (!source) throw new Error("The torrent file is missing");
  const record = await getDownloadManager().createTorrent({
    magnetUri: source,
    savePath: session.savePath,
    gameId: session.options.gameId,
    gamePoster: session.options.gamePoster,
    sourceName: session.options.sourceName,
    autoExtract: session.options.autoExtract,
    referer: refererOrigin(capture.sourcePage),
    listOnly: true,
  });
  const current = session.captures.get(capture.id);
  if (!current || current.state !== "importing") {
    await getDownloadManager().remove(record.id, true);
    return;
  }
  const payload: ResolverTorrentSelectionRequest = {
    sessionId: session.id,
    captureId: capture.id,
    downloadId: record.id,
    sourceUri: source,
    title: capture.filename.replace(/\.torrent$/i, "") || session.options.gameName,
    fileSize: formatBytes(record.totalSize),
    files: record.files.map((file) => ({ name: file.name, size: file.size })),
    savePath: session.savePath,
    gameId: session.options.gameId,
    gameName: session.options.gameName,
    gamePoster: session.options.gamePoster,
    sourceName: session.options.sourceName,
    autoExtract: session.options.autoExtract,
    referer: refererOrigin(capture.sourcePage),
  };
  emit("resolver-torrent-selection-requested", payload);
  session.captures.set(current.id, transitionCapture(current, "imported", {
    now: Date.now(),
    importedDownloadId: record.id,
  }));
}

function removeCapture(session: ResolverSession, capture: ResolverCapture): void {
  if (capture.state === "importing") return;
  session.downloads.forEach((downloadId, item) => {
    if (downloadId === capture.id) {
      item.cancel();
      session.downloads.delete(item);
    }
  });
  session.captures.delete(capture.id);
  if (capture.tempPath) void fs.promises.rm(capture.tempPath, { force: true });
}

function dismissCapture(session: ResolverSession, captureId: string): void {
  capturesForConfirm(session, captureId).forEach((capture) => removeCapture(session, capture));
  publishState(session);
}

function retryCapture(session: ResolverSession, captureId: string): ResolverCapture | null {
  const capture = session.captures.get(captureId);
  if (!capture) return null;
  const candidates = capture.groupId
    ? capturesForConfirm(session, capture.id).filter((member) => isRetryEligible(member))
    : isRetryEligible(capture)
      ? [capture]
      : [];
  if (candidates.length === 0) return null;

  candidates.forEach((member) => removeCapture(session, member));
  let firstView: ResolverCaptureView | null = null;
  for (const member of candidates) {
    const fresh = putCapture(session, createCapture({
      id: newId("capture"),
      url: member.url,
      createdAt: Date.now(),
      initialState: "available",
      filename: member.filename,
      mimeType: member.mimeType,
      sourcePage: member.sourcePage,
    }));
    firstView ??= captureView(session, fresh.id);
    void confirmCapture(session, fresh.id);
  }
  publishState(session);
  return firstView ? session.captures.get(firstView.id) ?? null : null;
}

async function chooseSavePath(
  session: ResolverSession,
  requested?: string,
  parentWindow: BrowserWindow = session.ownerWindow ?? session.window,
): Promise<string> {
  let next = requested?.trim();
  if (!next) {
    const dialogParent = parentWindow.isDestroyed() ? session.window : parentWindow;
    const result = await dialog.showOpenDialog(dialogParent, {
      title: "Choose download folder",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return session.savePath;
    next = result.filePaths[0];
  }
  const stat = await fs.promises.stat(next);
  if (!stat.isDirectory()) throw new Error("The selected save path is not a folder");
  session.savePath = path.resolve(next);
  publishState(session);
  return session.savePath;
}

/**
 * Run the same cosmetic ad / cookie-consent sweep the preview webviews use.
 * The resolver window shares the app's vendored scripts, but its capture flow
 * still needs every request to reach the page: this only hides slots and
 * dismisses banners, it never cancels network traffic.
 */
function installCosmeticFilter(
  window: BrowserWindow,
  isEnabled: () => boolean,
): void {
  const contents = window.webContents;
  const run = () => {
    if (contents.isDestroyed() || !isEnabled()) return;
    contents.executeJavaScript(WEBVIEW_CONSENT_SCRIPT, true).catch(() => {
      /* navigation raced the injection */
    });
    contents.executeJavaScript(WEBVIEW_CONTENT_FILTER_SCRIPT, true).catch(() => {
      /* navigation raced the injection */
    });
  };
  contents.on("dom-ready", run);
  contents.on("did-finish-load", run);
}

function installContextMenu(session: ResolverSession): void {
  session.window.webContents.on("context-menu", (event, params) => {
    if (!params.linkURL || !/^(?:https?|magnet:)/i.test(params.linkURL)) return;
    event.preventDefault();
    const template = [
      {
        label: "Capture in GameIndex",
        click: () => {
          requestResolverCapture(
            session.window,
            params.linkURL,
            params.linkText || undefined,
            true,
          );
        },
      },
      { label: "Open in external browser", click: () => void shell.openExternal(params.linkURL) },
      { role: "copy" as const },
    ];
    Menu.buildFromTemplate(template).popup({ window: session.window });
  });
}

async function cleanupSession(session: ResolverSession): Promise<void> {
  session.browserSession.removeListener("will-download", session.downloadListener);
  sessions.delete(session.id);
  sessionsByWindow.delete(session.window.id);
  session.downloads.forEach((_captureId, item) => item.cancel());
  session.downloads.clear();
  await fs.promises.rm(session.tempDir, { recursive: true, force: true }).catch(() => {});
  emit("resolver-session-ended", {
    sessionId: session.id,
    partsCaptured: Array.from(session.captures.values()).filter(
      (capture) => capture.state === "imported",
    ).length,
    cancelled: true,
  });
}

function resolverScopeKey(
  ownerWindow: BrowserWindow | null,
  gameId: unknown,
  gameName: unknown,
): string {
  const gameIdentity = typeof gameId === "string" && gameId.trim()
    ? `id:${gameId.trim()}`
    : `name:${typeof gameName === "string" ? gameName.trim().toLowerCase() : "download"}`;
  return `${ownerWindow?.id ?? "standalone"}:${gameIdentity}`;
}

function resolverPartition(scopeKey: string): string {
  const digest = createHash("sha256").update(scopeKey).digest("hex").slice(0, 20);
  return `persist:download-resolver-${digest}`;
}

/** `open_download_resolver` — returns immediately; capture updates arrive as events. */
export async function openDownloadResolver(args: {
  url: unknown;
  gameName: unknown;
  gameId: unknown;
  gamePoster?: unknown;
  savePath: unknown;
  autoExtract: unknown;
  sourceName: unknown;
  contentFilter?: unknown;
}, ownerWindow: BrowserWindow | null = null): Promise<ResolverSessionStarted> {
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

  const gameName =
    typeof args.gameName === "string" && args.gameName.trim()
      ? args.gameName.trim()
      : "Download";
  const options: ResolverOptions = {
    url,
    gameName,
    gameId: typeof args.gameId === "string" && args.gameId ? args.gameId : null,
    gamePoster: typeof args.gamePoster === "string" ? args.gamePoster : null,
    savePath: typeof args.savePath === "string" && args.savePath ? args.savePath : null,
    autoExtract: args.autoExtract === true,
    sourceName:
      typeof args.sourceName === "string" && args.sourceName.trim()
        ? args.sourceName.trim()
        : "GameIndex Browser",
    // Absent flag (older callers) keeps the filter on, like the preview
    // webviews. The renderer passes the current Settings toggle explicitly.
    contentFilter: args.contentFilter === undefined ? true : args.contentFilter === true,
  };
  const scopeKey = resolverScopeKey(ownerWindow, args.gameId, gameName);
  const previousLock = resolverScopeLocks.get(scopeKey);
  if (previousLock) await previousLock;
  let releaseLock!: () => void;
  const lock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  resolverScopeLocks.set(scopeKey, lock);
  try {
  const existing = Array.from(sessions.values()).find(
    (session) => session.scopeKey === scopeKey && !session.window.isDestroyed(),
  );
  if (existing) {
    existing.options = {
      ...existing.options,
      ...options,
      url,
    };
    if (options.savePath) existing.savePath = path.resolve(options.savePath);
    if (options.contentFilter && !existing.contentFilterInstalled) {
      installCosmeticFilter(existing.window, () => existing.options.contentFilter);
      existing.contentFilterInstalled = true;
    }
    let navigated = false;
    try {
      navigated = new URL(existing.lastPageUrl).toString() !== parsed.toString();
    } catch {
      navigated = true;
    }
    existing.window.show();
    existing.window.focus();
    publishState(existing);
    if (navigated) {
      void existing.window.loadURL(parsed.toString()).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("ERR_ABORTED") || (error as { code?: string })?.code === "ERR_ABORTED") {
          return;
        }
        emitTo(existing.window, "resolver-error", `Could not open the browser — ${message}`);
      });
    }
    return {
      sessionId: existing.id,
      ok: true,
      reused: true,
      navigated,
      partsCaptured: Array.from(existing.captures.values()).filter(
        (capture) => capture.state === "imported",
      ).length,
      message: navigated ? "Navigated existing browser" : "Focused existing browser",
    };
  }
  const sessionId = newId("resolver");
  const tempDir = path.join(app.getPath("temp"), "gameindex-resolver", sessionId);
  await fs.promises.mkdir(tempDir, { recursive: true });
  const partition = resolverPartition(scopeKey);
  const browserSession = electronSession.fromPartition(partition, { cache: true });
  const userAgent = configureChallengeSession(browserSession);

  const window = (() => {
    creatingResolverWindow += 1;
    try {
      return new BrowserWindow({
        title: `GameIndex Browser — ${gameName}`,
        width: 1180,
        height: 780,
        center: true,
        resizable: true,
        show: true,
        titleBarStyle: "hidden",
        backgroundColor: RESOLVER_BACKGROUND_COLOR,
        webPreferences: {
          partition,
          preload: resolverPreloadPath(),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: false,
          webSecurity: true,
          spellcheck: false,
          devTools: Boolean(process.env.ELECTRON_RENDERER_URL),
        },
      });
    } finally {
      creatingResolverWindow -= 1;
    }
  })();
  resolverContents.add(window.webContents);
  setWindowLabel(window, `download-resolver:${sessionId}`);
  const session: ResolverSession = {
    id: sessionId,
    scopeKey,
    window,
    ownerWindow,
    options,
    contentFilterInstalled: options.contentFilter,
    savePath: path.resolve(options.savePath || app.getPath("downloads")),
    tempDir,
    captures: new Map(),
    downloads: new Map(),
    downloadListener: () => {},
    browserSession,
    lastPageUrl: url,
    lastOwnerCaptureSnapshot: "[]",
    title: gameName,
    loading: true,
    canGoBack: false,
    canGoForward: false,
  };
  sessions.set(sessionId, session);
  sessionsByWindow.set(window.id, session);

  window.webContents.setUserAgent(userAgent);
  installContextMenu(session);
  if (options.contentFilter) {
    installCosmeticFilter(window, () => session.options.contentFilter);
  }
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^magnet:/i.test(target)) {
      const capture = registerLink(session, target);
      if (capture) requestCaptureConfirmation(session, capture.id);
      return { action: "deny" };
    }
    if (/^https?:/i.test(target)) {
      if (isCapturableUrl(target)) {
        const capture = registerLink(session, target);
        if (capture) requestCaptureConfirmation(session, capture.id);
      } else {
        void window.webContents.loadURL(target);
      }
      return { action: "deny" };
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, target) => {
    if (/^https?:/i.test(target)) {
      if (isCapturableUrl(target)) {
        event.preventDefault();
        const capture = registerLink(session, target);
        if (capture) requestCaptureConfirmation(session, capture.id);
      } else {
        session.lastPageUrl = target;
      }
      return;
    }
    if (/^magnet:/i.test(target)) {
      event.preventDefault();
      const capture = registerLink(session, target);
      if (capture) requestCaptureConfirmation(session, capture.id);
      return;
    }
    // Blob/data navigations can become native downloads; about:blank is inert.
    if (/^(?:blob:|data:|about:blank$)/i.test(target)) return;
    event.preventDefault();
  });
  window.webContents.on("will-redirect", (details) => {
    if (!/^https?:/i.test(details.url)) details.preventDefault();
  });
  window.webContents.on("did-navigate", (_event, target) => {
    session.lastPageUrl = target;
    updateNavigation(session);
  });
  window.webContents.on("did-navigate-in-page", (_event, target) => {
    session.lastPageUrl = target;
    updateNavigation(session);
  });
  window.webContents.on("did-start-loading", () => updateNavigation(session));
  window.webContents.on("did-stop-loading", () => updateNavigation(session));
  window.webContents.on("page-title-updated", (_event, title) => {
    session.title = title;
    publishState(session);
  });
  session.downloadListener = (_event, item) => {
    // The partition persists across resolver windows. A late event from an old
    // session must never be captured into a newly reopened browser.
    if (sessions.get(session.id) === session) startNativeDownload(session, item);
  };
  browserSession.on("will-download", session.downloadListener);

  window.on("closed", () => {
    void cleanupSession(session);
  });

  // Show the window before navigation. Cloudflare interstitials may redirect
  // or auto-submit, and the original loadURL promise can reject with
  // ERR_ABORTED while the challenge continues in the webContents.
  window.show();
  publishState(session);
  void window.loadURL(url).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("ERR_ABORTED") || (error as { code?: string })?.code === "ERR_ABORTED") {
      return;
    }
    emitTo(window, "resolver-error", `Could not open the browser — ${message}`);
  });

  return { sessionId, ok: true };
  } finally {
    releaseLock();
    if (resolverScopeLocks.get(scopeKey) === lock) {
      resolverScopeLocks.delete(scopeKey);
    }
  }
}

export function getResolverState(window: BrowserWindow | null): ResolverBrowserState | null {
  const session = sessionForWindow(window);
  return session ? browserState(session) : null;
}

export async function navigateResolver(window: BrowserWindow | null, url: string): Promise<void> {
  const session = sessionForWindow(window);
  if (!session) throw new Error("No GameIndex Browser session is open");
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only HTTP(S) pages can be opened");
  }
  await session.window.webContents.loadURL(parsed.toString());
}

export async function setResolverSavePath(
  window: BrowserWindow | null,
  requested?: string,
): Promise<string> {
  const session = sessionForWindow(window);
  if (!session) throw new Error("No GameIndex Browser session is open");
  return chooseSavePath(session, requested);
}

export async function setResolverSessionSavePath(
  sessionId: string,
  requested?: string,
): Promise<string> {
  const session = sessions.get(sessionId);
  if (!session) throw new Error("The GameIndex Browser session is no longer open");
  return chooseSavePath(session, requested);
}

export function setResolverSessionAutoExtract(
  sessionId: string,
  autoExtract: boolean,
): void {
  const session = sessions.get(sessionId);
  if (!session) throw new Error("The GameIndex Browser session is no longer open");
  session.options.autoExtract = autoExtract;
  publishState(session);
}

function captureView(session: ResolverSession, captureId: string): ResolverCaptureView | null {
  const views = captureViews(session);
  const direct = views.find((view) => view.id === captureId);
  if (direct) return direct;
  const groupId = session.captures.get(captureId)?.groupId;
  if (!groupId) return null;
  return views.find(
    (view) => view.groupId && session.captures.get(view.id)?.groupId === groupId,
  ) ?? null;
}

export function registerResolverLink(
  window: BrowserWindow | null,
  url: string,
  filename?: string,
): ResolverCaptureView | null {
  const session = sessionForWindow(window);
  if (!session) return null;
  const capture = registerLink(session, url, filename);
  return capture ? captureView(session, capture.id) : null;
}

export function requestResolverCapture(
  window: BrowserWindow | null,
  url: string,
  filename?: string,
  assumeDownload = false,
): ResolverCaptureView | null {
  const session = sessionForWindow(window);
  if (!session) return null;
  const capture = registerLink(session, url, filename, assumeDownload);
  if (!capture) return null;
  requestCaptureConfirmation(session, capture.id);
  return captureView(session, capture.id);
}

export async function confirmResolverCapture(
  window: BrowserWindow | null,
  captureId: string,
): Promise<void> {
  const session = sessionForWindow(window);
  if (!session) throw new Error("No GameIndex Browser session is open");
  await confirmCapture(session, captureId);
}

export async function confirmResolverSessionCapture(
  sessionId: string,
  captureId: string,
): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session) throw new Error("The GameIndex Browser session is no longer open");
  await confirmCapture(session, captureId);
}

export function dismissResolverSessionCapture(sessionId: string, captureId: string): void {
  const session = sessions.get(sessionId);
  if (session) dismissCapture(session, captureId);
}

export function retryResolverSessionCapture(
  sessionId: string,
  captureId: string,
): ResolverCaptureView | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  const fresh = retryCapture(session, captureId);
  return fresh ? captureView(session, fresh.id) : null;
}

export function focusResolverSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session || session.window.isDestroyed()) return;
  if (session.window.isMinimized()) session.window.restore();
  session.window.show();
  session.window.focus();
}

export function dismissResolverCapture(window: BrowserWindow | null, captureId: string): void {
  const session = sessionForWindow(window);
  if (session) dismissCapture(session, captureId);
}

export function retryResolverCapture(window: BrowserWindow | null, captureId: string): void {
  const session = sessionForWindow(window);
  if (session) retryCapture(session, captureId);
}

export function closeResolver(window: BrowserWindow | null): void {
  const session = sessionForWindow(window);
  session?.window.close();
}

/** True for direct-download URLs or magnet links. */
export function isDownloadableUrl(url: string): boolean {
  return isCapturableUrl(url) || classifyCapture(url).kind === "magnet";
}
