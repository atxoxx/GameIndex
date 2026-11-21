/**
 * Pure helpers behind `NewsRichText`.
 *
 * News bodies arrive from two very different pipelines: Steam serves BBCode
 * (mixed with `<br>` and `{STEAM_CLAN_IMAGE}` placeholders) and RSS serves
 * whatever HTML the outlet felt like publishing. Everything here is pure and
 * synchronous so it can be unit tested and reused for reading time, word
 * counts, TTS and Markdown export.
 */

import {
  bbNodesToText,
  normalizeBbNewlines,
  parseBbCode,
  stripHtml,
  unescapeBbBrackets,
  type BbNode,
} from "../../utils/bbcode";
import { decodeHtmlEntities, sanitizeRichHtml } from "../../utils/sanitizeHtml";

// Re-exported for existing callers that still import these names from here.
export { decodeHtmlEntities, sanitizeNewsHtml } from "../../utils/sanitizeHtml";

export type NewsFormat = "bbcode" | "html" | "text";

export type NewsContent =
  | { kind: "bbcode"; nodes: BbNode[] }
  | { kind: "html"; html: string }
  | { kind: "text"; paragraphs: string[] };

const STEAM_CLAN_IMAGE_BASE = "https://clan.cloudflare.steamstatic.com/images";

/** Tags that count as evidence of a BBCode body. */
const BB_TAG_NAMES = [
  "b",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "code",
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "heading",
  "url",
  "img",
  "hr",
  "list",
  "olist",
  "spoiler",
  "quote",
  "color",
  "font",
  "size",
  "center",
  "left",
  "right",
  "table",
  "tr",
  "td",
  "th",
  "noparse",
  "parsehtml",
  "readmore",
  "previewyoutube",
  "video",
];

const BB_HINT_RE = new RegExp(
  `\\[\\*\\]|\\[\\/?(?:${BB_TAG_NAMES.join("|")})(?:\\s*=[^\\]]*|\\s[^\\]]*)?\\]`,
  "i",
);

const HTML_HINT_RE =
  /<(?:p|br|div|span|a|img|ul|ol|li|strong|em|b|i|u|s|h[1-6]|blockquote|table|thead|tbody|tr|td|th|figure|figcaption|pre|code|hr|sup|sub)\b[^>]*>/i;

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

/**
 * Expands Steam's CDN placeholders so `[img]{STEAM_CLAN_IMAGE}/123/a.jpg[/img]`
 * points at a real URL. Handles a missing slash after the placeholder.
 */
export function expandSteamImagePlaceholders(input: string): string {
  if (!input) return "";
  return input.replace(
    /\{STEAM_CLAN_(?:LOC_)?IMAGE\}(\/?)/g,
    (_match, slash: string) => `${STEAM_CLAN_IMAGE_BASE}${slash || "/"}`,
  );
}

/**
 * Normalises a raw news body for display helpers: expands Steam image
 * placeholders, normalises newlines and unescapes `\[` / `\]`.
 *
 * Note: BBCode parsing uses the internal variant that keeps escapes intact so
 * the parser can decide whether a bracket is literal.
 */
export function prepareNewsContent(raw: string): string {
  if (!raw) return "";
  return unescapeBbBrackets(normalizeBbNewlines(expandSteamImagePlaceholders(raw)));
}

function prepareForParsing(raw: string): string {
  return normalizeBbNewlines(expandSteamImagePlaceholders(raw)).replace(/<br\s*\/?>/gi, "\n");
}

/** BBCode wins over HTML because Steam mixes BBCode with `<br>`. */
export function detectNewsFormat(raw: string): NewsFormat {
  if (!raw || !raw.trim()) return "text";
  // Escaped brackets are literal text, not tag evidence.
  const probe = raw.replace(/\\[\[\]]/g, " ");
  if (BB_HINT_RE.test(probe)) return "bbcode";
  if (HTML_HINT_RE.test(probe)) return "html";
  return "text";
}

/** Splits plain text into paragraphs on blank lines. */
export function splitIntoParagraphs(text: string): string[] {
  if (!text) return [];
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
}

/** Strips markup for reading time, word counts, TTS and Markdown copy. */
export function newsContentToPlainText(raw: string): string {
  if (!raw) return "";
  const format = detectNewsFormat(raw);
  let text: string;
  if (format === "bbcode") {
    text = bbNodesToText(parseBbCode(prepareForParsing(raw)));
  } else if (format === "html") {
    text = stripHtml(raw);
  } else {
    text = prepareNewsContent(raw);
  }
  // Block boundaries carry meaning for TTS; `<br>`/`</p>` must not glue words.
  const spaced = text
    .replace(/<\s*br\s*\/?\s*>/gi, " ")
    .replace(/<\/\s*(?:p|div|li|ul|ol|h[1-6]|tr|td|th|blockquote|figure)\s*>/gi, " ");
  return decodeHtmlEntities(stripHtml(spaced)).replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Video helpers
// ---------------------------------------------------------------------------

/**
 * Reads the video id out of `[previewyoutube=ID;full]` / `[previewyoutube=ID]`
 * values. Anything that is not a plausible YouTube id is rejected.
 */
export function parseYouTubeVideoId(value: string | null | undefined): string | null {
  if (!value) return null;
  // Accept the bare tag value (`ID;full`) as well as a whole tag token.
  const bare = value
    .trim()
    .replace(/^\[\s*previewyoutube\s*=\s*/i, "")
    .replace(/\]\s*$/, "");
  const id = bare.split(/[;|,\s]/)[0]?.trim() ?? "";
  return YOUTUBE_ID_RE.test(id) ? id : null;
}

export function youTubeWatchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
}

// ---------------------------------------------------------------------------
// Parsing entry point
// ---------------------------------------------------------------------------

export function parseNewsContent(raw: string): NewsContent {
  const source = typeof raw === "string" ? raw : "";
  const format = detectNewsFormat(source);

  if (format === "bbcode") {
    return { kind: "bbcode", nodes: parseBbCode(prepareForParsing(source)) };
  }
  if (format === "html") {
    return { kind: "html", html: sanitizeRichHtml(prepareNewsContent(source)) };
  }
  return { kind: "text", paragraphs: splitIntoParagraphs(prepareNewsContent(source)) };
}
