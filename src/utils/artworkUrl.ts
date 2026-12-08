import { convertFileSrc } from "@tauri-apps/api/core";
import { type Game, resolveSteamAppId } from "../types/game";
import { artworkThumbExtension, supportsArtworkDerivative } from "./artworkDerivatives";

/** Plain HTTP(S) URL - hoisted because these helpers run per card render. */
const HTTP_URL = /^https?:\/\//i;

/**
 * True iff a stored artwork URL can actually be rendered by the webview:
 * base64 data URLs, asset-protocol URLs, or (for legacy remote rows) a
 * plain http(s) URL. Raw `file://` URLs are blocked by the webview
 * (WebView2 refuses file: subresource loads from a tauri:// page), so
 * they are NOT considered usable here — callers should convert them with
 * `toWebviewAssetUrl` first.
 */
export function isUsableImageUrl(u: string | undefined | null): boolean {
  if (!u) return false;
  return (
    u.startsWith("data:") ||
    u.startsWith("giasset:") ||
    u.startsWith("asset:") ||
    u.startsWith("asset.localhost/") ||
    u.startsWith("http://asset.localhost/") ||
    u.startsWith("https://asset.localhost/") ||
    HTTP_URL.test(u)
  );
}

const TAURI_ASSET_URL =
  /^(?:https?:\/\/asset\.localhost|asset:\/\/localhost|https?:\/\/asset\.localhost)\/(.*)$/i;

/**
 * Rewrite a residual Tauri asset URL (`http://asset.localhost/…`) onto the
 * Electron `giasset://` scheme. Everything else is returned unchanged.
 */
export function normalizeAssetScheme(u: string): string {
  const match = TAURI_ASSET_URL.exec(u);
  return match ? `giasset://local/${match[1]}` : u;
}

/**
 * Convert a `file://` URL (what the backend `artwork_asset_url` command
 * returns) into an asset-protocol URL the webview is allowed to load.
 * Any other URL is returned unchanged.
 */
export function toWebviewAssetUrl(u: string): string {
  if (!u.startsWith("file://")) return u;
  // `Url::from_file_path` percent-encodes the path; undo that before
  // handing the absolute path to `convertFileSrc` (which re-encodes).
  // The path component starts after `file://`: on Windows it is
  // `/C:/...` (the leading slash is a URL artifact), on unix `/home/...`
  // (the leading slash belongs to the path).
  const decoded = decodeURIComponent(u.slice("file://".length));
  const path =
    decoded.startsWith("/") && /^\/[A-Za-z]:\//.test(decoded)
      ? decoded.slice(1)
      : decoded;
  return convertFileSrc(path);
}

/** Artwork display fields stored on a Game row. */
const ARTWORK_FIELDS = ["coverArtUrl", "iconUrl", "bannerUrl", "logoUrl"] as const;

/**
 * Repair legacy rows: before the asset protocol was enabled, artwork URLs
 * were persisted as `file://` URLs which the webview refuses to load.
 * Convert those back to loadable asset-protocol URLs on load.
 */
export function normalizeGameArtworkUrls(game: Game): Game {
  let changed = false;
  const next = { ...game };
  for (const field of ARTWORK_FIELDS) {
    const value = next[field];
    if (typeof value !== "string") continue;
    const normalized = normalizeAssetScheme(value);
    if (normalized !== value) {
      next[field] = normalized;
      changed = true;
      continue;
    }
    if (value.startsWith("file://")) {
      next[field] = toWebviewAssetUrl(value);
      changed = true;
    }
  }
  return changed ? next : game;
}

/**
 * Safely resolve any stored artwork URL or local filesystem path into
 * a URL loadable by the Tauri webview.
 * - Leaves http(s), data:, and asset-protocol URLs untouched.
 * - Converts file:// URLs via `toWebviewAssetUrl`.
 * - Converts bare absolute filesystem paths via `convertFileSrc`.
 * - Returns null for falsy / whitespace-only inputs.
 */
export function safeArtworkUrl(u: string | undefined | null): string | null {
  if (!u || typeof u !== "string") return null;
  const trimmed = u.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("file://")) {
    return toWebviewAssetUrl(trimmed);
  }
  const normalized = normalizeAssetScheme(trimmed);
  if (
    normalized.startsWith("data:") ||
    normalized.startsWith("giasset:") ||
    normalized.startsWith("asset:") ||
    normalized.startsWith("asset.localhost/") ||
    HTTP_URL.test(normalized)
  ) {
    return normalized;
  }
  try {
    return convertFileSrc(normalized);
  } catch {
    return normalized;
  }
}

const THUMB_BASENAME = /^(cover|banner|hero)\.([a-z0-9]+)$/i;
const STEAM_2X_POSTER =
  /^https:\/\/[^/]*steamstatic\.com\/steam\/apps\/(\d+)\/library_600x900_2x\.jpg$/i;
const WINDOWS_ABSOLUTE_PATH = /^[a-zA-Z]:[\\/]/;
const FILE_EXTENSION = /\.[a-z0-9]+$/i;

/**
 * Split a cache-busting query/hash off a URL so only its pathname is parsed.
 * Encoded `?`/`#` inside a Windows path are `%3F`/`%23`, so they never match.
 */
function splitUrlSuffix(url: string): { pathname: string; suffix: string } {
  let cut = url.length;
  const query = url.indexOf("?");
  if (query >= 0) cut = Math.min(cut, query);
  const hash = url.indexOf("#");
  if (hash >= 0) cut = Math.min(cut, hash);
  return { pathname: url.slice(0, cut), suffix: url.slice(cut) };
}

/**
 * Rewrite a disk-backed grid artwork URL to its downscaled derivative sibling
 * (e.g. `.../cover.jpg` → `.../cover_thumb.png`), the variant the backend
 * writes alongside the full-resolution file, or a `library_600x900_2x` Steam
 * CDN poster to its 1x sibling — a 1200×1800 bitmap decoded into a ~200px grid
 * card is exactly the image-cache waste WebKitGTK is worst at.
 *
 * Only the pathname is inspected, so query/hash cache-busters are preserved
 * (`cover.jpg?t=42` → `cover_thumb.png?t=42`). Returns null when no smaller
 * variant exists.
 */
export function thumbVariantUrl(url: string | undefined | null): string | null {
  if (!url || typeof url !== "string") return null;
  const normalized = normalizeAssetScheme(url);
  const { pathname, suffix } = splitUrlSuffix(normalized);

  const steamThumb = STEAM_2X_POSTER.exec(pathname);
  if (steamThumb) {
    return `https://cdn.akamai.steamstatic.com/steam/apps/${steamThumb[1]}/library_600x900.jpg${suffix}`;
  }

  const isLocalAsset =
    pathname.startsWith("giasset:") ||
    pathname.startsWith("asset:") ||
    pathname.startsWith("asset.localhost/") ||
    pathname.startsWith("http://asset.localhost/") ||
    pathname.startsWith("https://asset.localhost/") ||
    WINDOWS_ABSOLUTE_PATH.test(pathname) ||
    pathname.startsWith("/");
  if (!isLocalAsset) return null;

  // `convertFileSrc` percent-encodes the whole path on Windows, so a separator
  // can be `/`, `\`, `%2F` (1 char) or `%5C` (3 chars, any case). Track where
  // the last one actually ends so the basename is sliced at the right offset.
  const separator = /[/\\]|%(?:5c|2f)/gi;
  let sepEnd = 0;
  let match: RegExpExecArray | null;
  while ((match = separator.exec(pathname)) !== null) {
    sepEnd = match.index + match[0].length;
  }

  const base = pathname.slice(sepEnd);
  if (!THUMB_BASENAME.test(base)) return null;
  const sourceExtension = FILE_EXTENSION.exec(base)?.[0].slice(1) ?? "";
  // Shared with the backend: ICO/AVIF produce no derivative on either side.
  if (!supportsArtworkDerivative(sourceExtension)) return null;
  const derivativeExtension = artworkThumbExtension(sourceExtension);
  if (!derivativeExtension) return null;
  const derivative = base.replace(FILE_EXTENSION, `_thumb.${derivativeExtension}`);
  return `${pathname.slice(0, sepEnd)}${derivative}${suffix}`;
}

/**
 * Resolve an official clear logo URL for a game, checking `game.logoUrl`
 * first, and falling back to the canonical Steam CDN logo if the game
 * has a known Steam AppID.
 */
export function resolveGameLogo(game?: Game | null): string | null {
  if (!game) return null;
  if (game.logoUrl) {
    const safe = safeArtworkUrl(game.logoUrl);
    if (safe) return safe;
  }
  const steamAppId = resolveSteamAppId(game);
  if (steamAppId) {
    return `https://cdn.cloudflare.steamstatic.com/steam/apps/${steamAppId}/logo.png`;
  }
  return null;
}
