/**
 * Catalog sync: run every site adapter, cache each source's normalized rows,
 * then merge them into one list.
 *
 * Streaming policy: the renderer gets the last merged catalog instantly and a
 * background refresh runs when it is old. Each source snapshot is reused for 12
 * hours, so a refresh only hits the sites that are actually stale. A refresh
 * starts all five sources at once (the merge priority is independent of fetch
 * order) and streams `ports:sync` events while it works. A refresh may name a
 * subset of sources (the per-source "Retry" button): only those are fetched,
 * the rest reuse their cached snapshots, and the merged catalog stays complete.
 *
 * - `start` when the run begins;
 * - `progress` at most every ~500 ms, only when a counter changed;
 * - `source-done` after every source, carrying a catalog merged from all rows
 *   available so far, so the page can paint rows instead of waiting for the
 *   slowest site. The merged cache is written on each one, so a crash keeps the
 *   progress it already showed;
 * - `done` when every source finished.
 *
 * Every event carries an increasing `version` so the renderer can ignore ones
 * that arrive out of order. If a source fails, its last snapshot is reused and
 * the catalog is flagged `stale`; the run continues.
 *
 * Progress always lists all five sources, including the ones a subset refresh
 * left untouched (finished, with their snapshot counts and their previous
 * ok/error), so the renderer's progress rows and health panel keep their shape.
 * A refresh requested while another sync runs joins it when it already covers
 * the sources, otherwise it is queued and run once the active sync finishes - a
 * retry is never silently dropped.
 */
import fs from "node:fs";
import path from "node:path";

import { cachePath } from "../../lib/paths";
import { emit } from "../../ipc";
import {
  PORT_SOURCES,
  PORT_SOURCE_PRIORITY,
  type PortRepoMeta,
  type PortSourceId,
  type PortSourceProgress,
  type PortSourceProject,
  type PortSourceSummary,
  type PortsCatalog,
  type PortsSyncEvent,
  type PortsSyncProgress,
} from "../../../../src/types/port";
import { mergePortSources, repoKeyOf } from "./merge/merge";
import { fetchPcgamingwikiProjects } from "./sources/pcgamingwiki";
import { fetchRecompfyiProjects } from "./sources/recompfyi";
import { fetchUnbakedProjects } from "./sources/unbaked";
import { fetchDecompsProjects } from "./sources/decomps";
import { fetchGameportProjects } from "./sources/gameport";

const SNAPSHOT_VERSION = 2;
/** Separate from the source snapshots so a merge change can rebuild without re-crawling. */
const MERGE_VERSION = 3;
const SOURCE_TTL_MS = 12 * 60 * 60_000;
/** A freshly merged catalog is not rebuilt again for this long. */
const MIN_REFRESH_MS = 60 * 60_000;
/** Minimum gap between `progress` events; source-done/done are never throttled. */
const PROGRESS_THROTTLE_MS = 500;

interface SourceSnapshot {
  version: number;
  fetchedAt: number;
  projects: PortSourceProject[];
}

interface MergedCache extends PortsCatalog {
  version: number;
}

/** Mutable state of one sync run; `progress` is also the module-level snapshot. */
interface RunState {
  progress: PortsSyncProgress;
  /** Rows available so far, per source. */
  rows: Map<PortSourceId, PortSourceProject[]>;
  summaries: Map<PortSourceId, PortSourceSummary>;
  stale: boolean;
  /** Last time any event carried the progress counters. */
  lastProgressAt: number;
  /** A counter changed since the last event. */
  dirty: boolean;
  /** Catalog produced by the last `source-done`, reused by `done`. */
  catalog: PortsCatalog | null;
  /** Highest done/total ratio seen per source, so progress never regresses. */
  maxProgressRatio: Map<PortSourceId, number>;
}

/** Everything a single sync run does, decided synchronously up front. */
interface RunPlan {
  state: RunState;
  /** Sources that actually need a network fetch, with their usable fallback. */
  pending: Array<{ id: PortSourceId; cached: SourceSnapshot | null }>;
}

/** A refresh requested while another sync was already running. */
interface QueuedRefresh {
  /** Sources to run, or `null` for every source. */
  sources: Set<PortSourceId> | null;
  force: boolean;
  waiters: Array<{
    resolve: (catalog: PortsCatalog) => void;
    reject: (error: unknown) => void;
  }>;
}

const EMPTY_CATALOG: PortsCatalog = {
  source: "Merged catalog",
  fetchedAt: 0,
  stale: false,
  projects: [],
  sources: PORT_SOURCE_PRIORITY.map((id) => ({
    id,
    name: PORT_SOURCES[id].name,
    url: PORT_SOURCES[id].url,
    count: 0,
    ok: false,
    fetchedAt: 0,
  })),
};

function createProgress(startedAt: number | null): PortsSyncProgress {
  return {
    active: startedAt !== null,
    startedAt,
    merged: 0,
    sources: PORT_SOURCE_PRIORITY.map((id) => ({
      id,
      done: 0,
      total: 0,
      finished: false,
      ok: true,
    })),
  };
}

let memory: PortsCatalog | null = null;
let inFlight: Promise<PortsCatalog> | null = null;
let progress: PortsSyncProgress = createProgress(null);
/** Grows with every `ports:sync` event so the renderer can drop stale ones. */
let eventVersion = 0;

/** Source selection of the running sync; `null` means every source. */
let activeSelection: PortSourceId[] | null = null;
/** Sources the running sync is actually fetching (fresh snapshots excluded). */
let activeFetching: Set<PortSourceId> | null = null;
let activeForce = false;
/** Requested sources waiting for the running sync to finish. */
let queued: QueuedRefresh | null = null;
/**
 * Cooperative cancellation flag for the running sync. Source adapters poll it
 * (via `isCancelled`) between pages and stop early; the run then finishes as a
 * partial merge. Reset whenever a run starts/finishes.
 */
let syncCancelRequested = false;

function sourceFile(id: PortSourceId): string {
  return cachePath("ports", "sources", `${id}.json`);
}

function catalogFile(): string {
  return cachePath("ports", "catalog-v2.json");
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), "utf8");
    fs.renameSync(tmp, file);
  } catch (error) {
    console.warn(`[ports] could not persist ${path.basename(file)}:`, error);
  }
}

function readSnapshot(id: PortSourceId): SourceSnapshot | null {
  const snapshot = readJson<SourceSnapshot>(sourceFile(id));
  if (!snapshot || snapshot.version !== SNAPSHOT_VERSION) return null;
  if (!Array.isArray(snapshot.projects)) return null;
  return snapshot;
}

function readMerged(): PortsCatalog | null {
  const cached = readJson<MergedCache>(catalogFile());
  if (!cached || cached.version !== MERGE_VERSION) return null;
  if (!Array.isArray(cached.projects) || !Array.isArray(cached.sources)) return null;
  return {
    source: cached.source,
    fetchedAt: cached.fetchedAt,
    stale: Boolean(cached.stale),
    projects: cached.projects,
    sources: cached.sources,
  };
}

function writeMerged(catalog: PortsCatalog): void {
  writeJson(catalogFile(), { ...catalog, version: MERGE_VERSION } satisfies MergedCache);
}

function cloneProgress(value: PortsSyncProgress): PortsSyncProgress {
  return { ...value, sources: value.sources.map((source) => ({ ...source })) };
}

/**
 * Push one `ports:sync` event. Electron is absent in tests and headless
 * scripts, so a failed emit must never abort a running sync.
 */
function publish(
  phase: PortsSyncEvent["phase"],
  syncing: boolean,
  catalog?: PortsCatalog,
): void {
  eventVersion += 1;
  const payload: PortsSyncEvent = {
    phase,
    version: eventVersion,
    syncing,
    progress: cloneProgress(progress),
  };
  if (catalog) payload.catalog = catalog;
  try {
    emit("ports:sync", payload);
  } catch (error) {
    console.warn("[ports] could not emit ports:sync:", error);
  }
}

function progressEntry(state: RunState, id: PortSourceId): PortSourceProgress {
  return state.progress.sources[PORT_SOURCE_PRIORITY.indexOf(id)];
}

function setSourceProgress(
  state: RunState,
  id: PortSourceId,
  patch: Partial<PortSourceProgress>,
): void {
  const entry = progressEntry(state, id);
  const next: PortSourceProgress = { ...entry, ...patch };
  // A source's done/total percent must never decrease within a run: totals
  // arriving mid-flight (listing rows, then detail pages) would otherwise
  // rewind the bar. Clamp `done` up to the highest ratio seen so far.
  const done = patch.done ?? entry.done;
  const total = patch.total ?? entry.total;
  if (total > 0) {
    const ratio = done / total;
    const maxRatio = Math.max(state.maxProgressRatio.get(id) ?? 0, ratio);
    state.maxProgressRatio.set(id, maxRatio);
    if (ratio < maxRatio) next.done = Math.min(total, Math.ceil(maxRatio * total));
  }
  Object.assign(entry, next);
  state.dirty = true;
}

/** Emit a progress event if a counter changed and the throttle allows it. */
function maybePublishProgress(state: RunState): void {
  if (!state.dirty) return;
  const now = Date.now();
  if (now - state.lastProgressAt < PROGRESS_THROTTLE_MS) return;
  state.dirty = false;
  state.lastProgressAt = now;
  publish("progress", true);
}

/**
 * Merge every row collected so far, refresh the in-memory catalog and persist
 * the merged cache. Used for each live `source-done` snapshot.
 */
function currentCatalog(state: RunState): PortsCatalog {
  const rows: PortSourceProject[] = [];
  for (const id of PORT_SOURCE_PRIORITY) {
    const projects = state.rows.get(id);
    if (projects?.length) rows.push(...projects);
  }

  const projects = mergePortSources(rows);
  const sources = PORT_SOURCE_PRIORITY.map((id) => ({ ...state.summaries.get(id)! }));
  const catalog: PortsCatalog = {
    source: `Merged from ${sources.map((summary) => summary.name).join(", ")}`,
    fetchedAt: Date.now(),
    stale: state.stale,
    projects,
    sources,
  };

  state.progress.merged = projects.length;
  state.catalog = catalog;
  memory = catalog;
  writeMerged(catalog);
  return catalog;
}

/** A source finished (or fell back): stream the rows that are available now. */
function publishSourceDone(state: RunState): void {
  state.dirty = false;
  state.lastProgressAt = Date.now();
  // The run is still going, so the live catalog says so too.
  publish("source-done", true, { ...currentCatalog(state), syncing: true });
}

async function fetchSource(
  id: PortSourceId,
  onProgress: (done: number, total: number) => void,
  onDegraded?: (degraded: number) => void,
): Promise<PortSourceProject[]> {
  const isCancelled = () => syncCancelRequested;
  switch (id) {
    case "gameport":
      return fetchGameportProjects({
        onProgress: (value) => onProgress(value.done, value.total),
        onDegraded,
        isCancelled,
      });
    case "recompfyi":
      return fetchRecompfyiProjects();
    case "unbaked":
      return fetchUnbakedProjects({
        onProgress: (value) => onProgress(value.done, value.total),
        onDegraded,
        isCancelled,
      });
    case "decomps":
      return fetchDecompsProjects({
        onProgress: (value) => onProgress(value.done, value.total),
        onDegraded,
        isCancelled,
      });
    case "pcgamingwiki":
      return fetchPcgamingwikiProjects();
    default:
      return [];
  }
}

/**
 * Record a cached snapshot as finished for this run. `previous` carries the
 * health (ok/error) of the catalog the UI is showing; count and fetchedAt still
 * come from the snapshot so they describe the rows actually merged.
 */
function reuseCached(
  state: RunState,
  id: PortSourceId,
  cached: SourceSnapshot | null,
  previous?: PortSourceSummary,
): void {
  const projects = cached?.projects ?? [];
  const fetchedAt = cached?.fetchedAt ?? 0;
  const ok = previous?.ok ?? true;
  const error = previous?.error;
  const degraded = previous?.degraded;
  state.rows.set(id, projects);
  state.summaries.set(id, {
    id,
    name: PORT_SOURCES[id].name,
    url: PORT_SOURCES[id].url,
    count: projects.length,
    ok,
    ...(error !== undefined ? { error } : {}),
    ...(degraded !== undefined ? { degraded } : {}),
    fetchedAt,
  });
  setSourceProgress(state, id, {
    done: projects.length,
    total: projects.length,
    finished: true,
    ok,
    ...(error !== undefined ? { error } : {}),
    ...(degraded !== undefined ? { degraded } : {}),
  });
}

function createRunState(startedAt: number): RunState {
  const summaries = new Map<PortSourceId, PortSourceSummary>();
  for (const id of PORT_SOURCE_PRIORITY) {
    const meta = PORT_SOURCES[id];
    summaries.set(id, {
      id,
      name: meta.name,
      url: meta.url,
      count: 0,
      ok: true,
      fetchedAt: 0,
    });
  }

  const state: RunState = {
    progress: createProgress(startedAt),
    rows: new Map(),
    summaries,
    stale: false,
    lastProgressAt: startedAt,
    dirty: false,
    catalog: null,
    maxProgressRatio: new Map(),
  };
  // Start from the catalog the UI is already showing, not from zero rows.
  state.progress.merged = memory?.projects.length ?? 0;
  return state;
}

async function runSource(
  state: RunState,
  id: PortSourceId,
  cached: SourceSnapshot | null,
): Promise<void> {
  const meta = PORT_SOURCES[id];
  let degradedCount = 0;

  try {
    const projects = await fetchSource(
      id,
      (done, total) => {
        setSourceProgress(state, id, { done, total });
        maybePublishProgress(state);
      },
      (degraded) => {
        degradedCount = degraded;
      },
    );
    const degraded =
      degradedCount > 0 ? { degraded: degradedCount } : {};
    const fetchedAt = Date.now();

    // Cancelled wholesale mid-fetch: the rows returned are only what had
    // arrived, so do not persist them as a complete snapshot (the next run
    // refetches). They still feed this run's partial merge.
    if (syncCancelRequested) {
      state.stale = true;
      state.rows.set(id, projects);
      state.summaries.set(id, {
        id,
        name: meta.name,
        url: meta.url,
        count: projects.length,
        ok: false,
        error: "Cancelled",
        ...degraded,
        fetchedAt: cached?.fetchedAt ?? 0,
      });
      setSourceProgress(state, id, {
        done: projects.length,
        total: projects.length,
        finished: true,
        ok: false,
        error: "Cancelled",
        ...degraded,
      });
      publishSourceDone(state);
      return;
    }

    // A source that "succeeded" with zero rows almost certainly changed its
    // payload shape; treating it as valid would wipe the catalog the UI is
    // showing. Keep the previous snapshot and report the failure instead.
    // (Checked here, not in the adapters, so a first run is failed too.)
    if ((id === "unbaked" || id === "recompfyi") && projects.length === 0) {
      state.stale = true;
      const message = "returned no rows";
      console.warn(`[ports] ${id} ${message}`);
      const fallback = cached?.projects ?? [];
      state.rows.set(id, fallback);
      state.summaries.set(id, {
        id,
        name: meta.name,
        url: meta.url,
        count: fallback.length,
        ok: false,
        error: message,
        ...degraded,
        fetchedAt: cached?.fetchedAt ?? 0,
      });
      setSourceProgress(state, id, {
        done: fallback.length,
        total: fallback.length,
        finished: true,
        ok: false,
        error: message,
        ...degraded,
      });
      publishSourceDone(state);
      return;
    }

    writeJson(sourceFile(id), {
      version: SNAPSHOT_VERSION,
      fetchedAt,
      projects,
    } satisfies SourceSnapshot);
    state.rows.set(id, projects);
    state.summaries.set(id, {
      id,
      name: meta.name,
      url: meta.url,
      count: projects.length,
      ok: true,
      ...degraded,
      fetchedAt,
    });
    setSourceProgress(state, id, {
      done: projects.length,
      total: projects.length,
      finished: true,
      ok: true,
      ...degraded,
    });
  } catch (error) {
    state.stale = true;
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[ports] ${id} failed:`, message);
    const fallback = cached?.projects ?? [];
    state.rows.set(id, fallback);
    state.summaries.set(id, {
      id,
      name: meta.name,
      url: meta.url,
      count: fallback.length,
      ok: false,
      error: message,
      ...(degradedCount > 0 ? { degraded: degradedCount } : {}),
      fetchedAt: cached?.fetchedAt ?? 0,
    });
    setSourceProgress(state, id, {
      done: fallback.length,
      total: fallback.length,
      finished: true,
      ok: false,
      error: message,
      ...(degradedCount > 0 ? { degraded: degradedCount } : {}),
    });
  }

  publishSourceDone(state);
}

/**
 * Decide what one run does, synchronously. `selection` limits the sources that
 * may be fetched; every other source reuses its snapshot so the merge is whole.
 */
function planRun(force: boolean, selection: PortSourceId[] | null): RunPlan {
  const startedAt = Date.now();
  const state = createRunState(startedAt);
  const selected = selection ? new Set(selection) : null;
  const pending: Array<{ id: PortSourceId; cached: SourceSnapshot | null }> = [];

  // Health of the catalog the UI is already showing, so a source left untouched
  // by a subset retry keeps its real ok/error instead of looking healthy.
  const previousHealth = new Map<PortSourceId, PortSourceSummary>();
  for (const summary of (memory ?? readMerged())?.sources ?? []) {
    previousHealth.set(summary.id, summary);
  }

  for (const id of PORT_SOURCE_PRIORITY) {
    const cached = readSnapshot(id);
    const fresh = Boolean(cached && startedAt - cached.fetchedAt < SOURCE_TTL_MS);

    if (!force && fresh && cached) {
      // A fresh snapshot is already done: no request, and its rows join the
      // first merge that runs.
      reuseCached(state, id, cached);
      continue;
    }

    if (selected && !selected.has(id)) {
      if (fresh && cached) {
        // Recently fetched even though `force` skipped it for this subset:
        // its data is healthy.
        reuseCached(state, id, cached);
        continue;
      }

      // Untouched and stale/missing: carry the previous health and keep the
      // catalog flagged stale so an unrelated retry cannot clear the banner.
      state.stale = true;
      const previous = previousHealth.get(id);
      reuseCached(
        state,
        id,
        cached,
        previous ?? {
          id,
          name: PORT_SOURCES[id].name,
          url: PORT_SOURCES[id].url,
          count: 0,
          ok: false,
          error: "Not refreshed",
          fetchedAt: 0,
        },
      );
      continue;
    }

    pending.push({ id, cached });
  }

  return { state, pending };
}

async function runSync({ state, pending }: RunPlan): Promise<PortsCatalog> {
  syncCancelRequested = false;
  progress = state.progress;
  publish("start", true);

  // Every pending source runs at once; each one merges and emits on its own
  // completion.
  await Promise.all(pending.map(({ id, cached }) => runSource(state, id, cached)));

  // The last source-done already merged every row, so it is the final catalog.
  // A cancelled run finishes through this same partial merge/persist path;
  // only the progress flag distinguishes it.
  const catalog = state.catalog ?? currentCatalog(state);
  state.progress.active = false;
  if (syncCancelRequested) state.progress.cancelled = true;
  progress = state.progress;
  publish("done", false, { ...catalog, syncing: false });
  return catalog;
}

/** Run queued requests once the active sync has finished. */
function drainQueued(): void {
  const next = queued;
  if (!next) return;
  queued = null;

  const selection = next.sources
    ? PORT_SOURCE_PRIORITY.filter((id) => next.sources!.has(id))
    : null;
  startSync(next.force, selection).then(
    (catalog) => {
      for (const waiter of next.waiters) waiter.resolve(catalog);
    },
    (error: unknown) => {
      for (const waiter of next.waiters) waiter.reject(error);
    },
  );
}

function startSync(force: boolean, selection: PortSourceId[] | null): Promise<PortsCatalog> {
  const plan = planRun(force, selection);

  syncCancelRequested = false;
  activeSelection = selection;
  activeForce = force;
  activeFetching = new Set(plan.pending.map(({ id }) => id));

  const run = runSync(plan).finally(() => {
    activeSelection = null;
    activeForce = false;
    activeFetching = null;
    inFlight = null;
    syncCancelRequested = false;
    progress = { ...progress, active: false };
    drainQueued();
  });
  inFlight = run;
  return run;
}

/**
 * Normalize a requested source list: unknown ids and duplicates are dropped,
 * the priority order is restored, and an empty/invalid list means every source.
 */
function normalizeSources(sources?: readonly PortSourceId[]): PortSourceId[] | null {
  if (!Array.isArray(sources) || sources.length === 0) return null;
  const wanted = sources as readonly string[];
  const filtered = PORT_SOURCE_PRIORITY.filter((id) => wanted.includes(id));
  if (filtered.length === 0 || filtered.length === PORT_SOURCE_PRIORITY.length) return null;
  return filtered;
}

/** True when the running sync already serves the requested refresh. */
function coveredByActive(requested: PortSourceId[] | null, force: boolean): boolean {
  if (!inFlight) return false;

  // A non-forced refresh is satisfied by any running sync: it rebuilds a
  // complete merge and reuses fresh snapshots under the same TTL rules.
  if (!force) {
    if (requested === null) return true;
    return activeSelection === null || requested.every((id) => activeSelection!.includes(id));
  }

  // A forced refresh must actually (re)fetch every requested source; otherwise
  // the retry would be swallowed and queued instead.
  if (requested === null) return activeSelection === null && activeForce;
  return requested.every((id) => activeFetching?.has(id));
}

/** Queue a refresh behind the active sync and resolve once it has run. */
function enqueueRefresh(requested: PortSourceId[] | null, force: boolean): Promise<PortsCatalog> {
  return new Promise<PortsCatalog>((resolve, reject) => {
    if (!queued) {
      queued = { sources: requested ? new Set(requested) : null, force, waiters: [] };
    } else {
      if (queued.sources === null || requested === null) queued.sources = null;
      else for (const id of requested) queued.sources.add(id);
      queued.force = queued.force || force;
    }
    queued.waiters.push({ resolve, reject });
  });
}

/** Last merged catalog, without touching the network. */
export function getPortsCatalog(): PortsCatalog {
  if (!memory) memory = readMerged() ?? EMPTY_CATALOG;
  return { ...memory, syncing: inFlight !== null };
}

export function getPortsSyncProgress(): PortsSyncProgress {
  const active = inFlight !== null || progress.active;
  return { ...cloneProgress(progress), active };
}

/**
 * Refresh stale sources and rebuild the merge. `sources` limits the run to a
 * subset (per-source retry); omitted/empty/invalid means every source.
 *
 * Concurrent calls share the running sync when it covers the request, and are
 * queued to run right after it otherwise, so a retry is never dropped. `force`
 * bypasses the per-source TTL and the merged-cache rebuild throttle.
 */
export async function refreshPortsCatalog(
  force = false,
  sources?: PortSourceId[],
): Promise<PortsCatalog> {
  const requested = normalizeSources(sources);

  if (inFlight) {
    if (coveredByActive(requested, force)) return inFlight;
    return enqueueRefresh(requested, force);
  }

  // The rebuild throttle only guards whole-catalog refreshes; an explicit
  // per-source retry must not be swallowed right after a failed run.
  if (!force && requested === null) {
    const cached = memory ?? readMerged();
    if (cached && Date.now() - cached.fetchedAt < MIN_REFRESH_MS) {
      memory = cached;
      return cached;
    }
  }

  return startSync(force, requested);
}

/**
 * Ask the running sync to stop between pages. Returns false when no sync is
 * running. The run still finishes through the normal partial-merge path and
 * reports `cancelled: true` in its final progress.
 */
export function cancelPortsSync(): boolean {
  if (!inFlight) return false;
  syncCancelRequested = true;
  return true;
}

/** `github:owner/repo` for a repository URL string, or null for other hosts. */
function repoKeyFromUrlString(raw: string): string | null {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const kind = host === "github.com" ? "github" : host === "gitlab.com" ? "gitlab" : null;
    if (!kind) return null;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return null;
    const owner = segments[0].toLowerCase();
    const repo = segments[1].replace(/\.git$/i, "").toLowerCase();
    if (!owner || !repo) return null;
    return `${kind}:${owner}/${repo}`;
  } catch {
    return null;
  }
}

/**
 * Fold freshly fetched repository facts (license/forks/dates/stars) into the
 * merged catalog entry for that repo and persist the result, so the card the
 * user already sees gains the numbers without waiting for the next sync.
 * Matching uses the merge identity (`repoKeyOf`) first, then plain URL
 * equality. Best-effort: returns whether anything was patched, never throws.
 */
export function applyRepoMetaToCatalog(repoUrl: string, meta: PortRepoMeta): boolean {
  try {
    const catalog = memory ?? readMerged();
    if (!catalog) return false;
    const targetKey = repoKeyFromUrlString(repoUrl);
    const normalizedTarget = repoUrl
      .trim()
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .toLowerCase();
    const matches = (linkUrl: string, kind: Parameters<typeof repoKeyOf>[0]["kind"]): boolean => {
      if (targetKey && repoKeyOf({ label: "", url: linkUrl, kind }) === targetKey) return true;
      return (
        linkUrl.trim().replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase() ===
        normalizedTarget
      );
    };

    let patched = false;
    const projects = catalog.projects.map((project) => {
      if (!project.links.some((link) => matches(link.url, link.kind))) return project;
      patched = true;
      return {
        ...project,
        license: meta.license ?? project.license ?? null,
        forks: meta.forks ?? project.forks ?? null,
        createdAt: meta.createdAt ?? project.createdAt ?? null,
        updatedAt: meta.updatedAt ?? project.updatedAt ?? null,
        stars: meta.stars ?? project.stars,
      };
    });
    if (!patched) return false;

    const next: PortsCatalog = { ...catalog, projects };
    memory = next;
    writeMerged(next);
    return true;
  } catch (error) {
    console.warn("[ports] could not apply repo meta to catalog:", error);
    return false;
  }
}
