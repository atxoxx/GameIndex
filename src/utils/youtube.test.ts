import { describe, expect, it } from "vitest";
import {
  buildYouTubeEmbedUrl,
  youtubeEmbedFromUrl,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
  youtubeVideoId,
} from "./youtube";

const VIDEO_ID = "dQw4w9WgXcQ";

describe("youtubeVideoId", () => {
  it("accepts every common YouTube link shape", () => {
    expect(youtubeVideoId(VIDEO_ID)).toBe(VIDEO_ID);
    expect(youtubeVideoId(`https://www.youtube.com/watch?v=${VIDEO_ID}&t=42`)).toBe(VIDEO_ID);
    expect(youtubeVideoId(`https://www.youtube.com/watch?app=desktop&v=${VIDEO_ID}`)).toBe(
      VIDEO_ID,
    );
    expect(youtubeVideoId(`https://youtu.be/${VIDEO_ID}?si=share`)).toBe(VIDEO_ID);
    expect(youtubeVideoId(`https://www.youtube.com/shorts/${VIDEO_ID}`)).toBe(VIDEO_ID);
    expect(youtubeVideoId(`https://youtube.com/live/${VIDEO_ID}?feature=share`)).toBe(VIDEO_ID);
    expect(youtubeVideoId(`https://www.youtube.com/embed/${VIDEO_ID}?start=5`)).toBe(VIDEO_ID);
    expect(youtubeVideoId(`youtu.be/${VIDEO_ID}`)).toBe(VIDEO_ID);
  });

  it("rejects non-YouTube and malformed values", () => {
    expect(youtubeVideoId("https://vimeo.com/12345")).toBeNull();
    expect(youtubeVideoId("https://example.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youtubeVideoId("short")).toBeNull();
    expect(youtubeVideoId("")).toBeNull();
    expect(youtubeVideoId(null)).toBeNull();
  });
});

describe("buildYouTubeEmbedUrl", () => {
  it("embeds directly when the document already has an http origin", () => {
    const src = new URL(
      buildYouTubeEmbedUrl(
        VIDEO_ID,
        { autoplay: true, mute: false },
        { httpDocument: true, bridgeOrigin: "http://127.0.0.1:5555" },
      ),
    );

    expect(src.origin).toBe("https://www.youtube.com");
    expect(src.pathname).toBe(`/embed/${VIDEO_ID}`);
    expect(src.searchParams.get("autoplay")).toBe("1");
    expect(src.searchParams.get("mute")).toBe("0");
  });

  it("routes a file:// renderer through the preload loopback origin", () => {
    const src = new URL(
      buildYouTubeEmbedUrl(
        VIDEO_ID,
        { autoplay: true, mute: true },
        { httpDocument: false, bridgeOrigin: "http://127.0.0.1:5555" },
      ),
    );

    expect(src.origin).toBe("http://127.0.0.1:5555");
    expect(src.pathname).toBe(`/youtube/${VIDEO_ID}`);
    expect(src.searchParams.get("autoplay")).toBe("1");
    expect(src.searchParams.get("mute")).toBe("1");
  });

  it("falls back to the direct embed when the loopback host is unavailable", () => {
    const src = new URL(
      buildYouTubeEmbedUrl(
        VIDEO_ID,
        {},
        { httpDocument: false, bridgeOrigin: null },
      ),
    );
    expect(src.origin).toBe("https://www.youtube.com");
  });

  it("uses the current document when no environment is supplied", () => {
    expect(youtubeEmbedUrl(VIDEO_ID)).toContain(`/embed/${VIDEO_ID}`);
  });
});

describe("youtubeEmbedFromUrl", () => {
  it("preserves player params already present on an embed URL", () => {
    const src = new URL(
      youtubeEmbedFromUrl(
        `https://www.youtube.com/embed/${VIDEO_ID}?autoplay=1&start=30`,
        { rel: 0 },
      )!,
    );

    expect(src.pathname).toBe(`/embed/${VIDEO_ID}`);
    expect(src.searchParams.get("autoplay")).toBe("1");
    expect(src.searchParams.get("start")).toBe("30");
    expect(src.searchParams.get("rel")).toBe("0");
  });

  it("maps a watch link's start time to the embed parameter", () => {
    const src = new URL(
      youtubeEmbedFromUrl(`https://www.youtube.com/watch?v=${VIDEO_ID}&t=42s`)!,
    );
    expect(src.searchParams.get("start")).toBe("42");
  });

  it("returns null for non-YouTube URLs", () => {
    expect(youtubeEmbedFromUrl("https://vimeo.com/12345")).toBeNull();
  });
});

describe("youtubeThumbnailUrl", () => {
  it("builds the CDN thumbnail for the requested quality", () => {
    expect(youtubeThumbnailUrl(VIDEO_ID)).toBe(
      `https://img.youtube.com/vi/${VIDEO_ID}/mqdefault.jpg`,
    );
    expect(youtubeThumbnailUrl(VIDEO_ID, "hqdefault")).toBe(
      `https://img.youtube.com/vi/${VIDEO_ID}/hqdefault.jpg`,
    );
  });
});
