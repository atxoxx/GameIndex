/**
 * Video URL helpers for YouTube and Twitch trailers.
 *
 *  Lives in its own file (not the VideosSection component) so the
 *  same logic can be reused by the Store GameDetail page without
 *  re-implementing the embed/parent-parameter dance.
 *
 *  Twitch embeds require a `parent=` query parameter matching the
 *  embedding page's hostname; otherwise the player rejects the
 *  embed (error 1000). We pass the runtime hostname plus the
 *  common Tauri + localhost fallbacks so dev, prod, and Tauri 1.x
 *  builds all work.
 *
 *  YouTube parsing/embedding lives in `utils/youtube` because a packaged
 *  file:// renderer needs the loopback wrapper origin from the preload.
 */

import {
  youtubeEmbedFromUrl,
  youtubeThumbnailUrl,
  youtubeVideoId,
  type YouTubeParam,
} from "../../utils/youtube";

/** A link that can play in a native <video> element instead of an embed. */
const DIRECT_VIDEO_RE = /\.(?:mp4|m4v|webm|ogv|ogg)(?:$|[?#])/i;

export function isDirectVideoUrl(url: string): boolean {
  return Boolean(url) && DIRECT_VIDEO_RE.test(url.trim());
}

export function getVideoEmbedUrl(
  url: string,
  params: Record<string, YouTubeParam> = {},
): string | null {
  if (!url) return null;

  const autoplay = params.autoplay ? "true" : "false";

  const buildParents = (): string => {
    const hosts = new Set<string>(["localhost", "127.0.0.1", "tauri.localhost"]);
    if (typeof window !== "undefined" && window.location?.hostname) {
      hosts.add(window.location.hostname);
    }
    return Array.from(hosts)
      .map((h) => `parent=${encodeURIComponent(h)}`)
      .join("&");
  };

  // Twitch VOD
  const twitchVod = url.match(/twitch\.tv\/videos\/(\d+)/i);
  if (twitchVod) {
    const t = url.match(/[?&]t=([0-9hms]+)/i);
    const time = t ? `&time=${t[1]}` : "";
    return `https://player.twitch.tv/?video=v${twitchVod[1]}${time}&${buildParents()}&autoplay=${autoplay}`;
  }
  // Twitch clip
  const twitchClip = url.match(/(?:clips\.twitch\.tv\/|twitch\.tv\/[^/]+\/clip\/)([A-Za-z0-9_-]+)/i);
  if (twitchClip) {
    return `https://clips.twitch.tv/embed?clip=${twitchClip[1]}&${buildParents()}&autoplay=${autoplay}`;
  }
  // Twitch live channel
  const twitchChannel = url.match(/^https?:\/\/(?:www\.)?twitch\.tv\/([a-zA-Z0-9_]+)\/?$/i);
  if (twitchChannel) {
    const ch = twitchChannel[1].toLowerCase();
    const reserved = new Set([
      "videos", "directory", "settings", "subs", "wallet", "drops",
      "prime", "turbo", "login", "signup", "about",
    ]);
    if (!reserved.has(ch)) {
      return `https://player.twitch.tv/?channel=${twitchChannel[1]}&${buildParents()}&autoplay=${autoplay}`;
    }
  }
  // YouTube — shorts/live/mobile share links are normalized to an embed id.
  const youtubeEmbed = youtubeEmbedFromUrl(url, params);
  if (youtubeEmbed) return youtubeEmbed;
  return null;
}

export function getVideoThumbnail(
  url: string
): { kind: "youtube"; src: string } | { kind: "twitch" } | null {
  if (!url) return null;
  const youtubeId = youtubeVideoId(url);
  if (youtubeId) {
    return { kind: "youtube", src: youtubeThumbnailUrl(youtubeId) };
  }
  if (/twitch\.tv|clips\.twitch\.tv/i.test(url)) {
    return { kind: "twitch" };
  }
  return null;
}
