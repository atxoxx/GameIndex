/**
 * Pure, session-memory model for GameIndex Browser download captures.
 *
 * This module deliberately has no Electron, filesystem, IPC, or renderer
 * dependencies. Callers own staging/import side effects; these helpers only
 * classify, normalize, and transition capture records.
 */
import path from "node:path";

export const CAPTURE_STATES = [
  "available",
  "staging",
  "completed",
  "failed",
  "importing",
  "imported",
  "dismissed",
] as const;

export type CaptureState = (typeof CAPTURE_STATES)[number];
export type CaptureKind = "file" | "magnet" | "torrent";

/** Keep resolver sessions bounded even if a page exposes endless links. */
export const DEFAULT_MAX_CAPTURES = 200;

interface CaptureUrlInfo {
  url: string;
  scheme: string | null;
  host: string | null;
  filename: string | null;
}

export interface CaptureClassification {
  kind: CaptureKind;
  extension: string | null;
  recognized: boolean;
  isArchive: boolean;
  isExecutable: boolean;
  isRom: boolean;
  /** Whether the original source can be replayed by the resolver. */
  replayable: boolean;
}

export interface ResolverCapture {
  readonly id: string;
  readonly url: string;
  readonly filename: string;
  readonly kind: CaptureKind;
  readonly host: string | null;
  readonly scheme: string | null;
  readonly mimeType: string | null;
  readonly extension: string | null;
  readonly isArchive: boolean;
  readonly isExecutable: boolean;
  readonly isRom: boolean;
  readonly expectedBytes: number;
  readonly receivedBytes: number;
  readonly speedBytesPerSecond: number;
  readonly state: CaptureState;
  readonly confirmed: boolean;
  readonly sourcePage: string | null;
  /** Main-process only. Do not include this in renderer/IPC snapshots. */
  readonly tempPath: string | null;
  readonly groupId: string | null;
  readonly importedDownloadId: string | null;
  readonly lastError: string | null;
  readonly retryAvailable: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateCaptureInput {
  id: string;
  url: string;
  createdAt: number;
  /** Discovered links start available; native downloads start staging. */
  initialState?: "available" | "staging";
  filename?: string | null;
  mimeType?: string | null;
  sourcePage?: string | null;
  tempPath?: string | null;
  expectedBytes?: number;
  receivedBytes?: number;
  speedBytesPerSecond?: number;
  groupId?: string | null;
  /** Override when a source is known to use one-time or non-replayable URLs. */
  retryAvailable?: boolean;
}

export interface CaptureProgressUpdate {
  now: number;
  receivedBytes?: number;
  expectedBytes?: number;
  speedBytesPerSecond?: number;
  mimeType?: string | null;
  tempPath?: string | null;
}

export interface CaptureTransitionOptions {
  now?: number;
  error?: string | null;
  retryAvailable?: boolean;
  importedDownloadId?: string | null;
}

export type MultipartFamily = "part-rar" | "numeric" | "z" | "r";

export interface MultipartPart {
  baseFilename: string;
  partNumber: number;
  family: MultipartFamily;
}

export interface MultipartGroup {
  id: string;
  baseFilename: string;
  family: MultipartFamily;
  host: string;
  directory: string;
  partNumbers: number[];
  captures: ResolverCapture[];
}

export interface MultipartGroupingResult {
  captures: ResolverCapture[];
  groups: MultipartGroup[];
}

export type PathPlatform = "win32" | "posix";

export interface PathContainmentOptions {
  /** Defaults to the current main-process platform. */
  platform?: PathPlatform;
  /** Defaults to false on Windows and true on POSIX. */
  caseSensitive?: boolean;
}

const ARCHIVE_EXTENSIONS = new Set([
  ".7z",
  ".apk",
  ".bz2",
  ".cab",
  ".chd",
  ".cia",
  ".cso",
  ".deb",
  ".dmg",
  ".esd",
  ".gdi",
  ".gz",
  ".img",
  ".iso",
  ".lz",
  ".lz4",
  ".lzma",
  ".nsp",
  ".nsz",
  ".pkg",
  ".rar",
  ".rpm",
  ".rvz",
  ".sz",
  ".swm",
  ".tar",
  ".tbz",
  ".tbz2",
  ".tgz",
  ".tlz",
  ".txz",
  ".vpk",
  ".wad",
  ".wbfs",
  ".wim",
  ".wua",
  ".xci",
  ".xcz",
  ".xz",
  ".zip",
  ".zst",
  ".tar.bz2",
  ".tar.gz",
  ".tar.lz",
  ".tar.lzma",
  ".tar.sz",
  ".tar.xz",
  ".tar.zst",
]);

const EXECUTABLE_EXTENSIONS = new Set([
  ".apk",
  ".appimage",
  ".appx",
  ".bat",
  ".bin",
  ".cmd",
  ".com",
  ".deb",
  ".dmg",
  ".exe",
  ".jar",
  ".msi",
  ".msix",
  ".pkg",
  ".ps1",
  ".rpm",
  ".run",
  ".scr",
  ".sh",
  ".vbs",
]);

const ROM_EXTENSIONS = new Set([
  ".32x",
  ".3ds",
  ".a26",
  ".a52",
  ".a78",
  ".bin",
  ".cdi",
  ".chd",
  ".cia",
  ".cso",
  ".fds",
  ".gba",
  ".gb",
  ".gbc",
  ".gdi",
  ".gen",
  ".gg",
  ".md",
  ".min",
  ".n64",
  ".ndd",
  ".nds",
  ".nes",
  ".ngc",
  ".ngp",
  ".nsp",
  ".nsz",
  ".pce",
  ".rom",
  ".rvz",
  ".sfc",
  ".smc",
  ".smd",
  ".sms",
  ".vb",
  ".v64",
  ".vpk",
  ".wad",
  ".wbfs",
  ".wsc",
  ".ws",
  ".wua",
  ".xci",
  ".xcz",
  ".z64",
]);

const COMPOUND_EXTENSIONS = [
  ".tar.bz2",
  ".tar.gz",
  ".tar.lz",
  ".tar.lzma",
  ".tar.sz",
  ".tar.xz",
  ".tar.zst",
] as const;

const ALLOWED_TRANSITIONS: Record<CaptureState, readonly CaptureState[]> = {
  available: ["staging", "importing", "dismissed"],
  staging: ["completed", "failed", "dismissed"],
  completed: ["importing", "dismissed"],
  failed: ["staging", "dismissed"],
  importing: ["imported", "failed", "dismissed"],
  imported: [],
  dismissed: [],
};

const STATE_RANK: Record<CaptureState, number> = {
  dismissed: 0,
  available: 1,
  failed: 2,
  staging: 3,
  completed: 4,
  importing: 5,
  imported: 6,
};

const RETENTION_PRIORITY: Record<CaptureState, number> = {
  importing: 0,
  staging: 1,
  available: 2,
  completed: 2,
  failed: 3,
  imported: 3,
  dismissed: 4,
};

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function nullableString(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function normalizedBytes(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

function getFileExtension(filename: string): string | null {
  const lower = filename.toLowerCase();
  for (const extension of COMPOUND_EXTENSIONS) {
    if (lower.endsWith(extension)) return extension;
  }
  const dot = lower.lastIndexOf(".");
  if (dot <= 0 || dot === lower.length - 1) return null;
  return lower.slice(dot);
}

function isMultipartExtension(extension: string | null): boolean {
  return Boolean(
    extension && (/^\.\d{3}$/.test(extension) || /^\.[rz]\d{2,3}$/.test(extension)),
  );
}

function isReplayableScheme(scheme: string | null): boolean {
  return scheme === "http:" || scheme === "https:" || scheme === "magnet:";
}

/** Extract URL metadata without throwing on malformed or opaque URLs. */
export function extractCaptureUrlInfo(value: string): CaptureUrlInfo {
  const url = value.trim();
  try {
    const parsed = new URL(url);
    const scheme = parsed.protocol.toLowerCase();

    if (scheme === "magnet:") {
      const displayName = parsed.searchParams.get("dn");
      return {
        url,
        scheme,
        host: null,
        filename: displayName ? safeDecode(displayName) : null,
      };
    }

    if (scheme === "blob:") {
      // blob:https://host/uuid carries an origin but no useful download name.
      let host: string | null = null;
      try {
        if (/^https?:/i.test(parsed.pathname)) {
          host = new URL(parsed.pathname).hostname || null;
        }
      } catch {
        // A malformed blob origin does not invalidate the opaque URL itself.
      }
      return { url, scheme, host, filename: null };
    }

    if (scheme === "data:") {
      return { url, scheme, host: null, filename: null };
    }

    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    return {
      url,
      scheme,
      host: parsed.hostname || null,
      filename: segment ? safeDecode(segment) : null,
    };
  } catch {
    return { url, scheme: null, host: null, filename: null };
  }
}

/** Best-effort decoded final URL path segment, before filename sanitization. */
export function extractCaptureFilename(url: string): string | null {
  return extractCaptureUrlInfo(url).filename;
}

/**
 * Produce a single safe filename component for Windows and POSIX.
 * Directory separators are neutralized rather than allowed to traverse.
 */
export function sanitizeCaptureFilename(value: string): string {
  let cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");

  if (!cleaned || /^\.+$/.test(cleaned)) return "download.bin";

  // Windows device names are invalid even when followed by an extension.
  if (
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(
      cleaned,
    )
  ) {
    cleaned = `_${cleaned}`;
  }

  // Windows limits a path component to 255 UTF-16 code units. Preserve a
  // recognizable archive extension when truncating an untrusted long name.
  if (cleaned.length > 255) {
    const extension = getFileExtension(cleaned);
    const preservedExtension =
      extension && extension.length <= 32 ? extension : "";
    const stem = preservedExtension
      ? cleaned.slice(0, -preservedExtension.length)
      : cleaned;
    cleaned = `${stem.slice(0, 255 - preservedExtension.length)}${preservedExtension}`
      .replace(/[. ]+$/g, "");
  }

  if (!cleaned || /^\.+$/.test(cleaned)) return "download.bin";
  return cleaned;
}

/** Classify a discovered URL, native download, magnet, or torrent file. */
export function classifyCapture(
  url: string,
  filename?: string | null,
  mimeType?: string | null,
): CaptureClassification {
  const info = extractCaptureUrlInfo(url);
  if (info.scheme === "magnet:") {
    return {
      kind: "magnet",
      extension: null,
      recognized: true,
      isArchive: false,
      isExecutable: false,
      isRom: false,
      replayable: true,
    };
  }

  const candidates = [filename?.trim(), info.filename].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  const extensions = candidates
    .map((candidate) => getFileExtension(candidate))
    .filter((extension): extension is string => Boolean(extension));
  const normalizedMime = mimeType?.trim().toLowerCase() ?? "";
  const isTorrent =
    normalizedMime.includes("application/x-bittorrent") ||
    normalizedMime.includes("application/torrent") ||
    extensions.includes(".torrent");
  const isArchive = extensions.some((extension) => ARCHIVE_EXTENSIONS.has(extension));
  const isExecutable = extensions.some((extension) =>
    EXECUTABLE_EXTENSIONS.has(extension),
  );
  const isRom = extensions.some((extension) => ROM_EXTENSIONS.has(extension));
  const isMultipart = extensions.some(isMultipartExtension);
  const recognizedExtension = extensions.find(
    (extension) =>
      ARCHIVE_EXTENSIONS.has(extension) ||
      EXECUTABLE_EXTENSIONS.has(extension) ||
      ROM_EXTENSIONS.has(extension) ||
      isMultipartExtension(extension),
  );

  return {
    kind: isTorrent ? "torrent" : "file",
    extension: isTorrent ? ".torrent" : (recognizedExtension ?? extensions[0] ?? null),
    recognized: isTorrent || isArchive || isExecutable || isRom || isMultipart,
    isArchive,
    isExecutable,
    isRom,
    replayable: isReplayableScheme(info.scheme),
  };
}

/** True for link discovery; opaque blob/data URLs are native-download only. */
export function isCapturableUrl(url: string, filename?: string | null): boolean {
  const info = extractCaptureUrlInfo(url);
  if (info.scheme === "magnet:") return true;
  if (info.scheme !== "http:" && info.scheme !== "https:") return false;
  return classifyCapture(url, filename?.trim() || info.filename).recognized;
}

/**
 * Ad-network domains whose redirects/popups the resolver denies. These are
 * the popup/popunder/redirect networks hoster pages chain through
 * (Google Ads rotation, ExoClick/PropellerAds/Monetag-style popunders,
 * PopAds/PopCash/Adcash-class redirectors). Matching is by hostname
 * suffix on label boundaries (`host === domain || host.endsWith("." +
 * domain)`), case-insensitive, http(s) only.
 */
const BLOCKED_AD_DOMAINS = [
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "popads.net",
  "popcash.net",
  "popcash.com",
  "exoclick.com",
  "propellerads.com",
  "propellerclick.com",
  "monetag.com",
  "adcash.com",
  "hilltopads.net",
  "trafficjunky.net",
  "clickadu.com",
  "adsterra.com",
  "adnow.com",
] as const;

/**
 * Interstitial / DL-container entry points the user must be able to click
 * through inside the resolver (mirrors the `hosterNeedsBrowser` families
 * in the download modal). These are never treated as ad redirects, even
 * if a generic label pattern below would otherwise match.
 */
const AD_CONTAINER_HOSTS = [
  "ouo.io",
  "ouo.press",
  "filecrypt.cc",
  "filecrypt.co",
  "linkvertise.com",
  "pastebin.com",
  "rentry.co",
  "rentry.org",
  "controlc.com",
  "justpaste.it",
] as const;

function hostEndsWithDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * True for http(s) URLs on known ad-network / popup-redirect hosts.
 *
 * Generic label patterns, kept narrow so they cannot plausibly hit a
 * hoster CDN: a leading `ads` label, any label starting with `adservice`,
 * or any label containing `popunder`. Deliberately omitted: bare `ad`
 * substrings (they occur in download/host names), non-listed shorteners
 * (containers — see AD_CONTAINER_HOSTS), and URL-path patterns (this
 * predicate is hostname-only by design).
 */
export function isBlockedAdRedirectUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (AD_CONTAINER_HOSTS.some((domain) => hostEndsWithDomain(host, domain))) return false;
  if (BLOCKED_AD_DOMAINS.some((domain) => hostEndsWithDomain(host, domain))) return true;
  const labels = host.split(".");
  if (labels[0] === "ads") return true;
  return labels.some((label) => label.startsWith("adservice") || label.includes("popunder"));
}

/** Canonical URL suitable for dedupe; fragments never identify a new file. */
export function normalizeCaptureUrl(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol.toLowerCase() === "magnet:") {
      const topics = parsed.searchParams
        .getAll("xt")
        .map((topic) => topic.trim().toLowerCase())
        .filter(Boolean)
        .sort();
      if (topics.length > 0) {
        return `magnet:?${topics.map((topic) => `xt=${encodeURIComponent(topic)}`).join("&")}`;
      }
    }
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

/** Construct an immutable capture record without generating IDs or time. */
export function createCapture(input: CreateCaptureInput): ResolverCapture {
  const id = input.id.trim();
  const url = input.url.trim();
  if (!id) throw new TypeError("A capture id is required");
  if (!url) throw new TypeError("A capture URL is required");

  const info = extractCaptureUrlInfo(url);
  const rawFilename = nullableString(input.filename) ?? info.filename ?? "download.bin";
  const mimeType = nullableString(input.mimeType);
  const classification = classifyCapture(url, rawFilename, mimeType);

  return {
    id,
    url,
    filename: sanitizeCaptureFilename(rawFilename),
    kind: classification.kind,
    host: info.host,
    scheme: info.scheme,
    mimeType,
    extension: classification.extension,
    isArchive: classification.isArchive,
    isExecutable: classification.isExecutable,
    isRom: classification.isRom,
    expectedBytes: normalizedBytes(input.expectedBytes),
    receivedBytes: normalizedBytes(input.receivedBytes),
    speedBytesPerSecond: normalizedBytes(input.speedBytesPerSecond),
    state: input.initialState ?? "available",
    confirmed: false,
    sourcePage: nullableString(input.sourcePage),
    tempPath: nullableString(input.tempPath),
    groupId: nullableString(input.groupId),
    importedDownloadId: null,
    lastError: null,
    retryAvailable: input.retryAvailable ?? classification.replayable,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}

/** Apply monotonic event metadata without changing state or confirmation. */
export function updateCaptureProgress(
  capture: ResolverCapture,
  update: CaptureProgressUpdate,
): ResolverCapture {
  return {
    ...capture,
    expectedBytes:
      update.expectedBytes === undefined
        ? capture.expectedBytes
        : normalizedBytes(update.expectedBytes),
    receivedBytes:
      update.receivedBytes === undefined
        ? capture.receivedBytes
        : normalizedBytes(update.receivedBytes),
    speedBytesPerSecond:
      update.speedBytesPerSecond === undefined
        ? capture.speedBytesPerSecond
        : normalizedBytes(update.speedBytesPerSecond),
    mimeType:
      update.mimeType === undefined ? capture.mimeType : nullableString(update.mimeType),
    tempPath: update.tempPath === undefined ? capture.tempPath : nullableString(update.tempPath),
    updatedAt: update.now,
  };
}

/** A failed capture can retry only when its source is marked replay-safe. */
export function isRetryEligible(capture: ResolverCapture): boolean {
  const scheme = capture.scheme ?? extractCaptureUrlInfo(capture.url).scheme;
  return capture.state === "failed" && capture.retryAvailable && isReplayableScheme(scheme);
}

/** Confirm an already-staging native download without changing its state. */
export function markCaptureConfirmed(
  capture: ResolverCapture,
  now = Date.now(),
): ResolverCapture {
  if (capture.state !== "staging") {
    throw new Error("Only staging captures can be confirmed in place");
  }
  if (capture.confirmed) return capture;
  return { ...capture, confirmed: true, updatedAt: now };
}

/**
 * Apply an allowed lifecycle transition. Confirmation-driven transitions set
 * `confirmed`; invalid or unsafe transitions throw instead of silently lying
 * about capture state.
 */
export function transitionCapture(
  capture: ResolverCapture,
  nextState: CaptureState,
  options: CaptureTransitionOptions = {},
): ResolverCapture {
  if (nextState === capture.state) return capture;
  if (!ALLOWED_TRANSITIONS[capture.state].includes(nextState)) {
    throw new Error(`Invalid capture transition: ${capture.state} -> ${nextState}`);
  }
  if (nextState === "staging" && capture.state === "available" && capture.kind === "magnet") {
    throw new Error("Available magnets must go directly to importing");
  }
  if (
    nextState === "importing" &&
    capture.state === "available" &&
    capture.kind === "file"
  ) {
    throw new Error("Available files must start staging before import");
  }
  if (nextState === "staging" && capture.state === "failed" && !isRetryEligible(capture)) {
    throw new Error("Capture retry is not eligible");
  }

  const confirmed =
    capture.confirmed ||
    ((capture.state === "available" || capture.state === "completed") &&
      (nextState === "staging" || nextState === "importing")) ||
    (capture.state === "failed" && nextState === "staging");

  return {
    ...capture,
    state: nextState,
    confirmed,
    lastError:
      nextState === "failed"
        ? (options.error ?? capture.lastError ?? "Capture failed")
        : null,
    retryAvailable:
      options.retryAvailable === undefined
        ? capture.retryAvailable
        : options.retryAvailable,
    importedDownloadId:
      options.importedDownloadId === undefined
        ? capture.importedDownloadId
        : options.importedDownloadId,
    updatedAt: options.now ?? capture.updatedAt,
  };
}

/**
 * URL key for repeated downloads. Opaque blob/data URLs fall back to the
 * stable capture ID so unrelated same-named blobs are never merged.
 */
export function captureDedupeKey(
  capture: Pick<ResolverCapture, "id" | "url">,
): string {
  const scheme = extractCaptureUrlInfo(capture.url).scheme;
  if (scheme === "http:" || scheme === "https:" || scheme === "magnet:") {
    return normalizeCaptureUrl(capture.url);
  }
  return `id:${capture.id}`;
}

function mergeCaptures(existing: ResolverCapture, incoming: ResolverCapture): ResolverCapture {
  const preferred =
    STATE_RANK[incoming.state] > STATE_RANK[existing.state] ||
    (STATE_RANK[incoming.state] === STATE_RANK[existing.state] &&
      incoming.updatedAt > existing.updatedAt)
      ? incoming
      : existing;
  const other = preferred === existing ? incoming : existing;
  const state =
    existing.state === "dismissed" || incoming.state === "dismissed"
      ? "dismissed"
      : preferred.state;
  const fallbackAwareFilename =
    preferred.filename === "download.bin" && other.filename !== "download.bin"
      ? other.filename
      : preferred.filename;

  return {
    ...preferred,
    id: existing.id,
    url: existing.url,
    filename: fallbackAwareFilename,
    host: preferred.host ?? other.host,
    scheme: preferred.scheme ?? other.scheme,
    mimeType: preferred.mimeType ?? other.mimeType,
    extension: preferred.extension ?? other.extension,
    isArchive: existing.isArchive || incoming.isArchive,
    isExecutable: existing.isExecutable || incoming.isExecutable,
    isRom: existing.isRom || incoming.isRom,
    expectedBytes: Math.max(existing.expectedBytes, incoming.expectedBytes),
    receivedBytes: Math.max(existing.receivedBytes, incoming.receivedBytes),
    speedBytesPerSecond: Math.max(existing.speedBytesPerSecond, incoming.speedBytesPerSecond),
    state,
    confirmed: existing.confirmed || incoming.confirmed,
    sourcePage: existing.sourcePage ?? incoming.sourcePage,
    tempPath: existing.tempPath ?? incoming.tempPath,
    groupId: existing.groupId ?? incoming.groupId,
    importedDownloadId: existing.importedDownloadId ?? incoming.importedDownloadId,
    lastError: preferred.lastError,
    retryAvailable:
      state === "failed"
        ? existing.retryAvailable && incoming.retryAvailable
        : preferred.retryAvailable,
    createdAt: Math.min(existing.createdAt, incoming.createdAt),
    updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
  };
}

/** Deduplicate stable IDs and repeated HTTP/magnet URLs without mutating input. */
export function deduplicateCaptures(
  captures: readonly ResolverCapture[],
): ResolverCapture[] {
  const result: ResolverCapture[] = [];
  const indicesById = new Map<string, number>();
  const indicesByUrl = new Map<string, number>();

  for (const capture of captures) {
    const key = captureDedupeKey(capture);
    let index = indicesById.get(capture.id);
    if (index === undefined && !key.startsWith("id:")) {
      index = indicesByUrl.get(key);
    }
    if (index === undefined) {
      index = result.length;
      result.push(capture);
      indicesById.set(capture.id, index);
      if (!key.startsWith("id:")) indicesByUrl.set(key, index);
      continue;
    }

    const existing = result[index];
    result[index] = mergeCaptures(existing, capture);
    indicesById.set(result[index].id, index);
  }

  return result;
}

/**
 * Bound session memory predictably. Dismissed items are evicted first, then
 * old terminal items, while active/awaiting-confirmation captures are kept.
 */
export function boundCaptureList(
  captures: readonly ResolverCapture[],
  limit: number = DEFAULT_MAX_CAPTURES,
): ResolverCapture[] {
  const boundedLimit = Number.isFinite(limit)
    ? Math.max(1, Math.floor(limit))
    : DEFAULT_MAX_CAPTURES;
  if (captures.length <= boundedLimit) return [...captures];

  const keep = new Set(captures.map((_capture, index) => index));
  const evictionOrder = captures
    .map((capture, index) => ({ capture, index }))
    .sort(
      (a, b) =>
        RETENTION_PRIORITY[b.capture.state] - RETENTION_PRIORITY[a.capture.state] ||
        a.capture.updatedAt - b.capture.updatedAt ||
        a.capture.createdAt - b.capture.createdAt ||
        a.index - b.index,
    );

  const removeCount = captures.length - boundedLimit;
  for (let index = 0; index < removeCount; index += 1) {
    keep.delete(evictionOrder[index].index);
  }
  return captures.filter((_capture, index) => keep.has(index));
}

/** Parse supported multipart suffixes without guessing at unrelated names. */
export function parseMultipartFilename(filename: string): MultipartPart | null {
  const trimmed = filename.trim();
  const partNumber = (value: string): number | null => {
    const parsed = Number.parseInt(value, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  };

  let match = /^(.+)\.part(\d+)\.rar$/i.exec(trimmed);
  if (match) {
    const number = partNumber(match[2]);
    return number === null
      ? null
      : { baseFilename: match[1], partNumber: number, family: "part-rar" };
  }

  match = /^(.+)\.([rz])(\d{2,3})$/i.exec(trimmed);
  if (match) {
    const number = partNumber(match[3]);
    return number === null
      ? null
      : {
          baseFilename: match[1],
          partNumber: number,
          family: match[2].toLowerCase() as MultipartFamily,
        };
  }

  match = /^(.+)\.(\d{3})$/.exec(trimmed);
  if (match) {
    const number = partNumber(match[2]);
    return number === null
      ? null
      : { baseFilename: match[1], partNumber: number, family: "numeric" };
  }

  return null;
}

function multipartDirectory(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.host) return null;
    const slash = parsed.pathname.lastIndexOf("/");
    return slash < 0 ? "/" : parsed.pathname.slice(0, slash) || "/";
  } catch {
    return null;
  }
}

function normalizeReleaseBase(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

interface MultipartCandidate {
  captureIndex: number;
  part: MultipartPart;
  host: string;
  directory: string;
}

/**
 * Assign deterministic group IDs to consecutive volumes from the same host,
 * directory, release basename, and suffix family. Gaps and similar-but-not-
 * equal release names remain separate.
 */
export function groupMultipartCaptures(
  captures: readonly ResolverCapture[],
): MultipartGroupingResult {
  const output = captures.map((capture) =>
    capture.groupId === null ? capture : { ...capture, groupId: null },
  );
  const buckets = new Map<string, MultipartCandidate[]>();

  captures.forEach((capture, captureIndex) => {
    if (capture.kind !== "file") return;
    const part = parseMultipartFilename(capture.filename);
    const directory = multipartDirectory(capture.url);
    if (!part || directory === null) return;
    let host: string;
    try {
      host = new URL(capture.url).host.toLowerCase();
    } catch {
      return;
    }
    if (!host) return;

    const signature = JSON.stringify([
      host,
      directory.toLowerCase(),
      normalizeReleaseBase(part.baseFilename),
      part.family,
    ]);
    const bucket = buckets.get(signature);
    const candidate = { captureIndex, part, host, directory };
    if (bucket) bucket.push(candidate);
    else buckets.set(signature, [candidate]);
  });

  const groups: MultipartGroup[] = [];
  for (const [signature, bucket] of buckets) {
    bucket.sort(
      (a, b) =>
        a.part.partNumber - b.part.partNumber ||
        captures[a.captureIndex].updatedAt - captures[b.captureIndex].updatedAt ||
        a.captureIndex - b.captureIndex,
    );

    let runStart = 0;
    while (runStart < bucket.length) {
      let runEnd = runStart + 1;
      while (
        runEnd < bucket.length &&
        bucket[runEnd].part.partNumber === bucket[runEnd - 1].part.partNumber + 1
      ) {
        runEnd += 1;
      }

      const run = bucket.slice(runStart, runEnd);
      if (run.length >= 2) {
        const firstPart = run[0].part.partNumber;
        const lastPart = run[run.length - 1].part.partNumber;
        const id = `multipart:${encodeURIComponent(signature)}:${firstPart}-${lastPart}`;
        const groupedCaptures = run.map((candidate) => {
          const grouped = { ...output[candidate.captureIndex], groupId: id };
          output[candidate.captureIndex] = grouped;
          return grouped;
        });
        groups.push({
          id,
          baseFilename: run[0].part.baseFilename,
          family: run[0].part.family,
          host: run[0].host,
          directory: run[0].directory,
          partNumbers: run.map((candidate) => candidate.part.partNumber),
          captures: groupedCaptures,
        });
      }
      runStart = runEnd;
    }
  }

  groups.sort((a, b) => a.id.localeCompare(b.id));
  return { captures: output, groups };
}

function containedPath(
  root: string,
  candidate: string,
  options: PathContainmentOptions,
): { root: string; candidate: string; relative: string } | null {
  if (!root || !candidate || root.includes("\0") || candidate.includes("\0")) {
    return null;
  }

  const platform = options.platform ?? (process.platform === "win32" ? "win32" : "posix");
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  try {
    const resolvedRoot = pathApi.resolve(root);
    const resolvedCandidate = pathApi.isAbsolute(candidate)
      ? pathApi.resolve(candidate)
      : pathApi.resolve(resolvedRoot, candidate);
    const caseSensitive = options.caseSensitive ?? platform === "posix";
    const comparisonRoot = caseSensitive ? resolvedRoot : resolvedRoot.toLowerCase();
    const comparisonCandidate = caseSensitive
      ? resolvedCandidate
      : resolvedCandidate.toLowerCase();
    const relative = pathApi.relative(comparisonRoot, comparisonCandidate);
    if (
      relative === ".." ||
      relative.startsWith(`..${pathApi.sep}`) ||
      pathApi.isAbsolute(relative)
    ) {
      return null;
    }
    return { root: resolvedRoot, candidate: resolvedCandidate, relative };
  } catch {
    return null;
  }
}

/**
 * Lexically inclusive containment check. Relative candidates resolve against
 * `root`. This cannot detect symlinks; main-process filesystem operations must
 * additionally realpath/strictly validate paths when following links.
 */
export function isPathInside(
  root: string,
  candidate: string,
  options: PathContainmentOptions = {},
): boolean {
  return containedPath(root, candidate, options) !== null;
}

/** Strict descendant containment; the root itself is not a valid file path. */
export function isPathStrictlyInside(
  root: string,
  candidate: string,
  options: PathContainmentOptions = {},
): boolean {
  const contained = containedPath(root, candidate, options);
  return contained !== null && contained.relative !== "";
}

/** Resolve a contained path, returning null for traversal or another root. */
export function resolvePathInside(
  root: string,
  candidate: string,
  options: PathContainmentOptions = {},
): string | null {
  return containedPath(root, candidate, options)?.candidate ?? null;
}
