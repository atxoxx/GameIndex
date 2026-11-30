import type { WebGameSource } from "../../../../src/types/webgames";

/**
 * Portals whose game page refuses to be framed (X-Frame-Options/CSP
 * `frame-ancestors`). They are loaded top-level in the player window instead of
 * inside the local shell's `<webview>`.
 */
export const TOP_LEVEL_SOURCES: ReadonlySet<WebGameSource> = new Set(["spawn"]);

export function isTopLevelWebGameSource(source: WebGameSource): boolean {
  return TOP_LEVEL_SOURCES.has(source);
}

/** Portals with a hosted creation/studio page that the app can open. */
export const CREATOR_SOURCES: ReadonlySet<WebGameSource> = new Set(["spawn"]);

export function supportsWebGameCreator(source: WebGameSource): boolean {
  return CREATOR_SOURCES.has(source);
}

/**
 * Top-level players keep one window per source and navigate it to the next
 * game; the framed players keep one window per source+game.
 */
export function webGamePlayerKey(source: WebGameSource, gameId: string): string {
  return isTopLevelWebGameSource(source) ? source : `${source}:${gameId}`;
}

/**
 * Popups a top-level player may open as an in-app child window (same session
 * partition), so a portal login/OAuth flow can complete and hand control back.
 * Everything else still goes to the system browser.
 */
const TOP_LEVEL_POPUP_HOSTS =
  /(^|\.)(spawn\.co|bigspawn\.net|spawnfile\.io|google\.com|discord\.com|discordapp\.com|apple\.com)$/i;

export function isTopLevelPopupAllowed(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && TOP_LEVEL_POPUP_HOSTS.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * A 403 on the game document is how Spawn's guest/automation fence answers.
 * The player window cannot render a useful game in that case, so the window is
 * handed off to the system browser.
 */
export function shouldHandOffToBrowser(statusCode: number): boolean {
  return statusCode === 403;
}
