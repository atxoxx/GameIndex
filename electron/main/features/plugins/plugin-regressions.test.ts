import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  evaluatePluginSource,
  runPluginSearch,
  type HttpRequestOptions,
  type HttpResponseText,
} from "./sandbox";
import type { PluginManifest } from "./manifest";
import type { PluginRawResult } from "./types";

const PLUGINS_DIR = path.resolve(process.cwd(), "plugins");

type Responder = (url: string, options: HttpRequestOptions) => unknown;

interface RunPluginOptions {
  aliases?: string[];
  config?: Record<string, string>;
  releaseYear?: number | null;
  respond?: Responder;
  torrent?: (url: string) => unknown;
}

interface RunPluginResult {
  rows: PluginRawResult[];
  manifest: PluginManifest;
  requests: Array<{ method: string; url: string }>;
}

function pluginPath(file: string): string {
  return path.join(PLUGINS_DIR, file);
}

function pluginSuite(file: string) {
  // The production corpus is intentionally hosted outside this repository.
  // Keep the regression suite tracked and runnable wherever that corpus is mounted.
  return fs.existsSync(pluginPath(file)) ? describe : describe.skip;
}

function jsonResponse(value: unknown, url: string): HttpResponseText {
  return { status: 200, ok: true, url, text: JSON.stringify(value) };
}

function toResponse(value: unknown, url: string): HttpResponseText {
  if (typeof value === "string") return { status: 200, ok: true, url, text: value };
  if (value && typeof value === "object" && "status" in value) {
    const response = value as Partial<HttpResponseText>;
    const status = response.status ?? 200;
    return {
      status,
      ok: response.ok ?? (status >= 200 && status < 300),
      url: response.url ?? url,
      text: response.text ?? "",
      headers: response.headers,
    };
  }
  return jsonResponse(value, url);
}

async function runPlugin(
  file: string,
  query: string,
  options: RunPluginOptions = {},
): Promise<RunPluginResult> {
  const source = fs.readFileSync(pluginPath(file), "utf8");
  const manifest = await evaluatePluginSource(source, { pluginId: file });
  const requests: Array<{ method: string; url: string }> = [];

  const rows = await runPluginSearch({
    source,
    // Tests exercise parsing and control flow, not the production politeness delay.
    manifest: { ...manifest, rateLimitMs: 0 },
    query,
    aliases: options.aliases ?? [],
    releaseYear: options.releaseYear ?? null,
    config: options.config,
    limits: { timeoutMs: 10_000, maxRequests: 100 },
    httpText: async (url, request) => {
      requests.push({ method: request.method ?? "GET", url });
      if (!options.respond) throw new Error(`Unexpected HTTP request: ${url}`);
      return toResponse(await options.respond(url, request), url);
    },
    fetchTorrent: async (url) => {
      if (!options.torrent) return null;
      const value = await options.torrent(url);
      return value == null ? null : JSON.stringify(value);
    },
  });

  return { rows, manifest, requests };
}

function padHtml(body: string): string {
  return body + "<div>" + "x".repeat(700) + "</div>";
}

function magnet(hash: string): string {
  return "magnet:?xt=urn:btih:" + hash;
}

const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);

pluginSuite("romsfun.js")("RomsFun plugin regressions", () => {
  it("only accepts same-origin game URLs from REST search results", async () => {
    const { rows, requests, manifest } = await runPlugin("romsfun.js", "Test Game", {
      respond(url) {
        if (url.includes("/wp-json/wp/v2/search")) {
          return [
            { title: "Test Game", url: "https://evil.example/roms/psx/test-game.html" },
          ];
        }
        if (url.includes("romsfun.com/?s=")) return padHtml("<html><body>No hits</body></html>");
        if (url.startsWith("https://evil.example/")) return "";
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(manifest.allowedHosts).toContain("romsfun.com");
    expect(rows).toEqual([]);
    expect(requests.some((request) => request.url.startsWith("https://evil.example/"))).toBe(false);
  });

  it("accepts documented CDN hosts for minted download URLs", async () => {
    const { rows } = await runPlugin(
      "romsfun.js",
      "https://romsfun.com/download/test-game/1",
      {
        respond(url) {
          if (url.includes("admin-ajax.php")) {
            return {
              success: true,
              data: {
                download_url: "https://statics.romsfun.com/files/test-game.zip",
                file_name: "Test Game (USA).zip",
                file_size: "1 GB",
              },
            };
          }
          throw new Error(`Unexpected HTTP request: ${url}`);
        },
      },
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].directUrls).toEqual(["https://statics.romsfun.com/files/test-game.zip"]);
  });

  it("rejects minted download URLs outside the documented CDN hosts", async () => {
    const { rows } = await runPlugin(
      "romsfun.js",
      "https://romsfun.com/download/test-game/1",
      {
        respond(url) {
          if (url.includes("admin-ajax.php")) {
            return {
              success: true,
              data: {
                download_url: "http://127.0.0.1/internal.zip",
                file_name: "Test Game (USA).zip",
                file_size: "1 GB",
              },
            };
          }
          throw new Error(`Unexpected HTTP request: ${url}`);
        },
      },
    );

    expect(rows).toEqual([]);
  });
});

pluginSuite("zeigames.js")("ZeiGames plugin regressions", () => {
  it("keeps public direct links without probing or returning local targets", async () => {
    const searchHtml = padHtml(`
      <li data-role="activityItem" data-timestamp="1792196800">
        <a href="https://zeigames.com/topic/test-game" data-searchable>Test Game</a>
      </li>
    `);
    const topicHtml = '<a href="https://zeilink.net/c/abc123">container</a>';
    const { rows, requests, manifest } = await runPlugin("zeigames.js", "Test Game", {
      respond(url) {
        if (url.includes("zeigames.com/search/")) return searchHtml;
        if (url === "https://zeigames.com/topic/test-game") return topicHtml;
        if (url === "https://zeilink.net/api/public/container/abc123") {
          return {
            title: "Test Game",
            hosts: [{
              name: "mixed",
              links: [
                { url: "https://files.example.com/test-game.zip", fileSize: "1 GB" },
                { url: "http://127.0.0.1:8080/internal", fileSize: "1 GB" },
                { url: "https://localhost/test-game.zip", fileSize: "1 GB" },
                { url: "http://192.168.1.10/internal", fileSize: "1 GB" },
                { url: "https://2130706433/internal", fileSize: "1 GB" },
                { url: "https://[::1]/internal", fileSize: "1 GB" },
              ],
            }],
          };
        }
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(manifest.allowedHosts).toEqual(expect.arrayContaining(["zeigames.com", "zeilink.net"]));
    expect(rows).toHaveLength(1);
    expect(rows[0].directUrls).toEqual(["https://files.example.com/test-game.zip"]);
    expect(requests.some((request) => request.method === "HEAD")).toBe(false);
    expect(requests.some((request) => request.url.includes("127.0.0.1"))).toBe(false);
  });
});

pluginSuite("onlinefix.js")("OnlineFix plugin regressions", () => {
  function searchHtml(titles: string[]): string {
    return padHtml(titles.map((title, index) => `
      <a href="https://online-fix.me/game-${index}/"><h2 class="title">${title} по сети</h2></a>
    `).join(""));
  }

  it("does not match a different sequel numeral", async () => {
    const { rows } = await runPlugin("onlinefix.js", "GTA V", {
      respond(url) {
        if (url.includes("story=GTA%20V")) return searchHtml(["GTA 4", "GTA V"]);
        const match = /^https:\/\/online-fix\.me\/game-(\d+)\/$/.exec(url);
        if (match) return `<a href="${magnet(match[1] === "0" ? HASH_A : HASH_B)}">torrent</a>`;
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows).toHaveLength(1);
    // The plugin emits the raw site title, including the " по сети" suffix.
    expect(rows[0].title).toBe("GTA V по сети");
  });

  it("treats Arabic and Roman sequel numerals as equivalent", async () => {
    const { rows } = await runPlugin("onlinefix.js", "GTA 5", {
      respond(url) {
        if (url.includes("story=GTA%205")) return searchHtml(["GTA V"]);
        if (url === "https://online-fix.me/game-0/") {
          return `<a href="${magnet(HASH_A)}">torrent</a>`;
        }
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("GTA V по сети");
  });

  it("caps the candidate set before enrichment instead of returning unusable later rows", async () => {
    const titles = Array.from({ length: 7 }, (_, index) => `GTA V ${index + 1}`);
    const { rows, requests } = await runPlugin("onlinefix.js", "GTA V", {
      respond(url) {
        if (url.includes("story=GTA%20V")) return searchHtml(titles);
        const match = /^https:\/\/online-fix\.me\/game-(\d+)\/$/.exec(url);
        // Distinct infohash per candidate: the plugin dedupes identical
        // magnets, which would collapse the rows this test counts.
        if (match) return `<a href="${magnet(String(Number(match[1]) + 1).padStart(40, "0"))}">torrent</a>`;
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows).toHaveLength(6);
    expect(rows.every((row) => Boolean(row.magnet || row.torrentUrl))).toBe(true);
    expect(requests.filter((request) => /\/game-\d+\/$/.test(request.url))).toHaveLength(6);
  });
});

pluginSuite("freetp.js")("FreeTP plugin regressions", () => {
  it("continues to aliases when a valid search page has no posts", async () => {
    const { rows, requests } = await runPlugin("freetp.js", "Portal", {
      aliases: ["Portal 2"],
      respond(url) {
        const term = new URL(url).searchParams.get("story");
        if (term === "Portal") return '<input id="searchinput" value="Portal">No results';
        if (term === "Portal 2") {
          return '<input id="searchinput" value="Portal 2"><h2 class="title game-card__title"><a href="https://freetp.org/portal-2.html">Portal 2</a></h2>';
        }
        if (url === "https://freetp.org/portal-2.html") {
          return '<a href="/getfile-42">Portal 2.torrent</a> [6.46 GB]';
        }
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].matchTitle).toBe("Portal 2");
    expect(rows[0].browserUrl).toBe("https://freetp.org/getfile-42");
    expect(requests.filter((request) => request.url.includes("subaction=search"))).toHaveLength(2);
  });
});

pluginSuite("ankergames.js")("AnkerGames plugin regressions", () => {
  const catalog = {
    data: [{ slug: "test-game", title: "Test Game", size_gb: 12.5 }],
  };

  it("does not offer an update-only artifact as the full game", async () => {
    const { rows, requests } = await runPlugin("ankergames.js", "Test Game", {
      respond(url) {
        if (url.includes("/api/v1/games?search=")) return catalog;
        if (url === "https://ankergames.net/api/v1/games/test-game") {
          return {
            data: {
              files: [
                { id: 1, kind: "direct", artifact_type: "update" },
                { id: 2, kind: "direct", artifact_type: "online_fix" },
                { id: 3, kind: "direct", artifact_type: "extra" },
              ],
            },
          };
        }
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].directUrls).toBeUndefined();
    expect(requests.some((request) => request.url.includes("/csrf-token"))).toBe(false);
  });

  it("resolves a relative minted download page against the site origin", async () => {
    const { rows } = await runPlugin("ankergames.js", "Test Game", {
      respond(url, request) {
        if (url.includes("/api/v1/games?search=")) return catalog;
        if (url === "https://ankergames.net/api/v1/games/test-game") {
          return { data: { files: [{ id: 7, kind: "direct", artifact_type: "full" }] } };
        }
        if (url === "https://ankergames.net/csrf-token") return { token: "csrf" };
        if (url === "https://ankergames.net/generate-download-url/7" && request.method === "POST") {
          return { success: true, download_url: "/download/signed-token" };
        }
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows[0].directUrls).toEqual(["https://ankergames.net/download/signed-token"]);
  });
});

pluginSuite("byxatab.js")("ByXatab plugin regressions", () => {
  it("preserves torrent file names returned by the runtime", async () => {
    const { rows } = await runPlugin("byxatab.js", "Test Game", {
      respond(url) {
        if (url.includes("subaction=search")) {
          return padHtml('<a href="https://byxatab.com/test-game/" class="release"><img alt="Test Game"></a>');
        }
        if (url === "https://byxatab.com/test-game/") {
          return '<a href="https://byxatab.com/index.php?do=download&id=42" class="download-torrent">torrent</a>';
        }
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
      torrent() {
        return {
          name: "Test Game",
          totalSize: 123,
          infohash: HASH_A,
          files: [{ name: "game/setup.exe", size: 123 }],
        };
      },
    });

    expect(rows[0].fileList).toEqual([{ name: "game/setup.exe", size: 123 }]);
  });
});

pluginSuite("pcgamestorrents.js")("PCGamesTorrents plugin regressions", () => {
  it("parses release names containing the letter C", async () => {
    const { rows } = await runPlugin("pcgamestorrents.js", "Minecraft", {
      respond(url) {
        if (url === "https://pcgamestorrents.com/?s=Minecraft") {
          return '<h2><a href="https://pcgamestorrents.com/wrong-title/">Wrong title</a></h2>';
        }
        if (url === "https://pcgamestorrents.com/wrong-title/") {
          return "<div>Release Name: Minecraft 1.21.4-CODEX Cracked by: CODEX Release Size: 2 GB</div>";
        }
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].title).toContain("Minecraft");
    expect(rows[0].title).not.toBe("Wrong title");
    expect(rows[0].version).toBe("1.21.4");
    expect(rows[0].releaseGroup).toBe("CODEX");
  });
});

pluginSuite("yourbittorrent.js")("YourBittorrent plugin regressions", () => {
  it("honors the RFC 2822 timezone offset", async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <title>YourBittorrent</title>
        <item>
          <title>Test.Game.v1.0-CODEX</title>
          <link>https://yourbittorrent.com/torrent/123</link>
          <pubDate>Sat, 17 Oct 2026 05:25:43 +0200</pubDate>
          <description><![CDATA[Category: Games
Size: 1 GB
Seeds: 2
Leechers: 1]]></description>
          <enclosure url="https://yt.t0r.store/down/123.torrent" length="1073741824" type="application/x-bittorrent" />
        </item>
      </channel></rss>`;
    const { rows } = await runPlugin("yourbittorrent.js", "Test Game", {
      respond: () => rss,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].uploadDateIso).toBe("2026-10-17T03:25:43.000Z");
    expect(rows[0].uploadDate).toBe(Math.floor(Date.parse("2026-10-17T03:25:43.000Z") / 1000));
    // QuickJS evaluation can exceed the default 5s on a loaded runner.
  }, 20_000);
});

pluginSuite("hizsearch.js")("HizSearch plugin regressions", () => {
  it("declares its real egress and treats the session id as secret", async () => {
    const { manifest } = await runPlugin("hizsearch.js", "Test Game");

    expect(manifest.allowedHosts).toEqual(
      expect.arrayContaining(["hizsearch.pages.dev", "hizapi.onrender.com"]),
    );
    expect(manifest.config).toEqual([
      expect.objectContaining({ key: "sessionId", secret: true }),
    ]);
  });

  it("uses a distinct verification title that cannot merge with a real game row", async () => {
    const { rows, requests } = await runPlugin("hizsearch.js", "Test Game");

    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("Verification required: Test Game");
    expect(rows[0].category).toBe("Verification");
    expect(requests).toEqual([]);
  });
});

pluginSuite("vimm.js")("Vimm plugin regressions", () => {
  it("emits one row per disc/format and scopes reference hashes to their media entry", async () => {
    const md5A = "a".repeat(32);
    const md5B = "b".repeat(32);
    const media = [
      {
        ID: 1001,
        Zipped: 10,
        ZippedText: "10 MB",
        AltZipped: 0,
        AltZippedText: "",
        AltZipped2: 0,
        AltZipped2Text: "",
        GoodMd5: md5A,
        GoodSha1: "",
      },
      {
        ID: 1002,
        Zipped: 20,
        ZippedText: "20 MB",
        AltZipped: 0,
        AltZippedText: "",
        AltZipped2: 0,
        AltZipped2Text: "",
        GoodMd5: md5B,
        GoodSha1: "",
      },
    ];
    const gameHtml = `
      <meta property="og:title" content="Test Game (USA)">
      <a href="/vault/nintendo-64" class="active">Nintendo 64</a>
      <script>let media=${JSON.stringify(media)};</script>
    `;
    const { rows } = await runPlugin("vimm.js", "Test Game", {
      respond(url) {
        if (url === "https://vimm.net/vault/?p=list&q=Test%20Game") {
          return '<a href="/vault/999999">hidden</a><a href="/vault/123">Test Game (USA)</a>';
        }
        if (url === "https://vimm.net/vault/123") return gameHtml;
        throw new Error(`Unexpected HTTP request: ${url}`);
      },
    });

    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
    expect(rows.map((row) => row.directUrls)).toEqual([
      ["https://dl3.vimm.net/?mediaId=1001"],
      ["https://dl3.vimm.net/?mediaId=1002"],
    ]);
    expect(rows.map((row) => row.size)).toEqual(["10 MB", "20 MB"]);
    expect(rows[0].description).toContain(md5A);
    expect(rows[0].description).not.toContain(md5B);
    expect(rows[1].description).toContain(md5B);
    expect(rows[1].description).not.toContain(md5A);
    // Reference dat hashes describe extracted ROMs, not the zipped artifacts.
    expect(rows.every((row) => row.checksums === undefined)).toBe(true);
    expect(rows.every((row) => row.verified !== true)).toBe(true);
  });
});
