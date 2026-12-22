/**
 * Pure wikitext → structured PCGamingWiki record parser.
 *
 * PCGamingWiki's Cargo query API is permission-gated, so the client fetches
 * each game page's wikitext through `action=parse` and normalizes the standard
 * templates here:
 *
 *   Infobox game, Introduction, Availability, Monetization, Microtransactions,
 *   DLC, Game data, XDG, Save game cloud syncing, Video, Input, Audio, L10n,
 *   Network/*, VR support, AI usage, API, Middleware, System requirements,
 *   Fixbox, plus the article's prose sections and subsections.
 *
 * Everything is deliberately dependency-free and deterministic so the client
 * can cache the normalized payload for seven days.
 */
import os from "node:os";
import type {
  PcgwAvailabilityRow,
  PcgwBlock,
  PcgwCredit,
  PcgwDlcRow,
  PcgwExtraSection,
  PcgwFeature,
  PcgwFeatureExtra,
  PcgwFeatureGroup,
  PcgwGameData,
  PcgwGuide,
  PcgwGuideSection,
  PcgwIdentifier,
  PcgwInfobox,
  PcgwIntroduction,
  PcgwIssue,
  PcgwLink,
  PcgwLocalizationRow,
  PcgwPathEntry,
  PcgwReception,
  PcgwRelease,
  PcgwRequirementSpec,
  PcgwRequirementsGroup,
  PcgwStatusKind,
  PcgwStatusValue,
  PcgwTaxonomy,
} from "../../../../src/types/pcgamingwiki";

interface ParsedTemplate {
  name: string;
  raw: string;
  inner: string;
  named: Record<string, string>;
  positionals: string[];
  start: number;
  end: number;
}

interface TemplateRange {
  start: number;
  end: number;
}

interface SectionNode {
  level: number;
  title: string;
  content: string;
  children: SectionNode[];
}

export interface PcgwParseMeta {
  pageTitle: string;
  title?: string;
  pageId?: number;
  wikiUrl: string;
  fetchedAt: number;
}

// ── Low-level wikitext scanner ──────────────────────────────────────────

/** Find non-overlapping top-level `{{...}}` ranges, honouring nesting. */
function scanTemplateRanges(text: string): TemplateRange[] {
  const ranges: TemplateRange[] = [];
  let index = 0;
  while (index < text.length - 1) {
    if (text[index] !== "{" || text[index + 1] !== "{") {
      index += 1;
      continue;
    }
    const start = index;
    let depth = 1;
    let cursor = index + 2;
    while (cursor < text.length - 1 && depth > 0) {
      if (text[cursor] === "{" && text[cursor + 1] === "{") {
        depth += 1;
        cursor += 2;
        continue;
      }
      if (text[cursor] === "}" && text[cursor + 1] === "}") {
        depth -= 1;
        cursor += 2;
        continue;
      }
      cursor += 1;
    }
    if (depth === 0) {
      ranges.push({ start, end: cursor });
      index = cursor;
    } else {
      index += 2;
    }
  }
  return ranges;
}

const TAGLIKE_WRAPPERS = new Set([
  "ref",
  "nowiki",
  "gallery",
  "code",
  "math",
  "syntaxhighlight",
  "pre",
]);

/** Split template parameters on top-level pipes only. */
function splitTopLevel(input: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let brace = 0;
  let bracket = 0;
  let tag: string | null = null;
  let index = 0;
  while (index < input.length) {
    const ch = input[index];
    if (tag) {
      if (ch === "<" && input[index + 1] === "/") {
        const close = input.indexOf(">", index + 2);
        if (close !== -1) {
          const name = input.slice(index + 2, close).trim().toLowerCase();
          if (name === tag) tag = null;
          index = close + 1;
          continue;
        }
      }
      index += 1;
      continue;
    }
    if (ch === "<") {
      const close = input.indexOf(">", index + 1);
      if (close !== -1) {
        const inside = input.slice(index + 1, close).trim();
        const nameMatch = /^([A-Za-z][A-Za-z0-9]*)/.exec(inside);
        const name = nameMatch?.[1]?.toLowerCase();
        if (name && TAGLIKE_WRAPPERS.has(name)) {
          if (!inside.endsWith("/")) tag = name;
          index = close + 1;
          continue;
        }
      }
    }
    if (ch === "{" && input[index + 1] === "{") {
      brace += 1;
      index += 2;
      continue;
    }
    if (ch === "}" && input[index + 1] === "}") {
      brace = Math.max(0, brace - 1);
      index += 2;
      continue;
    }
    if (ch === "[" && input[index + 1] === "[") {
      bracket += 1;
      index += 2;
      continue;
    }
    if (ch === "]" && input[index + 1] === "]") {
      bracket = Math.max(0, bracket - 1);
      index += 2;
      continue;
    }
    if (ch === "|" && brace === 0 && bracket === 0) {
      parts.push(input.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  parts.push(input.slice(start));
  return parts;
}

function isParamKey(key: string): boolean {
  if (!key || key.length > 48) return false;
  if (key.includes("://")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(key);
}

function parseTemplateAt(
  raw: string,
  start: number,
  end: number,
): ParsedTemplate | null {
  if (!raw.startsWith("{{") || !raw.endsWith("}}")) return null;
  const inner = raw.slice(2, -2);
  const segments = splitTopLevel(inner);
  const name = (segments[0] ?? "").replace(/\s+/g, " ").trim();
  const named: Record<string, string> = {};
  const positionals: string[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index] ?? "";
    const equals = segment.indexOf("=");
    if (equals > 0) {
      const key = segment.slice(0, equals).trim();
      if (isParamKey(key)) {
        named[key.toLowerCase()] = segment.slice(equals + 1).trim();
        continue;
      }
    }
    positionals.push(segment.trim());
  }
  return { name, raw, inner, named, positionals, start, end };
}

function parseTemplateText(raw: string, start = 0, end = raw.length): ParsedTemplate | null {
  return parseTemplateAt(raw, start, end);
}

function parseTemplatesIn(text: string): ParsedTemplate[] {
  const out: ParsedTemplate[] = [];
  for (const range of scanTemplateRanges(text)) {
    const parsed = parseTemplateAt(
      text.slice(range.start, range.end),
      range.start,
      range.end,
    );
    if (parsed) out.push(parsed);
  }
  return out;
}

// ── Label humanization ──────────────────────────────────────────────────

const KEY_LABELS: Record<string, string> = {
  "steam appid": "Steam AppID",
  "steam appid side": "Steam AppIDs (side)",
  "gogcom id": "GOG.com ID",
  "gogcom id side": "GOG.com IDs (side)",
  hltb: "HowLongToBeat",
  lutris: "Lutris",
  igdb: "IGDB",
  "official site": "Official site",
  strategywiki: "StrategyWiki",
  mobygames: "MobyGames",
  wikipedia: "Wikipedia",
  winehq: "WineHQ",
  license: "License",
  "real ai level": "REAL AI level",
  fov: "Field of view (FOV)",
  vsync: "V-Sync",
  "4k ultra hd": "4K Ultra HD",
  "4k ultra hd wsgf award": "4K Ultra HD (WSGF award)",
  "widescreen wsgf award": "Widescreen (WSGF award)",
  "multimonitor wsgf award": "Multi-monitor (WSGF award)",
  "ultrawidescreen wsgf award": "Ultrawidescreen (WSGF award)",
  framegen: "Frame generation",
  "wsgf link": "WSGF",
  "gg3d name": "gg3D name",
  "nvidia 3d vision gg3d award": "Nvidia 3D Vision (gg3D award)",
  "native 3d gg3d award": "Native 3D (gg3D award)",
  "tridef 3d gg3d award": "TriDef 3D (gg3D award)",
  "iz3d gg3d award": "iZ3D (gg3D award)",
  "native 3d": "Native 3D",
  "nvidia 3d vision": "Nvidia 3D Vision",
  "tridef 3d": "TriDef 3D",
  iz3d: "iZ3D",
  vorpx: "vorpX",
  trackir: "TrackIR",
  "tobii eye tracking": "Tobii eye tracking",
  p2p: "Peer-to-peer (P2P)",
  "direct ip": "Direct IP",
  upnp: "UPnP",
  tcp: "TCP",
  udp: "UDP",
  exe: "EXE",
  "free-to-play": "Free-to-play",
  "ad-supported": "Ad-supported",
  "one-time game purchase": "One-time game purchase",
  "cross-game bonus": "Cross-game bonus",
  dlc: "DLC",
  "expansion pack": "Expansion pack",
  "loot box": "Loot box",
  "time-limited": "Time-limited",
  "in-game": "In-game",
  "2d graphics": "2D graphics",
  "3d graphics": "3D graphics",
  "windows 32-bit exe": "Windows 32-bit EXE",
  "windows 64-bit exe": "Windows 64-bit EXE",
  "windows arm app": "Windows ARM app",
  "macos intel 32-bit app": "macOS Intel 32-bit app",
  "macos intel 64-bit app": "macOS Intel 64-bit app",
  "macos arm app": "macOS ARM app",
  "mac os x powerpc app": "OS X PowerPC app",
  "linux 32-bit executable": "Linux 32-bit executable",
  "linux 64-bit executable": "Linux 64-bit executable",
  "linux arm app": "Linux ARM app",
  "epic games launcher": "Epic Games Launcher",
  "gog galaxy": "GOG Galaxy",
  "ubisoft connect": "Ubisoft Connect",
  "xbox cloud": "Xbox Cloud",
  "steam cloud": "Steam Cloud",
  icloud: "iCloud",
  origin: "Origin",
  discord: "Discord",
};

const SPECIAL_WORDS: Record<string, string> = {
  api: "API",
  ai: "AI",
  arm: "ARM",
  cpu: "CPU",
  csaa: "CSAA",
  dlc: "DLC",
  dlss: "DLSS",
  dx: "DX",
  exe: "EXE",
  fsr: "FSR",
  fps: "FPS",
  gpu: "GPU",
  hd: "HD",
  hdr: "HDR",
  ip: "IP",
  msaa: "MSAA",
  os: "OS",
  p2p: "P2P",
  ram: "RAM",
  tcp: "TCP",
  udp: "UDP",
  ui: "UI",
  upnp: "UPnP",
  vram: "VRAM",
  vr: "VR",
  wsgf: "WSGF",
  xess: "XeSS",
  xdg: "XDG",
  xinput: "XInput",
  directinput: "DirectInput",
  dualsense: "DualSense",
  macos: "macOS",
  opengl: "OpenGL",
  direct3d: "Direct3D",
  directdraw: "DirectDraw",
  vulkan: "Vulkan",
  metal: "Metal",
  vorpx: "vorpX",
  trackir: "TrackIR",
  iz3d: "iZ3D",
  icloud: "iCloud",
  steam: "Steam",
  nvidia: "Nvidia",
  nis: "NIS",
  taau: "TAAU",
};

function humanizeKey(key: string): string {
  const normalized = key.trim().toLowerCase().replace(/[_]+/g, " ");
  if (!normalized) return "";
  const override = KEY_LABELS[normalized];
  if (override) return override;
  const words = normalized.split(/\s+/).filter(Boolean);
  return words
    .map((word, index) => {
      const special = SPECIAL_WORDS[word];
      if (special) return special;
      if (index === 0) return word.charAt(0).toUpperCase() + word.slice(1);
      return word;
    })
    .join(" ");
}

function labelForKey(key: string): string {
  const normalized = key.trim().toLowerCase();
  return KEY_LABELS[normalized] ?? humanizeKey(normalized);
}

// ── Inline wikitext cleaning ────────────────────────────────────────────

const HTML_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "big",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "dd",
  "del",
  "div",
  "dl",
  "dt",
  "em",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "mark",
  "nowrap",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "section",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "tt",
  "u",
  "ul",
]);

function stripHtmlTags(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|dd|dt)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/?([A-Za-z][A-Za-z0-9]*)\b[^>]*\/?>/g, (match, name: string) => {
      return HTML_TAGS.has(name.toLowerCase()) ? "" : match;
    })
    .replace(/<br\s*\/?>/gi, "\n");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _match;
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _match;
    });
}

const PATH_TOKENS: Record<string, string> = {
  game: "<game folder>",
  steam: "<Steam folder>",
  uid: "<Steam user ID>",
  userprofile: "%USERPROFILE%",
  "userprofile\\documents": "%USERPROFILE%\\Documents",
  "userprofile/documents": "%USERPROFILE%/Documents",
  localappdata: "%LOCALAPPDATA%",
  appdata: "%APPDATA%",
  programdata: "%PROGRAMDATA%",
  programfiles: "%PROGRAMFILES%",
  "programfiles(x86)": "%PROGRAMFILES(X86)%",
  windir: "%WINDIR%",
  public: "%PUBLIC%",
  allusersprofile: "%ALLUSERSPROFILE%",
  osxhome: "~",
  osxappsupport: "~/Library/Application Support",
  linuxhome: "~",
  xdgconfig: "~/.config",
  "xdgconfig_home": "~/.config",
  xdgdata: "~/.local/share",
  "xdgdata_home": "~/.local/share",
  xdgcache: "~/.cache",
  "xdgcache_home": "~/.cache",
  "xdgconfig home": "~/.config",
  "xdgdata home": "~/.local/share",
  "xdgcache home": "~/.cache",
};

function pathTokenDisplay(key: string): string {
  const normalized = key.trim().replace(/\s+/g, " ").toLowerCase();
  return PATH_TOKENS[normalized] ?? `<${key.trim() || "path"}>`;
}

const DROPPED_INLINE_TEMPLATES = new Set([
  "refcheck",
  "refurl",
  "ref",
  "cn",
  "citation needed",
  "references",
  "image",
  "clear",
  "stub",
  "expand",
  "cleanup",
  "toc",
  "notoc",
  "ii",
  "++",
  "--",
  "mm",
]);

function renderInlineTemplate(tpl: ParsedTemplate, depth: number): string {
  const name = tpl.name.toLowerCase();
  if (DROPPED_INLINE_TEMPLATES.has(name)) return "";
  const clean = (value: string | undefined): string =>
    value ? cleanInline(value, depth + 1) : "";
  const first = (): string => clean(tpl.positionals[0]);
  const named = (key: string): string => clean(tpl.named[key]);

  switch (name) {
    case "p":
      return pathTokenDisplay(tpl.positionals[0] ?? "");
    case "code":
    case "codeblock":
    case "syntaxhighlight":
    case "file":
    case "folder":
    case "path":
    case "mono":
    case "tt":
    case "kbd":
      return first();
    case "key":
    case "keys":
      return tpl.positionals.map((part) => clean(part)).filter(Boolean).join(" + ");
    case "term":
    case "glossary":
    case "quote":
    case "sic":
    case "nowrap":
    case "small":
    case "big":
    case "center":
    case "abbr":
    case "tooltip":
    case "var":
    case "plainlist":
    case "ubl":
      return named("text") || first();
    case "lang":
      return clean(tpl.positionals[1]) || first();
    case "note":
      return named("text") || first();
    case "ai note":
      return tpl.named.level ? `[AI usage level ${clean(tpl.named.level)}]` : "[AI]";
    case "store feature":
      return first();
    case "store link": {
      const service = clean(tpl.positionals[0]);
      const label = clean(tpl.positionals[2]);
      if (!service) return label;
      return label ? `${service} (${label})` : service;
    }
    case "drm":
      return tpl.positionals.map((part) => clean(part)).filter(Boolean).join(", ");
    case "fixbox":
      return first();
    default: {
      if (tpl.named.description) return named("description");
      if (tpl.named.text) return named("text");
      if (tpl.named.title) return named("title");
      if (tpl.named.content) return named("content");
      const parts = tpl.positionals.map((part) => clean(part)).filter(Boolean);
      return parts.length > 0 ? parts.join(" ") : "";
    }
  }
}

function replaceTemplates(
  text: string,
  renderer: (tpl: ParsedTemplate) => string,
  stack: number,
): string {
  if (stack > 12 || !text.includes("{{")) return text;
  const ranges = scanTemplateRanges(text);
  if (ranges.length === 0) return text;
  let result = "";
  let cursor = 0;
  for (const range of ranges) {
    result += text.slice(cursor, range.start);
    const parsed = parseTemplateText(
      text.slice(range.start, range.end),
      range.start,
      range.end,
    );
    result += parsed ? renderer(parsed) : text.slice(range.start, range.end);
    cursor = range.end;
  }
  result += text.slice(cursor);
  return result;
}

const KNOWN_WIKI_NAMESPACES = new Set([
  "api",
  "company",
  "controller",
  "emulation",
  "engine",
  "glossary",
  "middleware",
  "series",
  "store",
  "vr",
]);

function wikiTargetLabel(target: string): string {
  let value = target.trim();
  if (value.startsWith(":")) value = value.slice(1);
  const hash = value.indexOf("#");
  if (hash === 0) {
    return value.slice(1).replace(/_/g, " ") || value;
  }
  if (hash > 0) value = value.slice(0, hash);
  const colon = value.indexOf(":");
  if (colon > 0 && KNOWN_WIKI_NAMESPACES.has(value.slice(0, colon).toLowerCase())) {
    value = value.slice(colon + 1);
  }
  return value.replace(/_/g, " ").trim();
}

function replaceWikiLinks(text: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf("[[", cursor);
    if (start === -1) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, start);
    const end = text.indexOf("]]", start + 2);
    if (end === -1) {
      out += text.slice(start);
      break;
    }
    const inner = text.slice(start + 2, end);
    const parts = splitTopLevel(inner);
    const target = (parts[0] ?? "").trim();
    const label = parts.length > 1 ? (parts[parts.length - 1] ?? "").trim() : "";
    const lower = target.toLowerCase();
    if (
      lower.startsWith("file:") ||
      lower.startsWith("image:") ||
      lower.startsWith("category:")
    ) {
      // Media and category links are not prose.
    } else if (label) {
      out += label;
    } else {
      out += wikiTargetLabel(target);
    }
    cursor = end + 2;
  }
  return out;
}

function cleanInline(text: string, depth = 0): string {
  if (!text) return "";
  if (depth > 12) {
    return decodeEntities(stripHtmlTags(text)).replace(/\s+/g, " ").trim();
  }
  let out = text;
  out = out.replace(/<!--[\s\S]*?-->/g, "");
  out = out.replace(/<ref\b[^>]*\/>/gi, "");
  out = out.replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, "");
  out = out.replace(/<references\b[^>]*\/>/gi, "");
  out = out.replace(/<references\b[^>]*>[\s\S]*?<\/references>/gi, "");
  out = out.replace(/<gallery\b[^>]*>[\s\S]*?<\/gallery>/gi, "");
  out = out.replace(/<nowiki\b[^>]*>([\s\S]*?)<\/nowiki>/gi, (_m, inner: string) =>
    stripHtmlTags(String(inner)),
  );
  out = out.replace(/__[A-Z]+__/g, "");
  out = replaceTemplates(out, (tpl) => renderInlineTemplate(tpl, depth), depth);
  out = replaceWikiLinks(out);
  out = out.replace(
    /\[(https?:\/\/[^\s\]]+)(?:\s+([^\]]*))?\]/gi,
    (_match, url: string, label: string | undefined) => {
      const trimmed = label?.trim();
      return trimmed ? trimmed : url;
    },
  );
  out = out.replace(/'''''|'''|''/g, "");
  out = stripHtmlTags(out);
  out = decodeEntities(out);
  out = out.replace(/\r\n?/g, "\n");
  out = out.replace(/[ \t\f\v]+/g, " ");
  out = out.replace(/ *\n */g, "\n");
  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

// ── Path helpers ────────────────────────────────────────────────────────

function expandPath(raw: string): string {
  return cleanInline(raw)
    .replace(/^["']|["']$/g, "")
    .trim();
}

function pathKind(path: string): "folder" | "file" | "unknown" {
  if (!path) return "unknown";
  if (/[\\/]\s*$/.test(path)) return "folder";
  const segments = path.split(/[\\/]/);
  const last = segments[segments.length - 1] ?? "";
  if (!last) return "folder";
  if (/\.[A-Za-z0-9]{1,8}$/.test(last) && !last.startsWith(".")) return "file";
  return "folder";
}

function envLookup(name: string): string | undefined {
  const direct = process.env[name];
  if (direct !== undefined) return direct;
  const upper = name.toUpperCase();
  if (process.env[upper] !== undefined) return process.env[upper];
  const key = Object.keys(process.env).find(
    (entry) => entry.toUpperCase() === upper,
  );
  return key ? process.env[key] : undefined;
}

/**
 * Resolve a wiki path to an absolute local path only when the current host
 * and OS can actually open it. Anything with placeholders stays display-only.
 */
function resolveLocalOpenPath(displayPath: string, platform: string): string | undefined {
  if (!displayPath || displayPath.includes("<")) return undefined;
  const platformLower = platform.toLowerCase();
  const currentOs =
    process.platform === "win32"
      ? "windows"
      : process.platform === "darwin"
        ? "mac"
        : "linux";

  if (platformLower.includes("windows") || platformLower.includes("microsoft")) {
    if (currentOs !== "windows") return undefined;
  } else if (platformLower.includes("os x") || platformLower.includes("macos")) {
    if (currentOs !== "mac") return undefined;
  } else if (
    platformLower.includes("linux") ||
    platformLower.includes("steam os") ||
    platformLower.includes("steamos")
  ) {
    if (currentOs !== "linux") return undefined;
  }

  let resolved = displayPath;
  let unresolved = false;
  resolved = resolved.replace(/%([A-Za-z0-9_()]+)%/g, (match, name: string) => {
    const value = envLookup(name);
    if (!value) {
      unresolved = true;
      return match;
    }
    return value;
  });
  if (unresolved) return undefined;
  if (/%[A-Za-z0-9_()]+%/.test(resolved)) return undefined;

  const windowsStyle = /^[A-Za-z]:[\\/]/.test(resolved) || resolved.startsWith("\\\\");
  const posixStyle = resolved.startsWith("/") || resolved.startsWith("~");
  if (windowsStyle) {
    return currentOs === "windows" ? resolved : undefined;
  }
  if (posixStyle) {
    if (currentOs === "windows") return undefined;
    if (resolved === "~") return os.homedir();
    if (resolved.startsWith("~/")) return `${os.homedir()}/${resolved.slice(2)}`;
    return resolved;
  }
  // A bare relative path is not safe to open from a wiki page.
  return undefined;
}

// ── Block / section parsing ─────────────────────────────────────────────

const STRUCTURAL_TEMPLATES = new Set([
  "infobox game",
  "introduction",
  "availability",
  "availability/row",
  "monetization",
  "microtransactions",
  "dlc",
  "dlc/row",
  "game data",
  "game data/config",
  "game data/saves",
  "xdg",
  "save game cloud syncing",
  "video",
  "input",
  "audio",
  "l10n",
  "l10n/switch",
  "network/multiplayer",
  "network/connections",
  "network/ports",
  "vr support",
  "api",
  "middleware",
  "ai usage",
  "system requirements",
  "references",
  "image",
]);

function isStructuralTemplate(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    STRUCTURAL_TEMPLATES.has(lower) || lower.startsWith("infobox game/row/")
  );
}

function parseTextLines(text: string, blocks: PcgwBlock[]): void {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let table: string[] | null = null;

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const cleaned = cleanInline(paragraph.join(" "));
    paragraph = [];
    if (cleaned) blocks.push({ kind: "paragraph", text: cleaned });
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((item) => cleanInline(item)).filter(Boolean);
    if (items.length > 0) {
      blocks.push({ kind: "list", ordered: list.ordered, items });
    }
    list = null;
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (table) {
      if (line.startsWith("|}")) {
        const cells = table.map((cell) => cleanInline(cell)).filter(Boolean);
        if (cells.length > 0) {
          blocks.push({ kind: "paragraph", text: cells.join(" · ") });
        }
        table = null;
      } else if (line && !line.startsWith("{|") && !line.startsWith("|-")) {
        const cleaned = line.replace(/^[|!]+/, "");
        for (let cell of cleaned.split(/\|\||!!/)) {
          cell = cell.trim();
          if (!cell) continue;
          const attr = /^([^|]*=[^|]*)\|(.*)$/.exec(cell);
          if (attr) cell = (attr[2] ?? "").trim();
          if (cell) table.push(cell);
        }
      }
      continue;
    }
    if (!line) {
      flushAll();
      continue;
    }
    if (line.startsWith("{|")) {
      flushAll();
      table = [];
      continue;
    }
    if (/^(-{4,}|={1,6}.*={1,6})$/.test(line)) {
      flushAll();
      continue;
    }
    const bullet = /^\{\{(ii|\+\+|--|mm)\}\}\s*(.*)$/i.exec(line);
    if (bullet) {
      flushAll();
      const marker = (bullet[1] ?? "").toLowerCase();
      const tone: "info" | "good" | "bad" | "neutral" =
        marker === "++"
          ? "good"
          : marker === "--"
            ? "bad"
            : marker === "ii"
              ? "info"
              : "neutral";
      const cleaned = cleanInline(bullet[2] ?? "");
      if (cleaned) blocks.push({ kind: "note", tone, text: cleaned });
      continue;
    }
    const listMatch = /^([*#]+)\s*(.*)$/.exec(line);
    if (listMatch) {
      flushParagraph();
      const ordered = (listMatch[1] ?? "").startsWith("#");
      const itemText = listMatch[2] ?? "";
      if (itemText.trim()) {
        if (list && list.ordered === ordered) {
          list.items.push(itemText);
        } else {
          flushList();
          list = { ordered, items: [itemText] };
        }
      }
      continue;
    }
    if (line.startsWith(":")) {
      const stripped = line.replace(/^:+/, "").trim();
      if (stripped) paragraph.push(stripped);
      continue;
    }
    paragraph.push(line);
  }
  if (table) {
    const cells = table.map((cell) => cleanInline(cell)).filter(Boolean);
    if (cells.length > 0) {
      blocks.push({ kind: "paragraph", text: cells.join(" · ") });
    }
  }
  flushAll();
}

function buildFixbox(tpl: ParsedTemplate): PcgwBlock | null {
  const titleRaw =
    tpl.named.description ??
    tpl.named.desc ??
    tpl.named.title ??
    tpl.positionals[0] ??
    "";
  const fixRaw =
    tpl.named.fix ??
    tpl.named.content ??
    tpl.named.code ??
    tpl.positionals[1] ??
    "";
  const title = cleanInline(titleRaw);
  const body = fixRaw.trim() ? parseBlocks(fixRaw) : [];
  if (!title && body.length === 0) return null;
  return { kind: "fixbox", title, body };
}

function parseBlocks(raw: string): PcgwBlock[] {
  const blocks: PcgwBlock[] = [];
  let text = raw.replace(/\r\n?/g, "\n");
  text = text.replace(/<!--[\s\S]*?-->/g, "");
  text = text.replace(/<gallery\b[^>]*>[\s\S]*?<\/gallery>/gi, "");
  const ranges = scanTemplateRanges(text);
  let cursor = 0;
  let buffer = "";
  const flushBuffer = () => {
    if (!buffer) return;
    parseTextLines(buffer, blocks);
    buffer = "";
  };
  for (const range of ranges) {
    const parsed = parseTemplateAt(
      text.slice(range.start, range.end),
      range.start,
      range.end,
    );
    if (!parsed) continue;
    const lower = parsed.name.toLowerCase();
    if (lower === "fixbox") {
      buffer += text.slice(cursor, range.start);
      flushBuffer();
      const fixbox = buildFixbox(parsed);
      if (fixbox) blocks.push(fixbox);
      cursor = range.end;
    } else if (isStructuralTemplate(lower)) {
      buffer += text.slice(cursor, range.start);
      flushBuffer();
      cursor = range.end;
    }
  }
  buffer += text.slice(cursor);
  flushBuffer();
  return blocks;
}

function splitSections(wikitext: string): { lead: string; sections: SectionNode[] } {
  const root: SectionNode = { level: 0, title: "", content: "", children: [] };
  const stack: SectionNode[] = [root];
  const lines = wikitext
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  for (const line of lines) {
    const heading = /^\s*(={2,6})\s*(.+?)\s*\1\s*$/.exec(line);
    if (heading) {
      const level = (heading[1] ?? "==").length;
      const title = cleanInline(heading[2] ?? "");
      while (stack.length > 1 && (stack[stack.length - 1]?.level ?? 0) >= level) {
        stack.pop();
      }
      const node: SectionNode = { level, title, content: "", children: [] };
      (stack[stack.length - 1] ?? root).children.push(node);
      stack.push(node);
    } else {
      const current = stack[stack.length - 1] ?? root;
      current.content += `${line}\n`;
    }
  }
  return { lead: root.content, sections: root.children };
}

function normTitle(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function findSection(
  sections: SectionNode[],
  names: string[],
): SectionNode | undefined {
  const wanted = new Set(names.map(normTitle));
  return sections.find((section) => wanted.has(normTitle(section.title)));
}

function findChild(
  parent: SectionNode | undefined,
  names: string[],
): SectionNode | undefined {
  return parent ? findSection(parent.children, names) : undefined;
}

function directBlocks(node: SectionNode | undefined): PcgwBlock[] {
  return node ? parseBlocks(node.content) : [];
}

function guidesOf(node: SectionNode | undefined, exclude?: Set<string>): PcgwGuide[] {
  if (!node) return [];
  const guides: PcgwGuide[] = [];
  const visit = (children: SectionNode[]) => {
    for (const child of children) {
      const excluded = exclude?.has(normTitle(child.title)) ?? false;
      if (!excluded) {
        const blocks = parseBlocks(child.content);
        if (blocks.length > 0) {
          guides.push({ title: child.title || "Details", blocks });
        }
      }
      visit(child.children);
    }
  };
  visit(node.children);
  return guides;
}

function childNotes(
  parent: SectionNode | undefined,
  names: string[],
): PcgwBlock[] {
  const child = findChild(parent, names);
  return directBlocks(child);
}

function issuesFrom(node: SectionNode | undefined): PcgwIssue[] {
  if (!node) return [];
  const issues: PcgwIssue[] = [];
  const visit = (children: SectionNode[], prefix: string) => {
    for (const child of children) {
      if (child.title.toLowerCase().startsWith("references")) continue;
      const blocks = parseBlocks(child.content);
      const title = prefix ? `${prefix} — ${child.title}` : child.title;
      if (blocks.length > 0) issues.push({ title, blocks });
      visit(child.children, title);
    }
  };
  visit(node.children, "");
  return issues;
}

// ── Template-specific parsers ───────────────────────────────────────────

function nestedTemplates(value: string): ParsedTemplate[] {
  return parseTemplatesIn(value);
}

function parseCredits(
  value: string,
  rowName: string,
): PcgwCredit[] {
  const templates = nestedTemplates(value).filter(
    (tpl) => tpl.name.toLowerCase() === rowName,
  );
  if (templates.length === 0) {
    const fallback = cleanInline(value);
    return fallback ? [{ name: fallback }] : [];
  }
  return templates
    .map((tpl) => {
      const name = cleanInline(tpl.positionals[0] ?? tpl.named.name ?? "");
      const note = cleanInline(tpl.positionals[1] ?? tpl.named.note ?? "");
      return { name, note: note || undefined };
    })
    .filter((credit) => credit.name.length > 0);
}

function parseInfobox(tpl: ParsedTemplate): PcgwInfobox {
  const named = tpl.named;
  const developers = parseCredits(
    named.developers ?? "",
    "infobox game/row/developer",
  );
  const publishers = parseCredits(
    named.publishers ?? "",
    "infobox game/row/publisher",
  );
  const engines = parseCredits(named.engines ?? "", "infobox game/row/engine");

  const releases: PcgwRelease[] = [];
  for (const row of nestedTemplates(named["release dates"] ?? "")) {
    if (row.name.toLowerCase() !== "infobox game/row/date") continue;
    const platform = cleanInline(row.positionals[0] ?? "");
    const date = cleanInline(row.positionals[1] ?? "");
    const note = cleanInline(row.positionals[2] ?? "");
    if (platform || date) {
      releases.push({ platform, date, note: note || undefined });
    }
  }

  const reception: PcgwReception[] = [];
  for (const row of nestedTemplates(named.reception ?? "")) {
    if (row.name.toLowerCase() !== "infobox game/row/reception") continue;
    const source = cleanInline(row.positionals[0] ?? "");
    const slug = cleanInline(row.positionals[1] ?? "");
    const score = cleanInline(row.positionals[2] ?? "");
    if (source) reception.push({ source, score, slug: slug || undefined });
  }

  const taxonomy: PcgwTaxonomy[] = [];
  for (const row of nestedTemplates(named.taxonomy ?? "")) {
    const lower = row.name.toLowerCase();
    if (!lower.startsWith("infobox game/row/taxonomy/")) continue;
    const category = lower.slice("infobox game/row/taxonomy/".length);
    const raw = cleanInline(row.positionals[0] ?? row.named.value ?? "");
    const values = raw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (values.length > 0) {
      taxonomy.push({
        key: category,
        label: labelForKey(category),
        values,
      });
    }
  }

  const identifiers: PcgwIdentifier[] = [];
  const steamAppId = Number.parseInt(cleanInline(named["steam appid"] ?? ""), 10);
  const steamAppIdSide = cleanInline(named["steam appid side"] ?? "")
    .split(/[,\s]+/)
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isFinite(value) && value > 0);

  const handledKeys = new Set([
    "cover",
    "developers",
    "publishers",
    "engines",
    "release dates",
    "reception",
    "taxonomy",
    "steam appid",
    "steam appid side",
    "real ai level",
    "license",
  ]);

  for (const [key, rawValue] of Object.entries(named)) {
    if (handledKeys.has(key)) continue;
    if (key.endsWith(" notes")) continue;
    const value = cleanInline(rawValue);
    if (!value) continue;
    identifiers.push({
      key,
      label: labelForKey(key),
      value,
      url: identifierUrl(key, value),
    });
  }

  if (Number.isFinite(steamAppId) && steamAppId > 0) {
    identifiers.unshift({
      key: "steam appid",
      label: labelForKey("steam appid"),
      value: String(steamAppId),
      url: `https://store.steampowered.com/app/${steamAppId}`,
    });
  }
  if (steamAppIdSide.length > 0) {
    identifiers.push({
      key: "steam appid side",
      label: labelForKey("steam appid side"),
      value: steamAppIdSide.join(", "),
    });
  }

  const coverName = cleanInline(named.cover ?? "").replace(
    /^(?:file|image):/i,
    "",
  );
  const coverUrl = coverName
    ? `https://www.pcgamingwiki.com/wiki/Special:Redirect/file/${encodeURIComponent(
        coverName.replace(/ /g, "_"),
      )}`
    : undefined;

  const license = cleanInline(named.license ?? "");
  const realAiLevel = cleanInline(named["real ai level"] ?? "");

  return {
    developers,
    publishers,
    engines,
    releases,
    reception,
    taxonomy,
    identifiers,
    steamAppId: Number.isFinite(steamAppId) && steamAppId > 0 ? steamAppId : undefined,
    steamAppIdSide,
    coverUrl,
    license: license || undefined,
    realAiLevel: realAiLevel || undefined,
  };
}

function identifierUrl(key: string, value: string): string | undefined {
  if (/^https?:\/\//i.test(value)) return value;
  const encoded = encodeURIComponent(value.replace(/ /g, "_"));
  switch (key) {
    case "official site":
      return undefined;
    case "wikipedia":
      return `https://en.wikipedia.org/wiki/${encoded}`;
    case "strategywiki":
      return `https://strategywiki.org/wiki/${encoded}`;
    case "mobygames":
      return `https://www.mobygames.com/game/${encodeURIComponent(value)}`;
    case "winehq":
      return `https://appdb.winehq.org/objectManager.php?sClass=application&iId=${encodeURIComponent(value)}`;
    case "lutris":
      return `https://lutris.net/games/${encodeURIComponent(value)}`;
    case "igdb":
      return `https://www.igdb.com/games/${encodeURIComponent(value)}`;
    case "hltb":
      return `https://howlongtobeat.com/game/${encodeURIComponent(value)}`;
    case "gogcom id":
      return /^[0-9]+$/.test(value)
        ? undefined
        : `https://www.gog.com/game/${encodeURIComponent(value)}`;
    default:
      return undefined;
  }
}

function parseIntroduction(tpl: ParsedTemplate): PcgwIntroduction | undefined {
  const introduction = cleanInline(tpl.named.introduction ?? "");
  const releaseHistory = cleanInline(tpl.named["release history"] ?? "");
  const currentState = cleanInline(tpl.named["current state"] ?? "");
  return introduction || releaseHistory || currentState
    ? {
        introduction: introduction || undefined,
        releaseHistory: releaseHistory || undefined,
        currentState: currentState || undefined,
      }
    : undefined;
}

function storeUrlFor(store: string, id: string): string | undefined {
  if (!id) return undefined;
  const lower = store.toLowerCase();
  if (lower === "steam" && /^\d+$/.test(id)) {
    return `https://store.steampowered.com/app/${id}`;
  }
  if (lower.startsWith("gog")) {
    return /^[0-9]+$/.test(id)
      ? undefined
      : `https://www.gog.com/game/${encodeURIComponent(id)}`;
  }
  if (lower.includes("epic")) {
    return `https://store.epicgames.com/en-US/p/${encodeURIComponent(id)}`;
  }
  if (lower.includes("microsoft")) {
    return `https://apps.microsoft.com/detail/${encodeURIComponent(id)}`;
  }
  if (lower.includes("humble")) {
    return `https://www.humblebundle.com/store/${encodeURIComponent(id)}`;
  }
  if (lower.includes("itch")) {
    return `https://${encodeURIComponent(id)}.itch.io`;
  }
  return undefined;
}

function parseAvailability(templates: ParsedTemplate[]): PcgwAvailabilityRow[] {
  const rows: PcgwAvailabilityRow[] = [];
  const pushRow = (row: ParsedTemplate) => {
    if (row.name.toLowerCase() !== "availability/row") return;
    const p = row.positionals;
    const store = cleanInline(row.named.store ?? p[0] ?? "");
    if (!store) return;
    const id = cleanInline(row.named.id ?? p[1] ?? "");
    const drmRaw = cleanInline(row.named.drm ?? p[2] ?? "");
    const notes = cleanInline(row.named.notes ?? p[3] ?? "");
    let extra = cleanInline(p[4] ?? "");
    let platformsRaw = row.named.platforms ?? p[5] ?? "";
    if (!platformsRaw && extra && /(windows|os x|linux|steam)/i.test(extra)) {
      platformsRaw = extra;
      extra = "";
    }
    const drm = drmRaw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const platforms = platformsRaw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    rows.push({
      store,
      storeUrl: storeUrlFor(store, id),
      id: id || undefined,
      drm,
      notes: notes || undefined,
      features: extra ? [extra] : [],
      platforms,
    });
  };
  for (const tpl of templates) {
    if (tpl.name.toLowerCase() === "availability/row") {
      pushRow(tpl);
      continue;
    }
    for (const chapter of readChapters(tpl)) {
      for (const row of nestedTemplates(chapter)) pushRow(row);
    }
  }
  return rows;
}

/**
 * `Availability`/`DLC` are wrapper templates that hold row templates in a
 * positional "chapter" slot. Read every nested template so both the usual
 * `{{Availability|{{Availability/row|…}}}}` form and chaptered variants work.
 */
function readChapters(tpl: ParsedTemplate): string[] {
  return tpl.positionals.length > 0
    ? tpl.positionals
    : [tpl.inner];
}

function parseDlcRows(templates: ParsedTemplate[]): PcgwDlcRow[] {
  const rows: PcgwDlcRow[] = [];
  const pushRow = (row: ParsedTemplate) => {
    if (row.name.toLowerCase() !== "dlc/row") return;
    const p = row.positionals;
    const name = cleanInline(row.named.name ?? p[0] ?? "");
    if (!name) return;
    const notes = cleanInline(row.named.notes ?? p[1] ?? "");
    const platforms = cleanInline(row.named.platforms ?? p[2] ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const status = cleanInline(row.named.status ?? p[3] ?? "");
    rows.push({
      name,
      notes: notes || undefined,
      platforms,
      status: status || undefined,
    });
  };
  for (const tpl of templates) {
    if (tpl.name.toLowerCase() === "dlc/row") {
      pushRow(tpl);
      continue;
    }
    for (const chapter of readChapters(tpl)) {
      for (const row of nestedTemplates(chapter)) pushRow(row);
    }
  }
  return rows;
}

function parseDataRows(
  templates: ParsedTemplate[],
  kind: "config" | "saves",
): PcgwPathEntry[] {
  const entries: PcgwPathEntry[] = [];
  const wanted = `game data/${kind}`;
  for (const tpl of templates) {
    if (tpl.name.toLowerCase() !== wanted) continue;
    const platform = cleanInline(tpl.named.platform ?? tpl.positionals[0] ?? "") || "PC";
    const rawPaths = tpl.positionals.slice(1);
    if (tpl.positionals.length === 0 && tpl.named.path) {
      rawPaths.push(tpl.named.path);
    }
    for (const rawPath of rawPaths) {
      const path = expandPath(rawPath);
      if (!path) continue;
      entries.push({
        platform,
        path,
        kind: pathKind(path),
        resolvedPath: resolveLocalOpenPath(path, platform),
      });
    }
  }
  return entries;
}

function normalizeStatus(raw: string): PcgwStatusValue {
  const value = raw.trim();
  const lower = value.toLowerCase().replace(/\s+/g, " ");
  const status = (kind: PcgwStatusKind): PcgwStatusValue => ({ value, status: kind });
  if (!lower) return { value: "", status: "unknown" };
  if (lower === "true" || lower === "yes") return status("yes");
  if (lower === "false" || lower === "no") return status("no");
  if (lower === "hackable") return status("hackable");
  if (lower === "limited") return status("limited");
  if (lower === "n/a" || lower === "na" || lower === "not applicable") return status("na");
  if (lower === "unknown") return status("unknown");
  if (lower === "always on" || lower === "always") return status("always");
  if (lower === "varies") return status("varies");
  return status("text");
}

function findModifierBase(
  key: string,
  allKeys: Set<string>,
): { baseKey: string; label: string } | null {
  const suffixes: [string, string][] = [
    [" tech", "Technology"],
    [" modes", "Modes"],
    [" mode", "Mode"],
    [" players", "Players"],
    [" platforms", "Platforms"],
    [" models", "Models"],
    [" icons", "Icons"],
    [" styles", "Styles"],
  ];
  for (const [suffix, label] of suffixes) {
    if (!key.endsWith(suffix)) continue;
    let base = key.slice(0, -suffix.length);
    if (suffix === " models" && !allKeys.has(base) && allKeys.has(`${base}s`)) {
      base = `${base}s`;
    }
    if (allKeys.has(base)) return { baseKey: base, label };
  }
  return null;
}

function parseNamedFeatures(tpl: ParsedTemplate): {
  features: PcgwFeature[];
  links: PcgwLink[];
} {
  const entries = Object.entries(tpl.named);
  const features: PcgwFeature[] = [];
  const links: PcgwLink[] = [];
  const byKey = new Map<string, PcgwFeature>();
  const pendingExtras = new Map<string, PcgwFeatureExtra[]>();
  const notesByBase = new Map<string, string>();

  for (const [key, rawValue] of entries) {
    if (!key.endsWith(" notes")) continue;
    const base = key.slice(0, -" notes".length).trim();
    const notes = cleanInline(rawValue);
    if (notes) notesByBase.set(base, notes);
  }
  for (const [key, rawValue] of entries) {
    if (key.endsWith(" link") || key.endsWith(" url")) {
      const url = cleanInline(rawValue);
      if (/^https?:\/\//i.test(url)) {
        links.push({ label: labelForKey(key), url });
      }
    }
  }

  const allKeys = new Set(
    entries
      .map(([key]) => key)
      .filter(
        (key) =>
          !key.endsWith(" notes") && !key.endsWith(" link") && !key.endsWith(" url"),
      ),
  );

  for (const [key, rawValue] of entries) {
    if (key.endsWith(" notes") || key.endsWith(" link") || key.endsWith(" url")) {
      continue;
    }
    const cleanedValue = cleanInline(rawValue);
    const modifier = findModifierBase(key, allKeys);
    if (modifier) {
      const baseValue = cleanInline(tpl.named[modifier.baseKey] ?? "");
      if (baseValue || notesByBase.has(modifier.baseKey)) {
        if (cleanedValue) {
          const extra: PcgwFeatureExtra = {
            label: modifier.label,
            value: cleanedValue,
          };
          const baseFeature = byKey.get(modifier.baseKey);
          if (baseFeature) {
            baseFeature.extras = [...(baseFeature.extras ?? []), extra];
          } else {
            pendingExtras.set(modifier.baseKey, [
              ...(pendingExtras.get(modifier.baseKey) ?? []),
              extra,
            ]);
          }
          continue;
        }
      }
    }
    const notes = notesByBase.get(key);
    if (!cleanedValue && !notes) continue;
    const status = normalizeStatus(cleanedValue);
    const feature: PcgwFeature = {
      key,
      label: labelForKey(key),
      value: status.value,
      status: status.status,
    };
    if (notes) feature.notes = notes;
    const extras = pendingExtras.get(key);
    if (extras?.length) feature.extras = extras;
    features.push(feature);
    byKey.set(key, feature);
  }
  return { features, links };
}

const INPUT_GROUP_ORDER = [
  "keyboard-mouse",
  "controller",
  "playstation",
  "nintendo",
  "steam-input",
  "other",
];

const KEYBOARD_MOUSE_KEYS = new Set([
  "key remap",
  "acceleration option",
  "mouse sensitivity",
  "mouse menu",
  "keyboard and mouse prompts",
  "invert mouse y-axis",
  "touchscreen",
]);

const CONTROLLER_KEYS = new Set([
  "controller support",
  "full controller",
  "controller remap",
  "controller sensitivity",
  "invert controller y-axis",
  "xinput controllers",
  "xbox prompts",
  "impulse triggers",
  "directinput controllers",
  "directinput prompts",
  "tracked motion controllers",
  "tracked motion prompts",
  "other controllers",
  "peripheral devices",
  "peripheral device types",
  "other button prompts",
  "controller hotplug",
  "input prompt override",
  "haptic feedback",
  "haptic feedback hd",
  "digital movement supported",
  "simultaneous input",
]);

function inputGroupFor(key: string): string {
  if (key.startsWith("steam ")) return "steam-input";
  if (
    key.startsWith("playstation") ||
    key.startsWith("dualsense") ||
    key === "light bar support"
  ) {
    return "playstation";
  }
  if (key.startsWith("nintendo")) return "nintendo";
  if (KEYBOARD_MOUSE_KEYS.has(key)) return "keyboard-mouse";
  if (
    CONTROLLER_KEYS.has(key) ||
    key.includes("controller") ||
    key.includes("prompt") ||
    key.includes("haptic")
  ) {
    return "controller";
  }
  return "other";
}

function groupInputFeatures(features: PcgwFeature[]): PcgwFeatureGroup[] {
  const buckets = new Map<string, PcgwFeature[]>();
  for (const feature of features) {
    const id = inputGroupFor(feature.key);
    const list = buckets.get(id) ?? [];
    list.push(feature);
    buckets.set(id, list);
  }
  const groups: PcgwFeatureGroup[] = [];
  for (const id of INPUT_GROUP_ORDER) {
    const items = buckets.get(id);
    if (items && items.length > 0) groups.push({ id, items });
  }
  return groups;
}

function parseLocalization(rows: ParsedTemplate[]): PcgwLocalizationRow[] {
  const localized: PcgwLocalizationRow[] = [];
  for (const row of rows) {
    if (row.name.toLowerCase() !== "l10n/switch") continue;
    const language = cleanInline(row.named.language ?? row.positionals[0] ?? "");
    if (!language) continue;
    const notes = cleanInline(row.named.notes ?? "");
    const fanRaw = cleanInline(row.named.fan ?? "").toLowerCase();
    localized.push({
      language,
      interface: normalizeStatus(cleanInline(row.named.interface ?? "")),
      audio: normalizeStatus(cleanInline(row.named.audio ?? "")),
      subtitles: normalizeStatus(cleanInline(row.named.subtitles ?? "")),
      notes: notes || undefined,
      fan: fanRaw === "true" || fanRaw === "yes",
    });
  }
  return localized;
}

function requirementLabel(suffix: string): string {
  const base = suffix.replace(/\d+$/, "");
  const labels: Record<string, string> = {
    os: "OS",
    cpu: "Processor",
    ram: "Memory",
    hd: "Storage",
    ssd: "Storage (SSD)",
    gpu: "Graphics",
    vram: "VRAM",
    dx: "DirectX",
    ogl: "OpenGL",
    opengl: "OpenGL",
    vulkan: "Vulkan",
    metal: "Metal",
    sm: "Shader model",
    audio: "Audio",
    other: "Other",
    network: "Network",
    controller: "Controller",
    vr: "VR",
  };
  return labels[base] ?? humanizeKey(suffix);
}

function addRequirement(
  specs: PcgwRequirementSpec[],
  label: string,
  value: string,
): void {
  const existing = specs.find((spec) => spec.label === label);
  if (existing) {
    if (!existing.value.split(" / ").includes(value)) {
      existing.value = existing.value ? `${existing.value} / ${value}` : value;
    }
    return;
  }
  specs.push({ label, value });
}

function parseSystemRequirements(tpl: ParsedTemplate): PcgwRequirementsGroup {
  const named = tpl.named;
  const osName = cleanInline(named.osfamily ?? named.os ?? tpl.positionals[0] ?? "") || "PC";
  const minimum: PcgwRequirementSpec[] = [];
  const recommended: PcgwRequirementSpec[] = [];
  for (const [key, rawValue] of Object.entries(named)) {
    if (key === "osfamily" || key === "os" || key === "notes" || key === "ref") {
      continue;
    }
    const value = cleanInline(rawValue);
    if (!value) continue;
    if (key.startsWith("min")) {
      const suffix = key.slice(3).trim();
      if (suffix) addRequirement(minimum, requirementLabel(suffix), value);
    } else if (key.startsWith("rec")) {
      const suffix = key.slice(3).trim();
      if (suffix) addRequirement(recommended, requirementLabel(suffix), value);
    }
  }
  const notes = named.notes ? parseBlocks(named.notes) : [];
  return {
    os: osName,
    minimum,
    recommended,
    notes,
  };
}

// ── Main entry point ────────────────────────────────────────────────────

export function parsePcgwWikitext(wikitext: string, meta: PcgwParseMeta): PcgwGameData {
  const topTemplates = parseTemplatesIn(wikitext);
  const templatesNamed = (name: string): ParsedTemplate[] =>
    topTemplates.filter((tpl) => tpl.name.toLowerCase() === name);

  const infoboxTpl = templatesNamed("infobox game")[0];
  const infobox = infoboxTpl
    ? parseInfobox(infoboxTpl)
    : {
        developers: [],
        publishers: [],
        engines: [],
        releases: [],
        reception: [],
        taxonomy: [],
        identifiers: [],
        steamAppIdSide: [],
      };

  const introductionTpl = templatesNamed("introduction")[0];
  const introduction = introductionTpl
    ? parseIntroduction(introductionTpl)
    : undefined;

  const { lead: rawLead, sections } = splitSections(wikitext);
  const lead = parseBlocks(rawLead);

  const availabilitySection = findSection(sections, ["availability"]);
  const availability = {
    rows: parseAvailability(templatesNamed("availability")),
    notes: directBlocks(availabilitySection),
  };

  const monetizationSection = findSection(sections, ["monetization"]);
  const monetizationTemplates = templatesNamed("monetization");
  const microtransactionTemplates = templatesNamed("microtransactions");
  const monetizationGroups: PcgwFeatureGroup[] = [];
  const monetizationFeatures = monetizationTemplates.flatMap(
    (tpl) => parseNamedFeatures(tpl).features,
  );
  if (monetizationFeatures.length > 0) {
    monetizationGroups.push({ id: "monetization", items: monetizationFeatures });
  }
  const microtransactionFeatures = microtransactionTemplates.flatMap(
    (tpl) => parseNamedFeatures(tpl).features,
  );
  if (microtransactionFeatures.length > 0) {
    monetizationGroups.push({
      id: "microtransactions",
      items: microtransactionFeatures,
    });
  }
  const monetization = {
    groups: monetizationGroups,
    notes: [
      ...directBlocks(monetizationSection),
      ...childNotes(monetizationSection, ["microtransactions"]),
    ],
    guides: guidesOf(monetizationSection),
  };

  const dlcSection = findSection(sections, ["dlc", "downloadable content"]);
  const dlc = {
    rows: parseDlcRows(templatesNamed("dlc")),
    notes: directBlocks(dlcSection),
  };

  const gameDataSection = findSection(sections, ["game data"]);
  const gameDataTemplates = templatesNamed("game data");
  const configTemplates: ParsedTemplate[] = [];
  const saveTemplates: ParsedTemplate[] = [];
  for (const tpl of topTemplates) {
    const lower = tpl.name.toLowerCase();
    if (lower === "game data/config") configTemplates.push(tpl);
    if (lower === "game data/saves") saveTemplates.push(tpl);
  }
  for (const wrapper of gameDataTemplates) {
    for (const chapter of readChapters(wrapper)) {
      for (const nested of nestedTemplates(chapter)) {
        const lower = nested.name.toLowerCase();
        if (lower === "game data/config") configTemplates.push(nested);
        if (lower === "game data/saves") saveTemplates.push(nested);
      }
    }
  }
  const cloudSync = templatesNamed("save game cloud syncing").flatMap(
    (tpl) => parseNamedFeatures(tpl).features,
  );
  const xdgTpl = templatesNamed("xdg")[0];
  let xdg: boolean | undefined;
  if (xdgTpl) {
    const value = cleanInline(
      xdgTpl.positionals[0] ?? xdgTpl.named.value ?? "",
    ).toLowerCase();
    if (value === "true" || value === "yes") xdg = true;
    if (value === "false" || value === "no") xdg = false;
  }
  const gameDataContainers = new Set([
    normTitle("Configuration file(s) location"),
    normTitle("Save game data location"),
    normTitle("Save game cloud syncing"),
  ]);
  const gameData = {
    configPaths: parseDataRows(configTemplates, "config"),
    savePaths: parseDataRows(saveTemplates, "saves"),
    xdg,
    cloudSync,
    notes: [
      ...directBlocks(gameDataSection),
      ...childNotes(gameDataSection, ["configuration file(s) location"]),
      ...childNotes(gameDataSection, ["save game data location"]),
      ...childNotes(gameDataSection, ["save game cloud syncing"]),
    ],
    guides: guidesOf(gameDataSection, gameDataContainers),
  };

  const videoSection = findSection(sections, ["video"]);
  const videoParsed = templatesNamed("video").map(parseNamedFeatures);
  const video = {
    features: videoParsed.flatMap((part) => part.features),
    links: videoParsed.flatMap((part) => part.links),
    notes: directBlocks(videoSection),
    guides: guidesOf(videoSection),
  };

  const inputSection = findSection(sections, ["input"]);
  const inputParsed = templatesNamed("input").flatMap(
    (tpl) => parseNamedFeatures(tpl).features,
  );
  const input = {
    groups: groupInputFeatures(inputParsed),
    notes: directBlocks(inputSection),
    guides: guidesOf(inputSection),
  };

  const audioSection = findSection(sections, ["audio"]);
  const audioParsed = templatesNamed("audio").map(parseNamedFeatures);
  const audio = {
    features: audioParsed.flatMap((part) => part.features),
    links: audioParsed.flatMap((part) => part.links),
    notes: directBlocks(audioSection),
    guides: guidesOf(audioSection),
  };

  const l10nRows: ParsedTemplate[] = [];
  for (const tpl of templatesNamed("l10n")) {
    for (const nested of nestedTemplates(tpl.inner)) {
      if (nested.name.toLowerCase() === "l10n/switch") l10nRows.push(nested);
    }
  }
  for (const tpl of templatesNamed("l10n/switch")) l10nRows.push(tpl);
  const localizationSection = findSection(sections, ["localization", "l10n"]);
  const localization = {
    rows: parseLocalization(l10nRows),
    notes: directBlocks(localizationSection),
  };

  const networkSection = findSection(sections, ["network"]);
  const network = {
    multiplayer: templatesNamed("network/multiplayer").flatMap(
      (tpl) => parseNamedFeatures(tpl).features,
    ),
    connections: templatesNamed("network/connections").flatMap(
      (tpl) => parseNamedFeatures(tpl).features,
    ),
    ports: templatesNamed("network/ports").flatMap(
      (tpl) => parseNamedFeatures(tpl).features,
    ),
    notes: directBlocks(networkSection),
    guides: guidesOf(networkSection),
  };

  const vrSection = findSection(sections, ["vr support", "vr"]);
  const vrParsed = templatesNamed("vr support").map(parseNamedFeatures);
  const vr = {
    features: vrParsed.flatMap((part) => part.features),
    links: vrParsed.flatMap((part) => part.links),
    notes: directBlocks(vrSection),
    guides: guidesOf(vrSection),
  };

  const requirementsSection = findSection(sections, ["system requirements"]);
  const systemRequirements = {
    groups: templatesNamed("system requirements").map(parseSystemRequirements),
    notes: directBlocks(requirementsSection),
    guides: guidesOf(requirementsSection),
  };

  const improvementsSection = findSection(sections, ["essential improvements"]);
  const essentialImprovements: PcgwGuideSection = {
    notes: directBlocks(improvementsSection),
    guides: guidesOf(improvementsSection),
  };

  const issuesFixedSection = findSection(sections, ["issues fixed"]);
  const issuesFixed = issuesFrom(issuesFixedSection);
  const issuesUnresolvedSection = findSection(sections, ["issues unresolved"]);
  const issuesUnresolved = issuesFrom(issuesUnresolvedSection);

  const otherSection = findSection(sections, ["other information"]);
  const apiChild = findChild(otherSection, ["api"]);
  const middlewareChild = findChild(otherSection, ["middleware"]);
  const aiChild = findChild(otherSection, ["ai usage"]);
  const otherInformation = {
    api: {
      features: templatesNamed("api").flatMap(
        (tpl) => parseNamedFeatures(tpl).features,
      ),
      notes: directBlocks(apiChild),
    },
    middleware: {
      features: templatesNamed("middleware").flatMap(
        (tpl) => parseNamedFeatures(tpl).features,
      ),
      notes: directBlocks(middlewareChild),
    },
    aiUsage: {
      features: templatesNamed("ai usage").flatMap(
        (tpl) => parseNamedFeatures(tpl).features,
      ),
      notes: directBlocks(aiChild),
    },
    notes: directBlocks(otherSection),
    guides: guidesOf(
      otherSection,
      new Set(["api", "middleware", "ai usage"]),
    ),
  };

  const knownSectionTitles = new Set(
    [
      "availability",
      "monetization",
      "dlc",
      "downloadable content",
      "essential improvements",
      "game data",
      "video",
      "input",
      "audio",
      "localization",
      "l10n",
      "network",
      "vr support",
      "vr",
      "issues fixed",
      "issues unresolved",
      "other information",
      "system requirements",
      "references",
    ].map(normTitle),
  );
  const extraSections: PcgwExtraSection[] = sections
    .filter((section) => !knownSectionTitles.has(normTitle(section.title)))
    .map((section) => ({
      title: section.title || "Details",
      notes: directBlocks(section),
      guides: guidesOf(section),
    }))
    .filter((section) => section.notes.length > 0 || section.guides.length > 0);

  const title = meta.title?.trim() || meta.pageTitle;

  return {
    title,
    pageTitle: meta.pageTitle,
    wikiUrl: meta.wikiUrl,
    pageId: meta.pageId,
    fetchedAt: meta.fetchedAt,
    infobox,
    introduction,
    lead,
    availability,
    monetization,
    dlc,
    gameData,
    video,
    input,
    audio,
    localization,
    network,
    vr,
    systemRequirements,
    essentialImprovements,
    issuesFixed,
    issuesUnresolved,
    otherInformation,
    extraSections,
  };
}
