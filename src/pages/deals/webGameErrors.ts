/**
 * Web-game feed error parsing.
 *
 * The portals are scraped/queried from the main process and answer with plain
 * strings, so the renderer has to infer the interesting cases from the message
 * itself. Rate limiting is the one worth special treatment: the portals cool
 * down for about a minute, and a Retry button that fails instantly reads like
 * the app is broken. This helper keeps that knowledge in one place so the
 * single-portal panel and the merged "All portals" view behave the same.
 */

/** How long a portal is left alone after it answers with a rate-limit error. */
export const WEB_GAME_RATE_LIMIT_COOLDOWN_MS = 60_000;

const RATE_LIMIT_PATTERN = /rate.?limit/i;

export interface WebGameErrorInfo {
  /** Raw message, kept for the diagnostics detail and the copy action. */
  message: string;
  rateLimited: boolean;
  /** Epoch ms when Retry becomes available again; null when not rate-limited. */
  retryAt: number | null;
}

function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim().length > 0) return err;
  if (err instanceof Error && err.message.trim().length > 0) return err.message;
  return fallback;
}

/** True when the message looks like a portal rate-limit response. */
export function isWebGameRateLimitError(message: string): boolean {
  return RATE_LIMIT_PATTERN.test(message);
}

/** Normalise an unknown thrown value into the state the error UI renders. */
export function webGameErrorInfo(
  err: unknown,
  fallback: string,
  now: number = Date.now(),
): WebGameErrorInfo {
  const message = errorMessage(err, fallback);
  if (isWebGameRateLimitError(message)) {
    return {
      message,
      rateLimited: true,
      retryAt: now + WEB_GAME_RATE_LIMIT_COOLDOWN_MS,
    };
  }
  return { message, rateLimited: false, retryAt: null };
}

/** Whole seconds left in the cooldown, clamped at zero. */
export function webGameRetrySeconds(
  retryAt: number | null | undefined,
  now: number = Date.now(),
): number {
  if (typeof retryAt !== "number" || !Number.isFinite(retryAt)) return 0;
  return Math.max(0, Math.ceil((retryAt - now) / 1000));
}
