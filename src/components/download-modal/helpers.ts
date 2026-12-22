import type { MatchedDownload } from "../../types/source";
import type { DownloadSearchResult } from "../../types/plugins";
import type {
  DisplayMatch,
  SourceFilterOption,
  PlatformFilter,
  DownloadTypeFilter,
  ParsedReleaseMeta,
  MirrorOption,
  SortKey,
} from "./types";
import {
  compareReleaseToInstalled,
  compareVersions,
  parseVersionFromTitle,
} from "../../utils/gameVersions";
import { matchesQuery, parseQuery } from "./searchQuery";

/** A search result row after duplicate merging, carrying the count of
 *  listings folded into it (`mirrorCount` >= 1 means there were N rows;
 *  the property itself is `undefined` on un-merged rows). */
export type DownloadSearchResultWithMirrors = DownloadSearchResult & {
  mirrorCount?: number;
};

/**
 * Normalised title key used for cross-provider dedupe: lowercase with
 * diacritics folded and every non-alphanumeric character collapsed to a
 * space, so "Hollow.Knight™ — Voidheart Edition" and the clean listing
 * share a key. Kept deliberately lighter than the Rust `normalize_title`
 * (no noise-token stripping) — two listings of the *same release* seen
 * from different sources differ far more in punctuation than in words.
 */
export function normalizeTitleKey(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

/** Small, stable FNV-1a hash used for DOM keys. */
function hashKey(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Stable display id for a search row.
 *
 * The previous id embedded the row's array index, so every streaming frame
 * rebuilt every id: React remounted all rows, selection moved, and the debrid
 * cache probes restarted their whole queue. Identity here is the provider +
 * source + release identity (infohash, title, first mirror, size, date), none
 * of which depends on list order.
 */
export function stableMatchId(
  match: Pick<
    DownloadSearchResult,
    "provider" | "sourceId" | "sourceName" | "title" | "infohash" | "uris" | "fileSize" | "uploadDate"
  > &
    Partial<
      Pick<DownloadSearchResult, "version" | "region" | "releaseGroup">
    >,
): string {
  const identity = [
    match.provider ?? "source",
    match.sourceId ?? "",
    match.sourceName ?? "",
    match.infohash?.trim().toLowerCase() ?? "",
    normalizeTitleKey(match.title ?? ""),
    (match.uris ?? [])[0] ?? "",
    match.fileSize ?? "",
    match.uploadDate ?? "",
    match.version?.trim().toLowerCase() ?? "",
    match.region?.trim().toLowerCase() ?? "",
    match.releaseGroup?.trim().toLowerCase() ?? "",
  ].join("\u0000");
  return `m-${hashKey(identity)}`;
}

/**
 * Collapse duplicate search results into the best row.
 *
 * Rows merge when they share a non-empty infohash (same torrent listed by
 * several plugins) or — for rows without one, which is every built-in
 * source hit — the same normalised title (see [`normalizeTitleKey`]). The
 * highest-scored row survives; the duplicates contribute nothing but their
 * mirrors: `uris` are appended (deduped), and `seeds`/`peers`/`verified`/
 * `torrentUrl` are only adopted when the kept row lacks them. `mirrorCount`
 * records how many listings were folded in, so the UI can badge rows that
 * are available from several sources.
 */
export function mergeDuplicateResults(
  results: DownloadSearchResult[],
): DownloadSearchResultWithMirrors[] {
  const out: DownloadSearchResultWithMirrors[] = [];
  const index = new Map<string, number>();
  for (const result of results) {
    // Identity aligns with the backend dedupe: a valid 40-hex infohash, or
    // the btih extracted from any magnet URI (source hits carry no
    // infohash field but their magnets name the same torrent).
    let infohash = result.infohash?.trim().toLowerCase() ?? "";
    if (!/^[0-9a-f]{40}$/.test(infohash)) {
      infohash = "";
      for (const uri of [result.magnet, ...(result.uris ?? [])]) {
        const found = uri ? /[?&]xt=urn:btih:([0-9a-fA-F]{40})/.exec(uri) : null;
        if (found) {
          infohash = found[1].toLowerCase();
          break;
        }
      }
    }
    const title = normalizeTitleKey(result.title);
    // Version/region/release group identify a distinct release even when the
    // displayed title is identical; without them the version picker would
    // have nothing left to list for plugin rows.
    const releaseKey = [
      result.version?.trim().toLowerCase() ?? "",
      result.region?.trim().toLowerCase() ?? "",
      result.releaseGroup?.trim().toLowerCase() ?? "",
    ].join("\u0000");
    // A one-word normalised title ("Tetris") is too collision-prone —
    // only multi-word titles participate in the title-key merge.
    const key =
      infohash ||
      (title.split(/\s+/).length >= 2 ? `t:${title}\u0000${releaseKey}` : "");
    if (!key) {
      out.push(result);
      continue;
    }
    const at = index.get(key);
    if (at == null) {
      index.set(key, out.length);
      out.push(result);
      continue;
    }
    const kept = out[at];
    const [winner, loser] =
      result.matchScore > kept.matchScore ? [result, kept] : [kept, result];
    const winnerMirrors = "mirrorCount" in winner ? (winner.mirrorCount ?? 1) : 1;
    const loserMirrors = "mirrorCount" in loser ? (loser.mirrorCount ?? 1) : 1;
    // The winner keeps its whole shape; the loser contributes its
    // mirrors and any missing swarm/verification data.
    const merged: DownloadSearchResultWithMirrors = {
      ...winner,
      mirrorCount: winnerMirrors + loserMirrors,
    };
    for (const uri of loser.uris) {
      if (uri && !merged.uris.includes(uri)) merged.uris.push(uri);
    }
    merged.seeds = merged.seeds ?? loser.seeds;
    merged.peers = merged.peers ?? loser.peers;
    merged.verified = merged.verified ?? loser.verified;
    merged.torrentUrl = merged.torrentUrl ?? loser.torrentUrl;
    merged.browserUrl = merged.browserUrl ?? loser.browserUrl;
    merged.referer = merged.referer ?? loser.referer;
    merged.detailUrl = merged.detailUrl ?? loser.detailUrl;
    merged.uploadDate = merged.uploadDate ?? loser.uploadDate;
    merged.pluginResultId = merged.pluginResultId ?? loser.pluginResultId ?? null;
    // A mirror that knows its size/version more authoritatively wins.
    const rank = (kind: string | undefined): number =>
      kind === "exact" ? 4 : kind === "stated" ? 3 : kind === "inferred" ? 2 : 1;
    if (
      rank(loser.sizeKind) > rank(merged.sizeKind) ||
      !String(merged.fileSize ?? "").trim()
    ) {
      merged.fileSize = loser.fileSize || merged.fileSize;
      merged.sizeKind = loser.sizeKind ?? merged.sizeKind;
    }
    if (
      rank(loser.versionKind) > rank(merged.versionKind) ||
      !String(merged.version ?? "").trim()
    ) {
      merged.version = loser.version ?? merged.version;
      merged.versionKind = loser.versionKind ?? merged.versionKind;
    }
    out[at] = merged;
  }
  return out;
}

/**
 * Single source of truth for "which URI does the user actually want to
 * download". The Rust match can carry explicit `uris` (mirrors) and an
 * optional convenience `magnet`. The user's selected mirror index wins
 * when it points at a real URI; otherwise we fall back to the magnet,
 * then to the first URI. Returning `null` is a hard signal that this
 * match has nothing downloadable.
 */
export function resolveSourceUri(
  match: MatchedDownload | undefined,
  mirrorIdx = 0,
): string | null {
  if (!match) return null;
  const mirrors = extractMirrors(match);
  if (mirrorIdx >= 0 && mirrorIdx < mirrors.length) {
    return mirrors[mirrorIdx].uri;
  }
  return mirrors[0]?.uri ?? null;
}

/**
 * Classify a resolved URI into the three engine paths we support.
 */
export function classifyUri(
  uri: string | null,
  knownTorrentUrl?: string | null,
): {
  isMagnet: boolean;
  isTorrentFile: boolean;
  isDirect: boolean;
} {
  const isMagnet = !!uri && uri.startsWith("magnet:");
  const isTorrentFile =
    !!uri &&
    (uri.endsWith(".torrent") ||
      uri.includes(".torrent?") ||
      (!!knownTorrentUrl && uri === knownTorrentUrl));
  const isDirect =
    !!uri &&
    !isMagnet &&
    !isTorrentFile &&
    (uri.startsWith("http://") || uri.startsWith("https://"));
  return { isMagnet, isTorrentFile, isDirect };
}

/**
 * Return the detail-page URL for a result that has no downloadable
 * URI (no magnet / .torrent / direct link) — i.e. a "web link only"
 * plugin hit.
 */
export function webUrlFor(
  match: DownloadSearchResult | undefined,
): string | null {
  if (!match) return null;
  if (resolveSourceUri(match, 0) != null) return null;
  const url = match.detailUrl;
  return url && url.trim() ? url : null;
}

/**
 * Whether a direct-link hoster / protector can or should be unlocked in a real browser.
 */
export function hosterNeedsBrowser(uri: string | null | undefined): boolean {
  if (!uri) return false;
  try {
    const urlObj = new URL(uri);
    const host = urlObj.hostname.toLowerCase();
    const path = urlObj.pathname.toLowerCase();

    // Link crypt / interstitial / paste containers (always require user interaction)
    if (host.includes("filecrypt.cc") || host.includes("filecrypt.co")) return true;
    if (host.includes("ouo.io") || host.includes("ouo.press")) return true;
    if (
      host.includes("pastebin.com") ||
      host.includes("rentry.co") ||
      host.includes("rentry.org") ||
      host.includes("controlc.com") ||
      host.includes("justpaste.it")
    ) {
      return true;
    }

    // Gofile folders (require webview solver or token derivation)
    if ((host.includes("gofile.io") || host.includes("gofilecdn")) && !path.includes("/download/")) return true;

    // AnkerGames hands out a signed download page (countdown + Cloudflare
    // Turnstile) instead of a file URL; only the in-app browser can solve it.
    if (
      host.includes("ankergames.net") &&
      (path.startsWith("/download/") || path.startsWith("/download-file/"))
    ) {
      return true;
    }

    // Known captcha-gated or browser-challenge hosters
    if (
      host.includes("rapidgator.net") ||
      host.includes("ddownload.com") ||
      host.includes("katfile.com") ||
      host.includes("nitroflare.com") ||
      host.includes("turbobit.net") ||
      host.includes("send.cm") ||
      host.includes("uploadhaven.com") ||
      host.includes("hexupload.net") ||
      host.includes("rosefile.net") ||
      host.includes("mexashare.com") ||
      host.includes("bowfile.com") ||
      host.includes("modsfire.com") ||
      host.includes("qiwi.gg") ||
      host.includes("freetp.org") ||
      host.includes("datavaults.co") ||
      host.includes("fileditchfiles") ||
      host.includes("privatebin.axekin.com") ||
      (host.includes("vikingfile") && path.startsWith("/f/")) ||
      (host.includes("datanodes.to") && !path.startsWith("/d/"))
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Whether a direct URI is an HTML surface (challenge page, countdown page,
 * link container) rather than a file the HTTP engine can fetch. Starting the
 * engine on one of these always "succeeds" and then writes the error page to
 * disk, so the download modal routes these straight to the browser resolver.
 */
export function browserOnlyHoster(uri: string | null | undefined): boolean {
  if (!uri) return false;
  try {
    const urlObj = new URL(uri);
    const host = urlObj.hostname.toLowerCase();
    const path = urlObj.pathname.toLowerCase();

    if (
      host.includes("ankergames.net") &&
      (path.startsWith("/download/") || path.startsWith("/download-file/"))
    ) {
      return true;
    }

    // FreeTP's DLE download endpoint only serves .torrent bytes after a
    // Turnstile challenge on the /getfile-<id> page. Plugins provide that
    // page as `browserUrl`; when it becomes the source URI, open the resolver
    // instead of saving the 403/interstitial HTML as a download.
    if (
      host.includes("freetp.org") &&
      (urlObj.searchParams.get("do") === "download" || path.includes("getfile-"))
    ) {
      return true;
    }

    // Hoster mirrors that hand a plain HTTP client an interstitial page
    // instead of the file; only the in-app browser can run their JS.
    if (
      host.includes("datavaults.co") ||
      host.includes("fileditchfiles") ||
      host.includes("privatebin.axekin.com") ||
      (host.includes("datanodes.to") && !path.startsWith("/d/"))
    ) {
      return true;
    }

    if (host.includes("filecrypt.cc") || host.includes("filecrypt.co")) return true;
    if (host.includes("ouo.io") || host.includes("ouo.press")) return true;
    return false;
  } catch {
    return false;
  }
}

/** Derive a friendly host label from a mirror URI for the chip picker. */
export function hostLabelForUri(uri: string, fallbackIndex = 0): string {
  if (!uri) return `Mirror ${fallbackIndex + 1}`;
  if (uri.startsWith("magnet:")) return "Magnet Link";
  try {
    const urlObj = new URL(uri);
    const host = urlObj.hostname.replace(/^www\./, "").toLowerCase();
    if (host.includes("filecrypt.cc") || host.includes("filecrypt.co")) return "Filecrypt Container";
    if (host.includes("ouo.io") || host.includes("ouo.press")) return "OuO Link";
    if (host.includes("rentry.co") || host.includes("rentry.org")) return "Rentry Mirror";
    if (host.includes("pastebin.com")) return "Pastebin Mirror";
    if (host.includes("arweave.net")) return "Arweave Direct";
    if (host.includes("vimm.net")) return "Vimm Vault Direct";
    if (host.includes("buzzheavier.com")) return "Buzzheavier";
    if (host.includes("datavaults.co")) return "DataVaults";
    if (host.includes("fileditchfiles")) return "FileDitch";
    if (host.includes("akirabox.com")) return "AkiraBox";
    if (host.includes("privatebin.axekin.com")) return "Paste Container";
    if (host.includes("gofile.io") || host.includes("gofilecdn")) return "Gofile";
    if (host.includes("datanodes.to")) return "Datanodes";
    if (host.includes("1fichier.com")) return "1fichier";
    if (host.includes("krakenfiles.com")) return "KrakenFiles";
    if (host.includes("qiwi.gg") || host.includes("qiwi.to")) return "Qiwi";
    if (host.includes("megaup.net")) return "MegaUp";
    if (host.includes("fuckingfast.co")) return "FuckingFast";
    if (host.includes("rootz.so")) return "Rootz";
    if (host.includes("vikingfile.com") || host.includes("vik1ngfile.site")) return "VikingFile";
    if (host.includes("mega.nz")) return "MEGA";
    if (host.includes("mediafire.com")) return "MediaFire";
    if (host.includes("pixeldrain.com")) return "Pixeldrain";
    if (host.includes("rapidgator.net")) return "Rapidgator";
    if (host.includes("ddownload.com")) return "DDownload";
    if (host.includes("katfile.com")) return "Katfile";
    if (host.includes("nitroflare.com")) return "Nitroflare";
    if (host.includes("turbobit.net")) return "Turbobit";
    if (host.includes("send.cm")) return "Send.cm";
    if (host.includes("uploadhaven.com")) return "UploadHaven";
    if (host.includes("hexupload.net")) return "HexUpload";
    if (host.includes("bowfile.com")) return "Bowfile";
    if (host.includes("modsfire.com")) return "ModsFire";
    if (host.includes("multiup.io") || host.includes("multiup.org")) return "MultiUp";
    if (host.includes("archive.org")) return "Internet Archive";
    if (urlObj.pathname.endsWith(".torrent")) return `${host} (.torrent)`;
    return urlObj.hostname.replace(/^www\./, "") || `Mirror ${fallbackIndex + 1}`;
  } catch {
    return `Mirror ${fallbackIndex + 1}`;
  }
}

/** Render a numeric byte count as a compact, human-readable size (binary units). */
export function formatByteSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const decimals = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unit]}`;
}

/** Parse human-readable byte sizes into numeric bytes (e.g. "62.4 GB" -> 67001489817). */
export function parseByteSize(sizeStr: string | number | null | undefined): number {
  if (typeof sizeStr === "number") return sizeStr;
  if (!sizeStr || typeof sizeStr !== "string") return 0;
  const match = sizeStr.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]+)?$/i);
  if (!match) return 0;
  const val = parseFloat(match[1]);
  if (Number.isNaN(val)) return 0;
  const unit = (match[2] || "B").toUpperCase();
  switch (unit) {
    case "TB":
    case "TIB":
      return val * 1024 * 1024 * 1024 * 1024;
    case "GB":
    case "GIB":
      return val * 1024 * 1024 * 1024;
    case "MB":
    case "MIB":
      return val * 1024 * 1024;
    case "KB":
    case "KIB":
      return val * 1024;
    case "B":
    default:
      return val;
  }
}

const KNOWN_SCENE_GROUPS = [
  "FitGirl",
  "DODI",
  "ElAmigos",
  "TENOKE",
  "RUNE",
  "CODEX",
  "FLT",
  "EMPRESS",
  "Razor1911",
  "GOG",
  "SteamRip",
  "KaOs",
  "SKIDROW",
  "Reloaded",
  "CPY",
  "Plaza",
  "TiNYiSO",
  "TinyRepacks",
  "Chimecho",
  "KaOsKrew",
  "VACE",
  "DEVIANCE",
  "HOODLUM",
  "Fairlight",
  "Unleashed",
  "PROPHET",
  "Repack",
];

const KNOWN_EDITIONS = [
  "Digital Deluxe Edition",
  "Deluxe Edition",
  "Game of the Year Edition",
  "GOTY Edition",
  "GOTY",
  "Ultimate Edition",
  "Complete Edition",
  "Definitive Edition",
  "Director's Cut",
  "Enhanced Edition",
  "Remastered",
  "Anniversary Edition",
  "Collector's Edition",
  "Gold Edition",
  "Special Edition",
  "Standard Edition",
];

/**
 * Extract intelligent release metadata (scene group, version, edition, multi-part, etc.).
 *
 * When a plugin supplies explicit `releaseGroup` / `version`, those values
 * win over the title heuristics — a plugin that parsed its own upstream
 * metadata is more reliable than guessing from the filename.
 */
export function parseReleaseMetadata(
  rawTitle: string,
  installedVersion?: string | null,
  pluginMeta?: Pick<DownloadSearchResult, "releaseGroup" | "version"> | null
): ParsedReleaseMeta {
  if (!rawTitle) return { cleanTitle: "" };

  const clean = rawTitle.trim();
  let detectedGroup: string | undefined;
  let detectedVersion: string | undefined;
  let detectedEdition: string | undefined;
  const detectedLanguages: string[] = [];
  let isMultiPart = false;
  let partCount: number | undefined;

  // 1. Detect Scene/Repack group
  for (const group of KNOWN_SCENE_GROUPS) {
    const regex = new RegExp(`(?:[\\[\\(\\-~ ._]|^)${group}(?:[\\]\\)\\-~ ._]|$)`, "i");
    if (regex.test(clean)) {
      detectedGroup = group;
      break;
    }
  }

  // 2. Detect Edition
  for (const edition of KNOWN_EDITIONS) {
    const regex = new RegExp(`(?:[\\[\\(\\-~ ._]|^)${edition}(?:[\\]\\)\\-~ ._]|$)`, "i");
    if (regex.test(clean)) {
      detectedEdition = edition;
      break;
    }
  }

  // 3. Detect Version (e.g. v1.0.4, Build 14820, Update 3, v20240812)
  const parsedVer = parseVersionFromTitle(clean);
  if (parsedVer) {
    const namedMatch = clean.match(/(?:build|update|patch|hotfix)\s*(?:#|v)?\s*[0-9]+[a-zA-Z0-9._\-]*/i);
    if (namedMatch) {
      detectedVersion = namedMatch[0].trim();
    } else {
      detectedVersion = parsedVer.startsWith("v") || parsedVer.startsWith("V") ? parsedVer : `v${parsedVer}`;
    }
  }

  // 4. Plugin-provided metadata takes precedence over title heuristics.
  const pluginGroup = pluginMeta?.releaseGroup?.trim();
  if (pluginGroup) detectedGroup = pluginGroup;
  const pluginVersion = pluginMeta?.version?.trim();
  if (pluginVersion) detectedVersion = pluginVersion;

  const versionComparison = compareReleaseToInstalled(
    pluginVersion || parsedVer,
    installedVersion
  );

  // 5. Detect Multi-language / Multi-part
  const multiLangMatch = clean.match(/MULTi\d+|ENG(?:\/FRA|\/GER|\/ESP|\/RUS|\/JPN|\/ITA|\/KOR|\/ZHO)*/i);
  if (multiLangMatch) {
    detectedLanguages.push(multiLangMatch[0]);
  }

  const multiPartMatch = clean.match(/(?:part|pt)[ ._-]?([0-9]+)(?:[ ._-]?(?:of|\/)[ ._-]?([0-9]+))?/i);
  if (multiPartMatch) {
    isMultiPart = true;
    if (multiPartMatch[2]) {
      partCount = parseInt(multiPartMatch[2], 10);
    }
  }

  return {
    cleanTitle: clean,
    group: detectedGroup,
    version: detectedVersion,
    versionComparison,
    edition: detectedEdition,
    languages: detectedLanguages.length > 0 ? detectedLanguages : undefined,
    isMultiPart,
    partCount,
  };
}

/** Extract unique scene/repack groups present across a list of matches. */
export function extractReleaseGroups(matches: DisplayMatch[]): string[] {
  const groups = new Set<string>();
  for (const m of matches) {
    const meta = parseReleaseMetadata(m.title, undefined, m);
    if (meta.group) {
      groups.add(meta.group);
    }
  }
  return Array.from(groups).sort((a, b) => a.localeCompare(b));
}

/** Extract structured mirror options from a display match. */
export function extractMirrors(
  match: (Pick<DownloadSearchResult, "sourceName" | "uris" | "magnet"> & {
    torrentUrl?: string | null;
  }) | null | undefined,
): MirrorOption[] {
  if (!match) return [];
  const mirrors: MirrorOption[] = [];
  const seenUris = new Set<string>();

  if (match.uris && match.uris.length > 0) {
    match.uris.forEach((uri, idx) => {
      if (!uri || seenUris.has(uri)) return;
      seenUris.add(uri);
      const { isMagnet, isTorrentFile, isDirect } = classifyUri(uri, match.torrentUrl);
      const label = hostLabelForUri(uri, idx);
      mirrors.push({
        index: mirrors.length,
        uri,
        label,
        hostName: label,
        isMagnet,
        isTorrentFile,
        isDirect,
        needsBrowser: hosterNeedsBrowser(uri),
      });
    });
  }

  // If explicit magnet is present and wasn't in uris, include it
  if (match.magnet && !seenUris.has(match.magnet)) {
    seenUris.add(match.magnet);
    mirrors.push({
      index: mirrors.length,
      uri: match.magnet,
      label: "Magnet Link",
      hostName: "Magnet",
      isMagnet: true,
      isTorrentFile: false,
      isDirect: false,
      needsBrowser: false,
    });
  }

  // If explicit .torrent URL is present and wasn't in uris, include it
  if (match.torrentUrl && !seenUris.has(match.torrentUrl)) {
    seenUris.add(match.torrentUrl);
    mirrors.push({
      index: mirrors.length,
      uri: match.torrentUrl,
      label: `${match.sourceName} (.torrent)`,
      hostName: "Torrent File",
      isMagnet: false,
      isTorrentFile: true,
      isDirect: false,
      needsBrowser: false,
    });
  }

  return mirrors;
}

/** Numeric value used to order results by upload date (newest first). */
function dateValue(date: string | null | undefined): number {
  if (!date) return 0;
  const parsed = Date.parse(date);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Render a source's raw upload date in the user's locale. */
export function formatUploadDate(
  raw: string | null | undefined,
  language: string,
): string {
  if (raw == null || raw === "") return "—";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  try {
    return new Intl.DateTimeFormat(language, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(parsed);
  } catch {
    return raw;
  }
}

/**
 * Extract unique source filter options from the search matches.
 */
export function extractSourceFilters(
  matches: DisplayMatch[],
  t: (key: string, params?: Record<string, unknown>) => string,
): SourceFilterOption[] {
  if (matches.length === 0) return [];

  const sourceCountMap = new Map<string, { label: string; count: number; provider: "source" | "plugin" }>();
  let builtinCount = 0;
  let pluginCount = 0;

  for (const m of matches) {
    const isPlugin = m.provider === "plugin";
    if (isPlugin) pluginCount++;
    else builtinCount++;

    const key = m.sourceId || m.sourceName;
    const existing = sourceCountMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      sourceCountMap.set(key, {
        label: m.sourceName || key,
        count: 1,
        provider: isPlugin ? "plugin" : "source",
      });
    }
  }

  const options: SourceFilterOption[] = [
    {
      id: "all",
      label: t("downloadModal.allSources"),
      count: matches.length,
      provider: "all",
    },
  ];

  if (builtinCount > 0 && pluginCount > 0) {
    options.push({
      id: "source",
      label: t("downloadModal.builtInSources"),
      count: builtinCount,
      provider: "source",
    });
    options.push({
      id: "plugin",
      label: t("downloadModal.pluginSources"),
      count: pluginCount,
      provider: "plugin",
    });
  }

  const sourceEntries = Array.from(sourceCountMap.entries()).sort(
    ([, a], [, b]) => b.count - a.count || a.label.localeCompare(b.label),
  );

  for (const [id, info] of sourceEntries) {
    options.push({
      id,
      label: info.label,
      count: info.count,
      provider: info.provider,
    });
  }

  return options;
}

/** Broad platform class of a match. */
export function platformCategoryOf(
  match: DownloadSearchResult,
): "pc" | "console" | "hybrid" {
  if (match.provider === "plugin") {
    const c = (match.platformCategory ?? "").toLowerCase();
    if (c === "console" || c === "hybrid") return c;
    return "pc";
  }
  return "pc";
}

/**
 * Whether GameIndex can download this result itself — a magnet, a .torrent
 * file, or a direct HTTP link the engines can fetch — without opening the
 * in-app browser resolver. Browser-challenge hosters and web-link-only
 * hits (no downloadable URI at all) don't count.
 */
export function isDirectlyDownloadable(
  match: Pick<DownloadSearchResult, "uris" | "magnet" | "torrentUrl">,
): boolean {
  const uris = [match.magnet, match.torrentUrl, ...(match.uris ?? [])];
  for (const uri of uris) {
    if (!uri) continue;
    const { isMagnet, isTorrentFile, isDirect } = classifyUri(uri, match.torrentUrl ?? null);
    if (isMagnet || isTorrentFile) return true;
    if (isDirect && !hosterNeedsBrowser(uri) && !browserOnlyHoster(uri)) return true;
  }
  return false;
}

/** Which download methods a match actually offers. */
export function matchDownloadTypes(
  match: DownloadSearchResult,
): Set<"torrent" | "magnet" | "direct"> {
  const types = new Set<"torrent" | "magnet" | "direct">();
  if (match.magnet && match.magnet.trim()) types.add("magnet");
  if (match.torrentUrl && match.torrentUrl.trim()) types.add("torrent");
  for (const uri of match.uris ?? []) {
    if (!uri) continue;
    const { isMagnet, isTorrentFile, isDirect } = classifyUri(
      uri,
      match.torrentUrl ?? null,
    );
    if (isMagnet) types.add("magnet");
    else if (isTorrentFile) types.add("torrent");
    else if (isDirect) types.add("direct");
  }
  return types;
}

/** Filter a list of matches by active source filter, platform class, download type, group filter, search text, and updates-only toggle. */
export function filterMatches(
  matches: DisplayMatch[],
  sourceFilter: string,
  searchQuery?: string,
  platformFilter: PlatformFilter = "all",
  typeFilter: DownloadTypeFilter = "all",
  groupFilter = "all",
  updatesOnly = false,
  installedVersion?: string | null,
  directOnly = false,
): DisplayMatch[] {
  let list = matches;

  if (sourceFilter && sourceFilter !== "all") {
    if (sourceFilter === "source" || sourceFilter === "sources") {
      list = list.filter((m) => m.provider !== "plugin");
    } else if (sourceFilter === "plugin" || sourceFilter === "plugins") {
      list = list.filter((m) => m.provider === "plugin");
    } else {
      list = list.filter(
        (m) =>
          m.sourceId === sourceFilter ||
          m.pluginId === sourceFilter ||
          m.sourceName.toLowerCase() === sourceFilter.toLowerCase(),
      );
    }
  }

  if (platformFilter && platformFilter !== "all") {
    list = list.filter((m) => {
      switch (platformFilter) {
        case "pc":
          // Preserved exactly: hybrid-category rows pass both "pc" and
          // "console" (platformCategoryOf yields "hybrid", which is
          // neither "console" nor "pc").
          return platformCategoryOf(m) !== "console";
        case "console":
          return platformCategoryOf(m) !== "pc";
        default:
          return (m.platform ?? "").toLowerCase() === platformFilter.toLowerCase();
      }
    });
  }

  if (typeFilter && typeFilter !== "all") {
    list = list.filter((m) => matchDownloadTypes(m).has(typeFilter));
  }

  if (groupFilter && groupFilter !== "all") {
    list = list.filter((m) => {
      const meta = parseReleaseMetadata(m.title, undefined, m);
      return meta.group?.toLowerCase() === groupFilter.toLowerCase();
    });
  }

  if (updatesOnly && installedVersion) {
    list = list.filter((m) => {
      // Same precedence rows use for their "newer" badge
      // (`parseReleaseMetadata`): an explicit plugin version wins over the
      // title heuristic, so a badged update is never filtered out here.
      const ver = m.version?.trim() || parseVersionFromTitle(m.title);
      return ver ? compareVersions(ver, installedVersion) > 0 : false;
    });
  }

  if (directOnly) {
    list = list.filter(isDirectlyDownloadable);
  }

  if (searchQuery && searchQuery.trim()) {
    const parsed = parseQuery(searchQuery);
    if (!parsed.isEmpty) {
      list = list.filter((m) =>
        matchesQuery(parsed, [
          m.title,
          m.matchTitle,
          m.platform,
          m.sourceName,
          m.provenance,
          m.detailUrl,
          m.description,
          m.region,
          m.releaseGroup,
        ]),
      );
    }
  }

  return list;
}

/** Return a re-sorted copy of the matches for display. */
export function sortMatches<T extends { sourceName: string; matchScore: number; title?: string; uploadDate?: string | null; fileSize?: string | null; seeds?: number | null; provider?: string }>(
  list: T[],
  sortBy: SortKey,
  isFiltered = false,
  scoreFor?: (item: T) => number,
): T[] {
  const comparator = (a: T, b: T): number => {
    switch (sortBy) {
      case "recommended": {
        const sa = scoreFor ? scoreFor(a) : a.matchScore;
        const sb = scoreFor ? scoreFor(b) : b.matchScore;
        return sb - sa || b.matchScore - a.matchScore;
      }
      case "source":
        return a.sourceName.localeCompare(b.sourceName) || b.matchScore - a.matchScore;
      case "name_asc":
        return (
          (a.title || a.sourceName).localeCompare(b.title || b.sourceName, undefined, {
            sensitivity: "base",
            numeric: true,
          }) || b.matchScore - a.matchScore
        );
      case "relevance":
        return b.matchScore - a.matchScore;
      case "size_desc":
        return parseByteSize(b.fileSize) - parseByteSize(a.fileSize) || b.matchScore - a.matchScore;
      case "size_asc":
        return parseByteSize(a.fileSize) - parseByteSize(b.fileSize) || b.matchScore - a.matchScore;
      case "seeds":
        return (b.seeds ?? 0) - (a.seeds ?? 0) || b.matchScore - a.matchScore;
      case "date":
      default:
        return dateValue(b.uploadDate) - dateValue(a.uploadDate) || b.matchScore - a.matchScore;
    }
  };

  // One unified ordering for every sort: the old sources-first partition
  // made "recommended" two block-local rankings, so the badged top pick
  // could disagree with the visible order. `isFiltered` is retained for
  // call-site compatibility but no longer changes ordering.
  void isFiltered;
  const copy = [...list];
  copy.sort(comparator);
  return copy;
}

/** Categorize a file by its extension for selective download file browser icons. */
export function getFileCategory(filename: string): "executable" | "archive" | "disc" | "media" | "data" | "document" {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (["exe", "bat", "cmd", "msi", "dll"].includes(ext)) return "executable";
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz"].includes(ext)) return "archive";
  if (["iso", "bin", "cue", "img", "nrg", "mdf", "vhd"].includes(ext)) return "disc";
  if (["mp4", "mkv", "avi", "webm", "mp3", "flac", "wav", "ogg"].includes(ext)) return "media";
  if (["pak", "dat", "vpk", "bundle", "rpf", "asset", "assets", "arc", "cpk"].includes(ext)) return "data";
  return "document";
}
