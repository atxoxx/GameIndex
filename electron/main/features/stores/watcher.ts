/**
 * Store transfer + install-state watcher.
 *
 * Port of `src-tauri/src/store_installs/` (Steam appmanifest phase detection,
 * Epic `.item` manifests, speed/ETA tracking, throttled progress events) and
 * the `steam-install-changed` transition scan in
 * `src-tauri/src/game_watcher/steam_install.rs`.
 *
 * Cost control (straight from the Rust module):
 *   • idle cadence is slow; only an active transfer speeds the loop up;
 *   • a settled Steam manifest is re-read only when its file stamp changes;
 *   • only AppIDs the library knows are ever reported.
 *
 * Events (exact names the renderer listens for):
 *   `store-install-progress`  → StoreInstall[] snapshot, emitted on change
 *   `store-install-finished`  → { gameId, title, source }
 *   `steam-install-changed`   → { appId, installed, exePath? }
 */
import fs from "node:fs";
import path from "node:path";
import { emit } from "../../ipc";
import { listStoreWatcherGames } from "../../state/libraryStore";
import { epicManifestsDir, parseEpicItem } from "./epic";
import { measureFolder, resolveExecutable } from "./exe";
import { steamManifestPaths, steamManifestFor } from "./steam";
import { mapBoundedOrder } from "./proc";
import { parseAppManifest, STEAM_FLAG_FULLY_INSTALLED, STEAM_FLAG_UPDATE_PAUSED } from "./vdf";

export type InstallState = "downloading" | "installing" | "pending";

export interface StoreInstall {
  key: string;
  gameId: string;
  source: "steam" | "epic";
  appId: string;
  title: string;
  state: InstallState;
  percent: number | null;
  downloaded: number | null;
  total: number | null;
  speed: number | null;
  eta: number | null;
}

export interface FinishedInstall {
  gameId: string;
  title: string;
  source: "steam" | "epic";
}

const FAST_POLL_MS = 2_000;
const SLOW_POLL_MS = 30_000;
const PENDING_GIVE_UP_MS = 120_000;
const EPIC_MEASURE_BUDGET = 4_000;

interface Target {
  gameId: string;
  title: string;
  installed: boolean;
  steamAppId?: number;
  epicNamespace?: string;
  epicCatalogItemId?: string;
}

interface Tracker {
  lastBytes: number | null;
  lastAt: number;
  rate: number;
  seeded: boolean;
  pendingSince: number | null;
}

interface SteamCacheEntry {
  mtimeMs: number;
  size: number;
  phase: Phase;
  /** Parsed by the same read that filled `phase`; reused by transitions. */
  fullyInstalled: boolean;
}

type Phase =
  | { kind: "downloading"; done: number; total: number }
  | { kind: "installing"; done: number; total: number }
  | { kind: "waiting" }
  | { kind: "completed" }
  | { kind: "idle" };

let latest: StoreInstall[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let started = false;

const trackers = new Map<string, Tracker>();
const steamCache = new Map<number, SteamCacheEntry>();
const previousKeys = new Set<string>();
/** AppIDs whose uninstall has already been announced. */
const missingReported = new Set<number>();

function loadTargets(): Target[] {
  return listStoreWatcherGames().flatMap((game) => {
    const target: Target = {
      gameId: game.id,
      title: game.name,
      installed: Boolean(game.installed),
      steamAppId:
        typeof game.steamAppId === "number" && Number.isFinite(game.steamAppId)
          ? game.steamAppId
          : undefined,
      epicNamespace: game.epicNamespace,
      epicCatalogItemId: game.epicCatalogItemId,
    };
    if (target.steamAppId === undefined && !target.epicNamespace) return [];
    return [target];
  });
}

function percent(done: number, total: number): number | null {
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.min(99, Math.max(0, (done / total) * 100));
}

function phaseOf(manifest: ReturnType<typeof parseAppManifest>): Phase {
  if (!manifest) return { kind: "waiting" };
  const flags = manifest.stateFlags ?? 0;
  const toDownload = manifest.bytesToDownload ?? 0;
  const downloaded = manifest.bytesDownloaded ?? 0;
  const toStage = manifest.bytesToStage ?? 0;
  const staged = manifest.bytesStaged ?? 0;

  if ((flags & STEAM_FLAG_UPDATE_PAUSED) !== 0) return { kind: "idle" };
  if (toDownload > downloaded && downloaded > 0) {
    return { kind: "downloading", done: downloaded, total: toDownload };
  }
  if (toStage > staged && staged > 0) {
    return { kind: "installing", done: staged, total: toStage };
  }
  if (
    (flags & STEAM_FLAG_FULLY_INSTALLED) !== 0 &&
    toDownload === downloaded &&
    toStage === staged
  ) {
    return { kind: "completed" };
  }
  return { kind: "waiting" };
}

interface CollectResult {
  live: StoreInstall[];
  finished: FinishedInstall[];
}

async function collectSteam(
  targets: Map<number, Target>,
  paths: Map<number, string> | null,
): Promise<CollectResult> {
  const live: StoreInstall[] = [];
  const finished: FinishedInstall[] = [];
  if (!paths) return { live, finished };

  const seen = new Set<number>();
  const tasks: Array<{ appId: number; manifestPath: string; target: Target }> = [];
  for (const [appId, manifestPath] of paths) {
    const target = targets.get(appId);
    if (!target) continue;
    seen.add(appId);
    tasks.push({ appId, manifestPath, target });
  }

  // Per-manifest stat/read pairs are independent (each task owns a distinct
  // appId cache slot), so run them a few at a time; outcomes are flattened
  // in path order below, keeping live/finished ordering unchanged.
  const outcomes = await mapBoundedOrder(tasks, 8, async ({ appId, manifestPath, target }) => {
    const liveOne: StoreInstall[] = [];
    const finishedOne: FinishedInstall[] = [];
    const done = { live: liveOne, finished: finishedOne };

    let stamp: { mtimeMs: number; size: number };
    try {
      const stat = await fs.promises.stat(manifestPath);
      stamp = { mtimeMs: stat.mtimeMs, size: stat.size };
    } catch {
      return done;
    }

    const cached = steamCache.get(appId);
    const needsRead =
      !cached ||
      cached.mtimeMs !== stamp.mtimeMs ||
      cached.size !== stamp.size ||
      cached.phase.kind !== "completed";

    if (needsRead) {
      try {
        const raw = await fs.promises.readFile(manifestPath, "utf8");
        const manifest = parseAppManifest(raw, appId);
        // A half-written manifest is normal while Steam works; keep the
        // previous parse and try again next pass.
        if (manifest) {
          steamCache.set(appId, {
            ...stamp,
            phase: phaseOf(manifest),
            fullyInstalled: manifest.fullyInstalled,
          });
        }
      } catch {
        return done;
      }
    }

    const entry = steamCache.get(appId);
    if (!entry) return done;

    const key = `steam:${appId}`;
    const wasLive = previousKeys.has(key);

    switch (entry.phase.kind) {
      case "completed":
        if (wasLive) {
          finishedOne.push({ gameId: target.gameId, title: target.title, source: "steam" });
        }
        break;
      case "idle":
        break;
      case "downloading":
      case "installing":
        liveOne.push({
          key,
          gameId: target.gameId,
          source: "steam",
          appId: String(appId),
          title: target.title,
          state: entry.phase.kind,
          percent: percent(entry.phase.done, entry.phase.total),
          downloaded: entry.phase.done,
          total: entry.phase.total,
          speed: null,
          eta: null,
        });
        break;
      case "waiting":
        // An installed game with a queued-but-not-started update stays silent;
        // otherwise the manifest means a fresh install was queued.
        if (!target.installed) {
          liveOne.push({
            key,
            gameId: target.gameId,
            source: "steam",
            appId: String(appId),
            title: target.title,
            state: "pending",
            percent: null,
            downloaded: null,
            total: null,
            speed: null,
            eta: null,
          });
        }
        break;
      default:
        break;
    }
    return done;
  });

  for (const outcome of outcomes) {
    live.push(...outcome.live);
    finished.push(...outcome.finished);
  }

  // Drop cache entries for manifests Steam removed.
  for (const appId of [...steamCache.keys()]) {
    if (!seen.has(appId)) steamCache.delete(appId);
  }

  return { live, finished };
}

async function collectEpic(targets: Target[]): Promise<CollectResult> {
  const live: StoreInstall[] = [];
  const finished: FinishedInstall[] = [];
  const dir = epicManifestsDir();
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return { live, finished };
  }

  const itemEntries = entries.filter(
    (entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".item"),
  );
  const manifests = await mapBoundedOrder(itemEntries, 8, async (entry) => {
    const file = path.join(dir, entry.name);
    try {
      return parseEpicItem(await fs.promises.readFile(file, "utf8"), file);
    } catch {
      return null;
    }
  });

  for (const manifest of manifests) {
    if (!manifest || !manifest.catalogNamespace || !manifest.catalogItemId) continue;

    const target = targets.find(
      (candidate) =>
        candidate.epicNamespace === manifest.catalogNamespace &&
        candidate.epicCatalogItemId === manifest.catalogItemId,
    );
    if (!target) continue;

    const key = `epic:${manifest.appName}`;
    if (!manifest.incomplete) {
      if (previousKeys.has(key)) {
        finished.push({ gameId: target.gameId, title: target.title, source: "epic" });
      }
      continue;
    }

    const total = manifest.installSize ?? 0;
    let stagedBytes: number | null = null;
    if (manifest.stagingLocation) {
      const measured = await measureFolder(manifest.stagingLocation, EPIC_MEASURE_BUDGET);
      stagedBytes = measured && measured > 0 ? measured : null;
    }
    let installDirExists = false;
    if (manifest.installLocation) {
      try {
        await fs.promises.stat(manifest.installLocation);
        installDirExists = true;
      } catch {
        installDirExists = false;
      }
    }

    const state: InstallState =
      stagedBytes !== null ? "downloading" : installDirExists ? "installing" : "pending";

    live.push({
      key,
      gameId: target.gameId,
      source: "epic",
      appId: manifest.appName,
      title: target.title,
      state,
      percent: stagedBytes !== null ? percent(stagedBytes, total) : null,
      downloaded: stagedBytes,
      total: total > 0 ? total : null,
      speed: null,
      eta: null,
    });
  }

  return { live, finished };
}

/** Apply speed/ETA tracking and drop transfers that never started. */
function decorate(
  live: StoreInstall[],
  now: number,
): { live: StoreInstall[]; giveUp: Set<string> } {
  const giveUp = new Set<string>();
  for (const entry of live) {
    let tracker = trackers.get(entry.key);
    if (!tracker) {
      tracker = {
        lastBytes: null,
        lastAt: now,
        rate: 0,
        seeded: false,
        pendingSince: null,
      };
      trackers.set(entry.key, tracker);
    }

    if (entry.downloaded !== null) {
      if (!tracker.seeded) {
        tracker.lastBytes = entry.downloaded;
        tracker.seeded = true;
      } else if (tracker.lastBytes !== null) {
        const elapsed = Math.max(0.001, (now - tracker.lastAt) / 1000);
        const delta = entry.downloaded - tracker.lastBytes;
        if (delta >= 0) {
          const sample = delta / elapsed;
          tracker.rate = tracker.rate === 0 ? sample : tracker.rate * 0.7 + sample * 0.3;
        }
        tracker.lastBytes = entry.downloaded;
      }
    }
    tracker.lastAt = now;

    entry.speed = tracker.rate > 0 ? tracker.rate : null;
    entry.eta =
      entry.state === "downloading" &&
      entry.total !== null &&
      entry.downloaded !== null &&
      tracker.rate > 0
        ? Math.max(0, Math.round((entry.total - entry.downloaded) / tracker.rate))
        : null;

    if (entry.state === "pending") {
      tracker.pendingSince ??= now;
      if (now - tracker.pendingSince >= PENDING_GIVE_UP_MS) giveUp.add(entry.key);
    } else {
      tracker.pendingSince = null;
    }
  }
  return { live, giveUp };
}

/**
 * Steam install transitions for library games. Seeded from the library's own
 * `installed` flags, so an install/uninstall made while the app was closed is
 * announced on the first pass (Rust `reconciled_baseline`).
 */
async function detectSteamTransitions(
  paths: Map<number, string> | null,
  targets: Target[],
): Promise<void> {
  if (!paths) return; // Steam absent: keep the baseline, announce nothing.

  const libraryByAppId = new Map<number, Target>();
  for (const target of targets) {
    if (target.steamAppId !== undefined) libraryByAppId.set(target.steamAppId, target);
  }

  // Same per-appId independence as collectSteam: bounded parallel stat/read,
  // then rebuild `observed` in path order so downstream logic is unchanged.
  const pathEntries = [...paths.entries()];
  const fullyInstalledList = await mapBoundedOrder(
    pathEntries,
    8,
    async ([appId, manifestPath]) => {
      try {
        const stat = await fs.promises.stat(manifestPath);
        const cached = steamCache.get(appId);
        if (
          cached &&
          cached.mtimeMs === stat.mtimeMs &&
          cached.size === stat.size
        ) {
          // An unchanged manifest was already parsed by collectSteam; re-reading
          // every file here was the dominant idle disk cost of this watcher.
          return cached.fullyInstalled;
        }
        const raw = await fs.promises.readFile(manifestPath, "utf8");
        const manifest = parseAppManifest(raw, appId);
        const fullyInstalled = manifest ? manifest.fullyInstalled : true;
        if (manifest) {
          steamCache.set(appId, {
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            phase: phaseOf(manifest),
            fullyInstalled,
          });
        }
        return fullyInstalled;
      } catch {
        return true; // unreadable → assume installed (Rust behaviour)
      }
    },
  );
  const observed = new Map<number, boolean>();
  pathEntries.forEach(([appId], index) => {
    observed.set(appId, fullyInstalledList[index]);
  });

  // Baseline: observed disk state, then the library's flags for games with no
  // manifest. A library row that says installed but whose manifest vanished is
  // exactly the closed-app uninstall this exists to catch.
  const baseline = new Map(observed);
  for (const [appId, target] of libraryByAppId) {
    if (target.installed) {
      if (!baseline.has(appId)) baseline.set(appId, true);
    } else {
      baseline.delete(appId);
    }
  }

  for (const [appId, fullyInstalled] of observed) {
    if (!fullyInstalled) continue;
    if (baseline.get(appId) === true) continue;
    if (!libraryByAppId.has(appId)) continue;
    const target = libraryByAppId.get(appId);
    if (!target) continue;
    const exePath = await resolveSteamExe(appId, target.title);
    emit("steam-install-changed", { appId, installed: true, exePath });
  }

  for (const [appId, target] of libraryByAppId) {
    if (observed.has(appId)) {
      missingReported.delete(appId);
      continue;
    }
    if (!target.installed) continue;
    if (missingReported.has(appId)) continue;
    missingReported.add(appId);
    emit("steam-install-changed", { appId, installed: false });
  }
}

async function resolveSteamExe(appId: number, title: string): Promise<string | undefined> {
  const manifest = await steamManifestFor(appId);
  if (!manifest) return undefined;
  try {
    if (!(await fs.promises.stat(manifest.installPath)).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const exe = await resolveExecutable(manifest.installPath, title || manifest.name);
  return exe ?? undefined;
}

async function pass(): Promise<void> {
  const targets = loadTargets();
  const steamTargets = new Map<number, Target>();
  for (const target of targets) {
    if (target.steamAppId !== undefined) steamTargets.set(target.steamAppId, target);
  }

  // One manifest inventory per pass: it costs a registry probe plus a readdir
  // per Steam library, so both Steam collectors share it. Epic-only libraries
  // (and libraries with no watcher targets) must not pay that Steam probe.
  const steamPaths = steamTargets.size > 0 ? await steamManifestPaths() : null;

  const [steam, epic] = await Promise.all([
    collectSteam(steamTargets, steamPaths),
    collectEpic(targets.filter((target) => target.epicNamespace)),
  ]);

  const now = Date.now();
  const combined = [...steam.live, ...epic.live];
  const { live, giveUp } = decorate(combined, now);
  const filtered = live.filter((entry) => !giveUp.has(entry.key));
  filtered.sort((a, b) => a.key.localeCompare(b.key));

  const changed =
    filtered.length !== latest.length ||
    filtered.some((entry, index) => {
      const previous = latest[index];
      return (
        !previous ||
        previous.key !== entry.key ||
        previous.state !== entry.state ||
        previous.percent !== entry.percent ||
        previous.gameId !== entry.gameId
      );
    });

  if (changed) {
    latest = filtered;
    emit("store-install-progress", filtered);
  }

  for (const finished of [...steam.finished, ...epic.finished]) {
    emit("store-install-finished", finished);
  }

  const liveKeys = new Set(filtered.map((entry) => entry.key));
  previousKeys.clear();
  for (const key of liveKeys) previousKeys.add(key);
  for (const key of [...trackers.keys()]) {
    if (!liveKeys.has(key)) trackers.delete(key);
  }

  await detectSteamTransitions(steamPaths, targets);
}

async function loop(): Promise<void> {
  if (!running) return;
  timer = null;
  try {
    await pass();
  } catch (error) {
    console.error(
      "[store-installs] scan failed:",
      error instanceof Error ? error.message : error,
    );
  }
  if (!running) return;
  const delay = latest.length > 0 ? FAST_POLL_MS : SLOW_POLL_MS;
  timer = setTimeout(() => {
    void loop();
  }, delay);
  timer.unref?.();
}

/** Start the watcher (idempotent). Safe to call before the first window exists. */
export function startStoreWatchers(): void {
  if (started) return;
  started = true;
  running = true;
  // Seed the first pass off the boot path so app startup is never delayed.
  setTimeout(() => {
    void loop();
  }, 3_000).unref?.();
}

export function stopStoreWatchers(): void {
  running = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/** `store_installs_list`: current snapshot, seeds the UI on mount. */
export function storeInstallsSnapshot(): StoreInstall[] {
  return latest;
}

/** `store_installs_scan_now`: run a pass immediately. */
export function nudgeStoreInstalls(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!running) {
    running = true;
    started = true;
  }
  void loop();
}
