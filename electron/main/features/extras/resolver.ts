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
  createCapture,
  deduplicateCaptures,
  extractCaptureFilename,
  groupMultipartCaptures,
  isBlockedAdRedirectUrl,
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
  /** Pending confirmed replays waiting for their native download to register. */
  replayTimers: Map<string, { startedAt: number; timer: NodeJS.Timeout }>;
  /** Capture view ids a confirmation request was already sent for. */
  confirmationSent: Set<string>;
  /** True once the owner modal detached (hidden window, ownerless). */
  detached: boolean;
  /** Capture ids with a placeholder download record begun in the manager. */
  placeholderBegun: Set<string>;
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
/** A confirmed replay with no native download after this long has failed. */
const REPLAY_TIMEOUT_MS = 30_000;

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

/**
 * The full source-page URL as Referer. Hosters commonly validate the page
 * the user actually came from; an origin-only Referer gets bounced.
 */
function captureReferer(capture: Pick<ResolverCapture, "sourcePage">): string | undefined {
  const sourcePage = capture.sourcePage?.trim();
  if (!sourcePage) return undefined;
  try {
    const parsed = new URL(sourcePage);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Approximate registrable domain (eTLD+1): the last two DNS labels.
 * IP literals and single-label hosts compare whole. Known approximation:
 * multi-label public suffixes (`example.co.uk`) collapse to `co.uk`, so
 * sibling subdomains there read as cross-host — acceptable here, where
 * the cost is only denying an in-place popup load, never a capture.
 */
function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  if (labels.every((label) => /^\d{1,3}$/.test(label))) return labels.join(".");
  return labels.slice(-2).join(".");
}

function sameRegistrableDomain(a: string, b: string): boolean {
  try {
    return (
      registrableDomain(new URL(a).hostname) === registrableDomain(new URL(b).hostname)
    );
  } catch {
    return false;
  }
}

/** True when `url` is on the very host the session was opened with. */
function isSessionInitialUrl(session: ResolverSession, url: string): boolean {
  try {
    return (
      new URL(url).hostname.toLowerCase() ===
      new URL(session.options.url).hostname.toLowerCase()
    );
  } catch {
    return false;
  }
}

/** Surface a blocked ad navigation/popup in the resolver tray. Never throws. */
function notifyBlockedAd(session: ResolverSession, target: string, kind: "redirect" | "popup"): void {
  try {
    if (session.window.isDestroyed()) return;
    let host = "";
    try {
      host = new URL(target).hostname;
    } catch {
      host = "";
    }
    const message =
      kind === "popup"
        ? host
          ? `Blocked popup to ${host}`
          : "Blocked popup"
        : host
          ? `Blocked ad redirect to ${host}`
          : "Blocked ad redirect";
    emitTo(session.window, "resolver-error", message);
  } catch {
    // Best-effort notice only.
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

/**
 * Recompute multipart groupIds over the session's captures and persist
 * them. Called at mutation time (putCapture, progress/done handlers,
 * confirm/import/dismiss paths) so confirmation logic reading groupId
 * never depends on a render having happened first.
 */
function regroupCaptures(session: ResolverSession): void {
  const grouped = groupMultipartCaptures(Array.from(session.captures.values()));
  grouped.captures.forEach((capture) => session.captures.set(capture.id, capture));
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

function liveItemForCapture(session: ResolverSession, captureId: string): boolean {
  for (const downloadId of session.downloads.values()) {
    if (downloadId === captureId) return true;
  }
  return false;
}

/** True when a live native download already covers this (normalized) URL. */
function hasLiveDownloadForUrl(session: ResolverSession, url: string): boolean {
  const target = normalizeCaptureUrl(url);
  for (const [item, captureId] of session.downloads) {
    if (normalizeCaptureUrl(item.getURL()) === target) return true;
    const capture = session.captures.get(captureId);
    if (capture && normalizeCaptureUrl(capture.url) === target) return true;
  }
  return false;
}

function clearReplayTimeout(session: ResolverSession, captureId: string): void {
  const pending = session.replayTimers.get(captureId);
  if (!pending) return;
  clearTimeout(pending.timer);
  session.replayTimers.delete(captureId);
}

/** Cancel replay deadlines for every staging capture matching `url`. */
function clearReplayTimersForUrl(session: ResolverSession, url: string): void {
  const target = normalizeCaptureUrl(url);
  for (const captureId of Array.from(session.replayTimers.keys())) {
    const capture = session.captures.get(captureId);
    if (capture && normalizeCaptureUrl(capture.url) === target) {
      clearReplayTimeout(session, captureId);
    }
  }
}

/**
 * Arm the replay deadline for a confirmed capture replayed via
 * `downloadURL`. If the matching native download registers
 * (startNativeDownload clears the timer), nothing happens; otherwise the
 * capture fails retryably instead of hanging in `staging` forever.
 */
function armReplayTimeout(session: ResolverSession, captureId: string): void {
  clearReplayTimeout(session, captureId);
  const timer = setTimeout(() => {
    session.replayTimers.delete(captureId);
    if (sessions.get(session.id) !== session || session.window.isDestroyed()) return;
    const current = session.captures.get(captureId);
    if (!current || current.state !== "staging") return;
    if (liveItemForCapture(session, captureId)) return;
    failCapture(
      session,
      captureId,
      "The download did not start within 30 seconds — the link may have expired or returned a page instead of a file.",
    );
  }, REPLAY_TIMEOUT_MS);
  timer.unref?.();
  session.replayTimers.set(captureId, { startedAt: Date.now(), timer });
}

/**
 * Land a capture in `failed` with a visible error and published state.
 * Every failure path in the native-download / import pipeline funnels
 * here so no capture silently sticks in staging/importing.
 */
function failCapture(
  session: ResolverSession,
  captureId: string,
  message: string,
  retryAvailable?: boolean,
): void {
  const current = session.captures.get(captureId);
  if (!current || current.state === "imported" || current.state === "dismissed") return;
  clearReplayTimeout(session, captureId);
  let failed: ResolverCapture;
  try {
    failed = transitionCapture(current, "failed", {
      now: Date.now(),
      error: message,
      ...(retryAvailable !== undefined ? { retryAvailable } : {}),
    });
  } catch {
    // The state machine rejects a few source states (e.g. completed);
    // force the record so the failure is still visible, never silent.
    failed = {
      ...current,
      state: "failed",
      lastError: message,
      ...(retryAvailable !== undefined ? { retryAvailable } : {}),
      updatedAt: Date.now(),
    };
  }
  session.captures.set(failed.id, failed);
  regroupCaptures(session);
  publishState(session);
  maybeCleanupDetached(session);
}

/** Guard against importing an empty/error-page staged file as the download. */
async function assertStagedFileHasData(tempPath: string): Promise<void> {
  let size: number;
  try {
    size = (await fs.promises.stat(tempPath)).size;
  } catch {
    throw new Error("The staged file is missing");
  }
  if (size <= 0) {
    throw new Error(
      "The captured download contained no data — the server likely returned an error page instead of the file.",
    );
  }
}

/** Tell the owner modal a native download was intercepted (toast/part count). */
function emitDownloadIntercepted(session: ResolverSession, filename: string): void {
  const owner = session.ownerWindow;
  if (!owner || owner.isDestroyed()) return;
  const partsCaptured = Array.from(session.captures.values()).filter(
    (capture) => capture.state === "imported" || capture.state === "staging",
  ).length;
  emitTo(owner, "download-intercepted", {
    sessionId: session.id,
    filename,
    partsCaptured,
  });
}

function focusOwnerWindow(session: ResolverSession): void {
  const owner = session.ownerWindow;
  if (!owner || owner.isDestroyed()) return;
  // Background capture confirmations must not restore/show a window the user
  // minimized or hid; only bring an already-visible window forward.
  if (!owner.isVisible() || owner.isMinimized()) return;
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
  // Exactly one confirmation request per capture view: the same URL races
  // in via preload click, will-navigate, and window-open, reusing the
  // capture id — none of those may re-fire the modal prompt.
  if (session.confirmationSent.has(view.id)) return;
  session.confirmationSent.add(view.id);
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
  regroupCaptures(session);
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
  const url = item.getURL();
  const mimeType = item.getMimeType();
  let filename = sanitizeCaptureFilename(
    item.getFilename() || extractCaptureFilename(url) || "download.bin",
  );
  // Keep the .torrent suffix on the staged file so the torrent handoff
  // source stays recognisable even when a server filename drops it.
  if (
    (/\.torrent(?:[?#]|$)/i.test(url) || /bittorrent/i.test(mimeType)) &&
    !/\.torrent$/i.test(filename)
  ) {
    filename += ".torrent";
  }
  const tempPath = path.join(session.tempDir, `${id}-${filename}`);
  item.setSavePath(tempPath);
  // putCapture merges by normalized URL: when this native download is the
  // landing of a confirmed replay, the records merge onto the replayed
  // capture's id (confirmation preserved) instead of minting a second
  // capture for the same file. A post-redirect URL that no longer matches
  // stays a separate capture — handled by the replay guard in
  // confirmCapture, which never re-downloads a URL with a live item.
  const capture = putCapture(session, createCapture({
    id,
    url,
    createdAt: Date.now(),
    initialState: "staging",
    filename,
    mimeType,
    sourcePage: session.lastPageUrl,
    tempPath,
    expectedBytes: item.getTotalBytes(),
    receivedBytes: item.getReceivedBytes(),
    speedBytesPerSecond: item.getCurrentBytesPerSecond?.(),
    retryAvailable: /^https?:/i.test(url),
  }));
  session.downloads.set(item, capture.id);
  clearReplayTimersForUrl(session, url);
  emitDownloadIntercepted(session, filename);

  item.on("updated", () => {
    try {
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
      regroupCaptures(session);
      publishState(session);
      if (session.placeholderBegun.has(capture.id)) {
        try {
          getDownloadManager().updateCapturedDownloadProgress(
            capture.id,
            item.getReceivedBytes(),
            item.getTotalBytes(),
            item.getCurrentBytesPerSecond?.() ?? 0,
          );
        } catch {
          // Progress mirroring is cosmetic; staging continues regardless.
        }
      }
    } catch (error) {
      failCapture(session, capture.id, error instanceof Error ? error.message : String(error));
    }
  });

  item.on("done", (_event, state) => {
    session.downloads.delete(item);
    try {
      const current = session.captures.get(capture.id);
      if (!current) return;
      const settled = updateCaptureProgress(current, {
        now: Date.now(),
        speedBytesPerSecond: 0,
      });
      if (state === "completed") {
        const completed = transitionCapture(settled, "completed", { now: Date.now() });
        session.captures.set(completed.id, completed);
        regroupCaptures(session);
        publishState(session);
        if (completed.confirmed) {
          // importCapture transitions to importing synchronously before
          // its first await, so the detached-cleanup check below sees the
          // active state and keeps the hidden window alive.
          void importCapture(session, completed.id).catch((error: unknown) => {
            failCapture(
              session,
              completed.id,
              error instanceof Error ? error.message : String(error),
            );
          });
        }
        maybeCleanupDetached(session);
        return;
      }
      clearReplayTimeout(session, capture.id);
      const failed = transitionCapture(settled, "failed", {
        now: Date.now(),
        error: state === "cancelled" ? "Download cancelled" : "Download interrupted",
        retryAvailable: /^https?:/i.test(current.url) && item.canResume(),
      });
      session.captures.set(failed.id, failed);
      regroupCaptures(session);
      publishState(session);
      maybeCleanupDetached(session);
    } catch (error) {
      failCapture(session, capture.id, error instanceof Error ? error.message : String(error));
    }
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
  // Grouping is recomputed at mutation time (putCapture, progress/done),
  // so capturesForConfirm reliably returns every part of a group.
  regroupCaptures(session);
  const captures = capturesForConfirm(session, captureId);
  for (const capture of captures) {
    if (capture.state === "staging" && !capture.confirmed) {
      const confirmed = markCaptureConfirmed(capture);
      session.captures.set(confirmed.id, confirmed);
      beginPlaceholder(session, confirmed);
      regroupCaptures(session);
      publishState(session);
      for (const [item, downloadId] of session.downloads) {
        if (downloadId === confirmed.id) item.resume();
      }
      continue;
    }
    if (capture.state === "available" && capture.kind !== "magnet") {
      // Never replay-download a URL that already has a live native item:
      // those handlers drive the capture to completion on their own.
      if (liveItemForCapture(session, capture.id) || hasLiveDownloadForUrl(session, capture.url)) {
        continue;
      }
      const staging = transitionCapture(capture, "staging", { now: Date.now() });
      session.captures.set(staging.id, staging);
      beginPlaceholder(session, staging);
      regroupCaptures(session);
      publishState(session);
      // Arm the replay deadline BEFORE starting the download: if no
      // will-download registers for this replay (interstitial, rejected
      // headers, network error), the capture fails retryably instead of
      // hanging in staging forever. startNativeDownload clears it.
      armReplayTimeout(session, staging.id);
      const referer = captureReferer(staging);
      try {
        session.window.webContents.downloadURL(
          staging.url,
          referer ? { headers: { Referer: referer } } : undefined,
        );
      } catch (error) {
        failCapture(
          session,
          staging.id,
          `Could not start the download: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      continue;
    }
    if (capture.state === "available" || capture.state === "completed") {
      const importing = transitionCapture(capture, "importing", { now: Date.now() });
      session.captures.set(importing.id, importing);
      regroupCaptures(session);
      publishState(session);
      try {
        await importCapture(session, importing.id);
      } catch (error) {
        failCapture(session, importing.id, error instanceof Error ? error.message : String(error));
      }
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
      // The user removed the placeholder record mid-staging: never
      // resurrect it. Delete the staged file and land as failed below.
      if (
        session.placeholderBegun.has(capture.id) &&
        !getDownloadManager().hasDownload(capture.id)
      ) {
        session.placeholderBegun.delete(capture.id);
        await fs.promises.rm(capture.tempPath, { force: true }).catch(() => {});
        throw new Error("Download cancelled");
      }
      // importCompletedFile happily imports a 0-byte error page as the
      // "file"; refuse empty staging here so it lands as a failed,
      // retryable capture instead of a bogus completed record.
      await assertStagedFileHasData(capture.tempPath);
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
        referer: captureReferer(capture),
      });
      const current = session.captures.get(capture.id);
      if (!current || current.state !== "importing") return;
      session.captures.set(current.id, transitionCapture(current, "imported", {
        now: Date.now(),
        importedDownloadId: record.id,
      }));
      session.placeholderBegun.delete(capture.id);
    } else {
      await handoffTorrent(session, capture);
    }
  } catch (error) {
    const current = session.captures.get(capture.id);
    if (!current || current.state !== "importing") return;
    session.placeholderBegun.delete(capture.id);
    session.captures.set(current.id, transitionCapture(current, "failed", {
      now: Date.now(),
      error: error instanceof Error ? error.message : String(error),
    }));
  }
  regroupCaptures(session);
  publishState(session);
  maybeCleanupDetached(session);
}

async function handoffTorrent(session: ResolverSession, capture: ResolverCapture): Promise<void> {
  const source = capture.kind === "magnet" ? capture.url : capture.tempPath;
  if (!source) throw new Error("The torrent file is missing");
  // A staged .torrent must actually contain bytes before createTorrent
  // parses it; an empty/error-page file surfaces here as a failed capture
  // (via importCapture's catch) instead of a bogus torrent record. The
  // temp path itself is a valid createTorrent source on every platform
  // (absolute local path, .torrent suffix kept by startNativeDownload).
  if (capture.kind !== "magnet") await assertStagedFileHasData(source);
  const record = await getDownloadManager().createTorrent({
    magnetUri: source,
    savePath: session.savePath,
    gameId: session.options.gameId,
    gamePoster: session.options.gamePoster,
    sourceName: session.options.sourceName,
    autoExtract: session.options.autoExtract,
    referer: captureReferer(capture),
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
    referer: captureReferer(capture),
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
  clearReplayTimeout(session, capture.id);
  session.confirmationSent.delete(capture.id);
  session.captures.delete(capture.id);
  if (capture.tempPath) void fs.promises.rm(capture.tempPath, { force: true });
}

function dismissCapture(session: ResolverSession, captureId: string): void {
  regroupCaptures(session);
  capturesForConfirm(session, captureId).forEach((capture) => removeCapture(session, capture));
  regroupCaptures(session);
  publishState(session);
  maybeCleanupDetached(session);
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
  for (const pending of session.replayTimers.values()) clearTimeout(pending.timer);
  session.replayTimers.clear();
  session.confirmationSent.clear();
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

/**
 * Begin the manager placeholder record for a just-confirmed file capture
 * so the downloads badge/popover shows live staging progress. File kind
 * only: magnet/torrent captures get their record from the selection
 * handoff instead. Best-effort — progress mirroring is cosmetic and must
 * never break staging.
 */
function beginPlaceholder(session: ResolverSession, capture: ResolverCapture): void {
  if (capture.kind !== "file") return;
  try {
    getDownloadManager().beginCapturedFileDownload({
      captureId: capture.id,
      filename: capture.filename,
      sourceUrl: capture.url,
      destinationDirectory: session.savePath,
      gameId: session.options.gameId,
      gamePoster: session.options.gamePoster,
      sourceName: session.options.sourceName,
      referer: captureReferer(capture),
      totalBytes: capture.expectedBytes > 0 ? capture.expectedBytes : undefined,
      autoExtract: session.options.autoExtract,
    });
    session.placeholderBegun.add(capture.id);
  } catch {
    // Staging continues without a placeholder; import still works.
  }
}

/**
 * A detached session whose captures have all settled has no reason to
 * keep its hidden window alive: close it so the existing closed-handler
 * cleanup runs. Guarded against use-after-cleanup races.
 */
function maybeCleanupDetached(session: ResolverSession): void {
  if (!session.detached) return;
  if (sessions.get(session.id) !== session || session.window.isDestroyed()) return;
  const active = Array.from(session.captures.values()).some(
    (capture) => capture.state === "staging" || capture.state === "importing",
  );
  if (active) return;
  session.window.close();
}

/**
 * `resolver_detach_session`: the owner modal confirmed a file download and
 * closed. Keep the BrowserWindow + partition session alive (hidden) so
 * Chromium staging finishes in the background, drop the owner link, and
 * dismiss every capture that was never confirmed (it can no longer be
 * confirmed). Auto-cleanup closes the window once nothing is active.
 */
export function detachResolverSession(sessionId: string): boolean {
  const session = sessions.get(sessionId);
  if (!session || session.window.isDestroyed()) return false;
  session.detached = true;
  session.ownerWindow = null;
  for (const capture of Array.from(session.captures.values())) {
    if (!capture.confirmed && capture.state !== "importing") {
      removeCapture(session, capture);
    }
  }
  regroupCaptures(session);
  if (!session.window.isDestroyed()) session.window.hide();
  publishState(session);
  maybeCleanupDetached(session);
  return true;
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
    // Reopening a detached (background) session re-attaches it: restore
    // the owner and show the hidden window again.
    if (existing.detached) {
      existing.detached = false;
      if (ownerWindow) existing.ownerWindow = ownerWindow;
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
    replayTimers: new Map(),
    confirmationSent: new Set(),
    detached: false,
    placeholderBegun: new Set(),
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
      } else if (isBlockedAdRedirectUrl(target)) {
        // Known ad/popup network: denied regardless of host relation.
        notifyBlockedAd(session, target, "popup");
      } else if (sameRegistrableDomain(target, session.lastPageUrl)) {
        // Same-site non-capturable popups keep loading in place.
        void window.webContents.loadURL(target);
      } else {
        // Cross-host popup: deny instead of letting it hijack the hoster
        // page (the classic popunder pattern). The user stays put.
        notifyBlockedAd(session, target, "popup");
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
      } else if (isBlockedAdRedirectUrl(target) && !isSessionInitialUrl(session, target)) {
        // Ad-network redirect: stay on the current page. The initial-host
        // exception keeps the session's own first load working even if it
        // was opened directly on a blocked-family host.
        event.preventDefault();
        notifyBlockedAd(session, target, "redirect");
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
    if (!/^https?:/i.test(details.url)) {
      details.preventDefault();
      return;
    }
    // Block redirects into ad networks; every other http(s) redirect
    // (hoster CDN chains included) still goes through. The initial-host
    // exception mirrors will-navigate so a session opened on such a host
    // can complete its own first load.
    if (isBlockedAdRedirectUrl(details.url) && !isSessionInitialUrl(session, details.url)) {
      details.preventDefault();
      notifyBlockedAd(session, details.url, "redirect");
    }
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
