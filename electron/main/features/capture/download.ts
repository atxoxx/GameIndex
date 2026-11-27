/**
 * Resumable download helper for the in-app ffmpeg installer.
 *
 * Electron-free on purpose: everything here is plain Node (`fetch`, streams,
 * `fs`) so it can be unit-tested without booting the app. `ffmpeg.ts` owns the
 * Electron-facing parts (paths, progress events, extraction).
 *
 * The flow the installer is expected to use:
 *   1. `readDownloadMarker(downloadMarkerPath(part))` for a previous attempt.
 *   2. `downloadWithResume(url, part, marker, onProgress, signal)`.
 *   3. `verifyZipEntries(part, ["bin/ffmpeg.exe", ...])`.
 *   4. `promoteDownload(part, archive)` and `clearDownloadMarker(markerPath)`.
 *
 * The marker is a small JSON sidecar (``<part>.json``) written atomically every
 * second while bytes arrive. A crash therefore loses at most one second of
 * bookkeeping; the part file's real size always wins over the recorded
 * `receivedBytes`, so a stale marker can only cost a fresh request, never a
 * corrupt archive.
 */
import fs from "node:fs";
import { createZip } from "../../lib/lazyDeps";
import { sanitizeHttpHeaders } from "../../lib/httpHeaders";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import zlib from "node:zlib";

export interface DownloadMarker {
  url: string;
  etag: string | null;
  lastModified: string | null;
  totalBytes: number | null;
  receivedBytes: number;
  version?: string | null;
  updatedAt: number;
}

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  resumedFrom: number;
}

export interface DownloadResult {
  path: string;
  bytes: number;
  resumedFrom: number;
  etag: string | null;
  lastModified: string | null;
  totalBytes: number | null;
}

/** Sidecar path used by `downloadWithResume` for `partPath`. */
export function downloadMarkerPath(partPath: string): string {
  return `${partPath}.json`;
}

const PROGRESS_MS = 250;
const MARKER_MS = 1_000;

function abortError(): Error {
  const error = new Error("download aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function numberOrNull(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function unlinkQuietly(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* best effort */
  }
}

// ── Marker persistence ──────────────────────────────────────────────
export function readDownloadMarker(markerPath: string): DownloadMarker | null {
  let raw: string;
  try {
    raw = fs.readFileSync(markerPath, "utf8");
  } catch {
    return null;
  }
  try {
    const value = JSON.parse(raw) as Partial<DownloadMarker> | null;
    if (!value || typeof value !== "object") return null;
    if (typeof value.url !== "string" || !value.url) return null;
    if (typeof value.receivedBytes !== "number" || !Number.isFinite(value.receivedBytes)) return null;
    return {
      url: value.url,
      etag: typeof value.etag === "string" ? value.etag : null,
      lastModified: typeof value.lastModified === "string" ? value.lastModified : null,
      totalBytes: typeof value.totalBytes === "number" && Number.isFinite(value.totalBytes) ? value.totalBytes : null,
      receivedBytes: Math.max(0, Math.floor(value.receivedBytes)),
      version: typeof value.version === "string" ? value.version : null,
      updatedAt: typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

/** Write the marker atomically (temp file in the same directory + rename). */
export function writeDownloadMarker(markerPath: string, marker: DownloadMarker): void {
  fs.mkdirSync(path.dirname(markerPath), { recursive: true });
  const temp = `${markerPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(marker), "utf8");
    fs.renameSync(temp, markerPath);
  } catch (error) {
    unlinkQuietly(temp);
    throw error;
  }
}

export function clearDownloadMarker(markerPath: string): void {
  unlinkQuietly(markerPath);
}

// ── Promote ─────────────────────────────────────────────────────────
/** Rename the completed part file to its final name (same volume) and return its size. */
export function promoteDownload(partPath: string, finalPath: string): number {
  const bytes = sizeOf(partPath);
  if (bytes === 0) throw new Error(`the downloaded file is empty: ${partPath}`);
  fs.mkdirSync(path.dirname(finalPath), { recursive: true });
  // Windows refuses to rename over an existing file in some edge cases, so
  // drop the previous archive first. The part file stays authoritative.
  unlinkQuietly(finalPath);
  fs.renameSync(partPath, finalPath);
  return bytes;
}

// ── Download ────────────────────────────────────────────────────────
interface RangeInfo {
  start: number;
  end: number | null;
  total: number | null;
}

function parseContentRange(value: string | null): RangeInfo | null {
  if (!value) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === "*" ? null : Number(match[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return null;
  return { start, end, total: total !== null && Number.isFinite(total) ? total : null };
}

/**
 * Resumable download into `partPath`.
 *
 * When a part file and a matching marker exist, the request asks for
 * `Range: bytes=<part size>-` with `If-Range` set to the stored validator. A
 * `206` continues the file, a `200` (server ignored the range, or the resource
 * changed) restarts from zero. A `416` is treated the same way.
 */
export async function downloadWithResume(
  url: string,
  partPath: string,
  marker: DownloadMarker | null,
  onProgress: (progress: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<DownloadResult> {
  throwIfAborted(signal);
  fs.mkdirSync(path.dirname(partPath), { recursive: true });

  const markerPath = downloadMarkerPath(partPath);
  const markerMatches = marker !== null && marker.url === url;
  // Trust the part file, never the marker's receivedBytes: the marker may be
  // up to one second stale, and a crash can leave either one ahead.
  let start = sizeOf(partPath);
  if (!markerMatches || start <= 0) start = 0;

  const validator = markerMatches ? (marker.etag ?? marker.lastModified) : null;

  // A crash after the last byte but before promotion: the part file is already
  // complete, so surface it instead of re-downloading from zero.
  if (markerMatches && start > 0 && marker.totalBytes !== null && start === marker.totalBytes) {
    const complete: DownloadMarker = { ...marker, receivedBytes: start, updatedAt: Date.now() };
    try {
      writeDownloadMarker(markerPath, complete);
    } catch {
      /* bookkeeping only */
    }
    onProgress({ receivedBytes: start, totalBytes: start, percent: 100, resumedFrom: start });
    return {
      path: partPath,
      bytes: start,
      resumedFrom: start,
      etag: marker.etag,
      lastModified: marker.lastModified,
      totalBytes: start,
    };
  }

  const request = async (rangeStart: number): Promise<Response> => {
    throwIfAborted(signal);
    const headers: Record<string, string> = {};
    if (rangeStart > 0) {
      headers.Range = `bytes=${rangeStart}-`;
      if (validator) headers["If-Range"] = validator;
    }
    return fetch(url, { redirect: "follow", headers: sanitizeHttpHeaders(headers), signal });
  };

  const restart = (response: Response): Promise<Response> => {
    // Drain/cancel the rejected body so the socket can be reused.
    void response.body?.cancel().catch(() => undefined);
    unlinkQuietly(partPath);
    return request(0);
  };

  let response = await request(start);
  let resumedFrom = 0;

  if (response.status === 206) {
    const range = parseContentRange(response.headers.get("content-range"));
    if (range && range.start === start) {
      resumedFrom = start;
    } else {
      // The server answered a range we did not ask for — start clean.
      response = await restart(response);
      start = 0;
    }
  } else if (response.status === 416 && start > 0) {
    response = await restart(response);
    start = 0;
  } else if (response.status === 200) {
    // Server ignored the range or the validator changed: overwrite.
    start = 0;
  }

  if (!response.ok || !response.body) {
    throw new Error(`download failed (HTTP ${response.status})`);
  }

  const rangeInfo = response.status === 206 ? parseContentRange(response.headers.get("content-range")) : null;
  const contentLength = numberOrNull(response.headers.get("content-length"));
  const totalBytes = rangeInfo?.total ?? (contentLength !== null ? start + contentLength : null);

  const etag = response.headers.get("etag") ?? (resumedFrom > 0 ? (marker?.etag ?? null) : null);
  const lastModified =
    response.headers.get("last-modified") ?? (resumedFrom > 0 ? (marker?.lastModified ?? null) : null);

  let received = resumedFrom;
  let lastProgressAt = 0;
  let lastMarkerAt = 0;

  // A connection that stops producing bytes must not hang the installer: abort
  // after a minute of silence so the next mirror gets a chance. The part file
  // and marker stay for a later resume.
  const stall = new AbortController();
  let stallTimer: NodeJS.Timeout | null = null;
  const armStall = (): void => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stall.abort(new Error("download stalled"));
    }, 60_000);
    stallTimer.unref?.();
  };
  const combinedSignal = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal;
  armStall();

  const report = (force: boolean): void => {
    const now = Date.now();
    if (!force && now - lastProgressAt < PROGRESS_MS) return;
    lastProgressAt = now;
    onProgress({
      receivedBytes: received,
      totalBytes,
      percent: totalBytes && totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : null,
      resumedFrom,
    });
  };

  const persist = (force: boolean): void => {
    const now = Date.now();
    if (!force && now - lastMarkerAt < MARKER_MS) return;
    lastMarkerAt = now;
    const next: DownloadMarker = {
      url,
      etag,
      lastModified,
      totalBytes,
      receivedBytes: received,
      version: marker?.version ?? null,
      updatedAt: now,
    };
    try {
      writeDownloadMarker(markerPath, next);
    } catch {
      // A failed bookkeeping write must never fail the download itself.
    }
  };

  report(true);
  persist(true);

  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      armStall();
      report(false);
      persist(false);
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeReadableStream),
      counter,
      fs.createWriteStream(partPath, { flags: resumedFrom > 0 ? "a" : "w" }),
      { signal: combinedSignal },
    );
  } catch (error) {
    persist(true);
    if (stallTimer) clearTimeout(stallTimer);
    if (stall.signal.aborted && !signal?.aborted) {
      throw new Error("download stalled — the connection stopped sending data");
    }
    if (signal?.aborted) throw abortError();
    throw error;
  }
  if (stallTimer) clearTimeout(stallTimer);

  report(true);
  persist(true);

  return { path: partPath, bytes: received, resumedFrom, etag, lastModified, totalBytes };
}

// ── Update check ────────────────────────────────────────────────────
interface RemoteInfo {
  bytes: number | null;
  etag: string | null;
  lastModified: string | null;
}

function remoteInfoFrom(headers: Headers): RemoteInfo {
  const range = parseContentRange(headers.get("content-range"));
  return {
    bytes: range?.total ?? numberOrNull(headers.get("content-length")),
    etag: headers.get("etag"),
    lastModified: headers.get("last-modified"),
  };
}

/**
 * HEAD the archive and compare it with the installed marker. `cache: 'no-store'`
 * keeps CDNs/Electron's HTTP cache from answering with a stale size.
 *
 * With no marker the result is `updateAvailable: false`: whether a local
 * install exists is the caller's decision (pass the remote fields along).
 */
export async function checkForUpdate(
  url: string,
  marker: DownloadMarker | null,
): Promise<{
  updateAvailable: boolean;
  remoteBytes: number | null;
  remoteEtag: string | null;
  remoteLastModified: string | null;
}> {
  let info: RemoteInfo | null = null;

  try {
    const head = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (head.ok) info = remoteInfoFrom(head.headers);
    else if (![403, 405, 501].includes(head.status)) {
      throw new Error(`update check failed (HTTP ${head.status})`);
    }
  } catch (error) {
    // Network-level HEAD failure (including the 5 s timeout): the ranged GET
    // below is the second chance.
    if (error instanceof Error && error.message.startsWith("update check failed")) throw error;
  }

  if (!info) {
    const get = await fetch(url, {
      redirect: "follow",
      cache: "no-store",
      headers: { Range: "bytes=0-0" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!get.ok && get.status !== 206) {
      void get.body?.cancel().catch(() => undefined);
      throw new Error(`update check failed (HTTP ${get.status})`);
    }
    info = remoteInfoFrom(get.headers);
    void get.body?.cancel().catch(() => undefined);
  }

  let updateAvailable = false;
  if (marker) {
    const sizeChanged = info.bytes !== null && marker.totalBytes !== null && info.bytes !== marker.totalBytes;
    const etagChanged = info.etag !== null && marker.etag !== null && info.etag !== marker.etag;
    const modifiedChanged =
      info.etag === null &&
      marker.etag === null &&
      info.lastModified !== null &&
      marker.lastModified !== null &&
      info.lastModified !== marker.lastModified;
    updateAvailable = sizeChanged || etagChanged || modifiedChanged;
  }

  return {
    updateAvailable,
    remoteBytes: info.bytes,
    remoteEtag: info.etag,
    remoteLastModified: info.lastModified,
  };
}

// ── Archive verification ────────────────────────────────────────────
/**
 * Verify the CRC of the named zip entries without extracting to disk.
 *
 * `zlib.crc32` exists on Node ≥ 20.15/22.2. On older runtimes the entries are
 * still matched and read (so a truncated/corrupt archive still fails), but no
 * CRC comparison is made.
 */
export function verifyZipEntries(
  zipPath: string,
  entryNames: string[],
): { ok: boolean; entries: string[]; error: string | null } {
  const matched: string[] = [];
  const crc32 = (zlib as { crc32?: (data: Buffer) => number }).crc32;

  try {
    const zip = createZip(zipPath);
    const entries = zip.getEntries();

    for (const name of entryNames) {
      const wanted = name.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
      const entry =
        entries.find((candidate) => candidate.entryName === name) ??
        entries.find((candidate) => candidate.entryName.toLowerCase() === name.toLowerCase()) ??
        // Builds ship a versioned top-level folder (`ffmpeg-9.1-.../bin/ffmpeg.exe`).
        entries.find((candidate) =>
          candidate.entryName.replace(/\\/g, "/").toLowerCase().endsWith(`/${wanted}`),
        );
      if (!entry) {
        return { ok: false, entries: matched, error: `the archive does not contain ${name}` };
      }

      let data: Buffer;
      try {
        data = entry.getData();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { ok: false, entries: matched, error: `could not read ${entry.entryName}: ${reason}` };
      }

      if (typeof crc32 === "function") {
        const actual = crc32(data) >>> 0;
        const declared = entry.header.crc >>> 0;
        if (actual !== declared) {
          return {
            ok: false,
            entries: matched,
            error: `CRC mismatch for ${entry.entryName} (expected ${declared.toString(16)}, got ${actual.toString(16)})`,
          };
        }
      }

      matched.push(entry.entryName);
    }

    return { ok: true, entries: matched, error: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, entries: matched, error: `could not open the archive: ${reason}` };
  }
}
