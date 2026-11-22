/**
 * Pure helpers for the lazy-surface hang guard.
 *
 * Kept React-free so they can be unit-tested without mounting a Suspense
 * boundary. `AsyncSurface` uses these to decide whether a thrown error is a
 * failed dynamic import (recoverable only by re-fetching the chunk) or an
 * ordinary render error that should keep bubbling to the page boundary.
 */

const CHUNK_ERROR_PATTERN =
  /dynamically imported module|importing a module script failed|loading chunk \d+ failed|failed to fetch dynamically imported module|error loading dynamically imported module/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === "ChunkLoadError") return true;
  if (typeof message !== "string") return false;
  return CHUNK_ERROR_PATTERN.test(message);
}
