/**
 * Downloads engine.
 *
 * Owns every live download record and drives three pipelines:
 *   - direct HTTP (`httpDownload.ts`),
 *   - debrid magnet resolve + multi-file HTTP (`debrid.ts`),
 *   - BitTorrent (`torrentEngine.ts`).
 *
 * Behavioural reference: `src-tauri/src/downloads/manager.rs` +
 * `http.rs` + `mod.rs`. Deliberate differences, all documented in the
 * workstream report:
 *   - the scheduler enforces a concurrency cap (default 2) instead of the
 *     Rust engine's unbounded concurrency,
 *   - torrents use WebTorrent (no librqbit fast-resume / piece cache),
 *   - direct downloads resume with a `Range` request into `<dest>.part`.
 */
import { app, dialog, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { emit, onEvent } from "../../ipc";
import { kbpsToBps } from "./util";
import { clearHistory, listHistory, recordHistory } from "./history";
import {
  ensureDiskSpace,
  normalizeChecksums,
  streamToFile,
  verifyFileChecksum,
} from "./httpDownload";
import { debridProvider, resolveFileUrl } from "./debrid";
import { TorrentEngine, TorrentEngineUnavailableError, parseTorrentFiles } from "./torrentEngine";
import {
  bumpFileRevision,
  buildProgressPayload,
  createFileRevisionState,
  fileRevision,
  forgetFileRevision,
} from "./progressPayload";
import {
  addPendingPartDeletes,
  prunePendingPartDeletes,
  readDebridKey,
  readPendingPartDeletes,
  readQueue,
  readState,
  updateState,
  writeQueue,
  writeDebridKey,
  type DownloadsState,
  type SpeedLimitSettings,
} from "./state";
import {
  PENDING_METADATA_NAME,
  type ChecksumSpec,
  type DebridResolvedFile,
  type DownloadFile,
  type DownloadHistoryRow,
  type DownloadRecord,
  type DownloadSettings,
  type SchedulerConfig,
  type TorrentDetail,
  type TorrentPeerBreakdown,
  type TorrentPeerInfo,
} from "./types";
import {
  activeBandwidthRule,
  btihFromMagnet,
  compareDownloads,
  configAllowsStart,
  filenameFromUrl,
  frontendIdFromBtihHex,
  inWindow,
  isActiveRecord,
  localTimeParts,
  normalizePath,
  sanitizeFilename,
  sanitizeRelPath,
  unixNow,
  uniquify,
} from "./util";

const PROGRESS_INTERVAL_MS = 250;
const TICK_INTERVAL_MS = 500;
/** With no active, queued, scheduled or automation-paused record there is nothing to poll for. */
const IDLE_TICK_INTERVAL_MS = 30_000;
const PERSIST_INTERVAL_MS = 5_000;
const STALL_AFTER_MS = 30_000;
/** Shared by the resolver's native downloads and materialized torrent files. */
const RESOLVER_STAGING_DIRECTORY = "gameindex-resolver";

interface WorkerHandle {
  controller: AbortController;
  generation: number;
}

interface DebridCredentials {
  provider: string;
  apikey: string;
}

function nowMs(): number {
  return Date.now();
}

function statusMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;
}

const RETRY_DELAYS_MS = [2_000, 5_000, 15_000] as const;
const METADATA_TIMEOUT_MS = 60_000;
const DEBRID_STALL_MS = 5 * 60_000;

/** Transient failures worth an automatic retry: network blips, stalls that
 *  already carry a "retry to resume" message, and 408/429/5xx host errors.
 *  Permanent failures (other 4xx, disk full, checksum, unsafe paths) fail
 *  immediately — retrying them would only waste the attempt budget. */
function isTransientError(error: unknown): boolean {
  const code = errorCode(error);
  if (
    code &&
    [
      "ECONNRESET",
      "ECONNREFUSED",
      "ECONNABORTED",
      "ETIMEDOUT",
      "EAI_AGAIN",
      "ENOTFOUND",
      "EPIPE",
      "UND_ERR_CONNECT_TIMEOUT",
      "UND_ERR_HEADERS_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT",
      "UND_ERR_SOCKET",
      "ERR_NETWORK",
    ].includes(code)
  ) {
    return true;
  }
  const message = statusMessage(error);
  if (/HTTP (408|429|500|502|503|504)\b/.test(message)) return true;
  if (/stalled for \d+s/i.test(message)) return true;
  if (/timed? ?out|socket|network|fetch failed/i.test(message)) return true;
  return false;
}

function retryAfterMs(error: unknown): number | null {
  const match = /retry[- ]after[:\s]*(\d+)/i.exec(statusMessage(error));
  if (!match) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1_000, 60_000) : null;
}

/** Sleep that rejects promptly on abort (worker pause/remove). */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Download cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("Download cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Strict descendant check; the directory itself is not a file inside it. */
function isPathInside(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** Reserve a name atomically so concurrent imports can never overwrite it. */
async function reserveImportDestination(
  directory: string,
  filename: string,
): Promise<string> {
  const used = new Set<string>();
  for (;;) {
    const name = uniquify(filename, used);
    const target = path.resolve(directory, name);
    if (!isPathInside(directory, target)) {
      throw new Error("The imported filename would escape the download folder.");
    }
    try {
      const handle = await fs.promises.open(target, "wx");
      await handle.close();
      return target;
    } catch (error) {
      if (errorCode(error) === "EEXIST") continue;
      throw error;
    }
  }
}

function fileProgress(size: number, downloaded: number): number {
  return size > 0 ? Math.max(0, Math.min(1, downloaded / size)) : downloaded > 0 ? 1 : 0;
}

function extraHeadersToRecord(
  value: unknown,
): Array<[string, string]> | undefined {
  if (!Array.isArray(value)) return undefined;
  const pairs: Array<[string, string]> = [];
  for (const entry of value) {
    if (Array.isArray(entry) && entry.length >= 2) {
      pairs.push([String(entry[0]), String(entry[1])]);
    }
  }
  return pairs.length > 0 ? pairs : undefined;
}

export interface AddTorrentOptions {
  magnetUri: string;
  savePath: string;
  gameId?: string | null;
  gamePoster?: string | null;
  sourceName: string;
  autoExtract?: boolean;
  listOnly?: boolean;
  referer?: string | null;
  postActions?: DownloadRecord["postActions"];
}

export interface AddDirectOptions {
  id: string;
  url: string;
  savePath: string;
  gameId?: string | null;
  gamePoster?: string | null;
  sourceName: string;
  autoExtract?: boolean;
  uris?: string[] | null;
  referer?: string | null;
  extraHeaders?: unknown;
  /** Expected hashes from a plugin result; verified after the transfer. */
  checksums?: ChecksumSpec[] | null;
  postActions?: DownloadRecord["postActions"];
}

export interface ImportCompletedFileOptions {
  captureId: string;
  tempPath: string;
  filename: string;
  destinationDirectory: string;
  sourceUrl: string;
  gameId: string | null;
  gamePoster?: string | null;
  sourceName: string;
  autoExtract: boolean;
  referer?: string | null;
}

/**
 * Placeholder record for a Browser-resolver capture that is still staging
 * its file inside Chromium. The record exists (id = captureId) purely so
 * the downloads badge/popover can show live progress; no transfer engine
 * runs against it. {@link importCompletedFile} finalizes it in place.
 */
export interface BeginCapturedFileOptions {
  captureId: string;
  filename: string;
  sourceUrl: string;
  destinationDirectory: string;
  gameId?: string | null;
  gamePoster?: string | null;
  sourceName: string;
  referer?: string | null;
  totalBytes?: number | null;
  autoExtract?: boolean;
}

export interface AddDebridOptions {
  id: string;
  magnet: string;
  savePath: string;
  gameId?: string | null;
  gamePoster?: string | null;
  sourceName: string;
  provider: string;
  apikey: string;
  autoExtract?: boolean;
  onlyFiles?: number[] | null;
  postActions?: DownloadRecord["postActions"];
}

export class DownloadManager {
  private readonly records = new Map<string, DownloadRecord>();
  /** old id → new id after a torrent metadata rekey. */
  private readonly aliases = new Map<string, string>();
  private readonly workers = new Map<string, WorkerHandle>();
  private readonly workerRuns = new Map<string, Promise<void>>();
  private readonly generations = new Map<string, number>();
  private readonly debridParams = new Map<string, DebridCredentials>();
  private readonly automationPaused = new Map<string, "window" | "game">();
  /** Games currently running (from the session workstream's events). */
  private readonly runningGames = new Set<string>();
  /**
   * Set when a `game-exited` reported another session still running. Covers a
   * session that started before this manager booted (so its `game-started`
   * event was never seen).
   */
  private otherGamesRunning = false;
  private readonly requested = new Set<string>();
  private readonly postActionRan = new Set<string>();
  private readonly samples = new Map<string, { bytes: number; at: number; speed: number }>();
  private readonly stallSince = new Map<string, number>();
  /** Torrent ids that already spent their one stall re-announce this stall. */
  private readonly stallReannounced = new Set<string>();
  /** When each record entered fetchingMetadata with no files yet (timeout). */
  private readonly metadataSince = new Map<string, number>();
  /**
   * Per-record file-list revisions. `emitProgress` only attaches the full
   * `files` array when the structural revision differs from the one last sent;
   * routine byte ticks send compact per-file counter patches instead of
   * re-serialising every file (see `progressPayload.ts`).
   */
  private readonly fileRevisions = createFileRevisionState();

  private state: DownloadsState;
  private readonly torrent: TorrentEngine;

  private timer: NodeJS.Timeout | null = null;
  /** Cadence currently armed; prevents progress chunks from postponing ticks. */
  private tickDelay: number | null = null;
  private tickCount = 0;
  private lastTickAt = 0;
  private lastEmit = 0;
  private lastSignature = "";
  private lastPersist = 0;
  private dirty = false;
  private bootstrapped = false;
  private lastAppliedLimits = "";
  private disposed = false;
  private defaultDebridProvider: string;
  private defaultDebridKey: string | null;

  constructor() {
    this.state = readState();
    this.defaultDebridProvider =
      this.state.debridProvider && this.state.debridProvider !== "none"
        ? this.state.debridProvider
        : "";
    this.defaultDebridKey = readDebridKey();

    for (const record of readQueue()) {
      this.records.set(record.id, this.normalizeRecord(record));
    }

    this.torrent = new TorrentEngine(
      {
        onMetadata: (id, info) => this.handleTorrentMetadata(id, info),
        onError: (id, message) => this.handleTorrentError(id, message),
        onDone: (id) => this.handleTorrentDone(id),
      },
      this.state.transportUtp,
    );

    this.scheduleTick();

    // `pauseOnGame` needs to know when a game is running; the session
    // workstream broadcasts these two events on the main-process bus.
    const stopGameStarted = onEvent("game-started", (payload) =>
      this.noteGameSession(payload, true),
    );
    const stopGameExited = onEvent("game-exited", (payload) =>
      this.noteGameSession(payload, false),
    );

    app.once("before-quit", () => {
      // Synchronous in-memory disposal only. Torrent destruction is owned by
      // the shutdown coordinator's bounded step (`shutdownForQuit`), which
      // awaits it instead of this fire-and-forget destroy.
      this.disposed = true;
      if (this.timer) clearTimeout(this.timer);
      stopGameStarted();
      stopGameExited();
      this.persistNow();
    });

    setTimeout(() => {
      void this.bootstrap();
    }, 250);
  }

  // ── Record helpers ──────────────────────────────────────────────────

  private normalizeRecord(record: DownloadRecord): DownloadRecord {
    return {
      ...record,
      gameId: record.gameId ?? null,
      sourceName: record.sourceName ?? "",
      files: Array.isArray(record.files) ? record.files : [],
      downloaded: Number(record.downloaded) || 0,
      totalSize: typeof record.totalSize === "number" ? record.totalSize : null,
      progress: typeof record.progress === "number" ? record.progress : null,
      downloadSpeed: 0,
      uploadSpeed: 0,
      peers: 0,
      seeds: 0,
      priority: record.priority ?? 0,
      uploaded: record.uploaded ?? 0,
      status:
        record.status && typeof record.status === "object" && "kind" in record.status
          ? record.status
          : { kind: "queued" },
    };
  }

  private resolveId(id: string): string {
    return this.aliases.get(id) ?? id;
  }

  record(id: string): DownloadRecord | null {
    return this.records.get(this.resolveId(id)) ?? null;
  }

  list(): DownloadRecord[] {
    return [...this.records.values()].sort(compareDownloads);
  }

  private getState(): DownloadsState {
    return this.state;
  }

  // ── Persistence / events ────────────────────────────────────────────

  private markDirty(): void {
    this.dirty = true;
    // A queue/settings mutation may arrive while the idle heartbeat is parked.
    // Only that idle → live transition needs an immediate wake-up. Re-arming on
    // every progress chunk would let a steady stream indefinitely postpone the
    // tick that samples speed, applies schedules, and persists state.
    const nextDelay = this.hasLiveWork() ? TICK_INTERVAL_MS : IDLE_TICK_INTERVAL_MS;
    if (this.tickDelay === IDLE_TICK_INTERVAL_MS && nextDelay === TICK_INTERVAL_MS) {
      this.scheduleTick(nextDelay);
    }
  }

  private persistNow(): void {
    try {
      writeQueue(this.list());
      this.dirty = false;
      this.lastPersist = nowMs();
    } catch (error) {
      console.error("[downloads] failed to persist the queue:", error);
    }
  }

  private persistIfNeeded(force = false): void {
    if (!this.dirty) return;
    if (force || nowMs() - this.lastPersist >= PERSIST_INTERVAL_MS) this.persistNow();
  }

  private signature(records: DownloadRecord[]): string {
    return JSON.stringify(
      records.map((record) => [
        record.id,
        record.status.kind,
        record.status.kind === "error" ? record.status.message : "",
        Math.round(record.downloaded / 1024),
        Math.round(record.downloadSpeed / 1024),
        Math.round(record.uploadSpeed / 1024),
        record.totalSize,
        record.progress,
        record.name,
        record.files.length,
        // A structural file-list change must emit even when the summary is
        // otherwise identical, so the revision participates in the signature.
        fileRevision(this.fileRevisions, record.id),
        record.queuePosition ?? -1,
        record.priority ?? 0,
        record.uploaded ?? 0,
        record.onlyFiles?.join(",") ?? "",
      ]),
    );
  }

  private emitProgress(force = false): void {
    if (this.disposed) return;
    const now = nowMs();
    if (!force && now - this.lastEmit < PROGRESS_INTERVAL_MS) return;
    // One sorted snapshot serves both the change signature and the payload;
    // listing twice re-sorted and re-copied the whole queue on every tick.
    const records = this.list();
    const signature = this.signature(records);
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.lastEmit = now;
    emit("download-progress", buildProgressPayload(records, this.fileRevisions));
  }

  // ── Bootstrap / tick ────────────────────────────────────────────────

  private async bootstrap(): Promise<void> {
    if (this.bootstrapped || this.disposed) return;
    this.bootstrapped = true;
    try {
      await this.retryPendingPartDeletes();
    } catch (error) {
      console.warn("[downloads] pending .part delete retry failed:", error);
    }
    this.applySpeedLimits();
    for (const record of [...this.records.values()]) {
      const kind = record.status.kind;
      // Scheduler-paused before the restart: re-arm the automation map and
      // let the scheduler resume it when the window/cap allows, instead of
      // leaving it paused forever (the flag alone was never persisted).
      if (record.automationPaused && kind === "paused") {
        this.automationPaused.set(record.id, "window");
        continue;
      }
      const shouldResume =
        kind === "downloading" || kind === "fetchingMetadata" || kind === "seeding";
      if (!shouldResume) continue;
      if (kind === "seeding") {
        void this.startTorrent(record.id);
        continue;
      }
      // Route through requestStart so the concurrency cap and schedule
      // window apply after a restart, instead of bypassing both (the
      // persisted "downloading" status would make requestStart no-op, so
      // requeue first).
      record.status = { kind: "queued" };
      void this.requestStart(record.id);
    }
    this.emitProgress(true);
  }

  private async tick(): Promise<void> {
    if (this.disposed) return;
    this.tickCount += 1;
    try {
      // Attribute wall time to actively transferring downloads only, so the
      // persisted average speed excludes queue/pause time.
      const now = nowMs();
      const elapsed = this.lastTickAt > 0 ? Math.max(0, now - this.lastTickAt) : 0;
      this.lastTickAt = now;
      for (const record of this.records.values()) {
        if (record.status.kind !== "downloading") continue;
        const active = (record.activeMs ?? 0) + elapsed;
        record.activeMs = active;
        record.averageSpeed = active > 0 ? Math.round(record.downloaded / (active / 1000)) : 0;
      }

      this.refreshTorrentStats();
      this.refreshTransferSpeeds();
      this.enforceSeedLimits();
      if (this.tickCount % 2 === 0) this.applyScheduler();
      this.applySpeedLimits();
      this.emitProgress();
      this.persistIfNeeded();
    } catch (error) {
      console.error("[downloads] tick failed:", error);
    } finally {
      // Adaptive cadence: full resolution while anything can move or a schedule
      // can fire, slow idle heartbeat when only terminal/paused records remain.
      this.scheduleTick(this.hasLiveWork() ? TICK_INTERVAL_MS : IDLE_TICK_INTERVAL_MS);
    }
  }

  /** True while a record can progress or a scheduler/start time needs polling. */
  private hasLiveWork(): boolean {
    if (this.automationPaused.size > 0) return true;
    const now = unixNow();
    for (const record of this.records.values()) {
      const kind = record.status.kind;
      if (
        kind === "downloading" ||
        kind === "fetchingMetadata" ||
        kind === "seeding" ||
        kind === "queued"
      ) {
        return true;
      }
      // Legacy/persisted paused records can still carry an explicit start time.
      if (record.scheduledStartAt !== undefined && record.scheduledStartAt > now) return true;
    }
    return false;
  }

  private scheduleTick(delay = TICK_INTERVAL_MS): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.tickDelay = delay;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, delay);
    this.timer.unref?.();
  }

  private refreshTorrentStats(): void {
    for (const record of this.records.values()) {
      if (record.kind !== "torrent") continue;
      const stats = this.torrent.snapshot(record.id);
      if (!stats) continue;
      if (record.status.kind === "error" || record.status.kind === "removed") continue;

      const selected = record.onlyFiles ? new Set(record.onlyFiles) : null;
      let downloaded = 0;
      let totalSize = 0;
      // Reuse the existing `DownloadFile` objects while the shape is stable.
      // A routine byte tick then allocates nothing per file; a structural
      // change (file set / selection / completion) bumps the revision so the
      // next emit ships the list exactly once.
      const previousFiles = record.files;
      let structureChanged = previousFiles.length !== stats.files.length;
      const files: DownloadFile[] = stats.files.map((file, index) => {
        const isSelected = selected ? selected.has(index) : true;
        if (isSelected) {
          downloaded += file.downloaded;
          totalSize += file.length;
        }
        const cached = previousFiles[index];
        if (
          !structureChanged &&
          cached &&
          cached.name === file.path &&
          cached.size === file.length
        ) {
          const wasComplete = cached.size > 0 && cached.downloaded >= cached.size;
          cached.downloaded = file.downloaded;
          cached.progress = file.progress;
          if (cached.selected !== isSelected) {
            cached.selected = isSelected;
            structureChanged = true;
          }
          const isComplete = cached.size > 0 && cached.downloaded >= cached.size;
          if (isComplete !== wasComplete) structureChanged = true;
          return cached;
        }
        structureChanged = true;
        return {
          name: file.path,
          size: file.length,
          downloaded: file.downloaded,
          progress: file.progress,
          selected: isSelected,
        };
      });

      if (files.length > 0) {
        record.files = files;
        if (structureChanged) bumpFileRevision(this.fileRevisions, record.id);
      }
      if (stats.name) record.name = stats.name;
      record.downloaded = downloaded;
      if (totalSize > 0) record.totalSize = totalSize;
      record.progress = record.totalSize ? Math.min(1, downloaded / record.totalSize) : null;
      record.downloadSpeed = stats.downloadSpeed;
      record.uploadSpeed = stats.uploadSpeed;
      record.uploaded = stats.uploaded;
      record.peers = stats.peers;
      record.seeds = stats.seeds;
      if (stats.downloadSpeed > (record.peakSpeed ?? 0)) {
        record.peakSpeed = stats.downloadSpeed;
      }

      if (
        record.status.kind === "fetchingMetadata" &&
        record.files.length === 0
      ) {
        // Metadata never landed: fail instead of sitting on "fetching
        // metadata" forever (listOnly previews keep their own timeout).
        if (!this.metadataSince.has(record.id)) {
          this.metadataSince.set(record.id, nowMs());
        } else if (nowMs() - this.metadataSince.get(record.id)! > METADATA_TIMEOUT_MS) {
          this.metadataSince.delete(record.id);
          this.fail(
            record,
            "Torrent metadata timed out: no peers answered — retry to try again.",
          );
          continue;
        }
      } else {
        this.metadataSince.delete(record.id);
      }

      if (record.status.kind === "paused") {
        record.downloadSpeed = 0;
        record.uploadSpeed = 0;
      } else if (
        record.status.kind === "downloading" &&
        stats.peers === 0 &&
        stats.downloadSpeed === 0
      ) {
        if (!this.stallSince.has(record.id)) this.stallSince.set(record.id, nowMs());
        const stalledFor = nowMs() - this.stallSince.get(record.id)!;
        if (stalledFor >= STALL_AFTER_MS) {
          if (!this.stallReannounced.has(record.id)) {
            // First stall: force one tracker re-announce (resume() does it)
            // and give the swarm another stall window to answer.
            this.stallReannounced.add(record.id);
            this.torrent.resume(record.id);
          } else if (stalledFor >= STALL_AFTER_MS * 2) {
            this.fail(
              record,
              "Torrent stalled: no peers or speed for over a minute — retry to try again.",
            );
            continue;
          }
        }
      } else {
        this.stallSince.delete(record.id);
        this.stallReannounced.delete(record.id);
      }

      if (
        stats.done &&
        (record.status.kind === "downloading" || record.status.kind === "fetchingMetadata")
      ) {
        this.finishTorrent(record);
      } else if (
        record.status.kind === "fetchingMetadata" &&
        stats.files.length > 0 &&
        record.files.length > 0
      ) {
        record.status = { kind: "downloading" };
        this.markDirty();
      }
    }
  }

  private refreshTransferSpeeds(): void {
    const now = nowMs();
    for (const record of this.records.values()) {
      if (record.kind === "torrent") continue;
      const previous = this.samples.get(record.id);
      if (record.status.kind !== "downloading") {
        record.downloadSpeed = 0;
        this.samples.set(record.id, { bytes: record.downloaded, at: now, speed: 0 });
        continue;
      }
      if (!previous) {
        this.samples.set(record.id, { bytes: record.downloaded, at: now, speed: 0 });
        continue;
      }
      const elapsed = (now - previous.at) / 1000;
      const delta = Math.max(0, record.downloaded - previous.bytes);
      const raw = elapsed > 0 ? delta / elapsed : 0;
      const speed =
        previous.speed === 0 || raw === 0
          ? Math.round(raw)
          : Math.round(raw * 0.7 + previous.speed * 0.3);
      record.downloadSpeed = speed;
      if (speed > (record.peakSpeed ?? 0)) record.peakSpeed = speed;
      record.progress = record.totalSize
        ? Math.min(1, record.downloaded / record.totalSize)
        : null;
      this.samples.set(record.id, { bytes: record.downloaded, at: now, speed });
    }
  }

  private enforceSeedLimits(): void {
    const ratioLimit = this.state.seedRatioLimit;
    const minutesLimit = this.state.seedTimeLimitMinutes;
    if (ratioLimit <= 0 && minutesLimit <= 0) return;
    for (const record of this.records.values()) {
      if (record.status.kind !== "seeding") continue;
      const ratio = record.downloaded > 0 ? (record.uploaded ?? 0) / record.downloaded : 0;
      const seededMinutes = record.completedAt
        ? (unixNow() - record.completedAt) / 60
        : 0;
      const ratioHit = ratioLimit > 0 && ratio >= ratioLimit;
      const timeHit = minutesLimit > 0 && seededMinutes >= minutesLimit;
      if (!ratioHit && !timeHit) continue;
      record.status = { kind: "completed" };
      record.uploadSpeed = 0;
      record.shouldSeed = false;
      void this.torrent.stop(record.id);
      recordHistory(record);
      this.markDirty();
      this.emitProgress(true);
    }
  }

  private applyScheduler(): void {
    const config = this.state.scheduler;
    const now = unixNow();
    const parts = localTimeParts();
    const windowOpen =
      !config.enabled ||
      !config.windowEnabled ||
      this.schedulerWindowOpen(config, parts.nowMin, parts.weekday);
    const gameRunning =
      config.enabled && config.pauseOnGame && this.anyGameRunning();

    if (config.enabled && config.windowEnabled && config.pauseOutsideWindow && !windowOpen) {
      for (const record of [...this.records.values()]) {
        if (!isActiveRecord(record)) continue;
        this.automationPaused.set(record.id, "window");
        record.automationPaused = true;
        void this.pause(record.id, true);
      }
    } else if (windowOpen && !gameRunning && this.automationPaused.size > 0) {
      for (const [id, trigger] of [...this.automationPaused.entries()]) {
        if (trigger !== "window") continue;
        this.automationPaused.delete(id);
        const record = this.records.get(id);
        if (record) record.automationPaused = false;
        if (record && record.status.kind === "paused") void this.requestStart(id);
      }
    }

    // `pauseOnGame`: hold transfers while a game runs, resume when it exits.
    if (gameRunning) {
      for (const record of [...this.records.values()]) {
        if (!isActiveRecord(record)) continue;
        this.automationPaused.set(record.id, "game");
        record.automationPaused = true;
        void this.pause(record.id, true);
      }
    } else if (windowOpen && this.automationPaused.size > 0) {
      for (const [id, trigger] of [...this.automationPaused.entries()]) {
        if (trigger !== "game") continue;
        this.automationPaused.delete(id);
        const record = this.records.get(id);
        if (record) record.automationPaused = false;
        if (record && record.status.kind === "paused") void this.requestStart(id);
      }
    }

    const cap = config.maxConcurrent > 0 ? config.maxConcurrent : 0;
    let active = 0;
    for (const record of this.records.values()) if (isActiveRecord(record)) active += 1;
    if (cap > 0 && active >= cap) return;

    const queued = [...this.records.values()]
      .filter((record) => record.status.kind === "queued")
      .filter((record) =>
        configAllowsStart(
          config,
          record.scheduledStartAt,
          now,
          parts.nowMin,
          parts.weekday,
        ),
      )
      .filter((record) => config.autoStartQueued || this.requested.has(record.id))
      .sort((a, b) => {
        const priority = (b.priority ?? 0) - (a.priority ?? 0);
        return priority !== 0 ? priority : a.addedAt - b.addedAt;
      });

    for (const record of queued) {
      if (cap > 0 && active >= cap) break;
      active += 1;
      void this.startRecord(record.id);
    }
  }

  private schedulerWindowOpen(
    config: SchedulerConfig,
    nowMin: number,
    weekday: number,
  ): boolean {
    return inWindow(config.windowStart, config.windowEnd, config.days, nowMin, weekday);
  }

  /** True when at least one game session is known to be running. */
  private anyGameRunning(): boolean {
    return this.runningGames.size > 0 || this.otherGamesRunning;
  }

  /**
   * Track `game-started` / `game-exited` from the session workstream so the
   * scheduler's `pauseOnGame` toggle actually pauses transfers while a game
   * runs (it used to be a stored-but-unused flag).
   */
  private noteGameSession(payload: unknown, started: boolean): void {
    const record =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const gameId =
      typeof record.gameId === "string" && record.gameId.trim() ? record.gameId : "unknown";
    if (started) {
      this.runningGames.add(gameId);
      this.otherGamesRunning = true;
    } else {
      this.runningGames.delete(gameId);
      const remaining = record.remainingGameName;
      this.otherGamesRunning =
        typeof remaining === "string" && remaining.trim().length > 0;
    }
    if (this.state.scheduler.pauseOnGame) this.applyScheduler();
  }

  private effectiveLimits(): SpeedLimitSettings {
    const base = this.state.speedLimits;
    if (!this.state.scheduler.enabled) return base;
    const parts = localTimeParts();
    const rule = activeBandwidthRule(this.state.scheduler, parts.nowMin, parts.weekday);
    if (!rule) return base;
    return {
      downloadKbps: rule.downloadKbps > 0 ? rule.downloadKbps : null,
      uploadKbps: rule.uploadKbps > 0 ? rule.uploadKbps : null,
      disableUpload: base.disableUpload || rule.disableUpload,
    };
  }

  private applySpeedLimits(): void {
    const limits = this.effectiveLimits();
    const key = `${limits.downloadKbps ?? 0}|${limits.uploadKbps ?? 0}|${limits.disableUpload}`;
    if (key === this.lastAppliedLimits) return;
    this.lastAppliedLimits = key;
    this.torrent.setSpeedLimits(
      kbpsToBps(limits.downloadKbps),
      kbpsToBps(limits.uploadKbps),
      limits.disableUpload,
    );
    // "Disable upload" also means no seeding: stop active seeds immediately.
    if (limits.disableUpload) this.stopAllSeeding();
  }

  private downloadLimitBps(): number {
    return kbpsToBps(this.effectiveLimits().downloadKbps);
  }

  // ── Capacity / start ────────────────────────────────────────────────

  private capacity(): number {
    return this.state.scheduler.maxConcurrent > 0
      ? this.state.scheduler.maxConcurrent
      : 0;
  }

  private async requestStart(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    if (record.status.kind === "completed") {
      throw new Error("Download is already completed");
    }
    if (isActiveRecord(record)) return;
    const cap = this.capacity();
    let active = 0;
    for (const other of this.records.values()) {
      if (other.id !== record.id && isActiveRecord(other)) active += 1;
    }
    if (cap > 0 && active >= cap) {
      record.status = { kind: "queued" };
      record.queuePosition = active;
      record.downloadSpeed = 0;
      record.uploadSpeed = 0;
      this.requested.add(record.id);
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
      return;
    }
    this.requested.delete(record.id);
    record.queuePosition = undefined;
    await this.startRecord(record.id);
  }

  private async startRecord(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    if (record.status.kind === "completed" || record.status.kind === "seeding") return;
    if (record.kind === "direct") {
      await this.startDirect(record.id);
    } else if (record.kind === "torrent") {
      await this.startTorrent(record.id);
    } else {
      await this.startDebrid(record.id);
    }
  }

  private nextGeneration(id: string): number {
    const next = (this.generations.get(id) ?? 0) + 1;
    this.generations.set(id, next);
    return next;
  }

  private isCurrent(id: string, generation: number): boolean {
    return (this.generations.get(id) ?? 0) === generation;
  }

  private abortWorker(id: string): void {
    this.workers.get(id)?.controller.abort();
    this.workers.delete(id);
  }

  /**
   * Wait up to 5 s for a worker run to unwind; returns whether it settled.
   * When it does not, callers journal the `.part` paths for boot-time retry
   * instead of proceeding blindly against a still-flushing write stream.
   */
  private async awaitWorkerSettled(run: Promise<void> | undefined): Promise<boolean> {
    if (!run) return true;
    let settled = false;
    await Promise.race([
      run
        .catch(() => undefined)
        .then(() => {
          settled = true;
        }),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
    return settled;
  }

  /** Files (final + `.part` siblings) a removed record may have on disk. */
  private deletablePaths(record: DownloadRecord): string[] {
    if (record.kind === "direct") {
      return [record.savePath, `${record.savePath}.part`];
    }
    const root = path.resolve(record.savePath);
    const paths: string[] = [];
    for (const file of record.files) {
      const target = path.resolve(root, sanitizeRelPath(file.name));
      if (target.startsWith(root + path.sep)) {
        paths.push(target, `${target}.part`);
      }
    }
    return paths;
  }

  /** Retry journaled `.part` deletions from a previous remove/URL switch. */
  private async retryPendingPartDeletes(): Promise<void> {
    const pending = readPendingPartDeletes();
    if (pending.length === 0) return;
    // Independent deletes: run them concurrently instead of blocking the
    // main thread with up to 256 synchronous `rm` calls at boot. Results are
    // collected by index so `remaining` keeps the journal order.
    const stillThere = await Promise.all(
      pending.map(async (target) => {
        try {
          await fs.promises.rm(target, { force: true });
        } catch {
          return true;
        }
        try {
          await fs.promises.stat(target);
          return true;
        } catch {
          return false;
        }
      }),
    );
    const remaining = pending.filter((_, index) => stillThere[index]);
    if (remaining.length === 0) {
      prunePendingPartDeletes(pending);
    } else if (remaining.length !== pending.length) {
      prunePendingPartDeletes(pending.filter((entry) => !remaining.includes(entry)));
    }
  }

  /**
   * Retry a transiently failing operation (network blip, 429/5xx, expired
   * debrid link) up to RETRY_DELAYS_MS.length times with abortable backoff.
   * Permanent failures and aborts propagate immediately.
   */
  private async withTransientRetry<T>(
    operation: () => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    let retries = 0;
    for (;;) {
      try {
        return await operation();
      } catch (error) {
        if (signal.aborted) throw new Error("Download cancelled");
        if (retries >= RETRY_DELAYS_MS.length || !isTransientError(error)) throw error;
        const wait = retryAfterMs(error) ?? RETRY_DELAYS_MS[retries];
        retries += 1;
        await abortableSleep(wait, signal);
        if (signal.aborted) throw new Error("Download cancelled");
      }
    }
  }

  // ── Direct downloads ────────────────────────────────────────────────

  private async startDirect(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    if (record.sourceUri.startsWith("magnet:")) {
      this.fail(record, "Direct download has a magnet source — cannot restart.");
      return;
    }
    const generation = this.nextGeneration(record.id);
    const controller = new AbortController();
    this.workers.set(record.id, { controller, generation });
    const previous = this.workerRuns.get(record.id);
    record.status = { kind: "downloading" };
    record.downloadSpeed = 0;
    record.uploadSpeed = 0;
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);

    const run = (async () => {
      await previous?.catch(() => undefined);
      if (!this.isCurrent(record.id, generation) || controller.signal.aborted) return;
      try {
        await ensureDiskSpace(path.dirname(record.savePath), record.totalSize);
      } catch (error) {
        if (this.isCurrent(record.id, generation) && !controller.signal.aborted) {
          this.fail(record, statusMessage(error));
        }
        return;
      }

      const candidates = [record.sourceUri, ...(record.uris ?? [])].filter(Boolean);
      let lastError: unknown = null;
      for (const url of candidates) {
        if (!this.isCurrent(record.id, generation) || controller.signal.aborted) return;
        try {
          const headers: Record<string, string> = {};
          for (const [name, value] of record.extraHeaders ?? []) headers[name] = value;
          const result = await this.withTransientRetry(
            () =>
              streamToFile({
                url,
                destination: record.savePath,
                headers,
                referer: record.referer,
                signal: controller.signal,
                rateLimitBps: () => this.downloadLimitBps(),
                onProgress: (bytes, total) => {
              if (!this.isCurrent(record.id, generation)) return;
              record.downloaded = bytes;
              if (total !== null) record.totalSize = total;
              if (record.files[0]) {
                const file = record.files[0];
                const sizeChanged = total !== null && file.size !== total;
                file.downloaded = bytes;
                if (total !== null) file.size = total;
                file.progress = fileProgress(file.size, bytes);
                // The size becomes known a moment after the transfer starts;
                // ship the list once so the expanded row shows the real size.
                if (sizeChanged) bumpFileRevision(this.fileRevisions, record.id);
              }
              record.progress = record.totalSize
                ? Math.min(1, bytes / record.totalSize)
                : null;
                  this.markDirty();
                  this.emitProgress();
                },
              }),
            controller.signal,
          );
          if (!this.isCurrent(record.id, generation)) return;
          try {
            await verifyFileChecksum(result.path, record.checksums);
          } catch (error) {
            // Checksum mismatch: drop the corrupt file and fall through to
            // the next candidate mirror instead of failing the download.
            await Promise.all([
              fs.promises.rm(record.savePath, { force: true }).catch(() => undefined),
              fs.promises
                .rm(`${record.savePath}.part`, { force: true })
                .catch(() => undefined),
            ]);
            throw error;
          }
          this.finishTransfer(record, result.bytes, result.total);
          return;
        } catch (error) {
          if (!this.isCurrent(record.id, generation) || controller.signal.aborted) return;
          lastError = error;
        }
      }
      if (this.isCurrent(record.id, generation)) {
        this.fail(record, `Download failed: ${statusMessage(lastError)}`);
      }
    })().finally(() => {
      if (this.workers.get(record.id)?.generation === generation) {
        this.workers.delete(record.id);
      }
    });
    this.workerRuns.set(record.id, run);
  }

  private finishTransfer(record: DownloadRecord, bytes: number, total: number | null): void {
    const size = total ?? bytes;
    record.downloaded = bytes;
    record.totalSize = size > 0 ? size : record.totalSize;
    record.progress = 1;
    record.downloadSpeed = 0;
    record.uploadSpeed = 0;
    record.completedAt = unixNow();
    record.status = { kind: "completed" };
    if (record.files[0]) {
      record.files[0].size = size;
      record.files[0].downloaded = bytes;
      record.files[0].progress = 1;
      record.files[0].selected = true;
      bumpFileRevision(this.fileRevisions, record.id);
    }
    recordHistory(record);
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
    void this.runAutoExtract(record)
      .catch(() => undefined)
      .then(() => this.runShaderPrecompileAfterInstall(record));
    void this.runPostActions(record, true);
  }

  private fail(record: DownloadRecord, message: string): void {
    if (record.status.kind === "removed" || record.status.kind === "completed") return;
    // A user pause wins over late async failures (disk checks, torrent
    // errors racing the pause): clobbering it would resurrect the record
    // as an error the user never asked for.
    if (record.status.kind === "paused") return;
    record.status = { kind: "error", message };
    // Stop the engine torrent or it keeps downloading invisibly behind the
    // error row (stats refresh skips error records, so nothing shows it).
    if (record.kind === "torrent") void this.torrent.stop(record.id);
    record.downloadSpeed = 0;
    record.uploadSpeed = 0;
    // Persist the failure so Diagnostics still has it after the live row is
    // removed or the app restarts.
    recordHistory(record);
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
    void this.runPostActions(record, false);
  }

  // ── Debrid downloads ────────────────────────────────────────────────

  private credentialsFor(record: DownloadRecord): DebridCredentials | null {
    const specific = this.debridParams.get(record.id);
    if (specific && specific.provider && specific.apikey) return specific;
    // After a restart only the persisted provider survives; the stored key
    // belongs to the current default provider, so reuse it only when the
    // record's provider is that default (legacy records predate the field).
    if (record.debridProvider) {
      if (record.debridProvider === this.defaultDebridProvider && this.defaultDebridKey) {
        return { provider: record.debridProvider, apikey: this.defaultDebridKey };
      }
      return null;
    }
    if (this.defaultDebridProvider && this.defaultDebridKey) {
      return { provider: this.defaultDebridProvider, apikey: this.defaultDebridKey };
    }
    return null;
  }

  private async startDebrid(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    const credentials = this.credentialsFor(record);
    if (!credentials) {
      this.fail(
        record,
        "Debrid credentials are no longer available (app restarted). Remove this download and add it again.",
      );
      return;
    }
    let provider;
    try {
      provider = debridProvider(credentials.provider);
    } catch (error) {
      this.fail(record, statusMessage(error));
      return;
    }
    const generation = this.nextGeneration(record.id);
    const controller = new AbortController();
    this.workers.set(record.id, { controller, generation });
    const previous = this.workerRuns.get(record.id);
    record.status = { kind: "fetchingMetadata" };
    record.downloadSpeed = 0;
    record.uploadSpeed = 0;
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);

    const run = (async () => {
      await previous?.catch(() => undefined);
      if (!this.isCurrent(record.id, generation) || controller.signal.aborted) return;
      try {
        await this.resolveDebridFiles(record, provider, credentials, generation, controller.signal);
      } catch (error) {
        if (!this.isCurrent(record.id, generation) || controller.signal.aborted) return;
        this.fail(record, statusMessage(error));
      }
    })().finally(() => {
      if (this.workers.get(record.id)?.generation === generation) {
        this.workers.delete(record.id);
      }
    });
    this.workerRuns.set(record.id, run);
  }

  private async resolveDebridFiles(
    record: DownloadRecord,
    provider: ReturnType<typeof debridProvider>,
    credentials: DebridCredentials,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    let transferId = record.debridTransferId ?? "";
    if (!transferId) {
      const upload = await this.withTransientRetry(
        () => provider.uploadMagnet(credentials.apikey, record.magnetUri ?? record.sourceUri),
        signal,
      );
      transferId = upload.id;
      record.debridTransferId = transferId;
      record.debridCached = upload.cached;
      this.markDirty();
      this.emitProgress(true);
    }

    let status = await provider.getStatus(credentials.apikey, transferId);
    let failures = 0;
    let lastProgressAt = nowMs();
    let lastStatusSignature = "";
    while (status.status !== "ready") {
      if (
        !this.isCurrent(record.id, generation) ||
        signal.aborted ||
        record.status.kind === "paused" ||
        record.status.kind === "error"
      ) {
        return;
      }
      if (status.status === "error") {
        throw new Error(status.errorMessage || "Debrid download error");
      }
      // Inactivity deadline: a provider transfer that never changes state
      // (queued forever, stuck at 0%) must not occupy a concurrency slot
      // indefinitely. Progress/status changes reset the clock.
      const signature = `${status.status}|${status.progress}|${status.files?.length ?? 0}`;
      if (signature !== lastStatusSignature) {
        lastStatusSignature = signature;
        lastProgressAt = nowMs();
      } else if (nowMs() - lastProgressAt > DEBRID_STALL_MS) {
        throw new Error(
          "Debrid transfer stalled: the provider reported no progress for 5 minutes — retry to resume.",
        );
      }
      record.progress = status.progress > 0 ? Math.min(0.99, status.progress / 100) : record.progress;
      record.status = { kind: "downloading" };
      this.markDirty();
      this.emitProgress();
      // Abortable sleep tied to this worker's generation: pause/remove/quit
      // wakes the poll immediately instead of after the full interval.
      try {
        await abortableSleep(3_000, signal);
      } catch {
        return;
      }
      if (!this.isCurrent(record.id, generation)) return;
      try {
        status = await provider.getStatus(credentials.apikey, transferId);
        failures = 0;
      } catch (error) {
        failures += 1;
        if (failures >= 5) throw error;
        try {
          await abortableSleep(Math.min(60_000, 10_000 * failures), signal);
        } catch {
          return;
        }
        if (!this.isCurrent(record.id, generation)) return;
      }
    }

    if (status.files.length === 0) {
      throw new Error("No download links returned by debrid");
    }

    // Name + de-duplicate every file, keeping the FULL list so `onlyFiles`
    // indices stay aligned across pause/resume.
    const used = new Set<string>();
    const resolved: DebridResolvedFile[] = status.files.map((file) => {
      const baseName = file.name.trim()
        ? sanitizeRelPath(file.name)
        : filenameFromUrl(file.link || "");
      return { ...file, name: uniquify(baseName, used) };
    });
    const onlyFiles = record.onlyFiles && record.onlyFiles.length > 0 ? record.onlyFiles : null;
    const selectedSet = onlyFiles ? new Set(onlyFiles) : null;
    const selectedFiles = resolved.filter((_, index) => !selectedSet || selectedSet.has(index));
    if (selectedFiles.length === 0) {
      throw new Error(
        "The selected file list is empty — remove and re-add this download with files selected.",
      );
    }
    const total = selectedFiles.reduce((sum, file) => sum + file.size, 0);
    const recordName =
      selectedFiles.length === 1
        ? selectedFiles[0].name
        : sanitizeFilename(status.name ?? "") || "debrid_download";

    record.name = recordName;
    record.totalSize = total > 0 ? total : (status.magnetSize ?? null);
    record.files = resolved.map((file, index) => ({
      name: file.name,
      size: file.size,
      downloaded: 0,
      progress: 0,
      selected: !selectedSet || selectedSet.has(index),
    }));
    bumpFileRevision(this.fileRevisions, record.id);
    record.magnetUri = record.magnetUri ?? record.sourceUri;
    record.status = { kind: "downloading" };
    record.progress = 0;
    this.markDirty();
    this.emitProgress(true);

    // Surface a disk-space failure before any bytes are written; the caller
    // marks the record failed. (No rethrow wrapper: the rejection is already
    // the error the caller needs.)
    await ensureDiskSpace(record.savePath, record.totalSize);

    await this.downloadDebridFiles(record, provider, credentials, transferId, resolved, selectedSet, generation, signal);
  }

  private async downloadDebridFiles(
    record: DownloadRecord,
    provider: ReturnType<typeof debridProvider>,
    credentials: DebridCredentials,
    transferId: string,
    resolved: DebridResolvedFile[],
    selectedSet: Set<number> | null,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    let completedBytes = 0;
    for (let index = 0; index < resolved.length; index += 1) {
      if (selectedSet && !selectedSet.has(index)) continue;
      if (!this.isCurrent(record.id, generation) || signal.aborted) return;
      const file = resolved[index];
      const fileRecord = record.files[index];
      const target = path.resolve(record.savePath, file.name);
      const base = path.resolve(record.savePath);
      if (target !== base && !target.startsWith(base + path.sep)) {
        throw new Error(`Unsafe file path in debrid listing: ${file.name}`);
      }

      // Skip a file that already landed (pause → resume / app restart).
      try {
        const stats = await fs.promises.stat(target);
        if (file.size > 0 && stats.size >= file.size) {
          completedBytes += stats.size;
          record.downloaded = completedBytes;
          if (fileRecord) {
            fileRecord.downloaded = stats.size;
            fileRecord.progress = 1;
            bumpFileRevision(this.fileRevisions, record.id);
          }
          continue;
        }
      } catch {
        /* not on disk yet */
      }

      const seed = completedBytes;
      try {
        // Resolve + stream as one retriable unit: a transient failure or an
        // expired link re-resolves a fresh URL instead of reusing a dead one.
        const result = await this.withTransientRetry(async () => {
          const url = await resolveFileUrl(provider, credentials.apikey, transferId, file);
          if (!this.isCurrent(record.id, generation) || signal.aborted) {
            throw new Error("Download cancelled");
          }
          return streamToFile({
            url,
            destination: target,
            signal,
            rateLimitBps: () => this.downloadLimitBps(),
            onProgress: (bytes) => {
              if (!this.isCurrent(record.id, generation)) return;
              record.downloaded = seed + bytes;
              if (fileRecord) {
                fileRecord.downloaded = bytes;
                fileRecord.progress = fileProgress(fileRecord.size || file.size, bytes);
              }
              record.progress = record.totalSize
                ? Math.min(1, record.downloaded / record.totalSize)
                : null;
              this.markDirty();
              this.emitProgress();
            },
          });
        }, signal);
        completedBytes += result.bytes;
        record.downloaded = completedBytes;
        if (fileRecord) {
          fileRecord.downloaded = result.bytes;
          if (result.bytes > 0) fileRecord.size = Math.max(fileRecord.size, result.bytes);
          fileRecord.progress = 1;
          bumpFileRevision(this.fileRevisions, record.id);
        }
      } catch (error) {
        if (!this.isCurrent(record.id, generation) || signal.aborted) return;
        throw new Error(`Failed to download ${file.name}: ${statusMessage(error)}`);
      }
    }
    if (!this.isCurrent(record.id, generation) || signal.aborted) return;
    this.finishTransfer(record, record.downloaded, record.totalSize);
  }

  // ── Torrents ────────────────────────────────────────────────────────

  private async startTorrent(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    if (!record.sourceUri) {
      this.fail(record, "This download has no source URI");
      return;
    }
    const wasSeeding = record.status.kind === "seeding";
    const generation = this.nextGeneration(record.id);
    if (!wasSeeding) {
      record.status = { kind: "fetchingMetadata" };
      record.downloadSpeed = 0;
    }
    this.markDirty();
    this.emitProgress(true);

    try {
      const snapshot = await this.torrent.add(record.id, record.sourceUri, record.savePath, {
        listOnly: false,
        onlyFiles: record.onlyFiles,
        referer: record.referer,
      });
      if (snapshot && snapshot.files.length > 0) {
        this.handleTorrentMetadata(record.id, {
          infoHash: snapshot.infoHash,
          name: snapshot.name,
          length: snapshot.length,
          files: snapshot.files.map((file) => ({ name: file.path, size: file.length })),
        });
      }
      this.torrent.resume(record.id);
      if (this.isCurrent(record.id, generation)) {
        if (wasSeeding) {
          record.status = { kind: "seeding" };
        } else if (record.status.kind !== "paused") {
          record.status =
            record.files.length > 0 ? { kind: "downloading" } : { kind: "fetchingMetadata" };
        }
        this.markDirty();
        this.persistNow();
        this.emitProgress(true);
      }
    } catch (error) {
      if (this.isCurrent(record.id, generation)) this.fail(record, statusMessage(error));
    }
  }

  private handleTorrentMetadata(
    id: string,
    info: { infoHash: string; name: string; length: number; files: Array<{ name: string; size: number }> },
  ): void {
    const record = this.record(id);
    if (!record) return;
    const newId = frontendIdFromBtihHex(info.infoHash);
    if (newId && newId !== record.id && !this.records.has(newId)) {
      const oldId = record.id;
      this.records.delete(oldId);
      forgetFileRevision(this.fileRevisions, oldId);
      record.id = newId;
      this.records.set(newId, record);
      this.aliases.set(oldId, newId);
      this.torrent.rekey(oldId, newId);
      // Migrate every per-id side table, or the rekeyed record loses its
      // generation (startTorrent's isCurrent check then mismatches and skips
      // its status/persist step), stall/metadata tracking, automation state
      // and worker handles.
      const migrate = <V,>(map: Map<string, V>): void => {
        const value = map.get(oldId);
        if (value !== undefined) {
          map.delete(oldId);
          map.set(newId, value);
        }
      };
      migrate(this.generations);
      migrate(this.samples);
      migrate(this.stallSince);
      migrate(this.metadataSince);
      migrate(this.automationPaused);
      migrate(this.workers);
      migrate(this.workerRuns);
      if (this.stallReannounced.delete(oldId)) this.stallReannounced.add(newId);
      if (this.requested.delete(oldId)) this.requested.add(newId);
      if (this.postActionRan.delete(oldId)) this.postActionRan.add(newId);
    }

    record.name = info.name || record.name;
    record.magnetUri = this.torrent.magnetFor(record.id) ?? record.magnetUri;
    const onlyFiles = record.onlyFiles && record.onlyFiles.length > 0 ? record.onlyFiles : null;
    const selectedSet = onlyFiles ? new Set(onlyFiles) : null;
    record.files = info.files.map((file, index) => ({
      name: file.name,
      size: file.size,
      downloaded: record.files[index]?.downloaded ?? 0,
      progress: record.files[index]?.progress ?? 0,
      selected: !selectedSet || selectedSet.has(index),
    }));
    bumpFileRevision(this.fileRevisions, record.id);
    const selectedTotal = info.files.reduce(
      (sum, file, index) => sum + (!selectedSet || selectedSet.has(index) ? file.size : 0),
      0,
    );
    record.totalSize = selectedTotal > 0 ? selectedTotal : info.length;
    if (record.status.kind === "fetchingMetadata") record.status = { kind: "downloading" };

    if (record.totalSize && record.totalSize > 0) {
      void ensureDiskSpace(record.savePath, record.totalSize).catch((error: unknown) => {
        this.fail(record, statusMessage(error));
      });
    }
    this.markDirty();
    this.emitProgress(true);
  }

  private handleTorrentError(id: string, message: string): void {
    const record = this.record(id);
    if (!record) return;
    if (record.status.kind === "paused" || record.status.kind === "removed") return;
    this.fail(record, `Torrent error: ${message}`);
  }

  private handleTorrentDone(id: string): void {
    const record = this.record(id);
    if (!record) return;
    if (
      record.status.kind === "completed" ||
      record.status.kind === "seeding" ||
      record.status.kind === "paused" ||
      record.status.kind === "error"
    ) {
      return;
    }
    this.finishTorrent(record);
  }

  private finishTorrent(record: DownloadRecord): void {
    record.completedAt = unixNow();
    record.downloaded = record.totalSize ?? record.downloaded;
    record.progress = 1;
    record.downloadSpeed = 0;
    // Ship the final per-file state (all files complete) with this emit.
    bumpFileRevision(this.fileRevisions, record.id);
    const seed = record.shouldSeed ?? this.state.seedAfterComplete;
    record.shouldSeed = seed;
    record.status = seed ? { kind: "seeding" } : { kind: "completed" };
    recordHistory(record);
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
    if (!seed) void this.torrent.stop(record.id);
    void this.runAutoExtract(record)
      .catch(() => undefined)
      .then(() => this.runShaderPrecompileAfterInstall(record));
    void this.runPostActions(record, true);
  }

  /**
   * Extract .zip payloads for autoExtract records once they finish. .zip is
   * the only supported archive (adm-zip via emulators/install, imported
   * lazily to avoid a module cycle). Records without one, and failures, are
   * marked attempted so the UI does not show "Extracting…" forever; the
   * completed download itself stays completed either way.
   */
  private async runAutoExtract(record: DownloadRecord): Promise<void> {
    if (!record.autoExtract || record.extracted) return;
    try {
      const { extractArchive } = await import("../emulators/install");
      const targets: Array<{ archive: string; destination: string }> = [];
      if (record.kind === "direct") {
        if (record.savePath.toLowerCase().endsWith(".zip")) {
          targets.push({
            archive: record.savePath,
            destination: path.dirname(record.savePath),
          });
        }
      } else {
        for (const file of record.files) {
          if (!file.name.toLowerCase().endsWith(".zip")) continue;
          const archive = path.resolve(record.savePath, sanitizeRelPath(file.name));
          targets.push({ archive, destination: path.dirname(archive) });
        }
      }
      for (const target of targets) {
        await extractArchive(target.archive, target.destination);
      }
      record.extracted = true;
      if (targets.length === 0) {
        record.postActionStatus = [
          record.postActionStatus,
          "auto-extract skipped: no .zip archive in this download",
        ]
          .filter(Boolean)
          .join("; ");
      }
    } catch (error) {
      record.extracted = true;
      record.postActionStatus = [
        record.postActionStatus,
        `auto-extract failed: ${statusMessage(error)}`,
      ]
        .filter(Boolean)
        .join("; ");
      console.error(`[downloads] auto-extract failed for ${record.id}:`, error);
    }
    if (!this.records.has(record.id)) return;
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
  }

  /**
   * Opt-in shader pre-compilation after install (Settings → Compatibility
   * → Graphics). Fire-and-forget and failure-silent by contract: the
   * download is already completed and persisted before this runs, so a
   * skipped, timed-out or failed compile pass must never surface as a
   * download error. The lazy imports keep the compatibility launcher out
   * of the downloads module graph (same pattern as `runAutoExtract`) and
   * keep the default-off path to a single settings read.
   */
  private async runShaderPrecompileAfterInstall(record: DownloadRecord): Promise<void> {
    try {
      const { getCompatibilitySettings } = await import("../compatibility/settings");
      if (!getCompatibilitySettings().precompileShadersAfterInstall) return;
      const { precompileShadersAfterInstall } = await import(
        "../compatibility/shaderPrecompile"
      );
      const result = await precompileShadersAfterInstall({
        gameId: record.gameId,
        savePath: record.savePath,
        kind: record.kind,
        files: record.files,
      });
      if (result.status === "failed") {
        console.warn(
          `[downloads] shader precompile failed (ignored) for ${record.id}: ${result.reason}`,
        );
      }
    } catch (error) {
      console.warn(
        `[downloads] shader precompile skipped (ignored) for ${record.id}:`,
        error,
      );
    }
  }

  // ── Post-download actions ───────────────────────────────────────────

  private async runPostActions(record: DownloadRecord, success: boolean): Promise<void> {
    if (this.postActionRan.has(record.id)) return;
    const actions = record.postActions ?? this.state.settings.postActions;
    if (!actions || actions.length === 0) return;
    this.postActionRan.add(record.id);
    const notes: string[] = [];
    for (const action of actions) {
      const applies = success ? action.onSuccess : action.onFailure;
      if (!applies) continue;
      try {
        if (action.kind === "openFolder") {
          const target =
            action.path ||
            (record.kind === "direct"
              ? path.dirname(record.savePath)
              : record.savePath);
          const error = await shell.openPath(target);
          if (error) notes.push(`open folder failed: ${error}`);
          else notes.push(`opened ${target}`);
        } else {
          if (!this.state.settings.installerOptIn) {
            notes.push("installer launch skipped (not enabled in settings)");
            continue;
          }
          const target = action.path || (await this.findInstaller(record));
          if (!target) {
            notes.push("installer not found");
            continue;
          }
          const answer = await dialog.showMessageBox({
            type: "question",
            title: "Run downloaded installer?",
            message: `Run ${path.basename(target)}?`,
            detail: target,
            buttons: ["Run", "Cancel"],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          });
          if (answer.response === 0) {
            const error = await shell.openPath(target);
            notes.push(error ? `installer launch failed: ${error}` : `launched ${target}`);
          } else {
            notes.push("installer launch declined");
          }
        }
      } catch (error) {
        notes.push(statusMessage(error));
      }
    }
    if (notes.length > 0) {
      record.postActionStatus = notes.join("; ");
      this.markDirty();
      this.persistIfNeeded(true);
      this.emitProgress(true);
    }
  }

  private async findInstaller(record: DownloadRecord): Promise<string | null> {
    const extensions = [".exe", ".msi"];
    for (const file of record.files) {
      if (!extensions.some((ext) => file.name.toLowerCase().endsWith(ext))) continue;
      const target =
        record.kind === "direct"
          ? record.savePath
          : path.resolve(record.savePath, file.name);
      try {
        await fs.promises.stat(target);
        return target;
      } catch {
        continue;
      }
    }
    return null;
  }

  // ── Public API: creation ────────────────────────────────────────────

  async createDirect(options: AddDirectOptions): Promise<DownloadRecord> {
    const savePath = normalizePath(options.savePath);
    if (!savePath) {
      throw new Error("No download folder selected. Please pick a folder before starting a download.");
    }
    const filename = sanitizeFilename(path.basename(savePath) || "direct_download");
    const target = path.join(path.dirname(savePath), filename);
    const record: DownloadRecord = {
      id: options.id?.trim()
        ? options.id
        : `dd_${Math.random().toString(36).substring(2, 11)}`,
      kind: "direct",
      name: filename,
      sourceUri: options.url,
      savePath: target,
      downloaded: 0,
      totalSize: null,
      progress: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
      peers: 0,
      seeds: 0,
      status: { kind: "queued" },
      gameId: options.gameId ?? null,
      gamePoster: options.gamePoster ?? undefined,
      sourceName: options.sourceName,
      addedAt: unixNow(),
      files: [
        { name: filename, size: 0, downloaded: 0, progress: 0, selected: true },
      ],
      autoExtract: options.autoExtract ?? false,
      extracted: false,
      uris: options.uris && options.uris.length > 0 ? options.uris : undefined,
      referer: options.referer ?? undefined,
      extraHeaders: extraHeadersToRecord(options.extraHeaders),
      checksums: normalizeChecksums(options.checksums),
      postActions: options.postActions ?? undefined,
      priority: 0,
      uploaded: 0,
    };
    const storedDirect = this.insert(record);
    if (storedDirect !== record) return storedDirect;
    await this.requestStart(record.id);
    return this.record(record.id) ?? record;
  }

  /** True when a record (placeholder or otherwise) exists for this id. */
  hasDownload(id: string): boolean {
    const key = typeof id === "string" ? id.trim() : "";
    return Boolean(key && this.records.has(this.resolveId(key)));
  }

  /**
   * Begin the placeholder record for a resolver capture that is staging
   * in Chromium. Idempotent by captureId. Deliberately does NOT request a
   * transfer start — the HTTP engine must never also download this file;
   * progress is mirrored in via updateCapturedDownloadProgress and the
   * record is finalized by importCompletedFile.
   */
  beginCapturedFileDownload(options: BeginCapturedFileOptions): DownloadRecord {
    const captureId = options.captureId.trim();
    if (!captureId) throw new Error("A capture ID is required to begin a captured download.");
    const existing = this.records.get(this.resolveId(captureId));
    if (existing) return existing;
    const destinationDirectory = path.resolve((options.destinationDirectory ?? "").trim());
    const filename = sanitizeFilename(path.basename(options.filename) || "download");
    const total =
      options.totalBytes != null && options.totalBytes > 0
        ? Math.round(options.totalBytes)
        : null;
    const record: DownloadRecord = {
      id: captureId,
      kind: "direct",
      name: filename,
      sourceUri: options.sourceUrl,
      // Provisional: importCompletedFile finalizes the real destination
      // via reserveImportDestination.
      savePath: path.join(destinationDirectory, filename),
      downloaded: 0,
      totalSize: total,
      progress: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
      peers: 0,
      seeds: 0,
      status: { kind: "downloading" },
      gameId: options.gameId ?? null,
      gamePoster: options.gamePoster ?? undefined,
      sourceName: options.sourceName,
      addedAt: unixNow(),
      files: [{ name: filename, size: total ?? 0, downloaded: 0, progress: 0, selected: true }],
      autoExtract: options.autoExtract ?? false,
      extracted: false,
      referer: options.referer ?? undefined,
      priority: 0,
      uploaded: 0,
    };
    const stored = this.insert(record);
    if (stored !== record) return stored;
    this.emitProgress(true);
    return this.record(captureId) ?? record;
  }

  /**
   * Mirror Chromium staging progress onto a placeholder record. No-ops
   * unless the record exists, is a direct download, and is currently
   * `downloading` — a user pause from the popover freezes the numbers
   * (staging continues underneath; import still finalizes the file).
   */
  updateCapturedDownloadProgress(
    captureId: string,
    receivedBytes: number,
    totalBytes: number,
    speedBytesPerSecond: number,
  ): void {
    const record = this.record(captureId.trim());
    if (!record || record.kind !== "direct" || record.status.kind !== "downloading") return;
    const received = Math.max(0, Math.floor(receivedBytes || 0));
    record.downloaded = received;
    if (totalBytes > 0) record.totalSize = Math.round(totalBytes);
    record.downloadSpeed = Math.max(0, Math.floor(speedBytesPerSecond || 0));
    const file = record.files[0];
    if (file) {
      if (totalBytes > 0) file.size = Math.round(totalBytes);
      file.downloaded = received;
      file.progress = fileProgress(file.size, received);
    }
    record.progress = file ? file.progress : fileProgress(record.totalSize ?? 0, received);
    this.markDirty();
    this.emitProgress();
  }

  async importCompletedFile(
    options: ImportCompletedFileOptions,
  ): Promise<DownloadRecord> {
    const captureId = options.captureId.trim();
    if (!captureId) throw new Error("A capture ID is required to import a download.");
    // A placeholder begun for this capture is finalized in place below;
    // any other record shape with this id keeps the legacy refusal.
    const existingForCapture = this.records.get(this.resolveId(captureId));
    const placeholder =
      existingForCapture && existingForCapture.kind === "direct" ? existingForCapture : null;
    if (existingForCapture && !placeholder) {
      throw new Error(`A download already exists for capture ${captureId}.`);
    }

    const stagingDirectory = path.resolve(
      app.getPath("temp"),
      RESOLVER_STAGING_DIRECTORY,
    );
    const requestedTempPath = options.tempPath.trim();
    if (!requestedTempPath) throw new Error("The resolver staging file path is missing.");
    const lexicalTempPath = path.resolve(requestedTempPath);
    if (!isPathInside(stagingDirectory, lexicalTempPath)) {
      throw new Error("The resolver staging file is outside the allowed staging directory.");
    }

    let tempPath: string;
    let realStagingDirectory: string;
    let realTempPath: string;
    try {
      [realStagingDirectory, realTempPath] = await Promise.all([
        fs.promises.realpath(stagingDirectory),
        fs.promises.realpath(lexicalTempPath),
      ]);
    } catch {
      throw new Error("The resolver staging file does not exist or cannot be accessed.");
    }
    if (!isPathInside(realStagingDirectory, realTempPath)) {
      throw new Error("The resolver staging file is outside the allowed staging directory.");
    }
    tempPath = realTempPath;
    const sourceStats = await fs.promises.stat(tempPath);
    if (!sourceStats.isFile()) {
      throw new Error("The resolver staging path is not a file.");
    }
    const size = sourceStats.size;

    const requestedDestination = options.destinationDirectory.trim();
    if (!requestedDestination) {
      throw new Error("No download folder selected. Please pick a folder before importing.");
    }
    const destinationDirectory = path.resolve(requestedDestination);
    await fs.promises.mkdir(destinationDirectory, { recursive: true });
    const realDestinationDirectory = await fs.promises.realpath(destinationDirectory);
    const destinationStats = await fs.promises.stat(realDestinationDirectory);
    if (!destinationStats.isDirectory()) {
      throw new Error("The selected import destination is not a folder.");
    }
    const filename = sanitizeFilename(path.basename(options.filename) || "download");
    const savePath = await reserveImportDestination(realDestinationDirectory, filename);

    // Reuse the staging placeholder when one was begun for this capture:
    // keep its identity/addedAt, refresh the import-owned fields, and let
    // the move + finishTransfer below finalize it (status flips to
    // completed there even if the user paused the placeholder meanwhile).
    const record: DownloadRecord = placeholder ?? {
      id: captureId,
      kind: "direct",
      name: filename,
      sourceUri: options.sourceUrl,
      savePath,
      downloaded: 0,
      totalSize: size,
      progress: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
      peers: 0,
      seeds: 0,
      status: { kind: "downloading" },
      gameId: options.gameId ?? null,
      gamePoster: options.gamePoster ?? undefined,
      sourceName: options.sourceName,
      addedAt: unixNow(),
      files: [{ name: filename, size, downloaded: 0, progress: 0, selected: true }],
      autoExtract: options.autoExtract ?? false,
      extracted: false,
      referer: options.referer ?? undefined,
      priority: 0,
      uploaded: 0,
    };
    if (placeholder) {
      record.name = filename;
      record.sourceUri = options.sourceUrl;
      record.savePath = savePath;
      record.gameId = options.gameId ?? null;
      record.gamePoster = options.gamePoster ?? undefined;
      record.sourceName = options.sourceName;
      record.autoExtract = options.autoExtract ?? false;
      record.referer = options.referer ?? undefined;
      if (record.files[0]) record.files[0].name = filename;
      else record.files = [{ name: filename, size, downloaded: 0, progress: 0, selected: true }];
    }

    let importedSize = size;
    try {
      this.insert(record);
      try {
        await fs.promises.rename(tempPath, savePath);
      } catch (error) {
        if (errorCode(error) !== "EXDEV") throw error;
        await ensureDiskSpace(realDestinationDirectory, size);
        let copied = 0;
        const updateProgress = (bytes: number): void => {
          record.downloaded = bytes;
          record.progress = fileProgress(size, bytes);
          const file = record.files[0];
          if (file) {
            file.downloaded = bytes;
            file.progress = fileProgress(size, bytes);
          }
          this.markDirty();
          this.emitProgress();
        };
        const counter = new Transform({
          transform: (chunk: Buffer, _encoding, callback) => {
            copied += chunk.length;
            updateProgress(copied);
            callback(null, chunk);
          },
        });
        await pipeline(
          fs.createReadStream(tempPath),
          counter,
          fs.createWriteStream(savePath, { flags: "w" }),
        );
        importedSize = copied;
        updateProgress(copied);
        this.emitProgress(true);
        try {
          await fs.promises.unlink(tempPath);
        } catch (error) {
          console.warn(
            "[downloads] imported a resolver file but could not remove its staging copy:",
            error,
          );
        }
      }
    } catch (error) {
      await fs.promises.unlink(savePath).catch((cleanupError: unknown) => {
        console.warn("[downloads] could not remove a failed import destination:", cleanupError);
      });
      this.records.delete(record.id);
      this.samples.delete(record.id);
      forgetFileRevision(this.fileRevisions, record.id);
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
      throw error;
    }

    this.finishTransfer(record, importedSize, importedSize);
    return record;
  }

  async createDebrid(options: AddDebridOptions): Promise<DownloadRecord> {
    const savePath = normalizePath(options.savePath);
    if (!savePath) {
      throw new Error("No download folder selected. Please pick a folder before starting a download.");
    }
    const record: DownloadRecord = {
      id: options.id,
      kind: "debrid",
      name: `Debrid: ${options.id}`,
      sourceUri: options.magnet,
      savePath,
      downloaded: 0,
      totalSize: null,
      progress: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
      peers: 0,
      seeds: 0,
      status: { kind: "queued" },
      gameId: options.gameId ?? null,
      gamePoster: options.gamePoster ?? undefined,
      sourceName: `${options.sourceName} (Debrid)`,
      addedAt: unixNow(),
      files: [],
      autoExtract: options.autoExtract ?? false,
      extracted: false,
      magnetUri: options.magnet,
      debridProvider: options.provider.trim() || undefined,
      onlyFiles:
        options.onlyFiles && options.onlyFiles.length > 0 ? options.onlyFiles : undefined,
      postActions: options.postActions ?? undefined,
      priority: 0,
      uploaded: 0,
    };
    const provider = options.provider.trim();
    const apikey = options.apikey.trim();
    if (!provider || provider === "none") {
      throw new Error("No debrid provider configured — pick one in Settings → Downloads.");
    }
    if (!apikey) {
      throw new Error("No debrid API key configured — add one in Settings → Downloads.");
    }
    this.debridParams.set(record.id, { provider, apikey });
    this.defaultDebridProvider = provider;
    this.defaultDebridKey = apikey;
    const storedDebrid = this.insert(record);
    if (storedDebrid !== record) return storedDebrid;
    await this.requestStart(record.id);
    return this.record(record.id) ?? record;
  }

  async createTorrent(options: AddTorrentOptions): Promise<DownloadRecord> {
    const savePath = normalizePath(options.savePath);
    if (!savePath) {
      throw new Error("No download folder selected. Please pick a folder before starting a download.");
    }
    const source = options.magnetUri.trim();
    const local = /^[a-zA-Z]:[\\/]/.test(source) || source.startsWith("/");
    if (
      !source.startsWith("magnet:") &&
      !source.startsWith("http://") &&
      !source.startsWith("https://") &&
      !local &&
      !source.endsWith(".torrent")
    ) {
      throw new Error(
        "Source URI must be a magnet: link, a .torrent file path, or an http(s):// torrent URL",
      );
    }

    // A magnet carries its infohash, so the real record id is known up front.
    const btih = btihFromMagnet(source);
    const stableId = btih ? frontendIdFromBtihHex(btih) : null;
    const id = stableId ?? `dl_pending_${unixNow()}_${Math.floor(Math.random() * 1_000_000)}`;

    const existing = stableId ? this.records.get(stableId) : null;
    if (existing) {
      // Re-adding a known torrent refreshes metadata only while it is not
      // actively transferring.
      if (!isActiveRecord(existing)) {
        existing.savePath = savePath;
        existing.gameId = options.gameId ?? null;
        existing.gamePoster = options.gamePoster ?? undefined;
        existing.sourceName = options.sourceName;
        existing.autoExtract = options.autoExtract ?? false;
        existing.referer = options.referer ?? undefined;
        existing.postActions = options.postActions ?? undefined;
        existing.postActionStatus = undefined;
      }
      this.markDirty();
      this.emitProgress(true);
      return existing;
    }

    const record: DownloadRecord = {
      id,
      kind: "torrent",
      name: PENDING_METADATA_NAME,
      sourceUri: source,
      savePath,
      downloaded: 0,
      totalSize: null,
      progress: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
      peers: 0,
      seeds: 0,
      status: { kind: options.listOnly ? "paused" : "queued" },
      gameId: options.gameId ?? null,
      gamePoster: options.gamePoster ?? undefined,
      sourceName: options.sourceName,
      addedAt: unixNow(),
      files: [],
      autoExtract: options.autoExtract ?? false,
      extracted: false,
      referer: options.referer ?? undefined,
      magnetUri: source.startsWith("magnet:") ? source : undefined,
      postActions: options.postActions ?? undefined,
      priority: 0,
      uploaded: 0,
    };
    this.insert(record);

    if (options.listOnly) {
      try {
        const snapshot = await this.torrent.add(record.id, source, savePath, {
          listOnly: true,
          referer: options.referer,
        });
        if (snapshot && snapshot.files.length > 0) {
          this.handleTorrentMetadata(record.id, {
            infoHash: snapshot.infoHash,
            name: snapshot.name,
            length: snapshot.length,
            files: snapshot.files.map((file) => ({ name: file.path, size: file.length })),
          });
        }
        record.status = { kind: "paused" };
      } catch (error) {
        // Don't leave the engine torrent swarming behind a deleted record.
        await this.torrent.stop(record.id).catch(() => undefined);
        this.records.delete(record.id);
        this.markDirty();
        this.persistNow();
        this.emitProgress(true);
        throw error instanceof TorrentEngineUnavailableError
          ? error
          : new Error(`Failed to add torrent: ${statusMessage(error)}`);
      }
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
      return this.record(record.id) ?? record;
    }

    await this.requestStart(record.id);
    return this.record(record.id) ?? record;
  }

  private insert(record: DownloadRecord): DownloadRecord {
    const existingById = record.id ? this.records.get(record.id) : undefined;
    if (existingById) return existingById;
    // Direct downloads write one file path: a second active record for the
    // same target would run two workers over one `.part`. Torrent/debrid
    // savePaths are folders (shared legitimately); torrent identity is
    // already deduped by infohash in createTorrent.
    if (record.kind === "direct") {
      for (const other of this.records.values()) {
        if (other.kind !== "direct") continue;
        if (other.status.kind === "completed" || other.status.kind === "removed") continue;
        if (other.savePath === record.savePath) return other;
      }
    }
    this.records.set(record.id, record);
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
    return record;
  }

  // ── Public API: lifecycle ───────────────────────────────────────────

  async pause(id: string, automation = false): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    if (record.status.kind === "completed") return;
    // A manual pause clears scheduler intent: the scheduler must not later
    // resurrect something the user deliberately parked (and vice versa, an
    // automation pause keeps the persisted flag for restart resume).
    if (!automation) {
      this.automationPaused.delete(record.id);
      record.automationPaused = false;
    }
    if (record.status.kind === "seeding") {
      // "Seed only while downloading": pausing a seeding torrent stops the
      // uploads and drops it back to completed (the files stay on disk).
      // `download_set_seeding` is the explicit toggle for the same transition.
      record.status = { kind: "completed" };
      record.shouldSeed = false;
      record.downloadSpeed = 0;
      record.uploadSpeed = 0;
      this.abortWorker(record.id);
      await this.torrent.stop(record.id);
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
      return;
    }
    record.status = { kind: "paused" };
    record.downloadSpeed = 0;
    record.uploadSpeed = 0;
    this.abortWorker(record.id);
    if (record.kind === "torrent") this.torrent.pause(record.id);
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
  }

  async resume(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    if (isActiveRecord(record)) return;
    if (record.status.kind === "completed" || record.status.kind === "seeding") {
      throw new Error("Download is already completed");
    }
    this.automationPaused.delete(record.id);
    record.automationPaused = false;
    await this.requestStart(record.id);
  }

  async remove(id: string, deleteFiles: boolean): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    this.abortWorker(record.id);
    // Wait for the aborted worker to actually unwind before deleting files:
    // unlinking under a still-flushing write stream fails on Windows and
    // the `.part` resurrects as a stale partial for the next download.
    const run = this.workerRuns.get(record.id);
    const settled = await this.awaitWorkerSettled(run);
    if (!settled && deleteFiles) {
      // The worker is still flushing its write stream: journal the `.part`
      // paths so the next boot retries the delete instead of losing them.
      try {
        addPendingPartDeletes(this.deletablePaths(record));
      } catch (error) {
        console.warn("[downloads] could not journal pending .part deletes:", error);
      }
    }
    if (record.kind === "torrent") await this.torrent.stop(record.id);
    this.debridParams.delete(record.id);
    this.records.delete(record.id);
    // An alias points old id -> current id; drop every alias whose target left.
    for (const [oldId, newId] of this.aliases) {
      if (newId === record.id) this.aliases.delete(oldId);
    }
    this.aliases.delete(record.id);
    this.samples.delete(record.id);
    this.stallSince.delete(record.id);
    this.stallReannounced.delete(record.id);
    this.metadataSince.delete(record.id);
    this.automationPaused.delete(record.id);
    this.requested.delete(record.id);
    // Per-record bookkeeping a removed download must not leave behind: the
    // generation counter (so an in-flight worker can never match again), the
    // settled worker promise and the post-action latch.
    this.generations.delete(record.id);
    this.workerRuns.delete(record.id);
    this.postActionRan.delete(record.id);
    forgetFileRevision(this.fileRevisions, record.id);

    const historyRecord: DownloadRecord = { ...record };
    if (
      record.status.kind !== "completed" &&
      record.status.kind !== "seeding" &&
      record.status.kind !== "error"
    ) {
      historyRecord.status = { kind: "removed" };
    }
    recordHistory(historyRecord);

    if (deleteFiles) {
      try {
        await this.deleteFiles(record);
        if (settled) {
          // Worker fully unwound before the delete: any journaled retry
          // for these paths is now fulfilled.
          try {
            prunePendingPartDeletes(this.deletablePaths(record));
          } catch {
            /* best effort */
          }
        } else {
          // Still-unwinding worker may resurrect the `.part` after this
          // pass; re-journal so boot retries (deduped in state).
          try {
            addPendingPartDeletes(this.deletablePaths(record));
          } catch {
            /* best effort */
          }
        }
      } catch (error) {
        console.warn(`[downloads] failed to delete files for ${record.id}:`, error);
      }
    }
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
  }

  private async deleteFiles(record: DownloadRecord): Promise<void> {
    // Async twin of `httpDownload.removeDownloadFile` (file + `.part`,
    // best effort per path): a multi-file torrent used to block the main
    // thread with one synchronous `rm` per file on remove.
    const removeOne = async (target: string): Promise<void> => {
      await Promise.all([
        fs.promises.rm(target, { force: true }).catch(() => undefined),
        fs.promises.rm(`${target}.part`, { force: true }).catch(() => undefined),
      ]);
    };
    if (record.kind === "direct") {
      await removeOne(record.savePath);
      return;
    }
    const root = path.resolve(record.savePath);
    const targets: string[] = [];
    for (const file of record.files) {
      const target = path.resolve(root, sanitizeRelPath(file.name));
      if (target.startsWith(root + path.sep)) targets.push(target);
    }
    // Per-file deletes are independent; the recursive root sweep below stays
    // sequential-after so it cannot race the files it may contain.
    for (let index = 0; index < targets.length; index += 16) {
      await Promise.all(targets.slice(index, index + 16).map((target) => removeOne(target)));
    }
    const torrentRoot = path.resolve(root, sanitizeFilename(record.name));
    if (torrentRoot !== root && torrentRoot.startsWith(root + path.sep)) {
      try {
        await fs.promises.rm(torrentRoot, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }

  /**
   * Point a direct download at a new URL (mirror switch / refreshed link).
   * The stale `.part` is dropped because its bytes belong to the old URL; a
   * running worker is stopped and restarted against the new source.
   */
  async updateDirectUrl(id: string, newUrl: string): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error("Download not found");
    if (record.kind !== "direct") {
      throw new Error("Only direct downloads can change their URL");
    }
    const changed = record.sourceUri !== newUrl;
    const wasRunning =
      record.status.kind === "downloading" || record.status.kind === "error";
    if (changed) {
      record.sourceUri = newUrl;
    }
    let workerSettled = true;
    if (record.status.kind === "downloading") {
      this.abortWorker(record.id);
      record.status = { kind: "paused" };
      record.downloadSpeed = 0;
      // Let the aborted worker release the `.part` before deleting it, or
      // the rm races the open write stream (and loses silently on Windows,
      // leaving stale bytes for the new URL to resume from).
      const run = this.workerRuns.get(record.id);
      workerSettled = await this.awaitWorkerSettled(run);
      if (!workerSettled) {
        // Still flushing: journal the stale `.part` for boot-time retry.
        try {
          addPendingPartDeletes([`${record.savePath}.part`]);
        } catch {
          /* best effort */
        }
      }
    }
    if (changed) {
      try {
        await fs.promises.rm(`${record.savePath}.part`, { force: true });
        if (workerSettled) {
          try {
            prunePendingPartDeletes([`${record.savePath}.part`]);
          } catch {
            /* best effort */
          }
        }
      } catch {
        /* best effort — boot retry covers journaled paths */
      }
    }
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
    if (wasRunning) await this.requestStart(record.id);
  }

  async retry(id: string): Promise<void> {    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    if (record.status.kind !== "error") return;
    this.postActionRan.delete(record.id);
    record.status = { kind: "queued" };
    record.downloadSpeed = 0;
    record.uploadSpeed = 0;
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
    await this.requestStart(record.id);
  }

  async retryAll(): Promise<number> {
    const ids = [...this.records.values()]
      .filter((record) => record.status.kind === "error")
      .map((record) => record.id);
    for (const id of ids) await this.retry(id);
    return ids.length;
  }

  async pauseAll(): Promise<number> {
    let affected = 0;
    for (const record of [...this.records.values()]) {
      if (
        record.status.kind === "downloading" ||
        record.status.kind === "fetchingMetadata" ||
        record.status.kind === "queued"
      ) {
        await this.pause(record.id);
        affected += 1;
      }
    }
    return affected;
  }

  async resumeAll(): Promise<number> {
    const paused = [...this.records.values()]
      .filter((record) => record.status.kind === "paused")
      .sort((a, b) => a.addedAt - b.addedAt);
    for (const record of paused) await this.requestStart(record.id);
    return paused.length;
  }

  async updateOnlyFiles(id: string, onlyFiles: number[], kind: "torrent" | "debrid"): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    if (kind === "debrid" && record.kind !== "debrid") {
      throw new Error("Only debrid downloads support this file-selection command");
    }
    for (const index of onlyFiles) {
      if (index < 0 || index >= record.files.length) {
        throw new Error(`Invalid file index ${index}`);
      }
    }
    if (record.kind === "debrid" && isActiveRecord(record)) {
      await this.pause(record.id);
    }
    // Empty means "all files" (undefined), matching the engine semantics.
    record.onlyFiles = onlyFiles.length > 0 ? onlyFiles : undefined;
    for (let index = 0; index < record.files.length; index += 1) {
      record.files[index].selected =
        !record.onlyFiles || record.onlyFiles.includes(index);
    }
    bumpFileRevision(this.fileRevisions, record.id);
    const selectedTotal = record.files
      .filter((file) => file.selected)
      .reduce((sum, file) => sum + file.size, 0);
    if (selectedTotal > 0) record.totalSize = selectedTotal;
    if (record.kind === "torrent") this.torrent.selectFiles(record.id, onlyFiles);
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
  }

  async startSelected(
    id: string,
    onlyFiles: number[],
    autoExtract: boolean,
    postActions: DownloadRecord["postActions"],
  ): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    if (!record.savePath.trim()) {
      record.status = {
        kind: "error",
        message:
          "Save folder missing — please remove and re-add this download with a folder selected.",
      };
      this.markDirty();
      this.emitProgress(true);
      throw new Error("Download has no save folder.");
    }
    // Normalize at the manager boundary: an empty list means "all files"
    // everywhere (the engine's selectFiles agrees), and out-of-range
    // indices are dropped — except when *only* bogus indices were sent,
    // which is an explicit error instead of a silent eternal stall.
    const validOnlyFiles = [...new Set(onlyFiles)].filter(
      (index) => Number.isInteger(index) && index >= 0 && index < record.files.length,
    );
    if (onlyFiles.length > 0 && validOnlyFiles.length === 0) {
      throw new Error("Selected file indices are invalid for this download.");
    }
    record.onlyFiles = validOnlyFiles.length > 0 ? validOnlyFiles : undefined;
    record.autoExtract = autoExtract;
    record.postActions = postActions ?? undefined;
    record.addedAt = unixNow();
    record.status = { kind: "queued" };
    const selectedSet = record.onlyFiles ? new Set(record.onlyFiles) : null;
    for (const [index, file] of record.files.entries()) {
      file.selected = !selectedSet || selectedSet.has(index);
    }
    bumpFileRevision(this.fileRevisions, record.id);
    const selectedTotal = record.files
      .filter((file) => file.selected)
      .reduce((sum, file) => sum + file.size, 0);
    if (selectedTotal > 0) record.totalSize = selectedTotal;
    this.torrent.selectFiles(record.id, validOnlyFiles);
    this.markDirty();
    this.persistNow();
    await this.requestStart(record.id);
  }

  async setSchedule(id: string, startAt: number | null): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    record.scheduledStartAt = startAt ?? undefined;
    const now = unixNow();
    const due = startAt === null || startAt <= now;
    const startable = record.status.kind === "paused" || record.status.kind === "queued";
    if (!due && startable) {
      // A future start time parks the download in the queue so the scheduler
      // (and the Scheduled tab) can pick it up when the time arrives; leaving
      // it paused made the schedule a silent no-op.
      record.status = { kind: "queued" };
      record.queuePosition = undefined;
      record.downloadSpeed = 0;
      record.uploadSpeed = 0;
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
      return;
    }
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
    if (due && startable) await this.requestStart(record.id);
  }

  async setPriority(id: string, priority: number): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    record.priority = Math.round(priority);
    this.markDirty();
    this.persistNow();
    this.emitProgress(true);
  }

  async setSeeding(id: string, seed: boolean): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    if (!seed) {
      if (record.status.kind !== "seeding") return;
      record.status = { kind: "completed" };
      record.shouldSeed = false;
      record.uploadSpeed = 0;
      recordHistory(record);
      await this.torrent.stop(record.id);
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
      return;
    }
    if (record.kind !== "torrent") throw new Error("Only torrents can seed");
    if (record.status.kind !== "completed") {
      throw new Error("Only completed torrents can start seeding");
    }
    if (!record.sourceUri) throw new Error("This download has no source URI");
    record.status = { kind: "seeding" };
    record.shouldSeed = true;
    this.markDirty();
    this.emitProgress(true);
    try {
      await this.torrent.add(record.id, record.sourceUri, record.savePath, {
        listOnly: false,
        onlyFiles: record.onlyFiles,
        referer: record.referer,
      });
      this.torrent.resume(record.id);
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
    } catch (error) {
      record.status = { kind: "completed" };
      record.shouldSeed = false;
      this.markDirty();
      this.emitProgress(true);
      throw new Error(`Failed to start seeding: ${statusMessage(error)}`);
    }
  }

  setSeedConfig(enabled: boolean): void {
    this.state = updateState((state) => ({ ...state, seedAfterComplete: enabled }));
    // Turning the setting off must also stop torrents that are seeding right
    // now; previously it only applied to future completions, so "disable
    // sharing" left every finished torrent uploading.
    if (!enabled) this.stopAllSeeding();
  }

  /** Stop every record that is currently seeding (keeps the files on disk). */
  private stopAllSeeding(): void {
    let changed = false;
    for (const record of this.records.values()) {
      if (record.status.kind !== "seeding") continue;
      record.status = { kind: "completed" };
      record.shouldSeed = false;
      record.uploadSpeed = 0;
      recordHistory(record);
      void this.torrent.stop(record.id);
      changed = true;
    }
    if (changed) {
      this.markDirty();
      this.persistNow();
      this.emitProgress(true);
    }
  }

  setSeedLimits(ratio: number, minutes: number): void {
    const normalizedRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 0;
    const normalizedMinutes = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0;
    this.state = updateState((state) => ({
      ...state,
      seedRatioLimit: normalizedRatio,
      seedTimeLimitMinutes: normalizedMinutes,
    }));
  }

  // ── Public API: settings / scheduler ────────────────────────────────

  getSettings(): DownloadSettings {
    return this.state.settings;
  }

  setSettings(settings: DownloadSettings): DownloadSettings {
    const normalized: DownloadSettings = {
      multiConnection: Boolean(settings.multiConnection),
      segmentCount: Math.min(16, Math.max(1, Math.round(settings.segmentCount))),
      installerOptIn: Boolean(settings.installerOptIn),
      postActions: Array.isArray(settings.postActions) ? settings.postActions : [],
    };
    this.state = updateState((state) => ({ ...state, settings: normalized }));
    return normalized;
  }

  getScheduler(): SchedulerConfig {
    return this.state.scheduler;
  }

  setScheduler(config: SchedulerConfig): void {
    this.state = updateState((state) => ({ ...state, scheduler: config }));
    this.lastAppliedLimits = "";
    this.applySpeedLimits();
    this.emitProgress(true);
  }

  getSpeedLimits(): SpeedLimitSettings {
    return this.state.speedLimits;
  }

  setSpeedLimits(limits: SpeedLimitSettings): void {
    const normalized: SpeedLimitSettings = {
      downloadKbps:
        limits.downloadKbps && limits.downloadKbps > 0 ? Math.round(limits.downloadKbps) : null,
      uploadKbps:
        limits.uploadKbps && limits.uploadKbps > 0 ? Math.round(limits.uploadKbps) : null,
      disableUpload: Boolean(limits.disableUpload),
    };
    this.state = updateState((state) => ({ ...state, speedLimits: normalized }));
    this.lastAppliedLimits = "";
    this.applySpeedLimits();
  }

  getTransport(): boolean {
    return this.state.transportUtp;
  }

  setTransport(utp: boolean): void {
    this.state = updateState((state) => ({ ...state, transportUtp: utp }));
    this.torrent.setUtpPreferred(utp);
  }

  setDebridConfig(provider: string, apikey: string): void {
    const prov = provider.trim();
    const key = apikey.trim();
    this.defaultDebridProvider = prov === "" || prov === "none" ? "" : prov;
    // An empty key means "keep the stored one" — the renderer never reads it back.
    this.defaultDebridKey = key === "" ? (this.defaultDebridKey ?? readDebridKey()) : key;
    this.state = updateState((state) => ({
      ...state,
      debridProvider: this.defaultDebridProvider || "none",
    }));
    if (this.defaultDebridKey) {
      void this.resumeDebridWaitingForCredentials();
    }
  }

  getDebridProvider(): string {
    return this.state.debridProvider;
  }

  private async resumeDebridWaitingForCredentials(): Promise<void> {
    for (const record of [...this.records.values()]) {
      if (record.kind !== "debrid") continue;
      const status = record.status;
      if (status.kind !== "error") continue;
      if (!status.message.toLowerCase().includes("credentials")) continue;
      record.status = { kind: "queued" };
      await this.requestStart(record.id);
    }
  }

  setDebridKey(apikey: string | null): void {
    const trimmed = apikey?.trim() ?? "";
    // Empty means keep the existing stored key (never echo it to the renderer).
    if (!trimmed) {
      this.defaultDebridKey = this.defaultDebridKey ?? readDebridKey();
      return;
    }
    writeDebridKey(trimmed);
    this.defaultDebridKey = trimmed;
  }

  getDebridKey(): string | null {
    return readDebridKey();
  }

  /** Ask the debrid module whether a magnet is cached, recording probes. */
  async checkDebridCache(provider: string, apikey: string, magnet: string): Promise<{ cached: boolean }> {
    const client = debridProvider(provider);
    const result = await client.checkCache(apikey, magnet);
    if (result.probeId) this.recordProbeId(result.probeId);
    return { cached: result.cached };
  }

  async listDebridFiles(provider: string, apikey: string, magnet: string) {
    const client = debridProvider(provider);
    const result = await client.listMagnetFiles(apikey, magnet);
    if (result.probeId) this.recordProbeId(result.probeId);
    return result;
  }

  /** Probe magnets AllDebrid refused to delete, retried by the settings UI. */
  private recordProbeId(id: string): void {
    this.state = updateState((state) => ({
      ...state,
      allDebridProbeIds: Array.from(new Set([...state.allDebridProbeIds, id])),
    }));
  }

  async cleanupProbes(provider: string, apikey: string): Promise<number> {
    if (provider.trim().toLowerCase() !== "alldebrid") return 0;
    const client = debridProvider("alldebrid");
    if (!client.deleteTransfer) return 0;
    const inUse = new Set(
      [...this.records.values()]
        .filter((record) => record.kind === "debrid")
        .map((record) => record.debridTransferId)
        .filter((id): id is string => Boolean(id)),
    );
    // Deletes are independent network calls: probe them a few at a time
    // instead of one round-trip after another. Outcomes are collected by
    // index so `remaining` keeps the original probe order. The snapshot is
    // deduped first: concurrent workers could otherwise both "succeed" at
    // deleting one duplicated id and double-count it (sequentially, the
    // second attempt failed as invalid/not-found and was dropped uncounted).
    const probeIds = [...new Set(this.state.allDebridProbeIds)];
    const outcome: Array<"deleted" | "keep" | "drop"> = new Array(probeIds.length);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= probeIds.length) return;
        const id = probeIds[index];
        if (inUse.has(id)) {
          outcome[index] = "keep";
          continue;
        }
        try {
          await client.deleteTransfer!(apikey, id);
          outcome[index] = "deleted";
        } catch (error) {
          const lower = statusMessage(error).toLowerCase();
          if (!lower.includes("invalid") && !lower.includes("not found")) {
            outcome[index] = "keep";
            console.warn(`[alldebrid] cleanup could not delete probe magnet ${id}:`, error);
          } else {
            outcome[index] = "drop";
          }
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, Math.max(1, probeIds.length)) }, () => worker()),
    );
    let deleted = 0;
    const remaining: string[] = [];
    for (let index = 0; index < probeIds.length; index += 1) {
      if (outcome[index] === "deleted") deleted += 1;
      else if (outcome[index] === "keep") remaining.push(probeIds[index]);
    }
    // Merge back against the live state rather than overwriting it: a probe
    // recorded while the deletes were in flight is not in this snapshot and
    // must not be lost when the snapshot is replaced.
    const snapshot = new Set(probeIds);
    this.state = updateState((state) => ({
      ...state,
      allDebridProbeIds: [
        ...remaining,
        ...state.allDebridProbeIds.filter((id) => !snapshot.has(id)),
      ],
    }));
    return deleted;
  }

  // ── Public API: reads ───────────────────────────────────────────────

  history(): DownloadHistoryRow[] {
    return listHistory();
  }

  clearHistory(): number {
    return clearHistory();
  }

  async torrentDetail(id: string): Promise<TorrentDetail> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    if (record.kind !== "torrent") {
      throw new Error("Torrent details are only available for torrents.");
    }
    const snapshot = this.torrent.snapshot(record.id);
    if (!snapshot) throw new Error("This torrent is not active in the engine.");
    const wires = snapshot.wires;
    const breakdown: TorrentPeerBreakdown = {
      live: snapshot.peers,
      liveTcp: snapshot.peers,
      liveUtp: 0,
      queued: snapshot.seeds,
      connecting: 0,
      dead: 0,
      seen: snapshot.peers + snapshot.seeds,
      etaSecs: snapshot.timeRemaining,
      averagePieceMs: null,
    };
    const peerList: TorrentPeerInfo[] = wires.map((wire) => ({
      address:
        wire.remoteAddress && wire.remotePort
          ? `${wire.remoteAddress}:${wire.remotePort}`
          : (wire.remoteAddress ?? "unknown"),
      state: "live",
      client: wire.peerId ?? null,
      connection: wire.type === "utp" ? "utp" : "tcp",
      downloaded: wire.downloaded ?? 0,
      uploaded: wire.uploaded ?? 0,
      pieces: wire.requests?.length ?? 0,
      errors: 0,
    }));
    const started = this.stallSince.get(record.id);
    return {
      id: record.id,
      infoHash: snapshot.infoHash,
      name: snapshot.name || record.name,
      magnetUri: record.magnetUri ?? this.torrent.magnetFor(record.id),
      savePath: record.savePath,
      sourceName: record.sourceName,
      status: record.status,
      totalSize: record.totalSize,
      downloaded: record.downloaded,
      uploaded: record.uploaded ?? 0,
      ratio: record.downloaded > 0 ? (record.uploaded ?? 0) / record.downloaded : 0,
      downloadSpeed: record.downloadSpeed,
      uploadSpeed: record.uploadSpeed,
      peers: record.peers,
      seeds: record.seeds,
      peakSpeed: record.peakSpeed ?? 0,
      addedAt: record.addedAt,
      completedAt: record.completedAt ?? null,
      breakdown,
      peerList,
      trackers: snapshot.trackers,
      files: record.files,
      onlyFiles: record.onlyFiles ?? null,
      stalled: started !== undefined && nowMs() - started >= STALL_AFTER_MS,
    };
  }

  async openFolder(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) throw new Error(`Download not found: ${id}`);
    const target = record.kind === "direct" ? path.dirname(record.savePath) : record.savePath;
    const exists = async (candidate: string): Promise<boolean> => {
      try {
        await fs.promises.stat(candidate);
        return true;
      } catch {
        return false;
      }
    };
    const resolved = (await exists(target))
      ? target
      : (await exists(record.savePath))
        ? record.savePath
        : null;
    if (!resolved) throw new Error("Download folder does not exist yet");
    const error = await shell.openPath(resolved);
    if (error) throw new Error(`Failed to open folder: ${error}`);
  }

  async listTorrentFiles(uri: string, referer?: string | null) {
    return parseTorrentFiles(uri, referer);
  }

  /** Used by the commands module to check the engine before torrent adds. */
  async ensureTorrentEngine(): Promise<void> {
    await this.torrent.probe();
  }

  /**
   * Shutdown-coordinator step: abort live workers, persist the queue, then
   * destroy the torrent engine. The coordinator bounds this with its
   * per-step timeout (≤3 s); destroy itself is idempotent.
   */
  async shutdownForQuit(): Promise<void> {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const worker of this.workers.values()) {
      try {
        worker.controller.abort();
      } catch {
        /* already aborted */
      }
    }
    this.workers.clear();
    try {
      this.persistNow();
    } catch {
      /* persistNow logs internally */
    }
    await this.torrent.destroy();
  }

  /** Snapshot used by the settings page / diagnostics. */
  diagnostics(): { active: number; total: number; torrentEngine: boolean } {
    let active = 0;
    for (const record of this.records.values()) if (isActiveRecord(record)) active += 1;
    return { active, total: this.records.size, torrentEngine: this.torrent.isRunning() };
  }

  // Exposed for the command layer without leaking the store object.
  getStateSnapshot(): DownloadsState {
    return this.getState();
  }
}

let managerInstance: DownloadManager | null = null;

export function getDownloadManager(): DownloadManager {
  if (!managerInstance) managerInstance = new DownloadManager();
  return managerInstance;
}

/** Existing instance without creating one (diagnostics peek). */
export function peekDownloadManager(): DownloadManager | null {
  return managerInstance;
}


