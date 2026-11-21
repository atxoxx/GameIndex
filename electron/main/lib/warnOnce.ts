/**
 * De-duplicated warning logger for best-effort code paths.
 *
 * A probe that runs every few seconds (a missing optional tool, an unreadable
 * cache file) should not fill the main-process log with the same line. Call
 * sites that used to swallow an error entirely can report it once with
 * `warnOnce("mods/credentials", "could not read keys", error)` instead.
 */
const reported = new Set<string>();

export function warnOnce(scope: string, message: string, error?: unknown): void {
  const key = `${scope}:${message}`;
  if (reported.has(key)) return;
  reported.add(key);
  const detail =
    error === undefined
      ? ""
      : error instanceof Error
        ? `: ${error.message}`
        : `: ${String(error)}`;
  console.warn(`[${scope}] ${message}${detail}`);
}

/** Test hook: forget reported keys so a warning can be observed again. */
export const __test = { reset: (): void => reported.clear() };
