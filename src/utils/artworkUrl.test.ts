import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Game } from "../types/game";
import {
  isUsableImageUrl,
  toWebviewAssetUrl,
  normalizeGameArtworkUrls,
  safeArtworkUrl,
  thumbVariantUrl,
  resolveGameLogo,
} from "./artworkUrl";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));

const baseGame: Game = {
  id: "g1",
  name: "Test Game",
  path: "/games/test.exe",
  platform: "Local",
  installed: true,
  playTime: "0h",
  addedAt: 0,
};

describe("isUsableImageUrl", () => {
  beforeEach(() => vi.clearAllMocks());

  it("accepts base64 data URLs", () => {
    expect(isUsableImageUrl("data:image/jpeg;base64,abc")).toBe(true);
  });

  it("accepts asset-protocol URLs (asset:, http://asset.localhost/)", () => {
    expect(isUsableImageUrl("asset://localhost/C:/x.png")).toBe(true);
    expect(isUsableImageUrl("http://asset.localhost/C:/x.png")).toBe(true);
    expect(isUsableImageUrl("https://asset.localhost/C:/x.png")).toBe(true);
  });

  it("rejects raw file:// URLs the webview cannot load", () => {
    expect(isUsableImageUrl("file:///C:/Users/a/art.png")).toBe(false);
  });

  it("rejects undefined/null/empty", () => {
    expect(isUsableImageUrl(undefined)).toBe(false);
    expect(isUsableImageUrl(null)).toBe(false);
    expect(isUsableImageUrl("")).toBe(false);
  });
});

describe("toWebviewAssetUrl", () => {
  it("converts a percent-encoded Windows file:// URL to the asset protocol", () => {
    expect(toWebviewAssetUrl("file:///C:/Users/a/My%20Game.png")).toBe(
      "asset://localhost/" + encodeURIComponent("C:/Users/a/My Game.png")
    );
  });

  it("keeps the leading slash of unix-style file:// URLs", () => {
    expect(toWebviewAssetUrl("file:///home/user/game.png")).toBe(
      "asset://localhost/" + encodeURIComponent("/home/user/game.png")
    );
  });

  it("passes through non-file URLs unchanged", () => {
    expect(toWebviewAssetUrl("https://images.example.com/c.jpg")).toBe("https://images.example.com/c.jpg");
    expect(toWebviewAssetUrl("asset://localhost/x.png")).toBe("asset://localhost/x.png");
  });
});

describe("normalizeGameArtworkUrls", () => {
  it("repairs legacy file:// artwork fields on a game row", () => {
    const game: Game = {
      ...baseGame,
      coverArtUrl: "file:///C:/Users/a/cover.jpg",
      iconUrl: "file:///C:/Users/a/icon.png",
      bannerUrl: "https://images.example.com/banner.jpg",
      logoUrl: undefined,
    };
    const result = normalizeGameArtworkUrls(game);
    expect(result.coverArtUrl).toBe("asset://localhost/" + encodeURIComponent("C:/Users/a/cover.jpg"));
    expect(result.iconUrl).toBe("asset://localhost/" + encodeURIComponent("C:/Users/a/icon.png"));
    expect(result.bannerUrl).toBe("https://images.example.com/banner.jpg");
    expect(result.logoUrl).toBeUndefined();
  });

  it("returns the same object when nothing needs repair", () => {
    const game: Game = { ...baseGame, coverArtUrl: "giasset://local/x.png" };
    expect(normalizeGameArtworkUrls(game)).toBe(game);
  });
});

describe("safeArtworkUrl", () => {
  it("returns null for falsy or empty inputs", () => {
    expect(safeArtworkUrl(undefined)).toBeNull();
    expect(safeArtworkUrl(null)).toBeNull();
    expect(safeArtworkUrl("")).toBeNull();
    expect(safeArtworkUrl("   ")).toBeNull();
  });

  it("converts file:// URLs via toWebviewAssetUrl", () => {
    expect(safeArtworkUrl("file:///C:/Users/a/cover.png")).toBe(
      "asset://localhost/" + encodeURIComponent("C:/Users/a/cover.png")
    );
  });

  it("leaves http, https and data URLs untouched, and rewrites Tauri asset URLs", () => {
    expect(safeArtworkUrl("https://images.example.com/art.jpg")).toBe("https://images.example.com/art.jpg");
    expect(safeArtworkUrl("http://asset.localhost/art.jpg")).toBe("giasset://local/art.jpg");
    expect(safeArtworkUrl("data:image/png;base64,123")).toBe("data:image/png;base64,123");
  });

  it("converts raw local file paths via convertFileSrc", () => {
    expect(safeArtworkUrl("C:\\games\\icon.png")).toBe(
      "asset://localhost/" + encodeURIComponent("C:\\games\\icon.png")
    );
  });
});

describe("thumbVariantUrl", () => {
  it("rewrites a local grid cover to its honest PNG derivative", () => {
    expect(thumbVariantUrl("asset://localhost/artwork/g1/cover.png")).toBe(
      "giasset://local/artwork/g1/cover_thumb.png"
    );
    expect(thumbVariantUrl("http://asset.localhost/artwork/g1/banner.jpg")).toBe(
      "giasset://local/artwork/g1/banner_thumb.png"
    );
    expect(thumbVariantUrl("giasset://local/artwork/g1/hero.jpeg")).toBe(
      "giasset://local/artwork/g1/hero_thumb.png"
    );
  });

  it("keeps the source format for GIF/WebP derivatives, which are real bytes", () => {
    expect(thumbVariantUrl("giasset://local/artwork/g1/cover.gif")).toBe(
      "giasset://local/artwork/g1/cover_thumb.gif"
    );
    expect(thumbVariantUrl("giasset://local/artwork/g1/hero.webp")).toBe(
      "giasset://local/artwork/g1/hero_thumb.webp"
    );
  });

  it("handles percent-encoded Windows separators from convertFileSrc", () => {
    const url = "asset://localhost/" + encodeURIComponent("C:\\app\\artwork\\g1\\cover.jpg");
    expect(thumbVariantUrl(url)).toBe(
      "giasset://local/" + encodeURIComponent("C:\\app\\artwork\\g1\\") + "cover_thumb.png"
    );
    // Encoded separators are matched case-insensitively and after the last one.
    const lower = "giasset://local/" + encodeURIComponent("C:\\app\\artwork\\g1\\cover.jpg").replace(/%5C/g, "%5c");
    expect(thumbVariantUrl(lower)).toBe(
      "giasset://local/" + encodeURIComponent("C:\\app\\artwork\\g1\\").replace(/%5C/g, "%5c") + "cover_thumb.png"
    );
  });

  it("parses only the pathname and preserves cache-busting query/hash", () => {
    expect(
      thumbVariantUrl("giasset://local/artwork/g1/cover.png?t=1700000000")
    ).toBe("giasset://local/artwork/g1/cover_thumb.png?t=1700000000");
    expect(thumbVariantUrl("giasset://local/artwork/g1/cover.png#frag")).toBe(
      "giasset://local/artwork/g1/cover_thumb.png#frag"
    );
    expect(
      thumbVariantUrl("giasset://local/artwork/g1/cover.png?v=2#card")
    ).toBe("giasset://local/artwork/g1/cover_thumb.png?v=2#card");
    // A separator inside the query string must not be mistaken for the
    // artwork path's last separator.
    expect(
      thumbVariantUrl("giasset://local/artwork/g1/cover.png?next=/other/file.jpg")
    ).toBe("giasset://local/artwork/g1/cover_thumb.png?next=/other/file.jpg");
    // Encoded Windows separators plus a query string.
    const encoded = "giasset://local/" + encodeURIComponent("C:\\app\\artwork\\g1\\cover.png");
    expect(thumbVariantUrl(`${encoded}?t=42`)).toBe(
      "giasset://local/" + encodeURIComponent("C:\\app\\artwork\\g1\\") + "cover_thumb.png?t=42"
    );
  });

  it("downscales a Steam 2x CDN poster to its 1x sibling", () => {
    expect(
      thumbVariantUrl(
        "https://cdn.akamai.steamstatic.com/steam/apps/1245620/library_600x900_2x.jpg"
      )
    ).toBe(
      "https://cdn.akamai.steamstatic.com/steam/apps/1245620/library_600x900.jpg"
    );
    expect(
      thumbVariantUrl(
        "https://cdn.cloudflare.steamstatic.com/steam/apps/1245620/library_600x900_2x.jpg"
      )
    ).toBe(
      "https://cdn.akamai.steamstatic.com/steam/apps/1245620/library_600x900.jpg"
    );
    expect(
      thumbVariantUrl(
        "https://cdn.akamai.steamstatic.com/steam/apps/1245620/library_600x900_2x.jpg?t=1#p"
      )
    ).toBe(
      "https://cdn.akamai.steamstatic.com/steam/apps/1245620/library_600x900.jpg?t=1#p"
    );
  });

  it("returns null for remote, non-grid, or empty URLs", () => {
    expect(thumbVariantUrl("https://cdn.example.com/cover.jpg")).toBeNull();
    expect(thumbVariantUrl("asset://localhost/artwork/g1/logo.png")).toBeNull();
    expect(thumbVariantUrl("asset://localhost/artwork/g1/cover_thumb.webp")).toBeNull();
    expect(thumbVariantUrl(undefined)).toBeNull();
    expect(thumbVariantUrl(null)).toBeNull();
  });

  it("does not request a derivative for formats nativeImage cannot decode", () => {
    expect(thumbVariantUrl("asset://localhost/artwork/g1/cover.ico")).toBeNull();
    expect(thumbVariantUrl("asset://localhost/artwork/g1/cover.avif")).toBeNull();
  });
});

describe("resolveGameLogo", () => {
  it("returns null when game is undefined or null", () => {
    expect(resolveGameLogo(undefined)).toBeNull();
    expect(resolveGameLogo(null)).toBeNull();
  });

  it("prefers explicit logoUrl when present", () => {
    const game: Game = {
      ...baseGame,
      logoUrl: "https://example.com/logo.png",
      steamAppId: 1234,
    };
    expect(resolveGameLogo(game)).toBe("https://example.com/logo.png");
  });

  it("falls back to Steam CDN logo when steamAppId is present", () => {
    const game: Game = {
      ...baseGame,
      logoUrl: undefined,
      steamAppId: 105600,
    };
    expect(resolveGameLogo(game)).toBe("https://cdn.cloudflare.steamstatic.com/steam/apps/105600/logo.png");
  });

  it("returns null when neither logoUrl nor steamAppId are present", () => {
    const game: Game = {
      ...baseGame,
      logoUrl: undefined,
      steamAppId: undefined,
    };
    expect(resolveGameLogo(game)).toBeNull();
  });
});
