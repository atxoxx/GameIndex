/**
 * Crash log + breadcrumb ring buffer.
 *
 * The Rust backend kept a rolling `gameindex.log` plus one file per frontend
 * crash. The Diagnostics tab reads both, so the shapes here match
 * `src/pages/settings/DiagnosticsTab.tsx` exactly.
 *
 * Everything is best-effort: a failure to write diagnostics must never throw
 * into a command handler that the UI calls on boot.
 */
import fs from "node:fs";
import path from "node:path";
import { format as utilFormat } from "node:util";
import { ensureDir, userDataPath } from "../../lib/paths";

const LOG_NAME = "gameindex.log";
const REPORT_DIR = "reports";
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_REPORTS = 25;

export interface CrashReportInfo {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: number;
}

export interface CrashLogStatus {
  dir: string;
  logPath: string;
  logSizeBytes: number;
  logModifiedAt: number;
  hasLog: boolean;
  reports: CrashReportInfo[];
}

export function crashDir(): string {
  return ensureDir(userDataPath("crashlog"));
}

function logPath(): string {
  return path.join(crashDir(), LOG_NAME);
}

function reportsDir(): string {
  return ensureDir(path.join(crashDir(), REPORT_DIR));
}

/** ISO timestamp with milliseconds, matching the Rust log lines. */
function stamp(): string {
  return new Date().toISOString();
}

function rotateIfNeeded(): void {
  try {
    const stat = fs.statSync(logPath());
    if (stat.size <= MAX_LOG_BYTES) return;
    fs.renameSync(logPath(), `${logPath()}.1`);
  } catch {
    /* no log yet */
  }
}

const REDACTED = "[REDACTED]";
const SECRET_ASSIGNMENT =
  /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization|apikey)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s&,;"']+)/gi;
const SECRET_QUERY_PARAM =
  /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|key|apikey)=)([^&\s]+)/gi;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9\-._~+/]+={0,2}/gi;

/** Strip credential-shaped substrings before anything is persisted/exported. */
export function redactSecrets(text: string): string {
  return text
    .replace(BEARER_TOKEN, `Bearer ${REDACTED}`)
    .replace(SECRET_QUERY_PARAM, `$1${REDACTED}`)
    .replace(SECRET_ASSIGNMENT, `$1${REDACTED}`);
}

export function redactDiagnosticText(value: unknown): string {
  return redactSecrets(String(value ?? ""));
}

/** Strip the query string (and any fragment) from a URL for safe logging. */
export function stripUrlQuery(value: unknown): string {
  const raw = String(value ?? "");
  try {
    const parsed = new URL(raw);
    parsed.search = "";
    parsed.hash = "";
    return redactSecrets(parsed.toString());
  } catch {
    return redactSecrets(raw.split(/[?#]/)[0]);
  }
}

/** Redact secrets and drop URL query strings from free-form error text. */
export function redactErrorText(value: unknown): string {
  return redactSecrets(String(value ?? "")).replace(
    /\bhttps?:\/\/[^\s"'<>]+/gi,
    (match) => stripUrlQuery(match),
  );
}

let consoleCaptureInstalled = false;
let originalConsoleError: typeof console.error | null = null;

/** Raw append with no console fallback (safe to call from a wrapped console). */
function appendLineRaw(line: string): void {
  try {
    rotateIfNeeded();
    fs.appendFileSync(logPath(), `${redactSecrets(line)}\n`, "utf8");
  } catch {
    /* the tee must never recurse into itself */
  }
}

export function appendLine(line: string): void {
  try {
    appendLineRaw(line);
  } catch (error) {
    if (originalConsoleError) originalConsoleError("[crashlog] append failed:", error);
    else console.error("[crashlog] append failed:", error);
  }
}

export function recordBreadcrumb(area: unknown, message: unknown): void {
  const tag = typeof area === "string" && area ? area : "app";
  appendLine(`[${stamp()}] [breadcrumb:${tag}] ${redactDiagnosticText(message)}`);
}

function safeReportName(value: unknown): string {
  const base = path.basename(String(value ?? ""));
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned : `crash-${Date.now()}.txt`;
}

function pruneReports(): void {
  try {
    const files = fs
      .readdirSync(reportsDir())
      .filter((name) => name.endsWith(".txt"))
      .map((name) => {
        const full = path.join(reportsDir(), name);
        return { name, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const stale of files.slice(MAX_REPORTS)) {
      fs.rmSync(path.join(reportsDir(), stale.name), { force: true });
    }
  } catch {
    /* ignore */
  }
}

export interface CrashRecordInput {
  kind?: string;
  message: string;
  stack?: string | null;
  componentStack?: string | null;
  extra?: string | null;
  context?: string | null;
  [key: string]: unknown;
}

/** Persist one frontend crash report and return its file name. */
export function recordCrash(input: CrashRecordInput): string {
  const now = new Date();
  const name = `crash-${now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+$/, "")}-${Math.random().toString(36).slice(2, 7)}.txt`;
  const lines = [
    "GameIndex crash report",
    `time: ${now.toISOString()}`,
    `kind: ${redactDiagnosticText(input.kind ?? "unknown")}`,
    `message: ${redactDiagnosticText(input.message)}`,
    input.componentStack ? `componentStack:\n${redactDiagnosticText(input.componentStack)}` : "",
    input.stack ? `stack:\n${redactDiagnosticText(input.stack)}` : "",
    input.extra ? `extra:\n${redactDiagnosticText(input.extra)}` : "",
    input.context ? `context:\n${redactDiagnosticText(input.context)}` : "",
  ].filter(Boolean);
  try {
    fs.writeFileSync(path.join(reportsDir(), name), `${lines.join("\n")}\n`, "utf8");
    appendLine(`[${stamp()}] [crash:${input.kind ?? "unknown"}] ${input.message}`);
    pruneReports();
  } catch (error) {
    console.error("[crashlog] failed to write report:", error);
  }
  return name;
}

export function readCrashLog(name?: unknown): string {
  const file = typeof name === "string" && name.trim()
    ? path.join(reportsDir(), safeReportName(name))
    : logPath();
  try {
    // Redact on export too: pre-redaction logs/reports may still hold secrets.
    return redactSecrets(fs.readFileSync(file, "utf8"));
  } catch {
    return "";
  }
}

export function clearCrashLog(): void {
  try {
    fs.writeFileSync(logPath(), "", "utf8");
  } catch (error) {
    console.error("[crashlog] failed to clear log:", error);
  }
}

export function deleteCrashReport(name: unknown): boolean {
  const file = path.join(reportsDir(), safeReportName(name));
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function crashLogStatus(): CrashLogStatus {
  const log = logPath();
  let size = 0;
  let modified = 0;
  try {
    const stat = fs.statSync(log);
    size = stat.size;
    modified = stat.mtimeMs;
  } catch {
    /* no log */
  }

  const reports: CrashReportInfo[] = [];
  try {
    for (const name of fs.readdirSync(reportsDir())) {
      if (!name.endsWith(".txt")) continue;
      const full = path.join(reportsDir(), name);
      try {
        const stat = fs.statSync(full);
        reports.push({
          name,
          path: full,
          sizeBytes: stat.size,
          modifiedAt: stat.mtimeMs,
        });
      } catch {
        /* vanished mid-scan */
      }
    }
  } catch {
    /* no reports yet */
  }

  return {
    dir: crashDir(),
    logPath: log,
    logSizeBytes: size,
    logModifiedAt: modified,
    hasLog: size > 0,
    reports: reports.sort((a, b) => b.modifiedAt - a.modifiedAt),
  };
}

// ── Console tee + process crash handlers ────────────────────────────────────
// Installed once at boot from index.ts. The tee keeps the original console
// behaviour (dev terminals still see everything) and mirrors each line into
// the rotating log file through `appendLineRaw`, so a failed append can never
// recurse through the wrapped console.

const MAX_TEE_LINE = 8 * 1024;

/** Tee console.log/warn/error into the rotating log file (idempotent). */
export function installConsoleCapture(): void {
  if (consoleCaptureInstalled) return;
  consoleCaptureInstalled = true;
  originalConsoleError = console.error.bind(console);
  const levels = ["log", "warn", "error"] as const;
  for (const level of levels) {
    const original = console[level].bind(console) as (...args: unknown[]) => void;
    const wrapped = (...args: unknown[]): void => {
      try {
        const line = utilFormat(...args);
        appendLineRaw(
          `[${stamp()}] [console:${level}] ${line.length > MAX_TEE_LINE ? `${line.slice(0, MAX_TEE_LINE)}…` : line}`,
        );
      } catch {
        /* logging must never break the caller */
      }
      original(...args);
    };
    (console as unknown as Record<string, (...args: unknown[]) => void>)[level] = wrapped;
  }
}

export function isConsoleCaptureInstalled(): boolean {
  return consoleCaptureInstalled;
}

let processHandlersInstalled = false;

function describeUnknown(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) return { message: error.message, stack: error.stack };
  return { message: String(error) };
}

/**
 * Log unhandled rejections / uncaught exceptions (redacted) without exiting.
 * The main process keeps running: a stray plugin/download rejection must not
 * take the whole library down with it. State corruption the handlers cannot
 * see still surfaces through the ordinary command error path.
 */
export function installProcessCrashHandlers(): void {
  if (processHandlersInstalled) return;
  processHandlersInstalled = true;
  process.on("unhandledRejection", (reason) => {
    const { message, stack } = describeUnknown(reason);
    try {
      recordCrash({
        kind: "unhandled-rejection",
        message: redactErrorText(message),
        stack: stack ? redactErrorText(stack) : undefined,
      });
    } catch {
      appendLineRaw(`[${stamp()}] [unhandledRejection] ${redactErrorText(message)}`);
    }
  });
  process.on("uncaughtException", (error) => {
    const { message, stack } = describeUnknown(error);
    try {
      recordCrash({
        kind: "uncaught-exception",
        message: redactErrorText(message),
        stack: stack ? redactErrorText(stack) : undefined,
      });
      recordBreadcrumb(
        "process",
        `uncaughtException kept alive (state may be inconsistent): ${redactErrorText(message)}`,
      );
    } catch {
      appendLineRaw(`[${stamp()}] [uncaughtException] ${redactErrorText(message)}`);
    }
    // Deliberately no process.exit(): the log + report above are the record,
    // and the next command surfaces any real corruption as a typed error.
  });
}
