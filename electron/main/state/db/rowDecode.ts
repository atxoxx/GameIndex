/**
 * Canonical decoders for values read back from SQLite rows.
 *
 * Several domains used to carry their own near-identical `text`/`num`/`flag`
 * helpers with subtly different edge cases (negative numbers, numeric strings,
 * empty strings, corrupt JSON). Every layer now decodes through this module so
 * a row means the same thing in `codecs.ts`, the saves/legacy DAOs and the game
 * row mapper. The helpers are pure and have no `electron` dependency, so their
 * edge-case semantics are pinned by `rowDecode.test.ts`.
 *
 * The five core helpers (`asText`, `asOptionalText`, `asNumber`, `asFlag`,
 * `asJson`) are the canonical set; the `as*` variants below only express the
 * nullable / bounded shapes the SQL columns actually allow, and are built on
 * top of those five.
 */

/** Non-string values fall back; strings are returned verbatim (including ""). */
export function asText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** Only a non-empty string is "present" — an empty column becomes `undefined`. */
export function asOptionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * A finite number (or a non-empty numeric string) is kept verbatim — no
 * rounding, no clamping. Callers that need an integer/count use `asCount`.
 */
export function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** `asNumber` for columns that are allowed to be NULL. */
export function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/** `asNumber` for nullable columns that store a non-negative integer count. */
export function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return asNumber(value);
}

/** Non-negative truncated integer, used by the saves/legacy timestamp decoders. */
export function asCount(value: unknown, fallback = 0): number {
  return Math.max(0, Math.trunc(asNumber(value, fallback)));
}

/** `asCount` for nullable timestamp columns; an invalid value stays `null`. */
export function asNullableCount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = asNumber(value, Number.NaN);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
}

/**
 * Booleans round-trip; numbers are truthy when non-zero. Strings other than a
 * boolean/number are *not* coerced (the Rust DAO writes 0/1, never "true").
 */
export function asFlag(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return fallback;
}

/** `1`/`0` for a nullable boolean column, `null` staying `null` (write-side). */
export function asNullableFlag(value: unknown): 1 | 0 | null {
  if (value === null || value === undefined) return null;
  return value === true ? 1 : 0;
}

/**
 * Parse a JSON column, returning `fallback` for an empty or corrupt blob. The
 * fallback can be a sentinel (e.g. `SKIP` in the game mapper) to drop a field
 * instead of storing a bad value.
 */
export function asJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
