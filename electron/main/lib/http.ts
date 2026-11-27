/**
 * Long-lived HTTP helpers for the backend ports.
 *
 * Every network call the old Rust backend made went through `reqwest` with a
 * shared user agent, cookie jar, gzip and a timeout. This module is the Node
 * equivalent (global `fetch` + `undici` under Electron's hood), so ports read
 * the same way:
 *
 *   const html = await httpText(url, { cookies: "steam" });
 *   const data = await httpJson<SteamAppDetails>(url);
 *
 * Rules:
 *  - Always pass a `timeoutMs` for scraped endpoints; never hang a command.
 *  - Use `retries` only for idempotent GETs.
 *  - Streaming downloads use `downloadToFile`, not `httpBuffer`, so large files
 *    never sit in memory.
 *  - Cookies are per-jar (named), persisted in-process only. Store logins that
 *    need to survive restarts must be persisted by the caller.
 */
import fs from "node:fs";
import path from "node:path";
import { sanitizeHttpHeaders } from "./httpHeaders";

/** Build the browser-style UA from a platform token and Chrome major version. */
export function chromeUserAgent(platform: string, major: string | number): string {
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** The single User-Agent used by every HTTP caller and scraped BrowserWindow. */
export const DEFAULT_USER_AGENT =
  `${chromeUserAgent("Windows NT 10.0; Win64; x64", "126")} GameIndex/2.4`;

export interface Cookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
}

export class CookieJar {
  private cookies = new Map<string, Cookie>();

  private key(cookie: Cookie): string {
    return `${cookie.domain ?? ""}|${cookie.path ?? "/"}|${cookie.name}`;
  }

  store(response: Response, requestUrl: string): void {
    const header = response.headers.get("set-cookie");
    if (!header) return;
    let host = "";
    try {
      host = new URL(requestUrl).hostname;
    } catch {
      return;
    }
    // Multiple cookies arrive folded into one header with `, name=value` pairs.
    for (const part of header.split(/,(?=[^;]+?=)/g)) {
      const [pair, ...attributes] = part.split(";");
      const index = pair.indexOf("=");
      if (index <= 0) continue;
      const cookie: Cookie = {
        name: pair.slice(0, index).trim(),
        value: pair.slice(index + 1).trim(),
        domain: host,
        path: "/",
      };
      for (const attribute of attributes) {
        const [rawKey, rawValue] = attribute.split("=");
        const attr = rawKey.trim().toLowerCase();
        if (attr === "domain") cookie.domain = rawValue?.trim() ?? host;
        else if (attr === "path") cookie.path = rawValue?.trim() ?? "/";
        else if (attr === "expires") {
          const time = Date.parse(rawValue ?? "");
          if (!Number.isNaN(time)) cookie.expires = time;
        } else if (attr === "max-age") {
          const seconds = Number(rawValue);
          if (Number.isFinite(seconds)) cookie.expires = Date.now() + seconds * 1000;
        }
      }
      if (cookie.expires !== undefined && cookie.expires < Date.now()) {
        this.cookies.delete(this.key(cookie));
      } else {
        this.cookies.set(this.key(cookie), cookie);
      }
    }
  }

  header(requestUrl: string): string {
    let host = "";
    try {
      host = new URL(requestUrl).hostname;
    } catch {
      return "";
    }
    const pairs: string[] = [];
    for (const cookie of this.cookies.values()) {
      const domain = cookie.domain ?? "";
      const matches = domain.startsWith(".") ? host.endsWith(domain) : host === domain;
      if (!matches) continue;
      if (cookie.expires !== undefined && cookie.expires < Date.now()) continue;
      pairs.push(`${cookie.name}=${cookie.value}`);
    }
    return pairs.join("; ");
  }

  clear(): void {
    this.cookies.clear();
  }
}

const jars = new Map<string, CookieJar>();

export function getCookieJar(name = "default"): CookieJar {
  let jar = jars.get(name);
  if (!jar) {
    jar = new CookieJar();
    jars.set(name, jar);
  }
  return jar;
}

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  timeoutMs?: number;
  retries?: number;
  /** Named cookie jar, e.g. "steam" or "epic". */
  cookies?: string;
  /** Redirect policy; defaults to following. */
  redirect?: RequestRedirect;
  signal?: AbortSignal;
  /**
   * Refuse a body bigger than this instead of buffering it. Enforced while the
   * body streams: a scraped page cannot balloon memory just to be rejected later.
   */
  maxBytes?: number;
  /**
   * Transport override. The app passes Electron's `net.fetch` for plugin
   * traffic: it uses Chromium's network stack (and its session cookies), so
   * sites that challenge Node's TLS fingerprint answer it normally.
   */
  fetchImpl?: typeof fetch;
  /**
   * Internal flag used by `httpRaw`: return the untouched `Response` and let
   * native transport errors (e.g. AbortError) reach the caller. Special cases
   * that need the raw response body/headers use this instead of calling
   * `fetch()` directly, so they still get the shared UA, cookies and timeout.
   */
  raw?: boolean;
}

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/** A response body exceeded the caller's streaming byte cap. */
export class ResponseTooLargeError extends Error {}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(url: string, options: HttpOptions = {}): Promise<Response> {
  const {
    method = "GET",
    headers = {},
    body,
    timeoutMs = 20_000,
    retries = 0,
    cookies,
    redirect = "follow",
    signal,
    fetchImpl,
    raw = false,
  } = options;
  const doFetch = fetchImpl ?? fetch;

  const jar = cookies ? getCookieJar(cookies) : null;
  let attempt = 0;

  for (;;) {
    const controller = new AbortController();
    // timeoutMs <= 0 means "no wall-clock timeout": streaming downloads own
    // their own idle timer and must not be cut off after 20 seconds.
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    const cookieHeader = jar?.header(url);
    const requestHeaders = sanitizeHttpHeaders({
      "user-agent": DEFAULT_USER_AGENT,
      "accept-language": "en-US,en;q=0.9",
      ...headers,
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
    });
    // undici rejects a manually supplied content-length on a bodyless request
    // (`UND_ERR_INVALID_ARG`) even when the value is correct; it sets the header
    // itself. Drop it so callers cannot break a POST by being explicit.
    if (body === undefined) {
      for (const key of Object.keys(requestHeaders)) {
        if (key.toLowerCase() === "content-length") delete requestHeaders[key];
      }
    }

    // Keep the deadline alive until the body is fully consumed. The timer used
    // to be cleared in `finally` as soon as headers arrived, so a server that
    // sent headers then stalled the body left the IPC promise pending forever.
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    try {
      const response = await doFetch(url, {
        method,
        headers: requestHeaders,
        body: body as BodyInit | undefined,
        redirect,
        signal: controller.signal,
      });
      if (jar) jar.store(response, url);

      if (RETRY_STATUS.has(response.status) && attempt < retries) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : Math.min(5_000, 400 * 2 ** attempt);
        attempt += 1;
        // Release the discarded body before retrying: an unread body keeps the
        // connection (and its buffers) alive until the garbage collector runs.
        await response.body?.cancel().catch(() => undefined);
        cleanup();
        await sleep(delay);
        continue;
      }
      // Hand the deadline cleanup to the caller: body readers call it in their
      // own finally, so the abort covers headers + body as one operation.
      attachBodyCleanup(response, cleanup);
      return response;
    } catch (error) {
      if (attempt >= retries) {
        if (raw) throw error;
        // Surface the transport cause (`ENOTFOUND`, `ECONNRESET`, TLS codes,
        // `UND_ERR_CONNECT_TIMEOUT`, …) without echoing the URL: several
        // providers carry secrets in query strings.
        const cause = (error as { cause?: { code?: string; message?: string } }).cause;
        const detail =
          [cause?.code, cause?.message].filter(Boolean).join(": ") ||
          (error instanceof Error ? error.message : "");
        const host = (() => {
          try {
            return new URL(url).host;
          } catch {
            return "network";
          }
        })();
        throw new Error(`Network error (${host}${detail ? `: ${detail}` : ""})`);
      }
      cleanup();
      attempt += 1;
      await sleep(Math.min(5_000, 400 * 2 ** attempt));
    }
  }
}

/** Attach the request's deadline cleanup to a Response for body readers. */
const BODY_CLEANUP = Symbol("gi.bodyCleanup");
function attachBodyCleanup(response: Response, cleanup: () => void): void {
  try {
    Object.defineProperty(response, BODY_CLEANUP, { value: cleanup, configurable: true });
  } catch {
    /* non-extensible response: the timer will simply fire once and self-clear */
  }
}
function finishBody(response: Response): void {
  try {
    (response as unknown as Record<symbol, (() => void) | undefined>)[BODY_CLEANUP]?.();
  } catch {
    /* best effort */
  }
}

/** Raw-response escape hatch for streaming/case-specific callers. */
export async function httpRaw(url: string, options: HttpOptions = {}): Promise<Response> {
  return request(url, { ...options, raw: true });
}

export interface TextResponse {
  status: number;
  ok: boolean;
  url: string;
  text: string;
  headers: Headers;
}

/**
 * Read a response body as text with an optional size cap.
 *
 * The cap is checked twice: against `content-length` when the server declares
 * one (fail before downloading anything) and while the body streams (servers
 * lie, and chunked responses declare nothing). The reader is cancelled on
 * overshoot so the connection is not drained into memory.
 */
async function readTextCapped(response: Response, maxBytes?: number): Promise<string> {
  try {
    return await readTextCappedInner(response, maxBytes);
  } finally {
    finishBody(response);
  }
}

async function readTextCappedInner(response: Response, maxBytes?: number): Promise<string> {
  if (maxBytes === undefined || maxBytes <= 0) return response.text();
  if (!response.body) return "";
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body.cancel().catch(() => undefined);
    throw new ResponseTooLargeError(`response too large (${declared} > ${maxBytes} bytes)`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ResponseTooLargeError(`response too large (> ${maxBytes} bytes)`);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export async function httpText(url: string, options: HttpOptions = {}): Promise<TextResponse> {
  const response = await request(url, options);
  return {
    status: response.status,
    ok: response.ok,
    // Electron's `net.fetch` leaves `response.url` empty; callers only use it
    // for diagnostics (e.g. `httpHead`'s finalUrl).
    url: response.url || url,
    text: await readTextCapped(response, options.maxBytes),
    headers: response.headers,
  };
}

/** GET + JSON parse. Throws with the status and a short body excerpt on failure. */
export async function httpJson<T>(url: string, options: HttpOptions = {}): Promise<T> {
  const response = await request(url, options);
  const text = await readTextCapped(response, options.maxBytes);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Invalid JSON from ${url}: ${text.slice(0, 200)}`);
  }
}

/**
 * Read a response body into a Buffer with an optional size cap, checked against
 * `content-length` first and enforced while the body streams.
 */
async function readBufferCapped(response: Response, maxBytes?: number): Promise<Buffer> {
  try {
    return await readBufferCappedInner(response, maxBytes);
  } finally {
    finishBody(response);
  }
}

async function readBufferCappedInner(response: Response, maxBytes?: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const cap = maxBytes !== undefined && maxBytes > 0 ? maxBytes : undefined;
  if (cap !== undefined) {
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > cap) {
      await response.body.cancel().catch(() => undefined);
      throw new ResponseTooLargeError(`response too large (${declared} > ${cap} bytes)`);
    }
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    bytes += value.byteLength;
    if (cap !== undefined && bytes > cap) {
      await reader.cancel().catch(() => undefined);
      throw new ResponseTooLargeError(`response too large (> ${cap} bytes)`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function httpBuffer(url: string, options: HttpOptions = {}): Promise<Buffer> {
  const response = await request(url, options);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return readBufferCapped(response, options.maxBytes);
}

export interface DownloadResult {
  path: string;
  bytes: number;
  contentType: string | null;
}

/**
 * Stream a URL to disk with an optional progress callback. Writes to
 * `<dest>.part` first so a cancelled download never leaves a torn file at the
 * final path.
 */
export async function downloadToFile(
  url: string,
  destination: string,
  options: HttpOptions & { onProgress?: (bytes: number, total: number | null) => void } = {},
): Promise<DownloadResult> {
  const response = await request(url, options);
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }

  const totalHeader = response.headers.get("content-length");
  const total = totalHeader ? Number(totalHeader) : null;
  const temp = `${destination}.part`;
  fs.mkdirSync(path.dirname(destination), { recursive: true });

  let bytes = 0;
  const out = fs.createWriteStream(temp);
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      bytes += value.byteLength;
      options.onProgress?.(bytes, Number.isFinite(total) ? total : null);
      if (!out.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => out.once("drain", () => resolve()));
      }
    }
  } catch (error) {
    finishBody(response);
    out.destroy();
    fs.rmSync(temp, { force: true });
    throw error;
  }
  finishBody(response);

  await new Promise<void>((resolve, reject) => {
    out.end((error?: Error | null) => (error ? reject(error) : resolve()));
  });
  fs.renameSync(temp, destination);

  return { path: destination, bytes, contentType: response.headers.get("content-type") };
}

/** Convenience for form posts (`application/x-www-form-urlencoded`). */
export function formBody(values: Record<string, string>): URLSearchParams {
  return new URLSearchParams(values);
}
