/**
 * Handheld / SteamOS host detection.
 *
 * The renderer only has a user agent to go on, which is unreliable inside an
 * Electron/Chromium shell (stock Linux builds report a generic desktop UA).
 * This probe runs once in the main process and reports the signals the OS
 * actually exposes:
 *
 *  • **Linux** — `/etc/os-release` (SteamOS) and the DMI product/vendor files
 *    used by the Deck, ROG Ally and Legion Go.
 *  • **Windows** — `Win32_ComputerSystem` through PowerShell/CIM, matching the
 *    same model list (1080p Windows handhelds).
 *
 * Every read is best-effort: missing files, blocked commands or malformed
 * payloads degrade to `{ isHandheld: false, reason: "none" }` and never throw.
 * The answer cannot change during a normal run, so it is cached.
 *
 * The Windows probe is asynchronous: `HandheldModeBridge` asks for it once at
 * boot, and a synchronous CIM query there would block the main thread (window
 * messages, IPC and the first paint) for the whole probe.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";

export interface HandheldHostInfo {
  isHandheld: boolean;
  reason: "steamos" | "dmi" | "windows-model" | "none";
  vendor: string | null;
  model: string | null;
}

/**
 * Model tokens that identify a handheld PC. Matching is case-insensitive and
 * substring-based so firmware suffixes (`RC71L_RC71L`, `83E1`) still match.
 * Add a new row here when another handheld should be auto-detected.
 */
export const HANDHELD_MODEL_MATCHERS: readonly string[] = [
  "jupiter", // Valve Steam Deck (LCD, DMI product_name)
  "galileo", // Valve Steam Deck OLED (DMI product_name)
  "rc71l", // ASUS ROG Ally
  "rog ally", // ASUS ROG Ally (marketing name in Win32_ComputerSystem.Model)
  "83e1", // Lenovo Legion Go (machine type)
  "legion go", // Lenovo Legion Go (marketing name)
];

const DMI_ROOT = "/sys/devices/virtual/dmi/id";

let cached: HandheldHostInfo | null = null;
/** Shared in-flight probe so concurrent callers spawn one helper, not N. */
let inFlight: Promise<HandheldHostInfo> | null = null;

function none(): HandheldHostInfo {
  return { isHandheld: false, reason: "none", vendor: null, model: null };
}

function clean(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readFirstLine(file: string): string | null {
  return clean(readText(file)?.split(/\r?\n/)[0] ?? null);
}

function run(command: string, args: string[], timeout = 3000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        encoding: "utf8",
        timeout,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => {
        resolve(!error && stdout.length > 0 ? stdout : null);
      },
    );
  });
}

/**
 * Pure model matcher shared with tests: no filesystem or process access.
 * Returns true when the vendor/product pair names a known handheld.
 */
export function matchHandheldModel(
  vendor: string | null,
  model: string | null,
): boolean {
  const haystack = `${vendor ?? ""} ${model ?? ""}`.toLowerCase();
  if (haystack.trim().length === 0) return false;
  return HANDHELD_MODEL_MATCHERS.some((token) => haystack.includes(token));
}

// ── Linux ────────────────────────────────────────────────────────────

interface OsRelease {
  id: string;
  idLike: string[];
  name: string;
}

function parseOsRelease(text: string): OsRelease {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    const value = match[2].replace(/^["']|["']$/g, "");
    fields.set(match[1], value);
  }
  const list = (fields.get("ID_LIKE") ?? "").toLowerCase().split(/\s+/);
  return {
    id: (fields.get("ID") ?? "").toLowerCase(),
    idLike: list.filter((entry) => entry.length > 0),
    name: (fields.get("NAME") ?? "").toLowerCase(),
  };
}

function isSteamOs(release: OsRelease): boolean {
  return (
    release.id === "steamos" ||
    release.idLike.includes("steamos") ||
    release.name.includes("steamos")
  );
}

function linuxHostInfo(): HandheldHostInfo {
  const release = parseOsRelease(readText("/etc/os-release") ?? "");
  const model = readFirstLine(`${DMI_ROOT}/product_name`);
  const vendor =
    readFirstLine(`${DMI_ROOT}/sys_vendor`) ??
    readFirstLine(`${DMI_ROOT}/board_vendor`);

  if (isSteamOs(release)) {
    return { isHandheld: true, reason: "steamos", vendor, model };
  }
  if (matchHandheldModel(vendor, model)) {
    return { isHandheld: true, reason: "dmi", vendor, model };
  }
  return { isHandheld: false, reason: "none", vendor, model };
}

// ── Windows ──────────────────────────────────────────────────────────

interface WinComputerSystem {
  Manufacturer?: unknown;
  Model?: unknown;
}

function windowsHostInfo(): Promise<HandheldHostInfo> {
  // One short CIM read; the same PowerShell style `detect.ts` uses.
  return run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "Get-CimInstance Win32_ComputerSystem | Select-Object -First 1 Manufacturer,Model | ConvertTo-Json -Compress",
  ]).then((raw) => {
    if (!raw) return none();

    let vendor: string | null = null;
    let model: string | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      const record = (
        Array.isArray(parsed) ? parsed[0] : parsed
      ) as WinComputerSystem | null;
      if (record && typeof record === "object") {
        vendor = clean(typeof record.Manufacturer === "string" ? record.Manufacturer : null);
        model = clean(typeof record.Model === "string" ? record.Model : null);
      }
    } catch {
      // Older PowerShell builds occasionally emit the scalar model only.
      model = clean(raw);
    }

    if (matchHandheldModel(vendor, model)) {
      return { isHandheld: true, reason: "windows-model", vendor, model };
    }
    return { isHandheld: false, reason: "none", vendor, model };
  });
}

// ── Public API ───────────────────────────────────────────────────────

/** Cached host answer; detection runs once per process. Never rejects. */
export function detectHandheldHostInfo(): Promise<HandheldHostInfo> {
  if (cached) return Promise.resolve(cached);
  if (inFlight) return inFlight;

  const pending = (async () => {
    try {
      if (process.platform === "linux") cached = linuxHostInfo();
      else if (process.platform === "win32") cached = await windowsHostInfo();
      else cached = none();
    } catch {
      cached = none();
    }
    return cached;
  })();

  inFlight = pending;
  const release = () => {
    if (inFlight === pending) inFlight = null;
  };
  pending.then(release, release);
  return pending;
}
