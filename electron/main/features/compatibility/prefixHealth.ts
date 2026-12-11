/**
 * Wine prefix health check + repair.
 *
 * `checkPrefixHealth` is read-only: it stats/reads the registry heads and
 * `drive_c` layout of one prefix (flat Wine layout or Proton `pfx/` layout),
 * detects the declared architecture from `system.reg`, and compares it with
 * the runner that would be used. Problems come back in plain words so the
 * Settings UI can show them verbatim.
 *
 * `repairPrefix` is the only writing operation, and it never deletes prefix
 * contents: it re-runs the runner's own `wineboot --update`, which is Wine's
 * supported "finish/update this prefix" step. Output is captured (capped),
 * the run is headless (no window is opened on purpose) and bounded by a
 * timeout. After the run the prefix is checked again and the before/after
 * reports are returned together.
 */
import { spawn } from "node:child_process";
import { constants as fsConstants, type Stats } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  IS_LINUX,
  commandAvailable,
  linuxOnlyError,
  resolveRunnerToolPath,
  systemWineBinary,
} from "./platform";
import { getCompatibilitySettings } from "./settings";

export type PrefixHealthStatus = "healthy" | "needs_attention" | "broken";
export type PrefixCheckStatus = "ok" | "warning" | "error";

export interface PrefixHealthCheck {
  id: string;
  label: string;
  status: PrefixCheckStatus;
  detail: string;
}

export interface PrefixHealthReport {
  prefixPath: string;
  status: PrefixHealthStatus;
  /** "proton" when the prefix lives under `<prefix>/pfx`, otherwise "wine". */
  layout: "proton" | "wine";
  /** Declared in `system.reg` (`#arch=`), or null when it cannot be told. */
  arch: "win64" | "win32" | null;
  isProton: boolean;
  /** Runner that was evaluated (explicit → settings default → system Wine). */
  runnerPath: string | null;
  /** `wineboot` binary found next to the runner, when one exists. */
  winebootPath: string | null;
  repairable: boolean;
  checkedAt: number;
  checks: PrefixHealthCheck[];
}

export interface PrefixRepairResult {
  prefixPath: string;
  /** True when `wineboot --update` exited 0 within the timeout. */
  success: boolean;
  timedOut: boolean;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  runnerPath: string | null;
  winebootPath: string | null;
  /** Display form of the command that ran (env assignments included). */
  command: string;
  /** Combined stdout+stderr, tail-capped; see `outputTruncated`. */
  output: string;
  outputTruncated: boolean;
  before: PrefixHealthReport;
  after: PrefixHealthReport;
}

export const PREFIX_REPAIR_TIMEOUT_MS = 120_000;
const OUTPUT_CAP_CHARS = 32_768;
const READ_HEAD_BYTES = 8_192;

const repairsInFlight = new Set<string>();

// ── Small async fs helpers ───────────────────────────────────────────

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await fsp.stat(target);
  } catch {
    return null;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  return (await statOrNull(target))?.isDirectory() ?? false;
}

async function isFile(target: string): Promise<boolean> {
  return (await statOrNull(target))?.isFile() ?? false;
}

async function readHead(target: string, maxBytes = READ_HEAD_BYTES): Promise<string> {
  const handle = await fsp.open(target, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

function isBareCommand(candidate: string): boolean {
  return !path.isAbsolute(candidate) && !candidate.includes(path.sep) && !candidate.includes("/");
}

// ── Layout + runner resolution ───────────────────────────────────────

interface PrefixLayout {
  layout: "proton" | "wine";
  /** Directory Wine actually uses as WINEPREFIX (`<prefix>/pfx` for Proton). */
  root: string;
}

async function detectLayout(prefixPath: string): Promise<PrefixLayout> {
  const pfxRoot = path.join(prefixPath, "pfx");
  if (
    (await isDirectory(path.join(pfxRoot, "drive_c"))) ||
    (await isFile(path.join(pfxRoot, "system.reg")))
  ) {
    return { layout: "proton", root: pfxRoot };
  }
  return { layout: "wine", root: prefixPath };
}

interface RunnerResolution {
  requested: string | null;
  resolved: string | null;
  exists: boolean;
  isProton: boolean;
  winebootPath: string | null;
}

async function findWineboot(resolved: string, requested: string | null): Promise<string | null> {
  const candidates: string[] = [];
  if (path.isAbsolute(resolved)) {
    const dir = path.dirname(resolved);
    candidates.push(
      path.join(dir, "wineboot"),
      path.join(dir, "wineboot64"),
      // Proton script at `<root>/proton` keeps Wine under `files/bin`.
      path.join(dir, "files", "bin", "wineboot"),
      path.join(dir, "bin", "wineboot"),
      // Proton script at `<root>/files/bin/proton` (or bin/proton) → sibling tree.
      path.join(dir, "..", "bin", "wineboot"),
      path.join(dir, "..", "..", "files", "bin", "wineboot"),
    );
  } else if (isBareCommand(resolved)) {
    const systemWine = systemWineBinary();
    if (systemWine) candidates.push(path.join(path.dirname(systemWine), "wineboot"));
  }
  if (requested && path.isAbsolute(requested)) {
    candidates.push(
      path.join(requested, "wineboot"),
      path.join(requested, "bin", "wineboot"),
      path.join(requested, "files", "bin", "wineboot"),
    );
  }
  for (const candidate of candidates) {
    if (await isFile(path.resolve(candidate))) return path.resolve(candidate);
  }
  return commandAvailable("wineboot") ? "wineboot" : null;
}

async function resolveRunner(requestedRaw: string | null): Promise<RunnerResolution> {
  const settings = getCompatibilitySettings();
  const requested =
    requestedRaw?.trim() || settings.defaultRunnerPath?.trim() || null;

  let resolved: string | null = null;
  if (requested) {
    resolved = resolveRunnerToolPath(requested);
  } else {
    // No configured runner: the system Wine binary (if any) is what a launch
    // would fall back to, so that is what the health check evaluates.
    resolved = systemWineBinary();
  }
  if (!resolved) {
    return { requested, resolved: null, exists: false, isProton: false, winebootPath: null };
  }

  const exists = isBareCommand(resolved)
    ? commandAvailable(resolved)
    : (await statOrNull(resolved)) !== null;

  let isProton = path.basename(resolved).toLowerCase() === "proton";
  if (!isProton) {
    const folder = (await isDirectory(resolved)) ? resolved : path.dirname(resolved);
    isProton = await isFile(path.join(folder, "proton"));
  }

  const winebootPath = exists ? await findWineboot(resolved, requested) : null;
  return { requested, resolved, exists, isProton, winebootPath };
}

/** Sibling `wine64` next to a Wine binary, when its folder is known. */
async function siblingWine64(resolved: string): Promise<boolean> {
  if (path.basename(resolved).toLowerCase().replace(/\.exe$/i, "") !== "wine") return false;
  let dir: string | null = null;
  if (path.isAbsolute(resolved)) dir = path.dirname(resolved);
  else if (isBareCommand(resolved)) {
    const systemWine = systemWineBinary();
    if (systemWine) dir = path.dirname(systemWine);
  }
  if (!dir) return false;
  return isFile(path.join(dir, "wine64")) || isFile(path.join(dir, "wine64.exe"));
}

// ── Individual checks ────────────────────────────────────────────────

interface RegistryResult {
  check: PrefixHealthCheck;
  arch: "win64" | "win32" | null;
  present: boolean;
}

async function checkRegistryFile(
  root: string,
  filename: "system.reg" | "user.reg",
  missingStatus: PrefixCheckStatus,
): Promise<RegistryResult> {
  const label = filename === "system.reg" ? "System registry (system.reg)" : "User registry (user.reg)";
  const filePath = path.join(root, filename);
  const stat = await statOrNull(filePath);
  if (!stat) {
    return {
      arch: null,
      present: false,
      check: {
        id: filename === "system.reg" ? "system_reg" : "user_reg",
        label,
        status: missingStatus,
        detail:
          filename === "system.reg"
            ? "Missing — Wine has no system settings for this prefix and will refuse to start properly. Repair (wineboot) recreates it."
            : "Missing — per-user settings are gone. Repair (wineboot) recreates the file; saved preferences in it cannot be recovered.",
      },
    };
  }
  if (!stat.isFile()) {
    return {
      arch: null,
      present: false,
      check: {
        id: filename === "system.reg" ? "system_reg" : "user_reg",
        label,
        status: "error",
        detail: `There is a folder where ${filename} should be — Wine cannot use this prefix until it is moved aside. Repair will not delete it.`,
      },
    };
  }
  const id = filename === "system.reg" ? "system_reg" : "user_reg";
  if (stat.size === 0) {
    return {
      arch: null,
      present: true,
      check: {
        id,
        label,
        status: filename === "system.reg" ? "error" : "warning",
        detail: `The file is empty (0 bytes), so Wine will treat it as corrupt. Repair (wineboot) rewrites it.`,
      },
    };
  }
  let head = "";
  try {
    head = await readHead(filePath);
  } catch {
    return {
      arch: null,
      present: true,
      check: {
        id,
        label,
        status: "warning",
        detail: "Found, but it could not be read (permissions?) — Wine may fail to load it.",
      },
    };
  }
  const archMatch = /#arch=(win32|win64)/i.exec(head);
  const arch = archMatch ? (archMatch[1].toLowerCase() as "win64" | "win32") : null;
  if (!head.trimStart().startsWith("WINE REGISTRY")) {
    return {
      arch,
      present: true,
      check: {
        id,
        label,
        status: "warning",
        detail:
          "Does not start with the usual “WINE REGISTRY” header — the file may be truncated or corrupt, and Wine may ignore parts of it.",
      },
    };
  }
  return {
    arch,
    present: true,
    check: {
      id,
      label,
      status: "ok",
      detail: arch
        ? `Present and readable (${filename}, architecture ${arch}).`
        : `Present and readable (${filename}).`,
    },
  };
}

async function checkDosdevices(root: string): Promise<PrefixHealthCheck> {
  const linkPath = path.join(root, "dosdevices", "c:");
  let linkExists = true;
  try {
    await fsp.lstat(linkPath);
  } catch {
    linkExists = false;
  }
  if (!linkExists) {
    return {
      id: "dosdevices_c",
      label: "Drive C mapping (dosdevices)",
      status: "warning",
      detail:
        "No dosdevices/c: mapping — Windows programs would not see a C: drive. Repair (wineboot) recreates it.",
    };
  }
  if (!(await isDirectory(linkPath))) {
    return {
      id: "dosdevices_c",
      label: "Drive C mapping (dosdevices)",
      status: "warning",
      detail:
        "The dosdevices/c: link points at a folder that no longer exists. Repair (wineboot) recreates the mapping.",
    };
  }
  return {
    id: "dosdevices_c",
    label: "Drive C mapping (dosdevices)",
    status: "ok",
    detail: "Drive C is mapped (dosdevices/c:).",
  };
}

// ── Health check (read-only) ─────────────────────────────────────────

export async function checkPrefixHealth(
  prefixPathRaw: string,
  runnerPathRaw: string | null = null,
): Promise<PrefixHealthReport> {
  const prefixPath = prefixPathRaw?.trim() ?? "";
  if (!prefixPath) throw new Error("A prefix path is required");

  const checkedAt = Date.now();
  const runner = await resolveRunner(runnerPathRaw);
  const { layout, root } = await detectLayout(prefixPath);
  const checks: PrefixHealthCheck[] = [];

  const base = {
    prefixPath,
    layout,
    isProton: layout === "proton",
    runnerPath: runner.resolved,
    winebootPath: runner.winebootPath,
    checkedAt,
  };

  if (!(await isDirectory(prefixPath))) {
    return {
      ...base,
      status: "broken",
      arch: null,
      repairable: false,
      checks: [
        {
          id: "prefix_exists",
          label: "Prefix folder",
          status: "error",
          detail: `Folder not found: ${prefixPath}. It may have been moved or deleted — nothing can be checked or repaired.`,
        },
      ],
    };
  }

  checks.push({
    id: "prefix_exists",
    label: "Prefix folder",
    status: "ok",
    detail:
      layout === "proton"
        ? "Found. This is a Proton prefix (settings live under pfx/)."
        : "Found. This is a plain Wine prefix.",
  });

  const systemReg = await checkRegistryFile(root, "system.reg", "error");
  checks.push(systemReg.check);
  const userReg = await checkRegistryFile(root, "user.reg", "warning");
  checks.push(userReg.check);
  const arch = systemReg.arch;

  // drive_c layout
  const driveC = path.join(root, "drive_c");
  const driveCStat = await statOrNull(driveC);
  if (!driveCStat?.isDirectory()) {
    checks.push({
      id: "drive_c",
      label: "Drive C (drive_c)",
      status: "error",
      detail:
        "No drive_c folder — this does not look like a Wine prefix yet. Repair (wineboot) creates the standard layout.",
    });
  } else {
    checks.push({
      id: "drive_c",
      label: "Drive C (drive_c)",
      status: "ok",
      detail: "drive_c folder is present.",
    });
    checks.push(
      (await isDirectory(path.join(driveC, "windows")))
        ? {
            id: "drive_c_windows",
            label: "Windows folder (drive_c/windows)",
            status: "ok" as const,
            detail: "drive_c/windows is present — Wine setup has run here before.",
          }
        : {
            id: "drive_c_windows",
            label: "Windows folder (drive_c/windows)",
            status: "warning" as const,
            detail:
              "Missing — Wine setup (wineboot) has not run or was interrupted. Repair runs it now.",
          },
    );
    checks.push(
      (await isDirectory(path.join(driveC, "users")))
        ? {
            id: "drive_c_users",
            label: "Users folder (drive_c/users)",
            status: "ok" as const,
            detail: "drive_c/users is present.",
          }
        : {
            id: "drive_c_users",
            label: "Users folder (drive_c/users)",
            status: "warning" as const,
            detail: "Missing — no Windows user profile has been created yet. Repair (wineboot) creates one.",
          },
    );
  }

  checks.push(await checkDosdevices(root));

  checks.push(
    (await isFile(path.join(root, ".update-timestamp")))
      ? {
          id: "wineboot_initialized",
          label: "Wine setup finished",
          status: "ok" as const,
          detail: "Wine setup completed at least once (.update-timestamp present).",
        }
      : {
          id: "wineboot_initialized",
          label: "Wine setup finished",
          status: "warning" as const,
          detail:
            "Wine setup has not finished here yet (no .update-timestamp). The next game launch would run it in the foreground; Repair runs it now, headless.",
        },
  );

  let writable = true;
  try {
    await fsp.access(root, fsConstants.W_OK);
  } catch {
    writable = false;
  }
  checks.push({
    id: "prefix_writable",
    label: "Folder writable",
    status: writable ? "ok" : "warning",
    detail: writable
      ? "Wine can write to this prefix folder."
      : "This prefix folder is not writable — wineboot repair (and any game) will fail until the folder permissions are fixed.",
  });

  checks.push({
    id: "architecture",
    label: "Architecture (32/64-bit)",
    status: arch ? "ok" : "warning",
    detail: arch
      ? `This is a ${arch} prefix (from system.reg). The architecture is fixed when a prefix is created and cannot be changed in place.`
      : "Could not tell whether this prefix is 32-bit or 64-bit from system.reg (no #arch= line). Repair assumes 64-bit, as Proton and modern Wine prefixes are.",
  });

  // Runner presence
  if (!runner.resolved) {
    checks.push({
      id: "runner",
      label: "Runner",
      status: "warning",
      detail:
        "No runner is configured and no system Wine was found on PATH. Install/select a Wine or Proton runner before repairing — repair has nothing to run wineboot with.",
    });
  } else if (!runner.exists) {
    checks.push({
      id: "runner",
      label: "Runner",
      status: "error",
      detail: `Runner not found: ${runner.resolved}. Point Settings → Compatibility at an installed Wine/Proton runner, then check again.`,
    });
  } else {
    checks.push({
      id: "runner",
      label: "Runner",
      status: "ok",
      detail: `Runner found: ${runner.resolved}${runner.isProton ? " (Proton)" : ""}.`,
    });
    if (!runner.winebootPath) {
      checks.push({
        id: "wineboot_binary",
        label: "wineboot binary",
        status: "warning",
        detail:
          "No wineboot binary was found next to this runner (" +
          runner.resolved +
          "), so Repair cannot run. A complete Wine/Proton install ships one.",
      });
    }
  }

  // Runner vs architecture
  if (runner.exists && runner.resolved && arch) {
    const binaryBase = path
      .basename(runner.resolved)
      .toLowerCase()
      .replace(/\.exe$/i, "");
    if (binaryBase === "wine64" && arch === "win32") {
      checks.push({
        id: "runner_architecture",
        label: "Runner vs architecture",
        status: "warning",
        detail:
          "Mismatch: this is a 32-bit prefix, but the selected runner is the 64-bit wine64 binary. 32-bit prefixes normally need the regular (32-bit-capable) wine binary — repair may fail.",
      });
    } else if (
      binaryBase === "wine" &&
      arch === "win64" &&
      !runner.isProton &&
      !(await siblingWine64(runner.resolved))
    ) {
      checks.push({
        id: "runner_architecture",
        label: "Runner vs architecture",
        status: "warning",
        detail:
          "This runner looks 32-bit only (a wine binary with no wine64 beside it), but the prefix is 64-bit. A 64-bit prefix normally needs wine64 or a combined wine binary — repair may fail or stop halfway.",
      });
    } else {
      checks.push({
        id: "runner_architecture",
        label: "Runner vs architecture",
        status: "ok",
        detail: `The runner can handle a ${arch} prefix.`,
      });
    }
  }

  // Runner vs layout
  if (runner.exists && runner.resolved) {
    if (runner.isProton && layout === "wine") {
      checks.push({
        id: "runner_layout",
        label: "Runner vs prefix type",
        status: "warning",
        detail:
          "A Proton runner is selected, but this is a plain Wine prefix (no pfx/ folder). Repair uses Proton's bundled wineboot directly on this folder, so no nested pfx/ folder is created — but day-to-day launches should use a Wine runner for this prefix.",
      });
    } else if (!runner.isProton && layout === "proton") {
      checks.push({
        id: "runner_layout",
        label: "Runner vs prefix type",
        status: "warning",
        detail:
          "A plain Wine runner is selected for a Proton prefix. Repair can still update the pfx/ folder with wineboot, but Proton may re-apply its own setup (and version tracking) on the next Proton launch.",
      });
    } else {
      checks.push({
        id: "runner_layout",
        label: "Runner vs prefix type",
        status: "ok",
        detail:
          layout === "proton"
            ? "Proton runner matched with a Proton prefix."
            : "Wine runner matched with a Wine prefix.",
      },
    );
  }

  const hasError = checks.some((check) => check.status === "error");
  const hasWarning = checks.some((check) => check.status === "warning");
  return {
    ...base,
    status: hasError ? "broken" : hasWarning ? "needs_attention" : "healthy",
    arch,
    repairable: Boolean(runner.exists && runner.winebootPath),
    checks,
  };
}

// ── Repair (explicit user action only) ───────────────────────────────

/**
 * Re-run `wineboot --update` with the runner's wineboot binary.
 *
 * Non-destructive by construction: `--update` only (re)initializes standard
 * Wine files and registry entries; this function never deletes anything and
 * refuses unsafe targets (filesystem root, the home folder). Captured output
 * is tail-capped and the child is terminated at `timeoutMs`.
 */
export async function repairPrefix(
  prefixPathRaw: string,
  runnerPathRaw: string | null = null,
  timeoutMsRaw: number | undefined = PREFIX_REPAIR_TIMEOUT_MS,
): Promise<PrefixRepairResult> {
  if (!IS_LINUX) throw linuxOnlyError("Repairing a Wine prefix");
  const prefixPath = prefixPathRaw?.trim() ?? "";
  if (!prefixPath) throw new Error("A prefix path is required");

  const guardKey = path.resolve(prefixPath);
  if (repairsInFlight.has(guardKey)) {
    throw new Error("A repair is already running for this prefix — wait for it to finish.");
  }
  repairsInFlight.add(guardKey);

  const timeoutMs =
    Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0
      ? Math.min(Math.max(timeoutMsRaw, 5_000), 10 * 60 * 1000)
      : PREFIX_REPAIR_TIMEOUT_MS;

  try {
    const before = await checkPrefixHealth(prefixPath, runnerPathRaw);
    const existsCheck = before.checks.find((check) => check.id === "prefix_exists");
    if (existsCheck?.status === "error") {
      throw new Error(`Prefix folder not found: ${prefixPath}. Nothing was changed.`);
    }
    if (!before.winebootPath || !before.runnerPath) {
      throw new Error(
        "No wineboot binary was found for the selected runner, so repair cannot run. Install/select a complete Wine or Proton runner in Settings → Compatibility. Nothing was changed.",
      );
    }

    const winePrefix = before.layout === "proton" ? path.join(prefixPath, "pfx") : prefixPath;
    const resolvedTarget = path.resolve(winePrefix);
    const forbidden = new Set([
      path.resolve(path.parse(resolvedTarget).root),
      path.resolve(os.homedir()),
    ]);
    if (forbidden.has(resolvedTarget)) {
      throw new Error(`Refusing to run wineboot on "${resolvedTarget}" — that is a shared system folder.`);
    }

    const arch = before.arch ?? "win64";
    const settings = getCompatibilitySettings();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WINEPREFIX: winePrefix,
      WINEARCH: arch,
      WINEDEBUG: settings.wineDebug?.trim() || "-all",
    };
    if (before.layout === "proton") env.STEAM_COMPAT_DATA_PATH = prefixPath;

    const command = `WINEPREFIX=${winePrefix} WINEARCH=${arch} ${before.winebootPath} --update`;
    const startedAt = Date.now();

    const run = await new Promise<{
      exitCode: number | null;
      signal: string | null;
      timedOut: boolean;
      output: string;
      outputTruncated: boolean;
    }>((resolveRun) => {
      const chunks: string[] = [];
      let capturedChars = 0;
      let timedOut = false;
      let settled = false;

      const child = spawn(before.winebootPath as string, ["--update"], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const killTimer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, timeoutMs);
      const forceTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, timeoutMs + 5_000);
      const clearTimers = (): void => {
        clearTimeout(killTimer);
        clearTimeout(forceTimer);
      };

      const finish = (result: {
        exitCode: number | null;
        signal: string | null;
      }): void => {
        if (settled) return;
        settled = true;
        clearTimers();
        const joined = chunks.join("");
        resolveRun({
          ...result,
          timedOut,
          output: joined,
          outputTruncated: capturedChars > joined.length,
        });
      };

      const onData = (data: Buffer): void => {
        const text = data.toString("utf8");
        capturedChars += text.length;
        chunks.push(text);
        // Keep only the tail so a chatty wineboot cannot grow memory without bound.
        let joinedLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        while (joinedLength > OUTPUT_CAP_CHARS && chunks.length > 1) {
          joinedLength -= (chunks.shift() as string).length;
        }
        if (joinedLength > OUTPUT_CAP_CHARS) {
          chunks[0] = (chunks[0] ?? "").slice(-OUTPUT_CAP_CHARS);
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);

      child.on("error", (error) => {
        chunks.push(`\n[GameIndex] Failed to start wineboot: ${error.message}\n`);
        finish({ exitCode: null, signal: null });
      });
      child.on("close", (code, signal) => {
        finish({ exitCode: code, signal: signal ?? null });
      });
    });

    const durationMs = Date.now() - startedAt;
    const after = await checkPrefixHealth(prefixPath, runnerPathRaw);

    return {
      prefixPath,
      success: !run.timedOut && run.exitCode === 0,
      timedOut: run.timedOut,
      exitCode: run.exitCode,
      signal: run.signal,
      durationMs,
      runnerPath: before.runnerPath,
      winebootPath: before.winebootPath,
      command,
      output: run.output.trim() ? run.output : "(wineboot produced no output)",
      outputTruncated: run.outputTruncated,
      before,
      after,
    };
  } finally {
    repairsInFlight.delete(guardKey);
  }
}
