/**
 * Shared argument coercion for main-process command handlers.
 *
 * IPC arguments arrive as `unknown`. Historically every command module grew
 * its own `asString` / `asNumber` / `text` helper, with subtly different rules
 * (clamp vs. no clamp, trim vs. no trim, strict vs. loose booleans). These
 * helpers collect those rules in one place so a coercion can be reviewed once.
 *
 * Each helper intentionally mirrors an *existing* semantic rather than picking
 * a new "correct" one — migrating a command must not change its behaviour.
 * Where two meanings were in conflict, both are exported under distinct names
 * (`readNumber` clamps, `readFiniteNumber` does not).
 */
import type { CommandArgs } from "../ipc";

/** `asString`: accept only real strings, otherwise the fallback. */
export function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** overlay's `asString`: nullish → "", everything else → `String(value)`. */
export function readCoercedString(value: unknown): string {
  return value == null ? "" : String(value);
}

/** backup's `asOptionalString`: only non-blank strings survive, else `null`. */
export function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** ports/vrMods' `text`: trim strings, everything else → "". */
export function readTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The dominant `asNumber`: accept numbers or numeric strings, clamp to >= 0
 * and truncate. Used by notes, shelves and saves.
 */
export function readNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : fallback;
}

/**
 * overlay/library `asNumber` / `numeric`: finite number, no clamp or truncate.
 */
export function readFiniteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Strict boolean; non-booleans fall back (saves' `asBool`). */
export function readBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** `args[key] === true` style flag (ports/emulators/mo2). */
export function readFlag(args: CommandArgs, key: string): boolean {
  return args[key] === true;
}

/**
 * Filter an array down to strings. With `nonEmpty`, blank strings are dropped
 * too (notes' `asTags` vs. backup's `asStringArray` / saves' ignorePatterns).
 */
export function readStringArray(value: unknown, nonEmpty = false): string[] {
  if (!Array.isArray(value)) return [];
  if (nonEmpty) {
    return value.filter(
      (entry): entry is string => typeof entry === "string" && entry.trim() !== "",
    );
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

/** backup's `requirePath`: require a non-blank string, trimming the result. */
export function requireString(value: unknown, label: string): string {
  const target = readString(value).trim();
  if (!target) throw new Error(`A ${label} is required`);
  return target;
}

/** Plain object (not an array) → record, otherwise `{}`. */
export function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// ── Key-based variants ───────────────────────────────────────────────
// These reproduce metadata.ts's helpers, which read a key from the args object
// and use `undefined` (not a default) to mean "not supplied".

/** metadata's `str`: string, or number → string; else `undefined`. */
export function readKeyString(args: CommandArgs, key: string): string | undefined {
  const value = args[key];
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

/** metadata's `num`: finite number or numeric string; else `undefined`. */
export function readKeyNumber(args: CommandArgs, key: string): number | undefined {
  const value = args[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** metadata's `bool`: strict boolean, else `undefined`. */
export function readKeyBoolean(args: CommandArgs, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === "boolean" ? value : undefined;
}

/** ports/vrMods' `text(args, key)`: trimmed string from a key. */
export function readKeyTrimmedString(args: CommandArgs, key: string): string {
  return readTrimmedString(args[key]);
}
