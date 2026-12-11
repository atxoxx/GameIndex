/**
 * Humble Bundle cookie login + cloud library fetch.
 *
 * Humble has no OAuth API for library access; the old Tauri build opened the
 * login page in a WebView, watched for the library page and captured the
 * `.humblebundle.com` session cookies. This is the Electron port.
 *
 * Cloud library: the Nov 2026 site redesign removed `/api/v1/orders`. The
 * library is now read through the page's own Next.js server action
 * (`filterUserLibrary`, 250/page) with requests executed by `fetch` inside a
 * hidden window on the persisted auth partition, so they ride the real
 * browser session. Server-action ids change per deployment and are looked
 * up by name in the page's `/_next/static` chunks at runtime.
 */
import { BrowserWindow, session } from "electron";
import { httpText } from "../../lib/http";
import { deleteSecret, readSecret, writeSecret } from "../../lib/secureDocument";
import {
  closeAuthWindow,
  configureChallengeSession,
  openAuthWindow,
  AUTH_USER_AGENT,
  type AuthCookie,
} from "../../surfaces/authWindow";

import { isHumbleLibraryUrl } from "./authMatch";

const LOGIN_URL = "https://www.humblebundle.com/";
const LIBRARY_URL = "https://www.humblebundle.com/home/library";
const LIBRARY_ACTION_NAME = "filterUserLibrary";
const LIBRARY_PAGE_SIZE = 250;
const COOKIES_KEY = "humble_cookies";
const SESSION_KEY = "humble_session";
const PARTITION = "persist:auth-humble";

export interface HumbleSession {
  username: string;
  loggedInAt: number;
}

function cookieHeader(cookies: AuthCookie[]): string {
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

async function probeUsername(cookies: AuthCookie[]): Promise<string> {
  try {
    const response = await httpText(LIBRARY_URL, {
      headers: {
        cookie: cookieHeader(cookies),
        "user-agent": AUTH_USER_AGENT,
      },
      timeoutMs: 15_000,
    });
    const match =
      /"user_display_name"\s*:\s*"([^"]+)"/i.exec(response.text) ??
      /"display_name"\s*:\s*"([^"]+)"/i.exec(response.text) ??
      /"username"\s*:\s*"([^"]+)"/i.exec(response.text) ??
      /<span[^>]*class="[^"]*user[^"]*"[^>]*>([^<]{2,60})<\/span>/i.exec(response.text);
    return match?.[1]?.trim() || "Humble account";
  } catch {
    return "Humble account";
  }
}

/** One entitlement row from the `filterUserLibrary` server action. */
export interface HumbleCloudEntitlement {
  /** Entitlement id (used for the per-purchase platform detail page). */
  id: string;
  /** Display title; also the `{machine_name}_{human_name}` id suffix. */
  title: string;
  itemType: string;
  /** `download_drm_free` for DRM-free downloads, else a key/platform type. */
  type: string;
  /** Former `machine_name` — the stable per-product id. */
  contentId: string;
  productEntitlementId?: string;
}

export interface HumbleCloudLibrary {
  items: HumbleCloudEntitlement[];
}

export function getHumbleCookies(): AuthCookie[] {
  return readSecret<AuthCookie[]>(COOKIES_KEY) ?? [];
}

export async function humbleStartLogin(): Promise<HumbleSession> {
  const result = await openAuthWindow({
    provider: "humble",
    url: LOGIN_URL,
    title: "Humble Bundle Login",
    userAgent: AUTH_USER_AGENT,
    success: {
      kind: "cookies",
      matches: isHumbleLibraryUrl,
      domains: ["humblebundle.com"],
      settleMs: 1_000,
    },
  });
  const cookies = result.cookies ?? [];
  if (cookies.length === 0) {
    throw new Error("Humble login did not return a session cookie");
  }
  writeSecret(COOKIES_KEY, cookies);
  const session: HumbleSession = {
    username: await probeUsername(cookies),
    loggedInAt: Date.now(),
  };
  writeSecret(SESSION_KEY, session);
  return session;
}

export function humbleIsAuthenticated(): boolean {
  return getHumbleCookies().length > 0;
}

export async function humbleLogout(): Promise<null> {
  deleteSecret(COOKIES_KEY);
  deleteSecret(SESSION_KEY);
  closeAuthWindow("humble");
  await session.fromPartition(PARTITION).clearStorageData().catch(() => undefined);
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * In-page script (main world of the library page): verify the session,
 * discover the `filterUserLibrary` action id in the page chunks, then page
 * through the library 250 at a time. Returns entitlements only — raw
 * responses (which carry account details) never leave the page.
 */
const FETCH_LIBRARY_SCRIPT = `
(async function() {
  var html = document.documentElement.outerHTML;
  if (!/logged_in\\\\?":true/.test(html)) {
    return { loggedIn: false, items: [] };
  }
  var scriptPaths = Array.from(new Set(
    Array.from(html.matchAll(/\\/_next\\/static\\/[^\\s"'\\\\]+?\\.js/g)).map(function(m) { return m[0]; })
  ));
  var re = /createServerReference\\)\\("([0-9a-f]+)",[^;]{0,200}?"filterUserLibrary"\\)/;
  var actionId = null;
  for (var s = 0; s < scriptPaths.length; s++) {
    try {
      var chunkText = await (await fetch(scriptPaths[s], { credentials: 'same-origin' })).text();
      var found = re.exec(chunkText);
      if (found) { actionId = found[1]; break; }
    } catch (e) { /* try the next chunk */ }
  }
  if (!actionId) {
    throw new Error('filterUserLibrary action not found in ' + scriptPaths.length + ' page scripts');
  }
  var items = [];
  var page = 1;
  var totalPages = 1;
  while (page <= totalPages && page <= 100) {
    var args = {
      requestId: String(page), query: '', sort: 'mostRecent', cursor: '0',
      page: String(page), limit: '${LIBRARY_PAGE_SIZE}', hideRevealed: 'false',
      hideExpired: 'false', dateExpires: ''
    };
    var form = new FormData();
    for (var key in args) form.append('_1_' + key, args[key]);
    form.append('0', '[{"results":[],"pagination":{"page":1,"totalPages":1,"totalDocs":0},"success":true},"$K1"]');
    var resp = await fetch('/home/library', {
      method: 'POST', body: form, credentials: 'same-origin',
      headers: { 'next-action': actionId, 'Accept': 'text/x-component' }
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    var text = await resp.text();
    var parsed = null;
    var lines = text.split('\\n');
    for (var l = 0; l < lines.length; l++) {
      if (lines[l].indexOf('"results"') < 0) continue;
      var sep = lines[l].indexOf(':');
      if (sep < 0) continue;
      try {
        var candidate = JSON.parse(lines[l].slice(sep + 1).replaceAll('"$undefined"', 'null'));
        if (candidate && Array.isArray(candidate.results)) { parsed = candidate; break; }
      } catch (e) { /* try the next row */ }
    }
    if (!parsed) throw new Error('library page ' + page + ' could not be parsed');
    for (var r = 0; r < parsed.results.length; r++) {
      if (parsed.results[r]) items.push(parsed.results[r]);
    }
    totalPages = parsed.pagination && parsed.pagination.totalPages ? parsed.pagination.totalPages : page;
    page++;
  }
  return { loggedIn: true, items: items };
})()
`;

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Fetch the owned library through the site's own server action inside a
 * hidden window on the auth partition. Throws with a readable message on
 * any failure; callers fall back to the local Humble App scan.
 */
export async function fetchHumbleCloudLibrary(): Promise<HumbleCloudLibrary> {
  const ses = session.fromPartition(PARTITION, { cache: true });
  configureChallengeSession(ses, AUTH_USER_AGENT);
  // Re-apply the captured cookies (the partition may have been cleared by a
  // logout/login cycle while the secure copy survived).
  for (const cookie of getHumbleCookies()) {
    const domain = (cookie.domain ?? ".humblebundle.com").replace(/^\./, "");
    await ses.cookies
      .set({
        url: `https://${domain}/`,
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path ?? "/",
        secure: true,
      })
      .catch(() => undefined);
  }

  const win = new BrowserWindow({
    title: "Humble Library",
    width: 900,
    height: 640,
    show: false,
    resizable: false,
    autoHideMenuBar: true,
    webPreferences: {
      partition: PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  const contents = win.webContents;
  try {
    await Promise.race([
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Humble library page timed out")), 60_000);
        contents.once("did-finish-load", () => {
          clearTimeout(timer);
          resolve();
        });
        contents.once("did-fail-load", (_event, code, description) => {
          clearTimeout(timer);
          reject(new Error(`Humble library page failed to load (${code}: ${description})`));
        });
      }),
      // Redirects abort the loadURL promise (ERR_ABORTED) while the page
      // still finishes loading — the finish-load arm above is the signal.
      contents.loadURL(LIBRARY_URL).catch(() => undefined),
    ]);
    await sleep(1_000);

    // Poll for the result (Playnite-style): page promises are not always
    // awaited by `executeJavaScript`, so the script parks its result on
    // `window` and the host polls it out.
    const key = `giHumble${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    await contents.executeJavaScript(
      `(function(){ window.__gi = window.__gi || {}; (async function() { return (${FETCH_LIBRARY_SCRIPT}); })().then(` +
        `function(r) { window.__gi[${JSON.stringify(key)}] = { ok: true, v: r }; }, ` +
        `function(e) { window.__gi[${JSON.stringify(key)}] = { ok: false, v: String((e && e.message) || e) }; }); return true; })()`,
    );
    const deadline = Date.now() + 180_000;
    let payload: unknown = null;
    while (Date.now() < deadline) {
      await sleep(250);
      const polled = (await contents.executeJavaScript(
        `(function(){ var r = window.__gi && window.__gi[${JSON.stringify(key)}]; if (!r) return null; delete window.__gi[${JSON.stringify(key)}]; return JSON.stringify(r); })()`,
      )) as string | null;
      if (!polled) continue;
      payload = JSON.parse(polled) as { ok: boolean; v: unknown };
      break;
    }
    if (!payload || typeof payload !== "object") {
      throw new Error("Humble library request timed out");
    }
    const result = payload as { ok: boolean; v: unknown };
    if (!result.ok) {
      throw new Error(textField(result.v) || "Humble library request failed");
    }
    const value = result.v as { loggedIn?: unknown; items?: unknown };
    if (value.loggedIn !== true) {
      throw new Error("Humble session is not signed in — connect your account again.");
    }
    const rawItems = Array.isArray(value.items) ? value.items : [];
    const items: HumbleCloudEntitlement[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== "object") continue;
      const record = raw as Record<string, unknown>;
      const id = textField(record.id);
      const title = textField(record.title);
      const contentId = textField(record.contentId);
      if (!id || !title || !contentId) continue;
      items.push({
        id,
        title,
        itemType: textField(record.itemType),
        type: textField(record.type),
        contentId,
        productEntitlementId: textField(record.productEntitlementId) || undefined,
      });
    }
    return { items };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
