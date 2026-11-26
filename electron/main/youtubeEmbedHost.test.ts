import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  getYouTubeEmbedOrigin,
  startYouTubeEmbedHost,
  stopYouTubeEmbedHost,
  youtubeWrapperHtml,
} from "./youtubeEmbedHost";

const VIDEO_ID = "dQw4w9WgXcQ";
const WRAPPER_ORIGIN = "http://127.0.0.1:5555";

function playerSrc(html: string): URL {
  const match = /src="([^"]+)"/.exec(html);
  if (!match) throw new Error("wrapper had no iframe src");
  return new URL(match[1].replace(/&amp;/g, "&"));
}

function get(
  origin: string,
  path: string,
  host = new URL(origin).host,
): Promise<{ body: string; headers: http.IncomingHttpHeaders; status: number }> {
  return new Promise((resolve, reject) => {
    const request = http.get(`${origin}${path}`, { headers: { host } }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () =>
        resolve({ body, headers: response.headers, status: response.statusCode ?? 0 }),
      );
    });
    request.on("error", reject);
  });
}

afterEach(() => {
  stopYouTubeEmbedHost();
});

describe("YouTube loopback wrapper", () => {
  it("points the player at the wrapper origin and forwards safe player params", () => {
    const params = new URLSearchParams(
      "autoplay=1&mute=1&start=42&playlist=dQw4w9WgXcQ&origin=https%3A%2F%2Fevil.test&bad=1",
    );

    const html = youtubeWrapperHtml(VIDEO_ID, params, WRAPPER_ORIGIN);
    expect(html).not.toBeNull();

    const src = playerSrc(html!);
    expect(src.origin).toBe("https://www.youtube.com");
    expect(src.pathname).toBe(`/embed/${VIDEO_ID}`);
    expect(src.searchParams.get("origin")).toBe(WRAPPER_ORIGIN);
    expect(src.searchParams.get("autoplay")).toBe("1");
    expect(src.searchParams.get("start")).toBe("42");
    expect(src.searchParams.get("bad")).toBeNull();
  });

  it("rejects malformed ids instead of embedding arbitrary paths", () => {
    expect(youtubeWrapperHtml("short", new URLSearchParams(), WRAPPER_ORIGIN)).toBeNull();
    expect(
      youtubeWrapperHtml('"><script>alert(1)</script>', new URLSearchParams(), WRAPPER_ORIGIN),
    ).toBeNull();
  });

  it("serves only a validated wrapper to its own Host", async () => {
    const origin = await startYouTubeEmbedHost();
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(getYouTubeEmbedOrigin()).toBe(origin);

    const ok = await get(origin!, `/youtube/${VIDEO_ID}?autoplay=1&origin=https%3A%2F%2Fevil.test`);
    expect(ok.status).toBe(200);
    expect(ok.body).toContain(`origin=${encodeURIComponent(origin!)}`);
    expect(String(ok.headers["content-security-policy"])).toContain(
      "frame-src https://youtube.com https://*.youtube.com",
    );

    expect((await get(origin!, "/youtube/short")).status).toBe(404);
    expect((await get(origin!, "/other")).status).toBe(404);
    expect((await get(origin!, `/youtube/${VIDEO_ID}`, "evil.test")).status).toBe(404);
  });
});
