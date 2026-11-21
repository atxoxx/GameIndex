/**
 * Shared localStorage JSON helpers.
 *
 * Several features used to carry their own near-identical `readJson` /
 * `writeJson` pair (or a bare `JSON.parse(raw) as T`). These two functions are
 * the single implementation: one sandbox guard, one swallow-and-fallback
 * policy, and an optional type guard so callers can reject stale/corrupt
 * shapes without repeating the parse boilerplate.
 */

/** Type guard used by `readJson` / `parseJson` to reject an unexpected shape. */
export type JsonValidator<T> = (value: unknown) => value is T;

/**
 * Parse a raw JSON string, falling back when it is empty, malformed or fails
 * the optional type guard. Used directly by callers whose JSON does not come
 * from localStorage (e.g. a backend response).
 */
export function parseJson<T>(
  raw: string | null | undefined,
  fallback: T,
  validate?: JsonValidator<T>,
): T {
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (validate) return validate(parsed) ? parsed : fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

/**
 * Read a JSON value from localStorage.
 *
 * A missing/sandboxed `localStorage`, an empty entry, malformed JSON and a
 * failed type guard all resolve to `fallback` — persistence is best-effort and
 * must never break the UI.
 */
export function readJson<T>(
  key: string,
  fallback: T,
  validate?: JsonValidator<T>,
): T {
  try {
    if (typeof localStorage === "undefined") return fallback;
    return parseJson(localStorage.getItem(key), fallback, validate);
  } catch {
    return fallback;
  }
}

/** Write a JSON value to localStorage; storage errors are intentionally ignored. */
export function writeJson(key: string, value: unknown): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable or full — the UI keeps working in memory.
  }
}
