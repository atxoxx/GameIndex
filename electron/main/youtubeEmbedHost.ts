/**
 * Loopback host for YouTube embeds in packaged builds.
 *
 * The packaged renderer is a `file://` page, so it has no http(s) origin.
 * YouTube now refuses to play an embed when the embedding document has no
 * valid HTTP Referer and shows "error 153" instead. A Referer header stamped
 * by the main process is dropped for that navigation, so the supported fix is
 * to host a tiny wrapper page on a real http origin:
 *
 *     file:// renderer
 *       └─ iframe http://127.0.0.1:<port>/youtube/<id>
 *            └─ iframe https://www.youtube.com/embed/<id>?origin=<wrapper>
 *
 * Only the wrapper moves to http. The renderer, its storage and every backend
 * connection stay on file://. Dev and web builds already have an http origin
 * and keep embedding YouTube directly (see `src/utils/youtube.ts`).
 *
 * The server binds to loopback only and serves nothing except a validated
 * video id, so a local page cannot use it as a proxy.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const PLAYER_ORIGIN = "https://www.youtube.com";

/** Player parameters safe to forward from the renderer to the embed. */
const FORWARDED_PARAMS = new Set([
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
]);

const IFRAME_ALLOW =
  "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function safeParam(key: string, value: string): string | null {
  if (!FORWARDED_PARAMS.has(key)) return null;
  if (key === "playlist") return YOUTUBE_ID_RE.test(value) ? value : null;
  if (key === "vq") return /^[a-z0-9]+$/i.test(value) ? value : null;
  if (/^-?\d+$/.test(value)) return value;
  return null;
}

/**
 * Build the wrapper document for one video. Exported for tests; returns null
 * for an id or parameter we will not forward.
 */
export function youtubeWrapperHtml(
  id: string,
  search: URLSearchParams,
  origin: string,
): string | null {
  if (!YOUTUBE_ID_RE.test(id)) return null;

  const player = new URL(`/embed/${id}`, PLAYER_ORIGIN);
  for (const [key, value] of search) {
    const safe = safeParam(key, value);
    if (safe !== null) player.searchParams.set(key, safe);
  }
  // Always the wrapper's own origin — never a value supplied by the caller.
  player.searchParams.set("origin", origin);

  const src = escapeHtml(player.toString());
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>YouTube player</title>
<style>html,body{margin:0;width:100%;height:100%;background:black;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>
</head>
<body>
<iframe src="${src}" title="YouTube player" allow="${IFRAME_ALLOW}" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
</body>
</html>`;
}

let server: http.Server | null = null;
let embedOrigin: string | null = null;
let starting: Promise<string | null> | null = null;

/** Origin for the wrapper, or null when the host is unavailable. */
export function getYouTubeEmbedOrigin(): string | null {
  return embedOrigin;
}

/** Start the loopback host once; later calls share the same origin. */
export function startYouTubeEmbedHost(): Promise<string | null> {
  if (embedOrigin) return Promise.resolve(embedOrigin);
  if (starting) return starting;

  starting = new Promise<string | null>((resolve) => {
    const host = http.createServer((request, response) => {
      if (
        !embedOrigin ||
        request.method !== "GET" ||
        request.headers.host?.toLowerCase() !== new URL(embedOrigin).host.toLowerCase()
      ) {
        response.writeHead(404).end();
        return;
      }

      let url: URL;
      try {
        url = new URL(request.url ?? "/", embedOrigin);
      } catch {
        response.writeHead(404).end();
        return;
      }

      const match = /^\/youtube\/([^/]+)\/?$/.exec(url.pathname);
      const html = match ? youtubeWrapperHtml(match[1], url.searchParams, embedOrigin) : null;
      if (!html) {
        response.writeHead(404).end();
        return;
      }

      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; " +
          "frame-src https://youtube.com https://*.youtube.com " +
          "https://youtube-nocookie.com https://*.youtube-nocookie.com " +
          "https://consent.youtube.com https://accounts.google.com https://*.google.com; " +
          "style-src 'unsafe-inline'",
        "Content-Type": "text/html; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(html);
    });

    host.once("error", (error) => {
      console.warn("[youtube-embed] loopback host failed to start:", error);
      server = null;
      embedOrigin = null;
      resolve(null);
    });

    host.listen({ host: "127.0.0.1", port: 0 }, () => {
      const address = host.address() as AddressInfo;
      server = host;
      embedOrigin = `http://127.0.0.1:${address.port}`;
      resolve(embedOrigin);
    });
  }).finally(() => {
    starting = null;
  });

  return starting;
}

/** Stop the loopback host (quit path / tests). */
export function stopYouTubeEmbedHost(): void {
  server?.close();
  server = null;
  embedOrigin = null;
  starting = null;
}
