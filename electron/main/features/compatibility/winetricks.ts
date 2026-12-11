/**
 * Winetricks checklist runner (Settings → Compatibility → Tools).
 *
 * Runs `winetricks -q <verb>` sequentially against one chosen WINEPREFIX,
 * capturing stdout+stderr instead of the detached fire-and-forget spawn in
 * `install_winetricks_verb`. A run starts in the background (explicit user
 * click only — nothing here auto-runs) and streams a capped cumulative log to
 * the renderer as `winetricks-progress`; the last snapshot stays available
 * via `getWinetricksStatus()` so a remounted Tools tab can recover it.
 *
 * Verbs are allow-listed to the conservative well-known set the UI offers
 * (`QUICK_WINETRICKS_PACKAGES` in the renderer); anything else is rejected
 * before spawning. The binary is resolved from the existing
 * `winetricksPath` compatibility setting first, then PATH detection
 * (`commandAvailable`), reusing the same settings/detection as the rest of
 * the compatibility layer.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { emit } from "../../ipc";
import { commandAvailable, IS_LINUX, linuxOnlyError } from "./platform";
import { getCompatibilitySettings } from "./settings";

/** Conservative, well-known verbs offered by the checklist (mirrors the UI). */
export const WINETRICKS_VERBS = [
  "dxvk",
  "vkd3d",
  "vcrun2022",
  "vcrun2019",
  "vcrun2010",
  "dotnet48",
  "dotnet472",
  "corefonts",
  "allfonts",
  "faudio",
  "d3dcompiler_47",
  "physx",
] as const;

const VERB_ALLOWLIST = new Set<string>(WINETRICKS_VERBS);

/** Per-verb wall-clock budget; the next verb starts fresh after each spawn. */
export const WINETRICKS_VERB_TIMEOUT_MS = 10 * 60 * 1000;
/** Grace between SIGTERM and SIGKILL when a verb times out or is cancelled. */
const KILL_GRACE_MS = 5_000;
/** Cumulative captured output kept per run (tail is retained past the cap). */
export const WINETRICKS_MAX_OUTPUT_CHARS = 200_000;
/** Minimum gap between streamed progress emits while a verb produces output. */
const PROGRESS_EMIT_INTERVAL_MS = 250;

export type WinetricksRunStatus = "running" | "completed" | "failed" | "cancelled";

export interface WinetricksVerbResult {
  verb: string;
  status: "completed" | "failed" | "skipped";
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
}

export interface WinetricksRunSnapshot {
  runId: string;
  prefixPath: string;
  binary: string;
  verbs: string[];
  status: WinetricksRunStatus;
  currentVerb: string | null;
  /** 0-based index of the verb currently running; `verbs.length` when done. */
  currentIndex: number;
  completedVerbs: number;
  failedVerbs: number;
  totalVerbs: number;
  percent: number;
  /** Capped cumulative stdout+stderr, oldest first. */
  output: string;
  outputTruncated: boolean;
  error: string | null;
  results: WinetricksVerbResult[];
  startedAt: number;
  finishedAt: number | null;
}

interface ActiveRun {
  snapshot: WinetricksRunSnapshot;
  child: ChildProcess | null;
  cancelled: boolean;
  lastEmitAt: number;
}

let activeRun: ActiveRun | null = null;
let lastRun: WinetricksRunSnapshot | null = null;

function notFoundMessage(configured: string | null): string {
  if (configured) {
    return (
      `winetricks was not found at the configured path "${configured}" — fix the Winetricks path ` +
      "in Settings → Compatibility → Tools, or clear it to use winetricks from PATH."
    );
  }
  return (
    "winetricks was not found on PATH — install winetricks (e.g. your distro's winetricks package), " +
    "or set its path in Settings → Compatibility → Tools (Winetricks path)."
  );
}

/**
 * Resolve the winetricks binary: the `winetricksPath` setting when set,
 * otherwise `winetricks` from PATH. Throws a guidance-carrying error when
 * neither resolves.
 */
export function resolveWinetricksBinary(): string {
  const configured = getCompatibilitySettings().winetricksPath?.trim() || null;
  if (configured) {
    const looksLikePath = configured.includes("/") || configured.includes("\\");
    if ((looksLikePath && fs.existsSync(configured)) || commandAvailable(configured)) {
      return configured;
    }
    throw new Error(notFoundMessage(configured));
  }
  if (commandAvailable("winetricks")) return "winetricks";
  throw new Error(notFoundMessage(null));
}

function validateVerbs(verbs: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const verb of verbs) {
    const entry = typeof verb === "string" ? verb.trim() : "";
    if (entry && !seen.has(entry)) {
      seen.add(entry);
      cleaned.push(entry);
    }
  }
  if (cleaned.length === 0) throw new Error("Select at least one winetricks verb to run");
  const unknown = cleaned.filter((verb) => !VERB_ALLOWLIST.has(verb));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown winetricks verb(s): ${unknown.join(", ")} — only the common packages in the checklist can be run this way`,
    );
  }
  return cleaned;
}

function validatePrefix(prefixPath: string): string {
  const target = prefixPath.trim();
  if (!target) throw new Error("A Wine prefix is required to run winetricks");
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(target).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    throw new Error(`Prefix not found: ${target} — pick an existing prefix from the list`);
  }
  return path.resolve(target);
}

function snapshotOf(run: ActiveRun): WinetricksRunSnapshot {
  // Shallow copy so later mutations never rewrite an already-emitted payload.
  return { ...run.snapshot, verbs: [...run.snapshot.verbs], results: [...run.snapshot.results] };
}

function emitProgress(run: ActiveRun, force = false): void {
  const now = Date.now();
  if (!force && now - run.lastEmitAt < PROGRESS_EMIT_INTERVAL_MS) return;
  run.lastEmitAt = now;
  emit("winetricks-progress", snapshotOf(run));
}

function appendOutput(run: ActiveRun, chunk: string): void {
  if (!chunk) return;
  const combined = run.snapshot.output + chunk;
  if (combined.length > WINETRICKS_MAX_OUTPUT_CHARS) {
    run.snapshot.output = combined.slice(combined.length - WINETRICKS_MAX_OUTPUT_CHARS);
    run.snapshot.outputTruncated = true;
  } else {
    run.snapshot.output = combined;
  }
}

/** SIGTERM now, SIGKILL after a grace period if the child ignores it. */
function terminateChild(child: ChildProcess): void {
  try {
    child.kill("SIGTERM");
  } catch {
    /* already gone */
  }
  const grace = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }, KILL_GRACE_MS);
  grace.unref?.();
  child.once("close", () => clearTimeout(grace));
}

interface VerbOutcome {
  exitCode: number | null;
  timedOut: boolean;
  spawnError: string | null;
}

function runVerb(run: ActiveRun, binary: string, verb: string): Promise<VerbOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let spawnError: string | null = null;

    let child: ChildProcess;
    try {
      child = spawn(binary, ["-q", verb], {
        shell: false,
        windowsHide: true,
        env: { ...process.env, WINEPREFIX: run.snapshot.prefixPath },
      });
    } catch (error) {
      resolve({
        exitCode: null,
        timedOut: false,
        spawnError: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    run.child = child;

    const timeout = setTimeout(() => {
      timedOut = true;
      appendOutput(run, `\n[winetricks] "${verb}" timed out after ${WINETRICKS_VERB_TIMEOUT_MS}ms — terminating\n`);
      terminateChild(child);
    }, WINETRICKS_VERB_TIMEOUT_MS);
    timeout.unref?.();

    const settle = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (run.child === child) run.child = null;
      resolve({ exitCode, timedOut, spawnError });
    };

    child.stdout?.on("data", (data: Buffer) => {
      appendOutput(run, data.toString("utf8"));
      emitProgress(run);
    });
    child.stderr?.on("data", (data: Buffer) => {
      appendOutput(run, data.toString("utf8"));
      emitProgress(run);
    });
    child.on("error", (error) => {
      spawnError = error instanceof Error ? error.message : String(error);
      settle(null);
    });
    child.on("close", (code) => settle(code));
  });
}

/**
 * Start a checklist run against `prefixPath`. Returns the initial snapshot
 * immediately; progress streams via `winetricks-progress` and the outcome is
 * kept for `getWinetricksStatus()`. Throws synchronously on invalid input,
 * a missing binary, or when a run is already active.
 */
export function startWinetricksRun(input: { prefixPath: string; verbs: string[] }): WinetricksRunSnapshot {
  if (!IS_LINUX) throw linuxOnlyError("Running winetricks");
  if (activeRun) {
    throw new Error(
      `A winetricks run is already in progress for "${activeRun.snapshot.prefixPath}" — cancel it before starting another`,
    );
  }
  const prefixPath = validatePrefix(input.prefixPath);
  const verbs = validateVerbs(input.verbs);
  const binary = resolveWinetricksBinary();

  const snapshot: WinetricksRunSnapshot = {
    runId: randomUUID(),
    prefixPath,
    binary,
    verbs,
    status: "running",
    currentVerb: null,
    currentIndex: 0,
    completedVerbs: 0,
    failedVerbs: 0,
    totalVerbs: verbs.length,
    percent: 0,
    output: "",
    outputTruncated: false,
    error: null,
    results: [],
    startedAt: Date.now(),
    finishedAt: null,
  };
  const run: ActiveRun = { snapshot, child: null, cancelled: false, lastEmitAt: 0 };
  activeRun = run;
  lastRun = snapshot;

  appendOutput(
    run,
    `[winetricks] ${binary} -q ${verbs.join(" ")}\n[winetricks] WINEPREFIX=${prefixPath}\n`,
  );
  emitProgress(run, true);

  void executeRun(run);
  return snapshotOf(run);
}

async function executeRun(run: ActiveRun): Promise<void> {
  const { snapshot } = run;
  try {
    for (let index = 0; index < snapshot.verbs.length; index += 1) {
      const verb = snapshot.verbs[index];
      if (run.cancelled) {
        snapshot.results.push({ verb, status: "skipped", exitCode: null, durationMs: 0, timedOut: false });
        continue;
      }
      snapshot.currentVerb = verb;
      snapshot.currentIndex = index;
      appendOutput(run, `\n=== winetricks -q ${verb} ===\n`);
      emitProgress(run, true);

      const verbStartedAt = Date.now();
      const outcome = await runVerb(run, snapshot.binary, verb);
      const durationMs = Date.now() - verbStartedAt;

      if (outcome.spawnError) {
        appendOutput(run, `[winetricks] failed to start "${verb}": ${outcome.spawnError}\n`);
      }

      const ok = !run.cancelled && !outcome.timedOut && !outcome.spawnError && outcome.exitCode === 0;
      if (run.cancelled) {
        snapshot.results.push({ verb, status: "skipped", exitCode: outcome.exitCode, durationMs, timedOut: outcome.timedOut });
      } else if (ok) {
        snapshot.completedVerbs += 1;
        snapshot.results.push({ verb, status: "completed", exitCode: outcome.exitCode, durationMs, timedOut: false });
        appendOutput(run, `[winetricks] "${verb}" completed (exit 0)\n`);
      } else {
        snapshot.failedVerbs += 1;
        snapshot.results.push({ verb, status: "failed", exitCode: outcome.exitCode, durationMs, timedOut: outcome.timedOut });
        appendOutput(
          run,
          `[winetricks] "${verb}" failed (exit ${outcome.exitCode ?? "n/a"}${outcome.timedOut ? ", timed out" : ""})\n`,
        );
      }
      snapshot.currentIndex = index + 1;
      snapshot.percent = Math.round((snapshot.results.length / snapshot.totalVerbs) * 100);
      emitProgress(run, true);
    }
  } catch (error) {
    snapshot.error = error instanceof Error ? error.message : String(error);
    appendOutput(run, `\n[winetricks] run aborted: ${snapshot.error}\n`);
  } finally {
    snapshot.currentVerb = null;
    snapshot.currentIndex = snapshot.verbs.length;
    snapshot.percent = snapshot.results.length > 0
      ? Math.round((snapshot.results.length / snapshot.totalVerbs) * 100)
      : 0;
    snapshot.finishedAt = Date.now();
    if (run.cancelled) {
      snapshot.status = "cancelled";
      appendOutput(run, "\n[winetricks] run cancelled\n");
    } else if (snapshot.error || snapshot.failedVerbs > 0) {
      snapshot.status = "failed";
      snapshot.error = snapshot.error
        ?? `${snapshot.failedVerbs} of ${snapshot.totalVerbs} verb(s) failed — see output`;
    } else {
      snapshot.status = "completed";
    }
    lastRun = snapshotOf(run);
    if (activeRun === run) activeRun = null;
    emitProgress(run, true);
  }
}

/**
 * Cancel the active run (or the run named by `runId`). Returns false when
 * nothing matching is running.
 */
export function cancelWinetricksRun(runId?: string | null): boolean {
  if (!activeRun) return false;
  if (runId && runId.trim() && runId.trim() !== activeRun.snapshot.runId) return false;
  activeRun.cancelled = true;
  if (activeRun.child) terminateChild(activeRun.child);
  return true;
}

/** Latest run snapshot (active or finished), optionally restricted to a run id. */
export function getWinetricksStatus(runId?: string | null): WinetricksRunSnapshot | null {
  const snapshot = activeRun ? snapshotOf(activeRun) : lastRun;
  if (!snapshot) return null;
  if (runId && runId.trim() && runId.trim() !== snapshot.runId) return null;
  return snapshot;
}
