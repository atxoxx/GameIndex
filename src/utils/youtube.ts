/**
 * YouTube URL helpers shared by the game, store, hero and mods players.
 *
 * Parsing is deliberately centralized: the old per-component regexes only
 * understood `watch?v=` when it was the first query parameter and missed
 * `shorts/`, `live/` and mobile share links, which rendered a broken player.
 *
 * Embeds also need an origin-aware URL. Packaged builds serve the renderer
 * from `file://`, where YouTube rejects embeds with error 153; the preload
 * exposes a loopback wrapper origin for that case. Dev/web builds have a real
 * http origin and embed YouTube directly.
 */

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOST_RE = /(^|\.)youtube(?:-nocookie)?\.com$/i;

export type YouTubeParam = string | number | boolean | null | undefined;

export interface YouTubeEmbedEnv {
  /** True when the page itself is served from http(s). */
  httpDocument: boolean;
  /** Loopback origin supplied by the Electron preload, or null. */
  bridgeOrigin: string | null;
}

/** Extract an 11-character video id from any common YouTube URL or a bare id. */
export function youtubeVideoId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;
  if (YOUTUBE_ID_RE.test(value)) return value;

  // Accept links copied without a scheme (`youtu.be/ID`, `www.youtube.com/...`).
  const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
    ? value
    : `https://${value}`;

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./i, "");
  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0];
    return id && YOUTUBE_ID_RE.test(id) ? id : null;
  }
  if (!YOUTUBE_HOST_RE.test(host)) return null;

  if (url.pathname === "/watch" || url.pathname === "/watch/") {
    const id = url.searchParams.get("v");
    return id && YOUTUBE_ID_RE.test(id) ? id : null;
  }

  const match = /^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(
    url.pathname,
  );
  return match?.[1] ?? null;
}

export function currentYouTubeEmbedEnv(): YouTubeEmbedEnv {
  if (typeof window === "undefined") {
    return { httpDocument: false, bridgeOrigin: null };
  }
  const protocol = window.location?.protocol;
  return {
    httpDocument:
      (protocol === "http:" || protocol === "https:") &&
      window.location.origin !== "null",
    bridgeOrigin: window.__giBridge?.youtubeEmbedOrigin ?? null,
  };
}

/**
 * Build the player URL. In a file:// renderer with a preload origin, the URL
 * points at the loopback wrapper; otherwise it is the regular YouTube embed.
 */
export function buildYouTubeEmbedUrl(
  id: string,
  params: Record<string, YouTubeParam> = {},
  env: YouTubeEmbedEnv = currentYouTubeEmbedEnv(),
): string {
  const wrapperOrigin =
    !env.httpDocument && env.bridgeOrigin ? env.bridgeOrigin : null;
  let target: URL;
  try {
    target = wrapperOrigin
      ? new URL(`/youtube/${encodeURIComponent(id)}`, wrapperOrigin)
      : new URL(`https://www.youtube.com/embed/${encodeURIComponent(id)}`);
  } catch {
    // A malformed preload origin must not take the whole player down.
    target = new URL(`https://www.youtube.com/embed/${encodeURIComponent(id)}`);
  }

  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === "") continue;
    target.searchParams.set(
      key,
      typeof value === "boolean" ? (value ? "1" : "0") : String(value),
    );
  }
  return target.toString();
}

export function youtubeEmbedUrl(
  id: string,
  params: Record<string, YouTubeParam> = {},
): string {
  return buildYouTubeEmbedUrl(id, params);
}

/** Player parameters worth keeping when a caller already supplies an embed URL. */
const EMBED_PARAMS = [
  "autoplay",
  "mute",
  "loop",
  "playlist",
  "rel",
  "modestbranding",
  "playsinline",
  "controls",
  "start",
  "end",
  "cc_load_policy",
  "vq",
  "iv_load_policy",
  "fs",
] as const;

/**
 * Embed URL for a YouTube link or embed URL, preserving its player params.
 * Returns null for anything that is not a YouTube video.
 */
export function youtubeEmbedFromUrl(
  url: string,
  params: Record<string, YouTubeParam> = {},
): string | null {
  const id = youtubeVideoId(url);
  if (!id) return null;

  const preserved: Record<string, YouTubeParam> = {};
  try {
    const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(url)
      ? url
      : `https://${url}`;
    const parsed = new URL(normalized);
    for (const key of EMBED_PARAMS) {
      const value = parsed.searchParams.get(key);
      if (value !== null) preserved[key] = value;
    }
    // Watch links use `t=42s`; the embed expects `start=42`.
    const startAt = parsed.searchParams.get("t");
    if (startAt && /^\d+s?$/.test(startAt)) {
      preserved.start = startAt.replace(/s$/, "");
    }
  } catch {
    // A bare id has no params to preserve.
  }

  return youtubeEmbedUrl(id, { ...preserved, ...params });
}

export function youtubeThumbnailUrl(
  id: string,
  quality: "default" | "mqdefault" | "hqdefault" | "maxresdefault" = "mqdefault",
): string {
  return `https://img.youtube.com/vi/${encodeURIComponent(id)}/${quality}.jpg`;
}

export function youtubeWatchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
}
