/**
 * Epic Games account login (Launcher OAuth).
 *
 * Ported from `src-tauri/src/epic/auth.rs`: the embedded browser completes the
 * Epic ID login and redirects to `localhost/launcher/authorized?code=…`; the
 * code is exchanged for launcher tokens with Epic's public client credential.
 *
 * Token refresh ROTATES both tokens, so refreshes are serialised behind a
 * per-store promise lock and the newest token pair is persisted before the
 * lock is released (the same pattern as `gogAuth.ts`). A failed refresh is a
 * hard auth-expired error — never the stale pair silently handed back.
 *
 * The launcher client identity (basic credential + `UELauncher/<version>`
 * user-agent) follows Legendary's remote config feed
 * (`api.legendary.gl/v1/version.json` → `egl_config`): fetched opportunistically
 * after each successful exchange, cached in the `kv` store, and fallen back to
 * the hardcoded constants below whenever the feed is unreachable.
 */
import { session } from "electron";
import { httpJson, httpText, formBody } from "../../lib/http";
import { deleteSecret, readSecret, writeSecret } from "../../lib/secureDocument";
import { closeAuthWindow, openAuthWindow, AUTH_USER_AGENT } from "../../surfaces/authWindow";

import {
  extractEpicAuthorizationCode,
  isEpicRedirect,
  isEpicRedirectPage,
} from "./authMatch";

const EPIC_AUTH_ENCODED =
  "MzRhMDJjZjhmNDQxNGUyOWIxNTkyMTg3NmRhMzZmOWE6ZGFhZmJjY2M3Mzc3NDUwMzlkZmZlNTNkOTRmYzc2Y2Y=";
const EPIC_FALLBACK_CLIENT_ID = "34a02cf8f4414e29b15921876da36f9a";
const EPIC_FALLBACK_CLIENT_SECRET = "daafbccc737745039dffe53d94fc76cf";
const EPIC_FALLBACK_VERSION = "11.0.1-14907503+++Portal+Release-Live";
const EPIC_TOKEN_URL =
  "https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token";
const EPIC_LOGIN_URL =
  "https://www.epicgames.com/id/login?redirectUrl=" +
  encodeURIComponent(
    "https://www.epicgames.com/id/api/redirect?clientId=34a02cf8f4414e29b15921876da36f9a&responseType=code",
  );
const EPIC_VERSION_FEED_URL = "https://api.legendary.gl/v1/version.json";
const TOKENS_KEY = "epic_tokens";
const EGL_CONFIG_KEY = "epic_egl_config";
const PARTITION = "persist:auth-epic";

export interface EpicTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Epoch ms at which the refresh token itself expires, when Epic said so. */
  refreshExpiresAt?: number;
  accountId: string;
  displayName?: string;
}

interface EpicTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  account_id?: string;
  display_name?: string;
  errorCode?: string;
  errorMessage?: string;
  /** Present on `corrective_action_required` token-endpoint failures. */
  correctiveAction?: string;
  continuationUrl?: string;
}

/** Remote launcher identity from the Legendary config feed (`egl_config`). */
export interface EpicEglConfig {
  clientId?: string;
  clientSecret?: string;
  version?: string;
  label?: string;
  fetchedAt?: number;
}

interface EpicVersionFeed {
  egl_config?: {
    client_id?: string;
    client_secret?: string;
    version?: string;
    label?: string;
  };
}

/** Cached remote config (last feed snapshot), or `null` before the first fetch. */
export function getEpicEglConfig(): EpicEglConfig | null {
  return readSecret<EpicEglConfig>(EGL_CONFIG_KEY);
}

/** Launcher user-agent for library/catalog/playtime calls (`UELauncher/<version> …`). */
export function getEpicLauncherUserAgent(): string {
  const version = getEpicEglConfig()?.version?.trim();
  return `UELauncher/${version || EPIC_FALLBACK_VERSION} Windows/10.0.19041.1.256.64bit`;
}

/** Store GraphQL user-agent (`EpicGamesLauncher/<version>`), per Legendary `egs.py`. */
export function getEpicStoreUserAgent(): string {
  const version = getEpicEglConfig()?.version?.trim();
  return `EpicGamesLauncher/${version || EPIC_FALLBACK_VERSION}`;
}

function epicBasicAuthorization(): string {
  const cached = getEpicEglConfig();
  const clientId = cached?.clientId?.trim();
  const clientSecret = cached?.clientSecret?.trim();
  if (clientId && clientSecret) {
    return Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64");
  }
  return EPIC_AUTH_ENCODED;
}

/**
 * Fetch the remote `egl_config` overrides and cache them in `kv`. Any failure
 * keeps whatever is already cached (or the hardcoded fallback constants).
 */
export async function refreshEpicEglConfig(): Promise<EpicEglConfig | null> {
  try {
    const feed = await httpJson<EpicVersionFeed>(EPIC_VERSION_FEED_URL, {
      headers: { "user-agent": AUTH_USER_AGENT },
      timeoutMs: 15_000,
    });
    const remote = feed?.egl_config;
    if (!remote) return getEpicEglConfig();
    const next: EpicEglConfig = {
      clientId: remote.client_id?.trim() || EPIC_FALLBACK_CLIENT_ID,
      clientSecret: remote.client_secret?.trim() || EPIC_FALLBACK_CLIENT_SECRET,
      version: remote.version?.trim() || undefined,
      label: remote.label?.trim() || undefined,
      fetchedAt: Date.now(),
    };
    writeSecret(EGL_CONFIG_KEY, next);
    return next;
  } catch (error) {
    console.warn("[epic] remote egl_config fetch failed, keeping cached identity:", error);
    return getEpicEglConfig();
  }
}

async function exchange(body: URLSearchParams): Promise<EpicTokens> {
  const response = await httpText(EPIC_TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: `basic ${epicBasicAuthorization()}`,
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": AUTH_USER_AGENT,
    },
    body,
    timeoutMs: 20_000,
  });
  let parsed: EpicTokenResponse;
  try {
    parsed = JSON.parse(response.text) as EpicTokenResponse;
  } catch {
    throw new Error(`Epic token exchange returned invalid JSON (HTTP ${response.status})`);
  }
  if (!response.ok || !parsed.access_token || !parsed.refresh_token || !parsed.account_id) {
    const code = parsed.errorCode ?? "";
    if (code.includes("corrective_action_required")) {
      // Epic demands an interactive step (2FA / consent / account recovery).
      // Surface the continuation URL so the caller can ask the user to open it.
      const action = parsed.correctiveAction?.trim() || "corrective_action_required";
      const detail = parsed.errorMessage?.trim() ? `${parsed.errorMessage.trim()} ` : "";
      const url = parsed.continuationUrl?.trim();
      throw new Error(
        `Epic sign-in needs attention (${action}): ${detail}complete the step in your browser` +
          (url ? ` — ${url}` : " (open epicgames.com and sign in there, then try again)"),
      );
    }
    throw new Error(
      parsed.errorMessage || parsed.errorCode
        ? `Epic login failed: ${parsed.errorMessage ?? parsed.errorCode}`
        : `Epic login failed (HTTP ${response.status})`,
    );
  }
  const tokens: EpicTokens = {
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    expiresAt: Date.now() + (parsed.expires_in ?? 3600) * 1000,
    refreshExpiresAt:
      parsed.refresh_token_expires_in && parsed.refresh_token_expires_in > 0
        ? Date.now() + parsed.refresh_token_expires_in * 1000
        : undefined,
    accountId: parsed.account_id,
    displayName: parsed.display_name,
  };
  // Persist BEFORE any other work in the caller, so a rotated refresh token
  // can never be lost between the network call and the next store write.
  writeSecret(TOKENS_KEY, tokens);
  // Opportunistically refresh the remote launcher identity for next time.
  void refreshEpicEglConfig();
  return tokens;
}

/** Open the embedded login and return the one-time authorization code. */
export async function epicStartLogin(): Promise<string> {
  const result = await openAuthWindow({
    provider: "epic",
    url: EPIC_LOGIN_URL,
    title: "Epic Games Login",
    userAgent: AUTH_USER_AGENT,
    resetSession: true,
    success: {
      kind: "body",
      matches: (url) => isEpicRedirectPage(url) || isEpicRedirect(url),
      extract: extractEpicAuthorizationCode,
      settleMs: 400,
    },
  });
  if (!result.code) throw new Error("Epic login did not return an authorization code");
  return result.code;
}

/** Exchange the auth code for tokens and persist them. */
export async function epicFinishLogin(authCode: string): Promise<EpicTokens> {
  const code = authCode.trim();
  if (!code) throw new Error("An Epic authorization code is required");
  return exchange(
    formBody({
      grant_type: "authorization_code",
      code,
      token_type: "eg1",
    }),
  );
}

export async function epicLoginWithRefreshToken(
  refreshToken: string,
  accountId: string,
  displayName?: string,
): Promise<EpicTokens> {
  const token = refreshToken.trim();
  if (!token) throw new Error("An Epic refresh token is required");
  const tokens = await exchange(
    formBody({
      grant_type: "refresh_token",
      refresh_token: token,
      token_type: "eg1",
    }),
  );
  if (accountId.trim()) tokens.accountId = accountId.trim();
  if (displayName?.trim()) tokens.displayName = displayName.trim();
  writeSecret(TOKENS_KEY, tokens);
  return tokens;
}

export function getEpicTokens(): EpicTokens | null {
  return readSecret<EpicTokens>(TOKENS_KEY);
}

export function epicIsAuthenticated(): boolean {
  return getEpicTokens() !== null;
}

export async function epicLogout(): Promise<null> {
  deleteSecret(TOKENS_KEY);
  closeAuthWindow("epic");
  await session.fromPartition(PARTITION).clearStorageData().catch(() => undefined);
  return null;
}

/**
 * Serialised refresh: concurrent callers share one in-flight exchange, and the
 * rotated pair is written to the store inside `exchange()` before this lock
 * releases. On failure the caller gets a clear auth-expired error (the message
 * contains "token" so the renderer's reconnect heuristics keep working)
 * instead of silently reusing a just-invalidated stale pair.
 */
let refreshInFlight: Promise<EpicTokens | null> | null = null;

export function refreshEpicIfNeeded(): Promise<EpicTokens | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async (): Promise<EpicTokens | null> => {
    try {
      const tokens = getEpicTokens();
      if (!tokens) return null;
      if (tokens.expiresAt - Date.now() > 5 * 60 * 1000) return tokens;
      try {
        return await epicLoginWithRefreshToken(
          tokens.refreshToken,
          tokens.accountId,
          tokens.displayName,
        );
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Epic token refresh failed — your Epic token is expired or revoked; ` +
            `reconnect your Epic account in Settings → Integrations. (${detail})`,
        );
      }
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}
