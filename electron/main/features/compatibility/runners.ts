/**
 * Downloadable compatibility-runner catalogue + installer.
 *
 * Ported from `src-tauri/src/compatibility/runners.rs`. The download view in
 * Settings → Compatibility lists GitHub releases for GE-Proton, CachyOS,
 * Proton-EM, Wine-GE, Kron4ek and Soda, then downloads the matching archive
 * into Steam's `compatibilitytools.d` (Proton) or GameIndex's Wine runners
 * directory. Progress is streamed to the renderer as
 * `runner-install-progress`, the same event the old build emitted.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import type { Dirent } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type AdmZip from "adm-zip";
import { createZip } from "../../lib/lazyDeps";
import { walk, type WalkDecision } from "../../lib/fsWalk";
import { mapWithConcurrency } from "../../lib/concurrency";
import { emit } from "../../ipc";
import { downloadToFile, httpJson } from "../../lib/http";
import { listGamesSummary } from "../../state/libraryStore";
import { isSafeArchiveEntry } from "../emulators/naming";
import { dirStats } from "../mods/util";
import { IS_LINUX, listRunners, resolveRunnerToolPath } from "./platform";
import { parseVdfInstallPath, parseVdfValue } from "./vdf";
import { getCompatibilitySettings } from "./settings";
import { RUNNER_SOURCES, runnerAssetMatches } from "./runnerCatalog";
import type {
  CompatibilityRunner,
  ProtonRunnerUpdateCheckResult,
  ProtonRunnerUpdateResult,
  RemoteRunnerRelease,
  RunnerInstallProgress,
} from "./types";

const runFile = promisify(execFile);

const CACHE_TTL_MS = 15 * 60 * 1000;
const releaseCache = new Map<string, { fetchedAt: number; releases: RemoteRunnerRelease[] }>();

interface GithubAsset {
  name?: unknown;
  size?: unknown;
  browser_download_url?: unknown;
}

interface GithubRelease {
  tag_name?: unknown;
  name?: unknown;
  published_at?: unknown;
  body?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isReleaseInstalled(
  runners: CompatibilityRunner[],
  tag: string,
  name: string,
): boolean {
  const tagLower = tag.toLowerCase();
  const nameLower = name.toLowerCase();
  return runners.some((runner) => {
    const runnerName = runner.name.toLowerCase();
    const runnerPath = runner.path.toLowerCase();
    return (
      (!!runner.version && runner.version.toLowerCase() === tagLower) ||
      runnerName.includes(tagLower) ||
      runnerPath.includes(tagLower) ||
      runnerName === nameLower
    );
  });
}

/** GitHub releases for one source, cached for 15 minutes. */
export async function fetchAvailableRunners(
  sourceRaw: string,
  forceRefresh = false,
): Promise<RemoteRunnerRelease[]> {
  const source = sourceRaw.trim().toLowerCase();
  const config = RUNNER_SOURCES[source];
  if (!config) throw new Error(`Unknown runner source: ${sourceRaw}`);

  const cached = releaseCache.get(source);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.releases;
  }

  const url = `https://api.github.com/repos/${config.repo}/releases?per_page=25`;
  const releases = await httpJson<GithubRelease[]>(url, {
    timeoutMs: 15_000,
    headers: { Accept: "application/vnd.github.v3+json" },
  });

  const installed = await listRunners().catch(() => [] as CompatibilityRunner[]);
  const mapped: RemoteRunnerRelease[] = [];
  for (const release of Array.isArray(releases) ? releases : []) {
    const tag = text(release.tag_name);
    if (!tag) continue;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets
      .map((entry) => entry as GithubAsset)
      .find((entry) => runnerAssetMatches(source, text(entry.name)));
    if (!asset) continue;
    const downloadUrl = text(asset.browser_download_url);
    const filename = text(asset.name);
    if (!downloadUrl || !filename) continue;
    const name = text(release.name) || tag;
    const publishedAt = text(release.published_at);
    mapped.push({
      id: `${source}-${tag}`,
      source,
      tag,
      name,
      releaseDate: publishedAt,
      publishedAt,
      downloadUrl,
      filename,
      sizeBytes: typeof asset.size === "number" ? asset.size : null,
      targetType: config.targetType,
      isInstalled: isReleaseInstalled(installed, tag, name),
      body: text(release.body) || null,
      htmlUrl: text(release.html_url) || undefined,
    });
  }

  releaseCache.set(source, { fetchedAt: Date.now(), releases: mapped });
  return mapped;
}

// ── Installation ─────────────────────────────────────────────────────

interface ActiveInstall {
  controller: AbortController;
  cancelled: boolean;
}

const activeInstalls = new Map<string, ActiveInstall>();

function homeDir(): string {
  return process.env.HOME || os.homedir();
}

/** Steam `compatibilitytools.d`, preferring an existing Steam root. */
export function steamCompatibilityToolsDir(): string {
  const home = homeDir();
  const candidates = [
    path.join(home, ".steam", "root", "compatibilitytools.d"),
    path.join(home, ".local", "share", "Steam", "compatibilitytools.d"),
    path.join(home, ".steam", "steam", "compatibilitytools.d"),
    path.join(
      home,
      ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam", "compatibilitytools.d",
    ),
  ];
  for (const dir of candidates) {
    try {
      if (fs.statSync(dir).isDirectory() || fs.statSync(path.dirname(dir)).isDirectory()) {
        return dir;
      }
    } catch {
      /* try the next root */
    }
  }
  return path.join(home, ".local", "share", "Steam", "compatibilitytools.d");
}

/** GameIndex-managed Wine runner directory (scanned by `listRunners`). */
export function gameIndexWineRunnersDir(): string {
  return path.join(homeDir(), ".local", "share", "GameIndex", "runners", "wine");
}

function targetDirectory(targetType: string): string {
  const normalized = targetType.trim().toLowerCase();
  return normalized === "proton" || normalized === "steam_compat_tool"
    ? steamCompatibilityToolsDir()
    : gameIndexWineRunnersDir();
}

function emitProgress(progress: RunnerInstallProgress): void {
  emit("runner-install-progress", progress);
}

function safeFilename(name: string): string {
  return path.basename(name).replace(/[^a-zA-Z0-9._-]/g, "_") || "runner-download";
}

/** Recursively mark runner binaries executable after extraction. */
export async function ensureRunnerPermissions(root: string): Promise<void> {
  if (process.platform === "win32") return;
  const binaries = new Set(["proton", "wine", "wine64", "wineserver", "wineboot"]);
  // Same policy as the old local walker: nine levels, symlinks skipped,
  // only files directly named as a runner or living under a `bin` folder.
  await walk(root, {
    maxDepth: 9,
    onEntry: async (entry): Promise<WalkDecision> => {
      if (!entry.isFile || entry.isSymbolicLink) return "continue";
      const inBin = entry.path.split(path.sep).includes("bin");
      if (!inBin && !binaries.has(entry.name)) return "continue";
      try {
        await fsp.chmod(entry.path, 0o755);
      } catch {
        /* best-effort on read-only images */
      }
      return "continue";
    },
  });
}

async function extractRunnerArchive(archive: string, destination: string): Promise<void> {
  await fsp.mkdir(destination, { recursive: true });
  const lower = archive.toLowerCase();
  if (lower.endsWith(".zip")) {
    let zip: AdmZip;
    try {
      zip = createZip(archive);
    } catch (error) {
      throw new Error(
        `Could not read archive ${path.basename(archive)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const entries = zip.getEntries();
    for (const entry of entries) {
      if (!isSafeArchiveEntry(entry.entryName)) {
        throw new Error(
          "Unsafe archive: an entry uses a path outside the install folder (path traversal).",
        );
      }
    }
    for (const entry of entries) {
      const target = path.join(destination, ...entry.entryName.replace(/\\/g, "/").split("/"));
      if (entry.isDirectory) {
        await fsp.mkdir(target, { recursive: true });
      } else {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, entry.getData());
      }
    }
    return;
  }

  if (
    !(
      lower.endsWith(".tar") ||
      lower.endsWith(".tar.gz") ||
      lower.endsWith(".tgz") ||
      lower.endsWith(".tar.xz") ||
      lower.endsWith(".txz") ||
      lower.endsWith(".tar.zst") ||
      lower.endsWith(".tar.bz2")
    )
  ) {
    throw new Error(
      `Unsupported archive type ${path.extname(archive) || "(none)"} — use .tar.xz, .tar.gz or .zip.`,
    );
  }

  try {
    await runFile("tar", ["-xf", archive, "-C", destination], { maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not extract ${path.basename(archive)}: ${message}`);
  }
}

/** Download + extract one catalogue release. */
export async function installCompatibilityRunner(input: {
  downloadUrl: string;
  filename: string;
  runnerName: string;
  targetType: string;
}): Promise<null> {
  const runnerName = input.runnerName.trim() || input.filename;
  const url = input.downloadUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Runner download URL must be http(s)");
  }
  const destination = targetDirectory(input.targetType);
  const tempDir = path.join(destination, ".temp_downloads");
  const tempFile = path.join(
    tempDir,
    `download_${Date.now()}_${safeFilename(input.filename)}`,
  );
  await fsp.mkdir(tempDir, { recursive: true });

  const controller = new AbortController();
  const active: ActiveInstall = { controller, cancelled: false };
  activeInstalls.set(runnerName, active);
  const base: Omit<RunnerInstallProgress, "status" | "downloadedBytes" | "totalBytes" | "percent" | "speedBytesPerSec" | "error"> = {
    runnerName,
  };

  emitProgress({
    ...base,
    status: "downloading",
    downloadedBytes: 0,
    totalBytes: null,
    percent: 0,
    speedBytesPerSec: 0,
    error: null,
  });

  let lastEmit = Date.now();
  let lastBytes = 0;

  try {
    await downloadToFile(url, tempFile, {
      timeoutMs: 30 * 60 * 1000,
      signal: controller.signal,
      onProgress: (bytes, total) => {
        const now = Date.now();
        if (now - lastEmit < 200 && (total === null || bytes < total)) return;
        const elapsed = Math.max(1, now - lastEmit) / 1000;
        const speed = Math.max(0, (bytes - lastBytes) / elapsed);
        lastEmit = now;
        lastBytes = bytes;
        emitProgress({
          ...base,
          status: "downloading",
          downloadedBytes: bytes,
          totalBytes: total,
          percent: total && total > 0 ? Math.min(100, (bytes / total) * 100) : 0,
          speedBytesPerSec: speed,
          error: null,
        });
      },
    });

    if (active.cancelled) {
      throw new Error("Download cancelled by user");
    }

    emitProgress({
      ...base,
      status: "extracting",
      downloadedBytes: lastBytes,
      totalBytes: null,
      percent: 100,
      speedBytesPerSec: 0,
      error: null,
    });

    await extractRunnerArchive(tempFile, destination);
    await ensureRunnerPermissions(destination);

    emitProgress({
      ...base,
      status: "completed",
      downloadedBytes: lastBytes,
      totalBytes: null,
      percent: 100,
      speedBytesPerSec: 0,
      error: null,
    });
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cancelled =
      active.cancelled ||
      message.toLowerCase().includes("cancel") ||
      message.toLowerCase().includes("abort");
    emitProgress({
      ...base,
      status: cancelled ? "cancelled" : "failed",
      downloadedBytes: lastBytes,
      totalBytes: null,
      percent: 0,
      speedBytesPerSec: 0,
      error: cancelled ? null : message,
    });
    throw error;
  } finally {
    activeInstalls.delete(runnerName);
    await fsp.rm(tempFile, { force: true }).catch(() => undefined);
  }
}

/** Abort a running install; safe when nothing is running. */
export function cancelRunnerInstall(runnerName: string): null {
  const active = activeInstalls.get(runnerName.trim());
  if (active) {
    active.cancelled = true;
    active.controller.abort();
    activeInstalls.delete(runnerName.trim());
  }
  return null;
}

function archiveStem(archive: string): string {
  const base = path.basename(archive);
  return base
    .replace(/\.(tar\.gz|tar\.xz|tar\.zst|tar\.bz2|tgz|txz|zip|tar)$/i, "")
    .trim();
}

/** Install a runner from a user-picked local archive; returns its name. */
export async function installRunnerFromArchive(
  archivePath: string,
  targetType: string,
): Promise<string> {
  const archive = archivePath.trim();
  if (!archive) throw new Error("An archive path is required");
  const stat = await fsp.stat(archive).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error(`Archive not found: ${archive}`);
  const destination = targetDirectory(targetType);
  emitProgress({
    runnerName: archiveStem(archive) || path.basename(archive),
    status: "extracting",
    downloadedBytes: 0,
    totalBytes: null,
    percent: 100,
    speedBytesPerSec: 0,
    error: null,
  });
  await extractRunnerArchive(archive, destination);
  await ensureRunnerPermissions(destination);
  const name = archiveStem(archive) || path.basename(archive);
  emitProgress({
    runnerName: name,
    status: "completed",
    downloadedBytes: 0,
    totalBytes: null,
    percent: 100,
    speedBytesPerSec: 0,
    error: null,
  });
  return name;
}

// ── Runner probe ("Test" button) ─────────────────────────────────────

/** Result of a harmless runner probe (`testRunner`). */
export interface RunnerTestResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  /** First output lines (stdout + stderr), capped — never the full stream. */
  output: string;
  /** Human-readable failure reason when `ok` is false; otherwise null. */
  reason: string | null;
  /** Executable that was spawned (resolved runner tool path). */
  command: string;
  /** Probe arguments passed to the executable. */
  args: string[];
  durationMs: number;
}

const RUNNER_TEST_TIMEOUT_MS = 10_000;
const RUNNER_TEST_KILL_GRACE_MS = 1_500;
const RUNNER_TEST_OUTPUT_CAP = 8 * 1024;

function firstOutputLines(output: string, maxLines = 3): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, maxLines);
}

function singleLineReason(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find(Boolean) ?? "";
  return line.length > 220 ? `${line.slice(0, 217)}...` : line;
}

/**
 * Run a tiny, harmless probe against one runner and report whether it works.
 *
 * Wine runners get `--version`, Proton scripts get `--help` (which only
 * prints usage and exits — it never runs a game, boots a prefix for play, or
 * opens a GUI). The child is spawned with an argv array and `shell: false`
 * (no shell injection from the path), stdout/stderr are drained but only the
 * first few lines are kept (8 KiB cap), and the process is killed —
 * SIGTERM, then SIGKILL — ~10s in. A throwaway temp dir is used as
 * `WINEPREFIX` / `STEAM_COMPAT_DATA_PATH` so a probe can never touch a real
 * prefix, and it is removed afterwards.
 *
 * This never rejects for probe failures: a broken/missing/hanging runner is
 * reported as `{ ok: false, reason }` so the UI can show "Broken: …".
 */
export async function testRunner(
  runnerPath: string,
  options: { isProton?: boolean; kind?: string } = {},
): Promise<RunnerTestResult> {
  const startedAt = Date.now();
  const requested = runnerPath.trim();
  const elapsed = () => Date.now() - startedAt;

  if (!requested || requested.includes("\0")) {
    return {
      ok: false,
      exitCode: null,
      timedOut: false,
      output: "",
      reason: "No runner path was provided",
      command: requested,
      args: [],
      durationMs: elapsed(),
    };
  }

  const command = resolveRunnerToolPath(requested);
  const commandBase = path.basename(command).toLowerCase();
  const kindLower = (options.kind ?? "").trim().toLowerCase();
  const isProton =
    options.isProton ??
    (commandBase === "proton" ||
      commandBase.startsWith("proton") ||
      kindLower.includes("proton") ||
      kindLower.includes("cachyos"));

  // A directory with no recognisable tool inside it cannot be probed.
  try {
    if (fs.statSync(command).isDirectory()) {
      return {
        ok: false,
        exitCode: null,
        timedOut: false,
        output: "",
        reason: `Could not find a proton or wine executable inside "${requested}"`,
        command: requested,
        args: [],
        durationMs: elapsed(),
      };
    }
  } catch {
    /* missing path: handled by the absolute-path check / spawn error below */
  }
  if (path.isAbsolute(command) && !fs.existsSync(command)) {
    return {
      ok: false,
      exitCode: null,
      timedOut: false,
      output: "",
      reason: `Runner executable not found: ${command}`,
      command,
      args: [],
      durationMs: elapsed(),
    };
  }

  const args = isProton ? ["--help"] : ["--version"];

  let tempPrefix: string | null = null;
  try {
    tempPrefix = await fsp.mkdtemp(path.join(os.tmpdir(), "gameindex-runner-test-"));
  } catch {
    tempPrefix = null; // probe still runs; --version/--help need no prefix
  }

  let captured = "";
  const appendOutput = (chunk: Buffer): void => {
    if (captured.length >= RUNNER_TEST_OUTPUT_CAP) return;
    captured += chunk.toString("utf8").slice(0, RUNNER_TEST_OUTPUT_CAP - captured.length);
  };

  const outcome = await new Promise<{
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    spawnError: Error | null;
    timedOut: boolean;
  }>((resolve) => {
    let settled = false;
    let timedOut = false;
    let spawnError: Error | null = null;
    const timers: NodeJS.Timeout[] = [];
    const later = (fn: () => void, ms: number): void => {
      timers.push(setTimeout(fn, ms));
    };
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      resolve({ exitCode, signal, spawnError, timedOut });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          ...(tempPrefix
            ? { WINEPREFIX: tempPrefix, STEAM_COMPAT_DATA_PATH: tempPrefix }
            : {}),
        },
      });
    } catch (error) {
      spawnError = error instanceof Error ? error : new Error(String(error));
      finish(null, null);
      return;
    }

    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);
    child.on("error", (error) => {
      spawnError = error;
      finish(null, null);
    });
    child.on("close", (code, signal) => finish(code, signal));

    later(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
      later(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        // Failsafe: never leave the caller hanging if `close` never fires.
        later(() => finish(null, null), RUNNER_TEST_KILL_GRACE_MS + 1_000);
      }, RUNNER_TEST_KILL_GRACE_MS);
    }, RUNNER_TEST_TIMEOUT_MS);
  });

  if (tempPrefix) {
    await fsp.rm(tempPrefix, { recursive: true, force: true }).catch(() => undefined);
  }

  const outputLines = firstOutputLines(captured);
  const output = outputLines.join("\n");
  const probeLabel = `${commandBase} ${args.join(" ")}`.trim();

  let ok = false;
  let reason: string | null = null;
  if (outcome.timedOut) {
    reason = `Timed out after ${RUNNER_TEST_TIMEOUT_MS / 1000}s (${probeLabel})`;
  } else if (outcome.spawnError) {
    reason =
      singleLineReason(outcome.spawnError.message) ||
      `Could not start ${commandBase || "the runner"}`;
  } else if (outcome.exitCode === 0) {
    ok = true;
  } else if (
    isProton &&
    outcome.exitCode !== null &&
    /usage|proton/i.test(captured) &&
    !/traceback|permission denied|no such file or directory|command not found/i.test(captured)
  ) {
    // Proton's script answers an unknown/--help command with its usage text
    // and a non-zero exit; that still proves the script (and its interpreter)
    // ran, so it counts as working.
    ok = true;
  } else if (outcome.exitCode !== null) {
    reason = `${probeLabel} exited with code ${outcome.exitCode}${outputLines[0] ? `: ${outputLines[0]}` : " (no output)"}`;
  } else {
    reason = `${probeLabel} was terminated${outcome.signal ? ` by signal ${outcome.signal}` : ""}`;
  }
  if (!ok && reason) reason = singleLineReason(reason);

  return {
    ok,
    exitCode: outcome.exitCode,
    timedOut: outcome.timedOut,
    output,
    reason: ok ? null : reason,
    command,
    args,
    durationMs: elapsed(),
  };
}

// ── Disk usage + guarded deletion ────────────────────────────────────

/**
 * On-disk size of one runner in bytes. Reuses the measurement `listRunners`
 * already stored in `sizeBytes` when present; otherwise walks the install
 * folder (a file path reports its own size). Null when it cannot be measured.
 */
export async function measureRunnerSizeBytes(
  runner: Pick<CompatibilityRunner, "path" | "installDir" | "sizeBytes"> | string,
): Promise<number | null> {
  if (
    typeof runner !== "string" &&
    typeof runner.sizeBytes === "number" &&
    runner.sizeBytes >= 0
  ) {
    return runner.sizeBytes;
  }
  const target = (typeof runner === "string" ? runner : runner.installDir || runner.path)?.trim();
  if (!target) return null;
  try {
    const stat = await fsp.stat(target);
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory()) return null;
    const { bytes } = await dirStats(target, 20_000);
    return bytes;
  } catch {
    return null;
  }
}

/** Every folder GameIndex may delete a runner from (Steam + own roots). */
export function managedRunnerRoots(): string[] {
  const home = homeDir();
  const roots = [
    path.join(home, ".local", "share", "GameIndex", "runners"),
    path.join(home, ".local", "share", "GameIndex", "runners", "proton"),
    gameIndexWineRunnersDir(),
    steamCompatibilityToolsDir(),
    path.join(home, ".steam", "root", "compatibilitytools.d"),
    path.join(home, ".local", "share", "Steam", "compatibilitytools.d"),
    path.join(home, ".steam", "steam", "compatibilitytools.d"),
    path.join(
      home,
      ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam", "compatibilitytools.d",
    ),
  ];
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

function runnerPathKey(value: string): string {
  const resolved = path.resolve(value.trim());
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSameRunnerPath(a: string, b: string): boolean {
  return runnerPathKey(a) === runnerPathKey(b);
}

function isSameOrInsideRunnerPath(child: string, parent: string): boolean {
  const childKey = runnerPathKey(child);
  const parentKey = runnerPathKey(parent);
  if (childKey === parentKey) return true;
  const prefix = parentKey.endsWith(path.sep) ? parentKey : `${parentKey}${path.sep}`;
  return childKey.startsWith(prefix);
}

/** True when either path is the other one or lives inside it (binary ↔ folder). */
function runnerPathsOverlap(a: string, b: string): boolean {
  return isSameOrInsideRunnerPath(a, b) || isSameOrInsideRunnerPath(b, a);
}

function isStrictlyInsideRunnerRoot(child: string, root: string): boolean {
  return !isSameRunnerPath(child, root) && isSameOrInsideRunnerPath(child, root);
}

/** Names of games whose compatibility profile pins one of `candidates`. */
function gamesUsingRunner(candidates: string[]): string[] {
  const names: string[] = [];
  for (const game of listGamesSummary()) {
    const custom = game.compatibility?.customRunnerPath?.trim();
    if (!custom) continue;
    if (candidates.some((candidate) => runnerPathsOverlap(custom, candidate))) {
      names.push(game.name?.trim() || game.id);
    }
  }
  return names;
}

export interface DeleteRunnerInput {
  runnerId?: string;
  path?: string;
}

/**
 * Delete one managed runner folder. Every guard runs before anything is
 * removed: the runner must be GameIndex-managed (`isDeletable`), must not be
 * the default runner, must not be pinned by any game's compatibility
 * profile, and its real path must sit strictly inside a managed runner root
 * (so a symlinked or `../`-escaping path, a system/Steam install, or a root
 * folder itself is refused). The recursive delete is async and last.
 */
export async function deleteRunner(input: DeleteRunnerInput): Promise<null> {
  const runnerId = input.runnerId?.trim() ?? "";
  const requested = input.path?.trim() ?? "";
  if (!runnerId && !requested) throw new Error("A runner path is required");

  const runners = await listRunners();
  const runner = runners.find(
    (entry) =>
      (runnerId !== "" && entry.id === runnerId) ||
      (requested !== "" &&
        (entry.path === requested ||
          entry.installDir === requested ||
          isSameRunnerPath(entry.path, requested) ||
          (entry.installDir != null && isSameRunnerPath(entry.installDir, requested)))),
  );
  if (!runner && !requested) {
    throw new Error(`Runner not found: ${runnerId}`);
  }
  if (runner && runner.isDeletable === false) {
    throw new Error(
      `"${runner.path}" is managed by Steam or the system and is not managed by GameIndex`,
    );
  }
  if (runner && requested) {
    const matchesRequested = [runner.path, runner.installDir].some(
      (candidate) => candidate && isSameRunnerPath(candidate, requested),
    );
    if (!matchesRequested) {
      throw new Error(
        `Refusing to delete "${requested}" — it does not match runner "${runner.name}"`,
      );
    }
  }

  const targetRaw = (runner?.installDir || runner?.path || requested).trim();
  if (!targetRaw) throw new Error("A runner path is required");
  const candidates = [targetRaw, runner?.path, runner?.installDir, requested].filter(
    (candidate): candidate is string => !!candidate?.trim(),
  );
  const label = runner?.name || targetRaw;

  const defaultRunnerPath = getCompatibilitySettings().defaultRunnerPath?.trim();
  if (
    defaultRunnerPath &&
    candidates.some((candidate) => runnerPathsOverlap(defaultRunnerPath, candidate))
  ) {
    throw new Error(
      `"${label}" is the default runner — choose a different default runner before deleting it`,
    );
  }

  const inUseBy = gamesUsingRunner(candidates);
  if (inUseBy.length > 0) {
    throw new Error(
      `"${label}" is assigned to ${inUseBy.join(", ")} — reassign those games to another runner before deleting it`,
    );
  }

  const target = path.resolve(targetRaw);
  const stat = await fsp.lstat(target).catch(() => null);
  if (!stat) throw new Error(`Runner folder not found: ${target}`);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to delete "${target}" — it is a symbolic link, not a runner folder`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Refusing to delete "${target}" — it is not a runner folder`);
  }

  // Lexical containment first, then the same check on real paths so a root
  // reached through a symlink (e.g. `~/.steam/root`) still works while a
  // target that resolves outside every managed root is refused.
  const realTarget = await fsp.realpath(target);
  let insideManagedRoot = false;
  for (const root of managedRunnerRoots()) {
    if (!isStrictlyInsideRunnerRoot(target, root)) continue;
    const realRoot = await fsp.realpath(root).catch(() => path.resolve(root));
    if (isStrictlyInsideRunnerRoot(realTarget, realRoot)) {
      insideManagedRoot = true;
      break;
    }
  }
  if (!insideManagedRoot) {
    throw new Error(
      `Refusing to delete "${target}" — it is outside GameIndex's runner folders; system-installed runners are not deletable`,
    );
  }

  await fsp.rm(realTarget, { recursive: true, force: true });
  return null;
}

// ── Installed-runner auto-detection ("Scan for installed runners") ──

const SCAN_ROOTS_CONCURRENCY = 4;
const SCAN_PROBE_CONCURRENCY = 4;
const SCAN_SIZE_CONCURRENCY = 3;

/** One well-known root the installed-runner scan probes. */
interface RunnerScanRoot {
  root: string;
  kindHint?: "proton" | "wine";
  deletable: boolean;
  /** Read bare `*.vdf` manifests whose `install_path` points at the tool. */
  manifests?: boolean;
  /** The root itself may be the runner (single build stored at the root). */
  includeRootItself?: boolean;
}

interface RunnerScanCandidate {
  dir: string;
  kindHint?: "proton" | "wine";
  deletable: boolean;
}

function scanPathKey(target: string): string {
  return path.resolve(target).toLowerCase();
}

async function scanRealPathKey(target: string): Promise<string> {
  try {
    return scanPathKey(await fsp.realpath(target));
  } catch {
    return scanPathKey(target);
  }
}

async function scanPathIsDirectory(target: string): Promise<boolean> {
  try {
    return (await fsp.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function scanPathExists(target: string): Promise<boolean> {
  try {
    await fsp.stat(target);
    return true;
  } catch {
    return false;
  }
}

/** Same tokens `libraryfolders.vdf` uses for each library's `path`. */
function parseSteamLibraryFolders(raw: string): string[] {
  const out: string[] = [];
  const parts = raw.split('"');
  for (let i = 1; i + 2 < parts.length; i += 2) {
    const key = parts[i];
    if (key !== "path" && !/^[0-9]+$/.test(key)) continue;
    const value = parts[i + 2].trim();
    if (
      value &&
      (path.isAbsolute(value) || value.startsWith("/") || value.startsWith("\\")) &&
      !out.includes(value)
    ) {
      out.push(value);
    }
  }
  return out;
}

async function steamLibraryRootsAsync(steamRoots: string[]): Promise<string[]> {
  const roots = [...steamRoots];
  const seen = new Set(roots.map((root) => scanPathKey(root)));
  const parsed = await mapWithConcurrency(steamRoots, SCAN_ROOTS_CONCURRENCY, async (root) => {
    try {
      const raw = await fsp.readFile(
        path.join(root, "steamapps", "libraryfolders.vdf"),
        "utf8",
      );
      return parseSteamLibraryFolders(raw);
    } catch {
      return [] as string[];
    }
  });
  for (const list of parsed) {
    for (const library of list) {
      const key = scanPathKey(library);
      if (seen.has(key)) continue;
      seen.add(key);
      roots.push(library);
    }
  }
  return roots;
}

/**
 * Every well-known Proton/Wine install root, in probe order.
 *
 * Steam `compatibilitytools.d` folders (user, Flatpak, Snap, system and
 * `STEAM_EXTRA_COMPAT_TOOLS_PATHS`), every Steam library's
 * `compatibilitytools.d` + `steamapps/common`, Lutris runners (wine and
 * proton, native/Flatpak/Snap), Heroic tools (wine and proton,
 * native/Flatpak), Bottles runners, umu's compatibility tools, GameIndex's
 * own runner folders, and `/opt` children (`wine-cachyos-opt` and friends).
 * Pure path joins — existence is decided by the async probe, so missing
 * roots cost one failed `readdir` each.
 */
async function runnerScanRoots(): Promise<RunnerScanRoot[]> {
  const home = homeDir();
  const xdgDataHome = process.env.XDG_DATA_HOME?.trim();
  const xdgData = xdgDataHome
    ? path.resolve(xdgDataHome)
    : path.join(home, ".local", "share");
  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim();
  const xdgConfig = xdgConfigHome
    ? path.resolve(xdgConfigHome)
    : path.join(home, ".config");

  const steamRoots = [
    path.join(home, ".steam", "root"),
    path.join(xdgData, "Steam"),
    path.join(home, ".steam", "steam"),
    path.join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"),
    path.join(home, ".var", "app", "com.valvesoftware.Steam", "data", "Steam"),
    path.join(home, "snap", "steam", "common", ".local", "share", "Steam"),
    "/snap/steam/common/.steam/steam",
  ];

  const roots: RunnerScanRoot[] = [];
  for (const root of steamRoots) {
    roots.push({ root: path.join(root, "compatibilitytools.d"), deletable: true, manifests: true });
  }
  for (const root of [
    "/usr/share/steam/compatibilitytools.d",
    "/usr/local/share/steam/compatibilitytools.d",
    "/usr/lib/steam/compatibilitytools.d",
    "/opt/steam/compatibilitytools.d",
  ]) {
    roots.push({ root, deletable: false, manifests: true });
  }
  for (const root of (process.env.STEAM_EXTRA_COMPAT_TOOLS_PATHS ?? "")
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)) {
    roots.push({ root, deletable: false, manifests: true });
  }
  roots.push({
    root: path.join(xdgData, "umu", "compatibilitytools.d"),
    deletable: false,
    manifests: true,
  });

  for (const library of await steamLibraryRootsAsync(steamRoots)) {
    roots.push({ root: path.join(library, "compatibilitytools.d"), deletable: false, manifests: true });
    roots.push({ root: path.join(library, "steamapps", "common"), deletable: false });
  }

  for (const base of [
    path.join(xdgData, "lutris", "runners"),
    path.join(home, ".var", "app", "net.lutris.Lutris", "data", "lutris", "runners"),
    path.join(home, ".var", "app", "net.lutris.Lutris", ".local", "share", "lutris", "runners"),
    path.join(home, "snap", "lutris", "common", ".local", "share", "lutris", "runners"),
  ]) {
    roots.push({ root: path.join(base, "wine"), kindHint: "wine", deletable: false, includeRootItself: true });
    roots.push({ root: path.join(base, "proton"), kindHint: "proton", deletable: false, includeRootItself: true });
  }

  for (const base of [
    path.join(xdgConfig, "heroic", "tools"),
    path.join(home, ".var", "app", "com.heroicgameslauncher.hgl", "config", "heroic", "tools"),
    path.join(home, ".var", "app", "com.heroicgameslauncher.hgl", ".config", "heroic", "tools"),
  ]) {
    roots.push({ root: path.join(base, "wine"), kindHint: "wine", deletable: false, includeRootItself: true });
    roots.push({ root: path.join(base, "proton"), kindHint: "proton", deletable: false, includeRootItself: true });
  }

  for (const root of [
    path.join(xdgData, "bottles", "runners"),
    path.join(home, ".var", "app", "com.usebottles.bottles", "data", "bottles", "runners"),
  ]) {
    roots.push({ root, kindHint: "wine", deletable: false, includeRootItself: true });
  }

  roots.push({
    root: path.join(home, ".local", "share", "GameIndex", "runners", "proton"),
    kindHint: "proton",
    deletable: true,
  });
  roots.push({ root: gameIndexWineRunnersDir(), kindHint: "wine", deletable: true });
  roots.push({ root: "/opt", deletable: false });

  const seen = new Set<string>();
  return roots.filter((scanRoot) => {
    const key = scanPathKey(scanRoot.root);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function collectRunnerCandidates(
  roots: RunnerScanRoot[],
): Promise<RunnerScanCandidate[]> {
  const perRoot = await mapWithConcurrency(
    roots,
    SCAN_ROOTS_CONCURRENCY,
    async (scanRoot): Promise<RunnerScanCandidate[]> => {
      const found: RunnerScanCandidate[] = [];
      const push = (dir: string): void => {
        found.push({ dir, kindHint: scanRoot.kindHint, deletable: scanRoot.deletable });
      };
      if (scanRoot.includeRootItself) push(scanRoot.root);
      let entries: Dirent[] = [];
      try {
        entries = await fsp.readdir(scanRoot.root, { withFileTypes: true });
      } catch {
        return found;
      }
      for (const entry of entries) {
        // Symlinks included: the probe stats the target, so a linked runner
        // folder counts exactly like a real one.
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          push(path.join(scanRoot.root, entry.name));
        }
      }
      if (scanRoot.manifests) {
        const manifestFiles = entries.filter(
          (entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".vdf"),
        );
        const manifestDirs = await mapWithConcurrency(
          manifestFiles,
          SCAN_PROBE_CONCURRENCY,
          async (file): Promise<string | null> => {
            try {
              const raw = await fsp.readFile(path.join(scanRoot.root, file.name), "utf8");
              const installPath = parseVdfInstallPath(raw);
              if (!installPath) return null;
              const resolved = path.isAbsolute(installPath)
                ? installPath
                : path.resolve(scanRoot.root, installPath);
              return scanPathKey(resolved) === scanPathKey(scanRoot.root) ? null : resolved;
            } catch {
              return null;
            }
          },
        );
        for (const dir of manifestDirs) {
          if (dir) push(dir);
        }
      }
      return found;
    },
  );

  const seen = new Set<string>();
  const candidates: RunnerScanCandidate[] = [];
  for (const list of perRoot) {
    for (const candidate of list) {
      const key = scanPathKey(candidate.dir);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(candidate);
    }
  }
  return candidates;
}

/** True when `dir` contains a Proton script or a Wine binary we can spawn. */
async function looksLikeRunnerDirAsync(dir: string): Promise<boolean> {
  const base = path.basename(dir).toLowerCase();
  if (
    base.startsWith("proton") ||
    base.startsWith("ge-proton") ||
    base.includes("wine") ||
    base.includes("cachyos")
  ) {
    return true;
  }
  const probes = [
    "proton",
    path.join("files", "bin", "proton"),
    path.join("bin", "wine"),
    path.join("bin", "wine64"),
    path.join("files", "bin", "wine"),
    path.join("files", "bin", "wine64"),
  ];
  const hits = await mapWithConcurrency(probes, 3, (probe) =>
    scanPathExists(path.join(dir, probe)),
  );
  return hits.some(Boolean);
}

async function scannedRunnerManifest(
  dir: string,
): Promise<{ displayName: string | null; version: string | null }> {
  for (const fileName of ["compatibilitytool.vdf", "toolmanifest.vdf"]) {
    let raw = "";
    try {
      raw = await fsp.readFile(path.join(dir, fileName), "utf8");
    } catch {
      continue;
    }
    const displayName = parseVdfValue(raw, "display_name");
    const version = /(\d+(?:\.\d+)+)/.exec(displayName ?? "")?.[1] ?? null;
    if (displayName || version) return { displayName, version };
  }
  return { displayName: null, version: null };
}

function scannedRunnerKind(name: string, isProton: boolean): string {
  const lower = name.toLowerCase();
  if (lower.includes("cachyos")) return "cachyos";
  if (lower.includes("ge-proton") || lower.includes("ge_proton")) return "ge-proton";
  return isProton ? "proton" : "wine";
}

/** Build the runner entry for one candidate, or null when it is not a runner. */
async function scannedRunnerEntry(
  candidate: RunnerScanCandidate,
): Promise<CompatibilityRunner | null> {
  const dir = candidate.dir;
  if (!(await scanPathIsDirectory(dir))) return null;
  if (!(await looksLikeRunnerDirAsync(dir))) return null;
  const baseName = path.basename(dir);
  if (!baseName) return null;
  const manifest = await scannedRunnerManifest(dir);
  const name =
    manifest.displayName?.replace(/\s*\([^)]*runtime[^)]*\)\s*$/i, "").trim() || baseName;
  const lower = name.toLowerCase();
  const isProton =
    candidate.kindHint === "proton" ||
    lower.startsWith("proton") ||
    lower.includes("ge-proton") ||
    lower.includes("cachyos") ||
    (await scanPathIsDirectory(path.join(dir, "files", "bin"))) ||
    (await scanPathExists(path.join(dir, "proton")));
  const versionMatch = /(\d+(?:\.\d+)+)/.exec(name);
  return {
    id: `runner-${dir.replace(/[\\/:]/g, "-")}`,
    name,
    path: dir,
    kind: scannedRunnerKind(name, isProton),
    version: manifest.version ?? (versionMatch ? versionMatch[1] : null),
    isProton,
    sizeBytes: null,
    isDeletable: candidate.deletable,
    installDir: dir,
  };
}

async function scanInstalledRunnersInner(): Promise<CompatibilityRunner[]> {
  // Existing detection first, untouched and in its own order: everything the
  // scan adds is appended after it, deduped by path (and by real path, so a
  // symlinked alias of an already-listed folder never duplicates it).
  const existing = await listRunners().catch(() => [] as CompatibilityRunner[]);
  if (!IS_LINUX) return existing;

  const candidates = await collectRunnerCandidates(await runnerScanRoots());
  const probed = await mapWithConcurrency(candidates, SCAN_PROBE_CONCURRENCY, (candidate) =>
    scannedRunnerEntry(candidate),
  );
  const extras = probed.filter(
    (entry): entry is CompatibilityRunner => entry !== null,
  );

  const seen = new Set<string>();
  const existingRealKeys = await mapWithConcurrency(existing, SCAN_PROBE_CONCURRENCY, (runner) =>
    scanRealPathKey(runner.path),
  );
  existing.forEach((runner, index) => {
    seen.add(existingRealKeys[index]);
    seen.add(scanPathKey(runner.path));
    if (runner.installDir) seen.add(scanPathKey(runner.installDir));
  });

  const extraRealKeys = await mapWithConcurrency(extras, SCAN_PROBE_CONCURRENCY, (entry) =>
    scanRealPathKey(entry.path),
  );
  const fresh: CompatibilityRunner[] = [];
  extras.forEach((entry, index) => {
    const normKey = scanPathKey(entry.path);
    const realKey = extraRealKeys[index];
    if (seen.has(normKey) || seen.has(realKey)) return;
    seen.add(normKey);
    seen.add(realKey);
    fresh.push(entry);
  });

  await mapWithConcurrency(fresh, SCAN_SIZE_CONCURRENCY, async (entry) => {
    try {
      const { bytes } = await dirStats(entry.path, 20_000);
      entry.sizeBytes = bytes;
    } catch {
      entry.sizeBytes = null;
    }
  });

  return [...existing, ...fresh];
}

let activeRunnerScan: Promise<CompatibilityRunner[]> | null = null;

/**
 * Auto-detect every Proton/Wine runner already installed on the system.
 *
 * Additive over `listRunners()`: that result is returned first, unchanged
 * and in its original order, with runners found only by this scan (Steam
 * compatibilitytools.d folders, Lutris runners, Heroic tools, Bottles, umu,
 * `/opt` builds — see `runnerScanRoots`) appended after it, deduped by path
 * and real path. All probing is async with bounded concurrency, and
 * overlapping calls share one in-flight scan. On non-Linux hosts this is
 * just `listRunners()` (honestly empty), never a rejection.
 */
export function scanInstalledRunners(): Promise<CompatibilityRunner[]> {
  if (!IS_LINUX) return listRunners().catch(() => [] as CompatibilityRunner[]);
  if (activeRunnerScan) return activeRunnerScan;
  const task = scanInstalledRunnersInner().finally(() => {
    activeRunnerScan = null;
  });
  activeRunnerScan = task;
  return task;
}

// ── Proton auto-update (opt-in) ──────────────────────────────────────

/**
 * Existing catalogue sources whose releases are Proton builds. Auto-update
 * only ever considers these, and only for sources the user already has an
 * installed runner from — it never fresh-installs a runner on its own.
 * (Steam-managed Proton Experimental has no catalogue source and is updated
 * by Steam itself, so it is intentionally out of scope here.)
 */
const PROTON_AUTO_UPDATE_SOURCES: string[] = Object.entries(RUNNER_SOURCES)
  .filter(([, config]) => config.targetType === "proton")
  .map(([source]) => source);

/** True when an installed runner belongs to a catalogue source. */
function runnerMatchesAutoUpdateSource(runner: CompatibilityRunner, source: string): boolean {
  if (!runner.isProton) return false;
  const haystack = `${runner.kind} ${runner.name} ${runner.path}`.toLowerCase();
  switch (source) {
    case "ge-proton":
      return haystack.includes("ge-proton") || haystack.includes("ge_proton");
    case "cachyos":
      return haystack.includes("cachyos");
    case "proton-em":
      return (
        haystack.includes("proton-em") ||
        haystack.includes("proton_em") ||
        haystack.includes("protonem")
      );
    default:
      return false;
  }
}

let protonAutoUpdateRunning = false;
let protonAutoUpdateScheduled = false;

/**
 * Check the Proton catalogue sources for a newer release than the installed
 * runner and install it through the normal runner install flow (which emits
 * `runner-install-progress`). No-ops with `enabled: false` while the
 * `autoUpdateProtonRunners` setting is off, so it installs nothing unless
 * the user opted in. Concurrent runs are deduped, as are runners already
 * being installed manually.
 */
export async function checkAndUpdateProtonRunners(
  forceRefresh = false,
): Promise<ProtonRunnerUpdateCheckResult> {
  if (!getCompatibilitySettings().autoUpdateProtonRunners) {
    return { enabled: false, results: [] };
  }
  if (protonAutoUpdateRunning) {
    return { enabled: true, results: [] };
  }
  protonAutoUpdateRunning = true;
  try {
    const installed = await listRunners().catch(() => [] as CompatibilityRunner[]);
    const results: ProtonRunnerUpdateResult[] = [];
    for (const source of PROTON_AUTO_UPDATE_SOURCES) {
      const mine = installed.filter((runner) => runnerMatchesAutoUpdateSource(runner, source));
      if (mine.length === 0) {
        results.push({ source, status: "no-installed-runner", tag: null, name: null, error: null });
        continue;
      }
      try {
        const releases = await fetchAvailableRunners(source, forceRefresh);
        const latest = releases[0];
        if (!latest || latest.isInstalled) {
          results.push({
            source,
            status: "up-to-date",
            tag: latest?.tag ?? null,
            name: latest?.name ?? null,
            error: null,
          });
          continue;
        }
        if (activeInstalls.has(latest.name)) {
          results.push({
            source,
            status: "skipped",
            tag: latest.tag,
            name: latest.name,
            error: null,
          });
          continue;
        }
        await installCompatibilityRunner({
          downloadUrl: latest.downloadUrl,
          filename: latest.filename,
          runnerName: latest.name,
          targetType: latest.targetType,
        });
        results.push({
          source,
          status: "updated",
          tag: latest.tag,
          name: latest.name,
          error: null,
        });
      } catch (error) {
        results.push({
          source,
          status: "failed",
          tag: null,
          name: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { enabled: true, results };
  } finally {
    protonAutoUpdateRunning = false;
  }
}

/**
 * Schedule the opt-in startup check shortly after boot (fire-and-forget, so
 * startup is never blocked). The scheduled run re-reads the setting, so with
 * the toggle off it returns immediately without any network or install.
 */
export function scheduleProtonRunnerAutoUpdate(): void {
  if (protonAutoUpdateScheduled) return;
  protonAutoUpdateScheduled = true;
  if (process.platform !== "linux") return;
  const timer = setTimeout(() => {
    void checkAndUpdateProtonRunners().catch((error) => {
      console.error(
        "[compat] Proton auto-update check failed:",
        error instanceof Error ? error.message : String(error),
      );
    });
  }, 15_000);
  timer.unref?.();
}
