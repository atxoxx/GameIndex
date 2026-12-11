/**
 * Per-game anti-cheat compatibility check (warning only — never blocks).
 *
 * A Linux launch fails *silently* when a game's kernel anti-cheat (Easy
 * Anti-Cheat / BattlEye) cannot initialise under the assigned runner, so
 * this check surfaces the evidence up front instead. It only warns when
 * there is concrete local evidence, never from guessing:
 *
 *  1. Anti-cheat marker files/folders sit next to the executable (the
 *     `EasyAntiCheat` / `BattlEye` folders and their service binaries),
 *     AND one of: the assigned runner is known not to be Proton, anti-cheat
 *     support is off, or the runtime for that system is unavailable
 *     (`LinuxSystemStatus` flags, a `PROTON_*_RUNTIME` env override, or a
 *     runtime folder bundled inside the assigned runner).
 *  2. The title/Steam AppID is on the small, explicit known-blocked list
 *     below (publishers that refuse Linux/Proton play outright).
 *
 * Anything else — no markers, unknown runner, runtime available — yields
 * no warning, so working games are never flagged on a hunch.
 */
import fs from "node:fs";
import path from "node:path";
import { IS_LINUX, systemStatus } from "./platform";
import type {
  AnticheatCheckInput,
  AnticheatCheckResult,
  AnticheatKind,
  AnticheatProblem,
  LinuxSystemStatus,
} from "./types";

export interface KnownBlockedAnticheatTitle {
  /** Normalised title aliases (see `normalizeAnticheatTitle`). */
  aliases: string[];
  steamAppId: number | null;
  kind: AnticheatKind;
  system: string;
  note: string;
}

/**
 * Titles whose publisher refuses Linux/Proton play outright, regardless of
 * runtime availability. Kept deliberately tiny and conservative — a title
 * belongs here only when the block is publisher policy, not a transient
 * Proton bug. Titles that merely *ship* EAC/BattlEye and work under Proton
 * (Rust, Elden Ring, Helldivers 2, …) are intentionally absent.
 */
export const KNOWN_BLOCKED_ANTICHEAT_TITLES: KnownBlockedAnticheatTitle[] = [
  {
    aliases: ["destiny 2"],
    steamAppId: 1085660,
    kind: "battleye",
    system: "BattlEye",
    note: "Bungie blocks Wine/Proton clients",
  },
  {
    aliases: ["playerunknowns battlegrounds", "pubg battlegrounds", "pubg"],
    steamAppId: 578080,
    kind: "battleye",
    system: "BattlEye",
    note: "BattlEye is not enabled for Proton",
  },
  {
    aliases: ["fortnite"],
    steamAppId: null,
    kind: "eac",
    system: "Easy Anti-Cheat",
    note: "Epic has not enabled Easy Anti-Cheat for Linux/Proton",
  },
  {
    aliases: ["valorant"],
    steamAppId: null,
    kind: "other",
    system: "Vanguard anti-cheat",
    note: "Riot blocks Linux/Proton clients",
  },
  {
    aliases: ["call of duty warzone", "call of duty warzone 2", "warzone"],
    steamAppId: 1938090,
    kind: "other",
    system: "Ricochet anti-cheat",
    note: "Activision blocks Linux/Proton clients",
  },
];

/** Normalise a title for alias comparison: lowercase, punctuation-free. */
export function normalizeAnticheatTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function knownBlockedTitle(
  input: AnticheatCheckInput,
): KnownBlockedAnticheatTitle | null {
  const normalized = input.title ? normalizeAnticheatTitle(input.title) : "";
  for (const entry of KNOWN_BLOCKED_ANTICHEAT_TITLES) {
    if (
      input.steamAppId != null &&
      entry.steamAppId != null &&
      input.steamAppId === entry.steamAppId
    ) {
      return entry;
    }
    // Exact (post-normalisation) alias match only — no substring guessing.
    if (normalized && entry.aliases.includes(normalized)) return entry;
  }
  return null;
}

/** Folders that may hold the anti-cheat markers (exe dir + two parents). */
function candidateDirs(exePath: string): string[] {
  const start = path.dirname(exePath);
  const dirs = [start];
  let current = start;
  for (let depth = 0; depth < 2; depth += 1) {
    const parent = path.dirname(current);
    if (parent === current) break;
    dirs.push(parent);
    current = parent;
  }
  return dirs;
}

/** Entry-name normal form for folder comparisons ("Easy Anti-Cheat" → "easyanticheat"). */
function normalizeEntryName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, "");
}

const EAC_FILES = new Set(["easyanticheat.exe", "start_protected_game.exe"]);
const BATTLEYE_FILES = new Set([
  "beservice.exe",
  "beservice_x64.exe",
  "beservice_arm.exe",
  "launchbattleye.exe",
  "beclient.dll",
  "beclient_x64.dll",
]);

interface AnticheatScan {
  systems: AnticheatKind[];
  markers: string[];
}

/** Scan the executable's neighbourhood for anti-cheat markers (read-only). */
function scanAnticheatMarkers(exePath: string): AnticheatScan {
  const systems = new Set<AnticheatKind>();
  const markers: string[] = [];
  const add = (kind: AnticheatKind, marker: string) => {
    systems.add(kind);
    if (!markers.includes(marker)) markers.push(marker);
  };

  const exeBase = path.basename(exePath).toLowerCase();
  if (EAC_FILES.has(exeBase)) add("eac", path.basename(exePath));
  if (BATTLEYE_FILES.has(exeBase)) add("battleye", path.basename(exePath));

  for (const dir of candidateDirs(exePath)) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        const normalized = normalizeEntryName(entry.name);
        if (normalized === "easyanticheat") add("eac", entry.name);
        else if (normalized === "battleye") add("battleye", entry.name);
        continue;
      }
      if (!entry.isFile()) continue;
      if (EAC_FILES.has(lower)) add("eac", entry.name);
      else if (BATTLEYE_FILES.has(lower)) add("battleye", entry.name);
    }
  }

  return { systems: [...systems], markers };
}

function exists(candidate: string): boolean {
  try {
    return fs.existsSync(candidate);
  } catch {
    return false;
  }
}

/** A `PROTON_EAC_RUNTIME` / `PROTON_BATTLEYE_RUNTIME` override pointing at a real folder. */
function envRuntimeAvailable(varName: string): boolean {
  const value = process.env[varName]?.trim();
  return Boolean(value) && exists(value as string);
}

/** Runner roots that might bundle the runtime folders (Proton tool dirs do). */
function runnerRoots(runnerPath: string | null | undefined): string[] {
  const trimmed = runnerPath?.trim();
  if (!trimmed) return [];
  let root = trimmed;
  try {
    if (!fs.statSync(trimmed).isDirectory()) root = path.dirname(trimmed);
  } catch {
    return [];
  }
  return [root, path.join(root, "files"), path.join(root, "files", "share")];
}

function runnerBundledRuntime(runnerPath: string | null | undefined, kind: AnticheatKind): boolean {
  const folders =
    kind === "eac"
      ? ["easyanticheat", "EasyAntiCheat"]
      : kind === "battleye"
        ? ["battleye", "BattlEye"]
        : [];
  return runnerRoots(runnerPath).some((root) =>
    folders.some((folder) => exists(path.join(root, folder))),
  );
}

/** Classify a runner path as Proton / not-Proton, or null when it says nothing. */
function classifyRunnerPath(runnerPath: string | null | undefined): boolean | null {
  const normalized = runnerPath?.trim().toLowerCase().replace(/\\/g, "/");
  if (!normalized) return null;
  if (normalized.includes("proton")) return true;
  if (normalized.includes("wine")) return false;
  return null;
}

function resolveRunnerIsProton(input: AnticheatCheckInput): boolean | null {
  if (input.runnerType === "wine") return false;
  if (input.runnerType === "proton") return true;
  if (input.runnerType === "custom") {
    return classifyRunnerPath(input.customRunnerPath);
  }
  return classifyRunnerPath(input.defaultRunnerPath);
}

function resolveRunnerPath(input: AnticheatCheckInput): string | null {
  if (input.runnerType === "custom") return input.customRunnerPath?.trim() || null;
  return input.customRunnerPath?.trim() || input.defaultRunnerPath?.trim() || null;
}

const SYSTEM_LABELS: Record<AnticheatKind, string> = {
  eac: "Easy Anti-Cheat",
  battleye: "BattlEye",
  other: "Anti-cheat",
};

export interface AnticheatCheckDeps {
  /** Injectable for tests; defaults to the real Linux system status. */
  status?: Pick<LinuxSystemStatus, "eacRuntimeAvailable" | "battleyeRuntimeAvailable">;
  isLinux?: boolean;
}

/**
 * Run the per-game anti-cheat compatibility check. Purely advisory: the
 * result drives a warning chip and must never gate a launch.
 */
export function detectAnticheatProblem(
  input: AnticheatCheckInput,
  deps: AnticheatCheckDeps = {},
): AnticheatCheckResult {
  const status = deps.status ?? systemStatus();
  const runnerPath = resolveRunnerPath(input);
  const eacRuntimeAvailable =
    status.eacRuntimeAvailable ||
    envRuntimeAvailable("PROTON_EAC_RUNTIME") ||
    runnerBundledRuntime(runnerPath, "eac");
  const battleyeRuntimeAvailable =
    status.battleyeRuntimeAvailable ||
    envRuntimeAvailable("PROTON_BATTLEYE_RUNTIME") ||
    runnerBundledRuntime(runnerPath, "battleye");
  const anticheatSupportEnabled =
    typeof input.enableAnticheatSupport === "boolean"
      ? input.enableAnticheatSupport
      : null;
  const runnerIsProton = resolveRunnerIsProton(input);

  const exePath = input.exePath?.trim() ?? "";
  const scan = exePath ? scanAnticheatMarkers(exePath) : { systems: [], markers: [] };
  const blocked = knownBlockedTitle(input);

  const base: AnticheatCheckResult = {
    applicable: false,
    warning: false,
    detected: scan.systems.length > 0,
    systems: scan.systems,
    markers: scan.markers,
    knownBlocked: blocked !== null,
    knownBlockedSystem: blocked?.system ?? null,
    eacRuntimeAvailable,
    battleyeRuntimeAvailable,
    anticheatSupportEnabled,
    runnerIsProton,
    problems: [],
  };

  // Windows runs games natively and macOS has no Wine/Proton layer here —
  // the warning would be meaningless (and the runtime flags are all-false).
  if (!(deps.isLinux ?? IS_LINUX)) return base;
  if (!base.detected && !blocked) return base;

  base.applicable = true;
  const problems: AnticheatProblem[] = [];

  if (blocked) {
    problems.push({
      kind: blocked.kind,
      system: blocked.system,
      reason: "known_blocked_title",
      detail: `${blocked.system} in this title is known to block Linux/Proton play (${blocked.note}). The game can still be launched, but online modes will likely be refused.`,
    });
  }

  for (const kind of scan.systems) {
    // Already covered by the known-blocked entry for this system.
    if (blocked && blocked.kind === kind) continue;
    const system = SYSTEM_LABELS[kind];
    const runtimeAvailable =
      kind === "eac" ? eacRuntimeAvailable : kind === "battleye" ? battleyeRuntimeAvailable : false;

    if (runnerIsProton === false) {
      problems.push({
        kind,
        system,
        reason: "non_proton_runner",
        detail: `${system} was detected next to the game, but the assigned runner is not Proton; EAC/BattlEye runtimes are Proton-only.`,
      });
    } else if (anticheatSupportEnabled === false) {
      problems.push({
        kind,
        system,
        reason: "anticheat_support_disabled",
        detail: `${system} was detected next to the game, but anti-cheat support is disabled for this launch, so its runtime will not be loaded.`,
      });
    } else if (!runtimeAvailable) {
      problems.push({
        kind,
        system,
        reason: "runtime_missing",
        detail: `${system} was detected next to the game, but no ${system} Proton runtime is available for the assigned runner. Online multiplayer may be rejected.`,
      });
    }
    // Runtime available + support on (or unknown) + not a known non-Proton
    // runner: no evidence of a problem, so no warning for this system.
  }

  base.problems = problems;
  base.warning = problems.length > 0;
  return base;
}
