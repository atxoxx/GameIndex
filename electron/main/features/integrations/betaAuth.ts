/**
 * Embedded cookie/OAuth logins for the beta store clients.
 *
 * Battle.net, EA and itch.io sign in with cookies; Xbox/Microsoft uses an
 * authorization-code flow against the desktop (OOB) redirect, exchanging the
 * captured code for OAuth tokens and then running the Xbox Live token chain
 * (device proof key → user token → XSTS) whose results are stored encrypted
 * via `secureDocument`. The code path also captures cookies, so if the token
 * exchange fails the sign-in still succeeds as a cookie session and Xbox sync
 * falls back to the local install scan.
 *
 * Anything token-shaped lives only in `secureDocument` records; errors here
 * deliberately carry HTTP statuses/codes, never token material.
 */
import {
  createPrivateKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  type JsonWebKey,
  type KeyObject,
} from "node:crypto";
import { session } from "electron";
import { httpText } from "../../lib/http";
import { deleteSecret, readSecret, writeSecret } from "../../lib/secureDocument";
import {
  closeAuthWindow,
  openAuthWindow,
  AUTH_USER_AGENT,
  type AuthCookie,
  type AuthSuccess,
} from "../../surfaces/authWindow";

import {
  isBattleNetOverview,
  isEaLoggedIn,
  isItchLoggedIn,
  isXboxRedirect,
} from "./authMatch";

export type BetaAuthKey = "battlenet" | "ea" | "xbox" | "itch";

interface BetaAuthSpec {
  url: string;
  title: string;
  success: AuthSuccess;
  partition: string;
  cookiesKey: string;
  sessionKey: string;
  resetSession?: boolean;
}

const XBOX_CLIENT_ID = "38cd2fa8-66fd-4760-afb2-405eb65d5b0c";
const XBOX_REDIRECT = "https://login.live.com/oauth20_desktop.srf";
/**
 * v2 Xbox scope. The Nexorious #752 spike (validated against a live account)
 * found the legacy `service::user.auth.xboxlive.com::MBI_SSL` scope with old
 * public clients now rejected (`/user/authenticate` → 403); the working
 * combination is a public client + this scope + the desktop redirect above.
 *
 * UNVERIFIED: whether the client id above is registered as a public desktop
 * client for this redirect/scope cannot be confirmed from code alone. If it
 * is not, the token exchange below fails cleanly (cookie sign-in + local
 * scan still work) and the client id must be replaced.
 */
const XBOX_SCOPE = "XboxLive.signin offline_access";
const XBOX_AUTHORIZE_URL =
  "https://login.live.com/oauth20_authorize.srf" +
  `?client_id=${encodeURIComponent(XBOX_CLIENT_ID)}` +
  "&response_type=code" +
  `&scope=${encodeURIComponent(XBOX_SCOPE)}` +
  `&redirect_uri=${encodeURIComponent(XBOX_REDIRECT)}`;

/** Require the `code` param so an `?error=` redirect never settles the flow. */
function isXboxCodeRedirect(url: URL): boolean {
  return isXboxRedirect(url) && url.searchParams.has("code");
}

const SPECS: Record<BetaAuthKey, BetaAuthSpec> = {
  battlenet: {
    url: "https://account.battle.net/",
    title: "Battle.net Login",
    partition: "persist:auth-battlenet",
    cookiesKey: "battlenet_cookies",
    sessionKey: "battlenet_session",
    success: {
      kind: "cookies",
      matches: isBattleNetOverview,
      domains: ["battle.net", "blizzard.com"],
      settleMs: 1_000,
    },
  },
  ea: {
    url: "https://www.ea.com/login",
    title: "EA Login",
    partition: "persist:auth-ea",
    cookiesKey: "ea_cookies",
    sessionKey: "ea_session",
    success: {
      kind: "cookies",
      matches: isEaLoggedIn,
      domains: ["ea.com"],
      settleMs: 1_000,
    },
  },
  xbox: {
    url: XBOX_AUTHORIZE_URL,
    title: "Microsoft Account Login",
    partition: "persist:auth-xbox",
    cookiesKey: "xbox_cookies",
    sessionKey: "xbox_session",
    success: {
      // `code` kind: the shared auth window prevents the desktop redirect
      // from loading and hands back `code` (plus cookies for the listed
      // domains, preserving the previous cookie-capture fallback).
      kind: "code",
      matches: isXboxCodeRedirect,
      param: "code",
      captureDomains: ["live.com", "microsoft.com", "microsoftonline.com"],
    },
  },
  itch: {
    url: "https://itch.io/login",
    title: "itch.io Login",
    partition: "persist:auth-itch",
    cookiesKey: "itch_cookies",
    sessionKey: "itch_session",
    resetSession: true,
    success: {
      kind: "cookies",
      matches: isItchLoggedIn,
      domains: ["itch.io", "itch.zone"],
      settleMs: 1_000,
    },
  },
};

export interface BetaAuthSession {
  cookies: AuthCookie[];
  loggedInAt: number;
}

export function betaCookies(key: BetaAuthKey): AuthCookie[] {
  const spec = SPECS[key];
  return readSecret<AuthCookie[]>(spec.cookiesKey) ?? [];
}

// ── itch.io API key (encrypted secret, never in the settings document) ──

const ITCH_API_KEY_SECRET = "itch_api_key";

/** Stored itch.io API key, or null. Read only by the itch sync path. */
export function getStoredItchApiKey(): string | null {
  const value = readSecret<string>(ITCH_API_KEY_SECRET);
  return typeof value === "string" && value.trim() ? value : null;
}

export function hasStoredItchApiKey(): boolean {
  return getStoredItchApiKey() !== null;
}

export function storeItchApiKey(apiKey: string): void {
  writeSecret(ITCH_API_KEY_SECRET, apiKey.trim());
}

export function clearStoredItchApiKey(): void {
  deleteSecret(ITCH_API_KEY_SECRET);
}

// ── Xbox Live token chain ────────────────────────────────────────────────
//
// Shapes follow OpenXbox/xbox-webapi-python (AuthenticationManager for the
// OAuth2 + RPS user token, XALManager for the signed device/XSTS calls) and
// the Nexorious #752 spike notes: ECDSA P-256 proof-of-possession signing
// via the `RequestSigner` byte layout, `RpsTicket: "d=<accessToken>"` for
// the v2-scope token, and a device token included in the XSTS request.
// UNVERIFIED end-to-end (no live account here): the exact server acceptance
// of the Win32 device properties, the unsigned user-token call, and the
// MS-CV header (python's XAL flow sends a correlation vector; the manager
// flow does not, and neither do we).

const XBOX_OAUTH_SECRET = "xbox_oauth_tokens";
const XBOX_PROOF_KEY_SECRET = "xbox_proof_key";
const XBOX_DEVICE_TOKEN_SECRET = "xbox_device_token";
const XBOX_USER_TOKEN_SECRET = "xbox_user_token";
const XBOX_XSTS_TOKENS_SECRET = "xbox_xsts_tokens";
const XBOX_TOKEN_MARGIN_MS = 60_000;
/** `RequestSigner` signing policy (`DEFAULT_SIGNING_POLICY`, version 1). */
const XBOX_SIGNATURE_VERSION = 1;
const XBOX_SIGNATURE_MAX_BODY_BYTES = 8192;
/** Windows FILETIME epoch offset (100-ns intervals since 1601-01-01). */
const FILETIME_EPOCH_OFFSET = 116444736000000000n;

interface XboxOAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope?: string;
  userId?: string;
}

interface XboxProofKeyRecord {
  jwk: JsonWebKey;
  deviceId: string;
}

interface XboxTokenRecord {
  token: string;
  notAfter: number;
}

interface XboxXstsRecord extends XboxTokenRecord {
  xuid: string;
  userHash: string;
  relyingParty: string;
}

export interface XboxAuthorization {
  authorizationHeader: string;
  xuid: string;
}

interface LoadedProofKey {
  keyObject: KeyObject;
  proofField: Record<string, string>;
  deviceId: string;
}

function xboxTokenStillValid(notAfter: number): boolean {
  return Number.isFinite(notAfter) && notAfter > Date.now() + XBOX_TOKEN_MARGIN_MS;
}

function parseXboxNotAfter(value: unknown): number {
  const millis = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(millis) ? millis : 0;
}

function loadXboxProofKey(): LoadedProofKey {
  const stored = readSecret<XboxProofKeyRecord>(XBOX_PROOF_KEY_SECRET);
  if (
    stored &&
    typeof stored.deviceId === "string" &&
    stored.deviceId &&
    stored.jwk &&
    typeof stored.jwk.x === "string" &&
    typeof stored.jwk.y === "string" &&
    typeof stored.jwk.d === "string"
  ) {
    try {
      return {
        keyObject: createPrivateKey({ key: stored.jwk, format: "jwk" }),
        proofField: {
          use: "sig",
          alg: "ES256",
          kty: "EC",
          crv: "P-256",
          x: stored.jwk.x,
          y: stored.jwk.y,
        },
        deviceId: stored.deviceId,
      };
    } catch {
      /* corrupt stored key — fall through and mint a fresh one */
    }
  }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" }) as JsonWebKey;
  const deviceId = randomUUID().toUpperCase();
  writeSecret<XboxProofKeyRecord>(XBOX_PROOF_KEY_SECRET, { jwk, deviceId });
  return {
    keyObject: privateKey,
    proofField: {
      use: "sig",
      alg: "ES256",
      kty: "EC",
      crv: "P-256",
      x: jwk.x ?? "",
      y: jwk.y ?? "",
    },
    deviceId,
  };
}

/**
 * `Signature` header exactly as `RequestSigner.sign` builds it:
 * data = version‖0‖FILETIME‖0‖METHOD‖0‖path+query‖0‖authorization‖0‖body‖0,
 * SHA-256, ECDSA-P256 (r‖s); header = base64(version‖FILETIME‖r‖s).
 */
function signWithXboxProofKey(
  keyObject: KeyObject,
  method: string,
  url: string,
  body: string | Buffer,
  authorization: string,
): string {
  const parsed = new URL(url);
  const pathAndQuery = `${parsed.pathname}${parsed.search}`;
  const version = Buffer.alloc(4);
  version.writeUInt32BE(XBOX_SIGNATURE_VERSION, 0);
  const filetime = BigInt(Date.now()) * 10_000n + FILETIME_EPOCH_OFFSET;
  const timestamp = Buffer.alloc(8);
  timestamp.writeBigUInt64BE(filetime, 0);
  const bodyBuffer = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const data = Buffer.concat([
    version,
    Buffer.from([0]),
    timestamp,
    Buffer.from([0]),
    Buffer.from(method.toUpperCase(), "ascii"),
    Buffer.from([0]),
    Buffer.from(pathAndQuery, "ascii"),
    Buffer.from([0]),
    Buffer.from(authorization, "ascii"),
    Buffer.from([0]),
    bodyBuffer.subarray(0, Math.min(bodyBuffer.length, XBOX_SIGNATURE_MAX_BODY_BYTES)),
    Buffer.from([0]),
  ]);
  const signature = sign("SHA256", data, {
    key: keyObject,
    dsaEncoding: "ieee-p1363",
  }) as Buffer;
  return Buffer.concat([version, timestamp, signature]).toString("base64");
}

/** Sign an arbitrary Xbox request (used for signed data calls like TitleHub). */
export function signXboxRequest(
  method: string,
  url: string,
  body: string | Buffer,
  authorization: string,
): string {
  return signWithXboxProofKey(loadXboxProofKey().keyObject, method, url, body, authorization);
}

async function xboxPostJson(
  url: string,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await httpText(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      ...headers,
    },
    body,
    timeoutMs: 20_000,
    maxBytes: 1024 * 1024,
  });
  let json: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(response.text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      json = parsed as Record<string, unknown>;
    }
  } catch {
    /* non-JSON body: the status check below reports the failure */
  }
  return { status: response.status, json };
}

/** OAuth2 token endpoint (`AuthenticationManager._oauth2_token_request`). */
async function xboxOAuthTokenRequest(
  params: URLSearchParams,
): Promise<XboxOAuthTokens> {
  const response = await httpText("https://login.live.com/oauth20_token.srf", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: params.toString(),
    timeoutMs: 20_000,
    maxBytes: 1024 * 1024,
  });
  let json: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(response.text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      json = parsed as Record<string, unknown>;
    }
  } catch {
    /* handled by the status/token checks below */
  }
  const accessToken =
    typeof json.access_token === "string" ? json.access_token : "";
  if (response.status < 200 || response.status >= 300 || !accessToken) {
    const errorCode = typeof json.error === "string" ? json.error : "";
    throw new Error(
      `Microsoft token exchange failed (HTTP ${response.status}${
        errorCode ? `, ${errorCode}` : ""
      }).`,
    );
  }
  const expiresIn =
    typeof json.expires_in === "number" && Number.isFinite(json.expires_in)
      ? json.expires_in
      : 3600;
  return {
    accessToken,
    refreshToken:
      typeof json.refresh_token === "string" ? json.refresh_token : undefined,
    expiresAt: Date.now() + expiresIn * 1000,
    scope: typeof json.scope === "string" ? json.scope : undefined,
    userId: typeof json.user_id === "string" ? json.user_id : undefined,
  };
}

async function ensureXboxAccessToken(): Promise<string> {
  const stored = readSecret<XboxOAuthTokens>(XBOX_OAUTH_SECRET);
  if (
    stored &&
    typeof stored.accessToken === "string" &&
    stored.accessToken &&
    typeof stored.expiresAt === "number" &&
    stored.expiresAt > Date.now() + XBOX_TOKEN_MARGIN_MS
  ) {
    return stored.accessToken;
  }
  if (stored && typeof stored.refreshToken === "string" && stored.refreshToken) {
    const params = new URLSearchParams({
      grant_type: "refresh_token",
      scope: XBOX_SCOPE,
      refresh_token: stored.refreshToken,
      client_id: XBOX_CLIENT_ID,
    });
    const refreshed = await xboxOAuthTokenRequest(params);
    // Microsoft rotates refresh tokens; keep the old one only if the
    // response omitted a replacement.
    refreshed.refreshToken ??= stored.refreshToken;
    writeSecret(XBOX_OAUTH_SECRET, refreshed);
    return refreshed.accessToken;
  }
  throw new Error("Xbox sign-in has no usable token; reconnect Xbox.");
}

/** Device token (`XALManager.request_device_token`, signed, ProofOfPossession). */
async function ensureXboxDeviceToken(): Promise<string> {
  const stored = readSecret<XboxTokenRecord>(XBOX_DEVICE_TOKEN_SECRET);
  if (stored && typeof stored.token === "string" && stored.token && xboxTokenStillValid(stored.notAfter)) {
    return stored.token;
  }
  const proof = loadXboxProofKey();
  const url = "https://device.auth.xboxlive.com/device/authenticate";
  const body = JSON.stringify({
    RelyingParty: "http://auth.xboxlive.com",
    TokenType: "JWT",
    Properties: {
      AuthMethod: "ProofOfPossession",
      Id: proof.deviceId,
      DeviceType: "Win32",
      Version: "10.0.19041",
      ProofKey: proof.proofField,
    },
  });
  const signature = signWithXboxProofKey(proof.keyObject, "POST", url, body, "");
  const { status, json } = await xboxPostJson(url, body, {
    "x-xbl-contract-version": "1",
    signature,
  });
  const token = typeof json.Token === "string" ? json.Token : "";
  if (status < 200 || status >= 300 || !token) {
    throw new Error(`Xbox device authentication failed (HTTP ${status}).`);
  }
  writeSecret<XboxTokenRecord>(XBOX_DEVICE_TOKEN_SECRET, {
    token,
    notAfter: parseXboxNotAfter(json.NotAfter),
  });
  return token;
}

/** User token (`AuthenticationManager.request_user_token`, RPS flow). */
async function ensureXboxUserToken(): Promise<string> {
  const stored = readSecret<XboxTokenRecord>(XBOX_USER_TOKEN_SECRET);
  if (stored && typeof stored.token === "string" && stored.token && xboxTokenStillValid(stored.notAfter)) {
    return stored.token;
  }
  const accessToken = await ensureXboxAccessToken();
  const { status, json } = await xboxPostJson(
    "https://user.auth.xboxlive.com/user/authenticate",
    JSON.stringify({
      RelyingParty: "http://auth.xboxlive.com",
      TokenType: "JWT",
      Properties: {
        AuthMethod: "RPS",
        SiteName: "user.auth.xboxlive.com",
        RpsTicket: `d=${accessToken}`,
      },
    }),
    { "x-xbl-contract-version": "1" },
  );
  const token = typeof json.Token === "string" ? json.Token : "";
  if (status < 200 || status >= 300 || !token) {
    throw new Error(`Xbox user authentication failed (HTTP ${status}).`);
  }
  writeSecret<XboxTokenRecord>(XBOX_USER_TOKEN_SECRET, {
    token,
    notAfter: parseXboxNotAfter(json.NotAfter),
  });
  return token;
}

/** XSTS token for one relying party (`XALManager.xsts_authorization`, signed). */
async function ensureXboxXstsToken(relyingParty: string): Promise<XboxXstsRecord> {
  const stored =
    readSecret<Record<string, XboxXstsRecord>>(XBOX_XSTS_TOKENS_SECRET) ?? {};
  const cached = stored[relyingParty];
  if (
    cached &&
    typeof cached.token === "string" &&
    cached.token &&
    cached.xuid &&
    cached.userHash &&
    xboxTokenStillValid(cached.notAfter)
  ) {
    return cached;
  }
  const [userToken, deviceToken] = await Promise.all([
    ensureXboxUserToken(),
    ensureXboxDeviceToken(),
  ]);
  const url = "https://xsts.auth.xboxlive.com/xsts/authorize";
  const body = JSON.stringify({
    RelyingParty: relyingParty,
    TokenType: "JWT",
    Properties: {
      SandboxId: "RETAIL",
      UserTokens: [userToken],
      DeviceToken: deviceToken,
    },
  });
  const signature = signWithXboxProofKey(
    loadXboxProofKey().keyObject,
    "POST",
    url,
    body,
    "",
  );
  const { status, json } = await xboxPostJson(url, body, {
    "x-xbl-contract-version": "1",
    signature,
  });
  const token = typeof json.Token === "string" ? json.Token : "";
  const claims = json.DisplayClaims as
    | { xui?: Array<Record<string, unknown>> }
    | undefined;
  const xui = Array.isArray(claims?.xui) ? claims.xui[0] : undefined;
  const xuid = typeof xui?.xid === "string" ? xui.xid : "";
  const userHash = typeof xui?.uhs === "string" ? xui.uhs : "";
  if (status < 200 || status >= 300 || !token || !xuid || !userHash) {
    throw new Error(`Xbox XSTS authorization failed (HTTP ${status}).`);
  }
  const record: XboxXstsRecord = {
    token,
    notAfter: parseXboxNotAfter(json.NotAfter),
    xuid,
    userHash,
    relyingParty,
  };
  stored[relyingParty] = record;
  writeSecret(XBOX_XSTS_TOKENS_SECRET, stored);
  return record;
}

/**
 * A usable `XBL3.0` authorization header for `relyingParty`, refreshing the
 * OAuth token and re-running the device/user/XSTS chain when needed.
 * Returns null on any failure — callers fall back to local-only sync.
 * Error messages logged here never contain token material.
 */
export async function getXboxAuthorization(
  relyingParty = "http://xboxlive.com",
): Promise<XboxAuthorization | null> {
  try {
    await ensureXboxAccessToken();
    const xsts = await ensureXboxXstsToken(relyingParty);
    return {
      authorizationHeader: `XBL3.0 x=${xsts.userHash};${xsts.token}`,
      xuid: xsts.xuid,
    };
  } catch (error) {
    console.warn(
      `[betaAuth] Xbox token chain failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}

/**
 * Exchange a captured authorization code, persist the OAuth tokens, and
 * prime the chain (device/user/XSTS for the default relying party) so the
 * first sync can reuse them. Throws on failure; the caller keeps the
 * cookie session as fallback.
 */
export async function primeXboxTokensFromCode(code: string): Promise<void> {
  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    scope: XBOX_SCOPE,
    redirect_uri: XBOX_REDIRECT,
    client_id: XBOX_CLIENT_ID,
  });
  const tokens = await xboxOAuthTokenRequest(params);
  writeSecret(XBOX_OAUTH_SECRET, tokens);
  const authorization = await getXboxAuthorization();
  if (!authorization) {
    throw new Error("Xbox token chain did not produce an authorization token.");
  }
}

function clearXboxSecrets(): void {
  deleteSecret(XBOX_OAUTH_SECRET);
  deleteSecret(XBOX_PROOF_KEY_SECRET);
  deleteSecret(XBOX_DEVICE_TOKEN_SECRET);
  deleteSecret(XBOX_USER_TOKEN_SECRET);
  deleteSecret(XBOX_XSTS_TOKENS_SECRET);
}

export async function betaStartLogin(key: BetaAuthKey): Promise<BetaAuthSession> {
  const spec = SPECS[key];
  const result = await openAuthWindow({
    provider: key,
    url: spec.url,
    title: spec.title,
    userAgent: AUTH_USER_AGENT,
    success: spec.success,
    resetSession: spec.resetSession,
  });
  const cookies = result.cookies ?? [];

  // Xbox: exchange the captured authorization code behind the existing
  // auth-window capture. Best-effort — a failed exchange (e.g. the client
  // id is not a registered public desktop client) must not fail the login;
  // the cookie session below still establishes the local connection.
  let xboxCode: string | null = null;
  if (key === "xbox") {
    xboxCode = result.code ?? null;
    if (!xboxCode && result.callbackUrl) {
      try {
        xboxCode = new URL(result.callbackUrl).searchParams.get("code");
      } catch {
        xboxCode = null;
      }
    }
    if (xboxCode) {
      try {
        await primeXboxTokensFromCode(xboxCode);
      } catch (error) {
        console.warn(
          `[betaAuth] Xbox token exchange failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  if (cookies.length === 0 && !xboxCode) {
    throw new Error(`${spec.title} did not return a session cookie`);
  }
  if (cookies.length > 0) {
    writeSecret(spec.cookiesKey, cookies);
  }
  const sessionRecord: BetaAuthSession = { cookies, loggedInAt: Date.now() };
  writeSecret(spec.sessionKey, sessionRecord);
  return sessionRecord;
}

export function betaLogout(key: BetaAuthKey): void {
  const spec = SPECS[key];
  deleteSecret(spec.cookiesKey);
  deleteSecret(spec.sessionKey);
  if (key === "xbox") clearXboxSecrets();
  if (key === "itch") clearStoredItchApiKey();
  closeAuthWindow(key);
  void session.fromPartition(spec.partition).clearStorageData().catch(() => undefined);
}
