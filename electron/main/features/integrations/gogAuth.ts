/**
 * GOG account login (Galaxy OAuth + session cookies).
 *
 * Ported from `src-tauri/src/gog/auth.rs`: the embedded browser signs into
 * `login.gog.com`, GOG redirects to `embed.gog.com/on_login_success?code=…`,
 * and the code is exchanged through GOG's non-standard GET token endpoint.
 * The cookies captured from the same window are required for the owned-library
 * endpoint later.
 *
 * Two user ids matter and they are NOT the same value:
 *  • the token response's `user_id` — the Galaxy user id Heroic's gogdl
 *    credentials carry, and the segment Galaxy/gameplay endpoints expect
 *    (`galaxy-library.gog.com/users/<id>/releases`,
 *    `gameplay.gog.com/clients/<id>/playtime`);
 *  • the website account id from `menu.gog.com/v1/account/basic`.
 * Both are stored at login; `getGogGalaxyUserId()` prefers the Galaxy id.
 *
 * Token refresh ROTATES, so refreshes are serialised behind a promise lock
 * (same pattern as `epicAuth.ts`): the newest pair is persisted before the
 * lock releases, and a failed refresh throws a clear auth-expired error
 * (message contains "token") instead of quietly reusing the stale pair.
 */
import { session } from "electron";
import { httpJson } from "../../lib/http";
import { deleteSecret, readSecret, writeSecret } from "../../lib/secureDocument";
import {
  closeAuthWindow,
  openAuthWindow,
  AUTH_USER_AGENT,
  type AuthCookie,
} from "../../surfaces/authWindow";

import { isGogRedirect } from "./authMatch";

const GOG_CLIENT_ID = "46899977096215655";
const GOG_CLIENT_SECRET =
  "9d85c43b1482497dbbce61f6e4aa173a433796eeae2ca8c5f6129f2dc4de46d9";
const GOG_AUTH_URL =
  "https://login.gog.com/auth" +
  "?client_id=46899977096215655" +
  "&layout=galaxy" +
  "&redirect_uri=https%3A%2F%2Fembed.gog.com%2Fon_login_success%3Forigin%3Dclient" +
  "&response_type=code";
const GOG_TOKEN_URL = "https://auth.gog.com/token";
const GOG_REDIRECT_URI = "https://embed.gog.com/on_login_success?origin=client";
const TOKENS_KEY = "gog_tokens";
const SESSION_KEY = "gog_session";
const COOKIES_KEY = "gog_cookies";
const PARTITION = "persist:auth-gog";
const GOG_COOKIE_DOMAINS = ["gog.com", "gogcdn.com", "gog-static.com"];

export interface GogTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Website user id (menu/basic), for endpoints keyed by it. */
  userId: string;
  /** Galaxy numeric user id from the token response; gameplay/Galaxy key. */
  galaxyUserId?: string;
}

export interface GogSession {
  userId: string;
  username: string;
  /** Numeric galaxy user id, when the token exchange provided one. */
  galaxyUserId?: string;
  loggedInAt: number;
}

interface GogTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user_id?: string;
  error?: string;
  error_description?: string;
}

interface GogAccountBasic {
  userId?: string;
  username?: string;
  user_id?: string;
  email?: string;
  galaxyUserId?: string;
  galaxy_user_id?: string;
}

async function exchangeCode(code: string): Promise<GogTokenResponse> {
  const query = new URLSearchParams({
    client_id: GOG_CLIENT_ID,
    client_secret: GOG_CLIENT_SECRET,
    grant_type: "authorization_code",
    code,
    redirect_uri: GOG_REDIRECT_URI,
  });
  const response = await httpJson<GogTokenResponse>(`${GOG_TOKEN_URL}?${query.toString()}`, {
    headers: { "user-agent": AUTH_USER_AGENT },
    timeoutMs: 20_000,
  });
  if (!response.access_token || !response.refresh_token) {
    throw new Error(
      response.error_description || response.error || "GOG token exchange failed",
    );
  }
  return response;
}

async function fetchAccount(): Promise<GogAccountBasic | null> {
  const tokens = getGogTokens();
  if (!tokens) return null;
  try {
    return await httpJson<GogAccountBasic>("https://menu.gog.com/v1/account/basic", {
      headers: {
        authorization: `Bearer ${tokens.accessToken}`,
        "user-agent": AUTH_USER_AGENT,
      },
      timeoutMs: 15_000,
    });
  } catch (error) {
    console.warn("[gog] account probe failed:", error);
    return null;
  }
}

export function getGogTokens(): GogTokens | null {
  return readSecret<GogTokens>(TOKENS_KEY);
}

export function getGogSession(): GogSession | null {
  return readSecret<GogSession>(SESSION_KEY);
}

export function getGogCookies(): AuthCookie[] {
  return readSecret<AuthCookie[]>(COOKIES_KEY) ?? [];
}

/**
 * The id gameplay/Galaxy endpoints want: the token's Galaxy user id first,
 * then the session's, then whatever user id is on file. Empty when signed out.
 */
export function getGogGalaxyUserId(): string {
  const tokens = getGogTokens();
  const fromTokens = tokens?.galaxyUserId?.trim();
  if (fromTokens) return fromTokens;
  const fromSession = getGogSession()?.galaxyUserId?.trim();
  if (fromSession) return fromSession;
  return tokens?.userId?.trim() || getGogSession()?.userId?.trim() || "";
}

/** Embedded login + token exchange + cookie capture. */
export async function gogStartLogin(): Promise<GogSession> {
  const auth = await openAuthWindow({
    provider: "gog",
    url: GOG_AUTH_URL,
    title: "GOG Login",
    userAgent: AUTH_USER_AGENT,
    resetSession: true,
    success: {
      kind: "code",
      matches: isGogRedirect,
      param: "code",
      captureDomains: GOG_COOKIE_DOMAINS,
    },
  });
  if (!auth.code) throw new Error("GOG login did not return an authorization code");

  const response = await exchangeCode(auth.code);
  // The token endpoint's `user_id` is the Galaxy id (gogdl credentials shape).
  const galaxyUserId = response.user_id?.trim() || undefined;
  const tokens: GogTokens = {
    accessToken: response.access_token as string,
    refreshToken: response.refresh_token as string,
    expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
    userId: galaxyUserId ?? "",
    galaxyUserId,
  };
  writeSecret(TOKENS_KEY, tokens);
  if (auth.cookies && auth.cookies.length > 0) {
    writeSecret(COOKIES_KEY, auth.cookies);
  }

  const account = await fetchAccount();
  const accountGalaxyId =
    account?.galaxyUserId?.trim() || account?.galaxy_user_id?.trim() || undefined;
  const session: GogSession = {
    // Website id from menu/basic wins for display/session purposes; the
    // Galaxy id stays distinct so gameplay calls stop 403-ing with
    // "Wrong user" on accounts where the two differ.
    userId: account?.userId ?? account?.user_id ?? tokens.userId,
    username: account?.username ?? account?.email ?? "GOG account",
    galaxyUserId: galaxyUserId ?? accountGalaxyId,
    loggedInAt: Date.now(),
  };
  if (accountGalaxyId && !tokens.galaxyUserId) {
    tokens.galaxyUserId = accountGalaxyId;
    writeSecret(TOKENS_KEY, tokens);
  }
  writeSecret(SESSION_KEY, session);
  return session;
}

export function gogIsAuthenticated(): boolean {
  return getGogTokens() !== null;
}

export async function gogLogout(): Promise<null> {
  deleteSecret(TOKENS_KEY);
  deleteSecret(SESSION_KEY);
  deleteSecret(COOKIES_KEY);
  closeAuthWindow("gog");
  await session.fromPartition(PARTITION).clearStorageData().catch(() => undefined);
  return null;
}

/**
 * Serialised refresh (gogAuth mirrors epicAuth): concurrent callers share one
 * in-flight exchange and the rotated pair is persisted before the lock
 * releases. Failure throws an auth-expired error containing "token".
 */
let refreshInFlight: Promise<GogTokens | null> | null = null;

export function refreshGogIfNeeded(): Promise<GogTokens | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async (): Promise<GogTokens | null> => {
    try {
      const tokens = getGogTokens();
      if (!tokens) return null;
      if (tokens.expiresAt - Date.now() > 5 * 60 * 1000) return tokens;
      const query = new URLSearchParams({
        client_id: GOG_CLIENT_ID,
        client_secret: GOG_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
      });
      let response: GogTokenResponse;
      try {
        response = await httpJson<GogTokenResponse>(`${GOG_TOKEN_URL}?${query.toString()}`, {
          headers: { "user-agent": AUTH_USER_AGENT },
          timeoutMs: 20_000,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(
          `GOG token refresh failed — your GOG token is expired or revoked; ` +
            `reconnect your GOG account in Settings → Integrations. (${detail})`,
        );
      }
      if (!response.access_token) {
        throw new Error(
          `GOG token refresh failed — your GOG token is expired or revoked; ` +
            `reconnect your GOG account in Settings → Integrations. (${
              response.error_description || response.error || "empty token response"
            })`,
        );
      }
      const next: GogTokens = {
        accessToken: response.access_token,
        refreshToken: response.refresh_token ?? tokens.refreshToken,
        expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
        userId: response.user_id ?? tokens.userId,
        galaxyUserId: response.user_id ?? tokens.galaxyUserId ?? tokens.userId,
      };
      // Persist the rotated pair BEFORE releasing the lock.
      writeSecret(TOKENS_KEY, next);
      return next;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}
