/**
 * Recommended-runner suggestion — a pure, local heuristic.
 *
 * Given the already-installed runner list and a few traits of one game, pick
 * the single best runner and say why in one line. No network data (no
 * ProtonDB), no disk access and no writes: callers pass everything in, so the
 * rules stay unit-testable like `runnerCatalog.ts`.
 *
 * Rules (conservative by design — unsure means "no strong recommendation"):
 *
 *  - No installed runner, a native (non-Windows) executable, or an executable
 *    whose type cannot be determined → no recommendation (`confidence:
 *    "none"`, `runner: null`).
 *  - Anti-cheat present (explicitly asserted by the caller / stored profile /
 *    marker files next to the exe) → latest GE-Proton, falling back through
 *    Proton-EM, CachyOS Proton and stock Proton.
 *  - Windows game without detected anti-cheat → latest stock Proton, falling
 *    back through CachyOS Proton, Proton-EM and GE-Proton.
 *  - Only Wine (or an unclassified) runner installed → that runner, but only
 *    as a weak suggestion: Proton is usually preferred for Windows titles.
 *
 * "Latest" within a family is the highest numeric version parsed from the
 * runner's `version`, else its name, else its path basename. Ties break
 * deterministically by name, then path. Ignoring a suggestion changes
 * nothing — this module never writes.
 */
import type { CompatibilityRunner } from "./types";

export type RunnerFamily =
  | "ge-proton"
  | "proton-em"
  | "cachyos-proton"
  | "stock-proton"
  | "wine-ge"
  | "wine"
  | "unknown";

export type RecommendationReasonCode =
  | "anti_cheat_ge"
  | "anti_cheat_proton"
  | "anti_cheat_wine_only"
  | "windows_proton"
  | "windows_ge_fallback"
  | "windows_wine_only"
  | "native_no_runner"
  | "unknown_game_type"
  | "no_runners";

export interface RecommendedRunnerGameTraits {
  /** Executable path, used only to infer a Windows binary when
   *  `isWindowsBinary` is not asserted explicitly. */
  exePath?: string | null;
  /** Explicit native-vs-Windows call; wins over the extension guess. */
  isWindowsBinary?: boolean | null;
  /** Anti-cheat already detected by the caller. `null`/absent = unknown. */
  hasAntiCheat?: boolean | null;
  antiCheatMarkers?: string[] | null;
  /** Stored per-game/global "enable anti-cheat runtimes" flag. */
  enableAnticheatSupport?: boolean | null;
  /** Runner the game currently uses, for `alreadySelected` only. */
  currentRunnerPath?: string | null;
}

export interface RunnerRecommendation {
  runner: CompatibilityRunner | null;
  family: RunnerFamily | null;
  confidence: "strong" | "weak" | "none";
  reasonCode: RecommendationReasonCode;
  /** One-line, human-readable justification (English fallback for the UI's
   *  localized `reasonCode` strings). */
  reason: string;
  traits: {
    isWindowsBinary: boolean | null;
    hasAntiCheat: boolean | null;
  };
  /** True when the suggested runner is the one the game already uses. */
  alreadySelected: boolean;
}

type RunnerLike = Pick<CompatibilityRunner, "name" | "path" | "kind" | "version" | "isProton">;

/** Classify a runner into the family the preference lists below rank. */
export function classifyRunnerFamily(runner: RunnerLike): RunnerFamily {
  const kind = (runner.kind ?? "").trim().toLowerCase();
  const name = (runner.name ?? "").toLowerCase();
  const base = (runner.path ?? "").split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() ?? "";
  // Name/kind are what Steam manifests report; the folder basename is the
  // fallback for bare paths ("GE-Proton9-27", "proton-cachyos-slr", …).
  const haystacks = [kind, name, base];
  const has = (pattern: RegExp): boolean => haystacks.some((text) => pattern.test(text));

  if (has(/ge[-_ ]?proton|proton[-_ ]?ge/)) return "ge-proton";
  if (has(/wine[-_ ]?ge|ge[-_ ]?wine/)) return "wine-ge";
  if (has(/proton[-_ ]?em\b|protonem/)) return "proton-em";

  const isProton =
    runner.isProton === true || kind.includes("proton") || has(/^proton/);
  if (has(/cachyos/)) return isProton ? "cachyos-proton" : "wine";
  if (isProton) return "stock-proton";
  if (kind === "wine" || has(/wine|soda|kron4ek/)) return "wine";
  return "unknown";
}

/** Numeric version tuples for "latest" comparisons: `[9, 27]` for `9-27`. */
export function runnerVersionNumbers(runner: RunnerLike): number[] {
  for (const text of [runner.version, runner.name, runner.path]) {
    if (!text) continue;
    const numbers = (text.match(/\d+(?:\.\d+)*/g) ?? [])
      .flatMap((part) => part.split(".").map((n) => Number.parseInt(n, 10)))
      .filter((n) => Number.isFinite(n));
    if (numbers.length > 0) return numbers;
  }
  return [];
}

/** Positive when `a` is the newer build, negative when `b` is. */
export function compareRunnerVersions(a: RunnerLike, b: RunnerLike): number {
  const av = runnerVersionNumbers(a);
  const bv = runnerVersionNumbers(b);
  const length = Math.max(av.length, bv.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (av[i] ?? 0) - (bv[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // Deterministic tie-break so equal versions never flip between renders.
  const byName = (a.name ?? "").localeCompare(b.name ?? "");
  return byName !== 0 ? byName : (a.path ?? "").localeCompare(b.path ?? "");
}

const ANTI_CHEAT_PREFERENCE: RunnerFamily[] = [
  "ge-proton",
  "proton-em",
  "cachyos-proton",
  "stock-proton",
  "wine-ge",
  "wine",
  "unknown",
];

const WINDOWS_PREFERENCE: RunnerFamily[] = [
  "stock-proton",
  "cachyos-proton",
  "proton-em",
  "ge-proton",
  "wine-ge",
  "wine",
  "unknown",
];

function latestInFamily(
  runners: CompatibilityRunner[],
  family: RunnerFamily,
): CompatibilityRunner | null {
  let best: CompatibilityRunner | null = null;
  for (const runner of runners) {
    if (classifyRunnerFamily(runner) !== family) continue;
    if (!best || compareRunnerVersions(runner, best) > 0) best = runner;
  }
  return best;
}

function resolveTraits(traits: RecommendedRunnerGameTraits): RunnerRecommendation["traits"] {
  const isWindowsBinary =
    typeof traits.isWindowsBinary === "boolean"
      ? traits.isWindowsBinary
      : traits.exePath
        ? /\.(exe|msi)$/i.test(traits.exePath.trim())
        : null;
  const hasAntiCheat = traits.antiCheatMarkers && traits.antiCheatMarkers.length > 0
    ? true
    : typeof traits.hasAntiCheat === "boolean"
      ? traits.hasAntiCheat
      : typeof traits.enableAnticheatSupport === "boolean"
        ? traits.enableAnticheatSupport
        : null;
  return { isWindowsBinary, hasAntiCheat };
}

/** Suggest the best installed runner for one game. Pure: no I/O, no writes. */
export function recommendRunner(
  runners: CompatibilityRunner[],
  traits: RecommendedRunnerGameTraits = {},
): RunnerRecommendation {
  const resolved = resolveTraits(traits);
  const none = (
    reasonCode: RecommendationReasonCode,
    reason: string,
  ): RunnerRecommendation => ({
    runner: null,
    family: null,
    confidence: "none",
    reasonCode,
    reason,
    traits: resolved,
    alreadySelected: false,
  });

  const installed = (runners ?? []).filter(
    (runner) => runner && typeof runner.path === "string" && runner.path.trim().length > 0,
  );
  if (installed.length === 0) {
    return none("no_runners", "No compatibility runner is installed.");
  }

  const antiCheat = resolved.hasAntiCheat === true;
  // An asserted anti-cheat implies a Windows binary even if the caller could
  // not classify the executable itself.
  const windows = antiCheat || resolved.isWindowsBinary === true;
  if (!windows) {
    return resolved.isWindowsBinary === false
      ? none("native_no_runner", "Native (non-Windows) executable — no runner needed.")
      : none("unknown_game_type", "No strong recommendation — the executable type is unknown.");
  }

  const preference = antiCheat ? ANTI_CHEAT_PREFERENCE : WINDOWS_PREFERENCE;
  for (const family of preference) {
    const runner = latestInFamily(installed, family);
    if (!runner) continue;
    const isProtonFamily =
      family !== "wine" && family !== "wine-ge" && family !== "unknown";
    const picked: { code: RecommendationReasonCode; reason: string } = antiCheat
      ? family === "ge-proton"
        ? { code: "anti_cheat_ge", reason: "Latest GE-Proton — best fit when anti-cheat is present." }
        : isProtonFamily
          ? { code: "anti_cheat_proton", reason: "Latest Proton — no GE-Proton is installed for this anti-cheat title." }
          : { code: "anti_cheat_wine_only", reason: "Only Wine is installed; anti-cheat support is not guaranteed." }
      : family === "stock-proton" || family === "cachyos-proton" || family === "proton-em"
        ? { code: "windows_proton", reason: "Latest Proton for a Windows game without detected anti-cheat." }
        : family === "ge-proton"
          ? { code: "windows_ge_fallback", reason: "Latest GE-Proton — no stock Proton is installed." }
          : { code: "windows_wine_only", reason: "Only Wine is installed; Proton would usually be preferred for Windows games." };
    const current = traits.currentRunnerPath?.trim();
    return {
      runner,
      family,
      confidence: isProtonFamily ? "strong" : "weak",
      reasonCode: picked.code,
      reason: picked.reason,
      traits: resolved,
      alreadySelected: Boolean(current) && current === runner.path,
    };
  }

  // Unreachable: every installed runner classifies into some family above.
  return none("unknown_game_type", "No strong recommendation — the executable type is unknown.");
}
