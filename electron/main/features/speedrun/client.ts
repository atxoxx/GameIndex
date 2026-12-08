/**
 * speedrun.com public API client.
 *
 * The API is keyless but rate limited to 100 requests/minute, so every request
 * is paced to ~one per 650 ms. Pacing reserves request *starts*: a slow
 * response never blocks the next caller for more than the gap between starts.
 */
import { httpJson } from "../../lib/http";

const BASE_URL = "https://www.speedrun.com/api/v1";
/** 100 requests/minute is the documented limit; 650 ms ≈ 92/minute. */
const MIN_REQUEST_INTERVAL_MS = 650;

export type ApiParams = Record<string, string | number | boolean | null | undefined>;

/** A 404 from speedrun.com: the resource genuinely does not exist. */
export class SpeedrunNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeedrunNotFoundError";
  }
}

/** HTTP 420 (speedrun.com's "enhance your calm") / 429. */
export class SpeedrunRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeedrunRateLimitError";
  }
}

let lastRequestAt = 0;
let pacer: Promise<void> = Promise.resolve();

/** Reserve the next request slot, spacing starts at least 650 ms apart. */
function pace(): Promise<void> {
  const slot = pacer.then(async () => {
    const wait = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
    lastRequestAt = Date.now();
  });
  // A failed slot must never poison the queue for later callers.
  pacer = slot.catch(() => undefined);
  return slot;
}

function buildUrl(path: string, params?: ApiParams): string {
  const url = new URL(`${BASE_URL}${path.startsWith("/") ? path : `/${path}`}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === "") continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

function toSpeedrunError(error: unknown, path: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  const status = Number(/^HTTP (\d{3})\b/.exec(message)?.[1] ?? 0);
  if (status === 404) {
    return new SpeedrunNotFoundError(`speedrun.com has no data for ${path}`);
  }
  if (status === 420 || status === 429) {
    return new SpeedrunRateLimitError(
      "speedrun.com rate limit reached — wait a minute, then refresh",
    );
  }
  if (status === 400) {
    return new Error(
      `speedrun.com rejected the request — check the game, category or filters (${message.slice(0, 160)})`,
    );
  }
  if (status >= 500) {
    return new Error("speedrun.com is having trouble right now — try again in a few minutes");
  }
  if (/network error/i.test(message)) {
    return new Error("could not reach speedrun.com — check your connection and try again");
  }
  if (/^invalid json/i.test(message)) {
    return new Error("speedrun.com returned an unexpected response — try again later");
  }
  return new Error(
    `speedrun.com request failed — try again later (${message.slice(0, 160)})`,
  );
}

/**
 * GET one API resource and unwrap its `{ data: … }` envelope.
 * A 404 becomes {@link SpeedrunNotFoundError}, a 420/429 becomes
 * {@link SpeedrunRateLimitError}, and transport failures get an actionable
 * message that never echoes the request URL.
 */
export async function apiGet<T>(path: string, params?: ApiParams): Promise<T> {
  const url = buildUrl(path, params);
  await pace();
  let payload: unknown;
  try {
    payload = await httpJson<unknown>(url, {
      timeoutMs: 15_000,
      retries: 1,
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    throw toSpeedrunError(error, path);
  }
  if (payload && typeof payload === "object" && "data" in payload) {
    return (payload as { data: T }).data;
  }
  return payload as T;
}
