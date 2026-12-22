/**
 * Pure helper prelude available to every sandboxed plugin as `globalThis.gi`.
 *
 * The source is evaluated in QuickJS before the plugin file. It only uses the
 * JavaScript language (no host functions, no network, no filesystem), so it
 * cannot widen the sandbox's capabilities. Sharing these parsing/title
 * helpers keeps site plugins small and consistent instead of copy-pasting
 * slightly different regexes into every file.
 */
export const PLUGIN_HELPER_SOURCE = String.raw`
var gi = (function () {
  function decodeEntities(value) {
    return String(value == null ? "" : value)
      .replace(/&#(\d+);/g, function (_, code) {
        return String.fromCharCode(parseInt(code, 10));
      })
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
        return String.fromCharCode(parseInt(hex, 16));
      })
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&#039;|&apos;/g, "'")
      .replace(/&nbsp;/g, " ");
  }

  function stripTags(value) {
    return String(value == null ? "" : value).replace(/<[^>]*>/g, "");
  }

  function formatBytes(bytes) {
    var n = Number(bytes);
    if (!isFinite(n) || n <= 0) return "";
    var units = ["B", "KB", "MB", "GB", "TB"];
    var i = 0;
    while (n >= 1024 && i < units.length - 1) {
      n = n / 1024;
      i++;
    }
    var rounded = i === 0 ? Math.round(n) : n >= 100 ? Math.round(n) : Math.round(n * 10) / 10;
    return rounded + " " + units[i];
  }

  function toBytes(num, unit) {
    var n = parseFloat(String(num == null ? "" : num).replace(",", "."));
    if (!isFinite(n) || n <= 0) return null;
    var u = String(unit || "").toUpperCase().replace("IB", "B");
    var mult = u === "TB" ? 1099511627776
      : u === "GB" ? 1073741824
      : u === "MB" ? 1048576
      : u === "KB" ? 1024
      : u === "B" ? 1 : 1;
    return Math.round(n * mult);
  }

  function parseSize(value) {
    var m = /([0-9]+(?:[.,][0-9]+)?)\s*(TB|GB|MB|KB|GiB|MiB|KiB|TiB|B)\b/i.exec(String(value == null ? "" : value));
    if (!m) return null;
    var num = m[1].replace(",", ".");
    var unit = m[2].toUpperCase().replace("IB", "B");
    var bytes = toBytes(num, unit);
    if (!bytes) return null;
    return { text: num + " " + unit, bytes: bytes };
  }

  function versionFromTitle(title) {
    var t = String(title == null ? "" : title);
    var verM = /\bv(\d+(?:\.\d+)+)/i.exec(t);
    var buildM = /\(\s*Build\s+([^)]+?)\s*\)/i.exec(t);
    if (verM && buildM) return "v" + verM[1] + " (Build " + buildM[1].trim() + ")";
    if (verM) return "v" + verM[1];
    if (buildM) return "Build " + buildM[1].trim();
    return "";
  }

  function releaseGroupFromText(text) {
    var m = /(?:Repack(?:ed)?\s+By|Released\s+By)\s*:?\s*([A-Za-z0-9 ._-]{2,40})/i.exec(String(text == null ? "" : text));
    if (m) {
      var group = m[1].replace(/\s+/g, " ").trim().split(/\s{2,}|\||\n/)[0];
      if (group) return group;
    }
    var scene = /-([A-Z][A-Z0-9]{2,})\s*$/.exec(String(text == null ? "" : text).trim());
    return scene ? scene[1] : "";
  }

  function cleanTitle(title) {
    var t = decodeEntities(stripTags(String(title == null ? "" : title)))
      .replace(/\s+/g, " ")
      .trim();
    t = t.replace(/\s+Free\s+Download\b[\s\S]*$/i, "");
    var prev;
    do {
      prev = t;
      t = t.replace(/\s*[\[(][^\[\]()]*\b(?:fitgirl|repack|dodi|steamrip|free download)\b[^\[\]()]*[\])]\s*$/i, "");
    } while (t !== prev);
    t = t.replace(/\s*\+\s*\d+\s*(?:DLCs?|Bonuses?)(?:\s*\/\s*Bonuses?)?\s*$/i, "");
    t = t.replace(/\s*\(\s*Build\s+[^)]*\)\s*$/i, "");
    t = t.replace(/\s*\b(?:deluxe|ultimate|complete|anniversary|goty|game of the year|digital|standard|collector'?s?|premium)\s+edition\b\s*$/i, "");
    t = t.replace(/\s*[-–—,:]?\s*v?\d+(?:\.\d+)+(?:[\w.\/-]*)?\s*$/i, "");
    t = t.replace(/^#\d+\s*/, "");
    var colon = /^(.*?):\s*(.+)$/.exec(t);
    if (
      colon &&
      (/\b(?:edition|deluxe|ultimate|complete|anniversary|goty|game of the year|collection|bundle|remaster|repack|dlc|bonus|current|update|build)\b/i.test(colon[2]) ||
        /\d+\.\d+/.test(colon[2]))
    ) {
      t = colon[1].trim();
    }
    return t.replace(/[\s,;–—:-]+$/, "").trim() || String(title == null ? "" : title).trim();
  }

  function absUrl(href, base) {
    var h = String(href == null ? "" : href).trim();
    if (!h) return "";
    if (/^https?:\/\//i.test(h)) return h;
    if (/^\/\//.test(h)) return "https:" + h;
    if (/^\//.test(h)) {
      var b = String(base || "").replace(/^(https?:\/\/[^/]+).*$/i, "$1");
      return (b || "https://example.com") + h;
    }
    return h;
  }

  function epochFromIso(iso) {
    if (!iso) return null;
    var ts = Date.parse(String(iso));
    return isFinite(ts) ? Math.floor(ts / 1000) : null;
  }

  function isChallengePage(html) {
    return /challenges\.cloudflare\.com|cf-challenge|Just a moment|cf-browser-verification|Attention Required|captcha-delivery|datadome/i.test(
      String(html == null ? "" : html),
    );
  }

  function extractReleaseMeta(input) {
    var raw = String(input == null ? "" : input);
    var text = raw.indexOf("<") !== -1 ? stripTags(raw) : raw;
    text = decodeEntities(text).replace(/\s+/g, " ");
    var out = {};

    var sizeM =
      /Repack Size\s*:?\s*(?:from\s*)?([0-9.,]+)\s*(TB|GB|MB|KB|GiB|MiB|KiB|TiB)\b/i.exec(text) ||
      /Download Size\s*:?\s*(?:from\s*)?([0-9.,]+)\s*(TB|GB|MB|KB|GiB|MiB|KiB|TiB)\b/i.exec(text) ||
      /Game\s*Size\s*:?\s*([0-9.,]+)\s*(TB|GB|MB|KB|GiB|MiB|KiB|TiB)\b/i.exec(text) ||
      /Original Size\s*:?\s*([0-9.,]+)\s*(TB|GB|MB|KB|GiB|MiB|KiB|TiB)\b/i.exec(text);
    if (sizeM) {
      var num = sizeM[1].replace(",", ".");
      var unit = sizeM[2].toUpperCase().replace("IB", "B");
      var bytes = toBytes(num, unit);
      if (bytes) {
        out.size = num + " " + unit;
        out.sizeBytes = bytes;
        out.sizeKind = "stated";
      }
    }

    var verM =
      /Game\s*version\s*:?\s*(v?\d[\w.\/-]*(?:\s*\(?Build\s+[^,;\n|)]+\)?)?)/i.exec(text) ||
      /<strong>\s*Version\s*<\/strong>\s*:\s*([^<]+)/i.exec(raw) ||
      /Version\s*:?\s*([0-9][\w.\/-]*(?:\s*\(?Build\s+[^,;\n|)]+\)?)?)/i.exec(text);
    if (verM) {
      var version = decodeEntities(String(verM[1] || "")).replace(/\s+/g, " ").trim();
      version = version.split(/\s*\|\s*/)[0].replace(/[.,;]+$/, "");
      if (version) {
        out.version = version;
        out.versionKind = "stated";
      }
    }
    if (!out.version) {
      var buildM = /\bBuild\s+([0-9]{3,})\b/i.exec(text);
      if (buildM) {
        out.version = "Build " + buildM[1];
        out.versionKind = "stated";
      }
    }

    var group = releaseGroupFromText(text);
    if (group) out.releaseGroup = group;

    var og =
      /property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(raw) ||
      /content=["']([^"']+)["'][^>]*property=["']og:image["']/i.exec(raw);
    if (og) out.coverUrl = decodeEntities(og[1]).trim();

    var published =
      /property=["']article:published_time["'][^>]*content=["']([^"']+)["']/i.exec(raw) ||
      /"datePublished"\s*:\s*"([^"]+)"/i.exec(raw);
    if (published) {
      var iso = decodeEntities(published[1]).trim();
      out.uploadDateIso = iso;
      var epoch = epochFromIso(iso);
      if (epoch) out.uploadDate = epoch;
    }

    return out;
  }

  return {
    decodeEntities: decodeEntities,
    stripTags: stripTags,
    formatBytes: formatBytes,
    toBytes: toBytes,
    parseSize: parseSize,
    versionFromTitle: versionFromTitle,
    releaseGroupFromText: releaseGroupFromText,
    cleanTitle: cleanTitle,
    absUrl: absUrl,
    epochFromIso: epochFromIso,
    isChallengePage: isChallengePage,
    extractReleaseMeta: extractReleaseMeta
  };
})();
globalThis.gi = gi;
`;
