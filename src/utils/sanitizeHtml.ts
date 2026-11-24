/**
 * Shared HTML sanitizer for every rich-text surface rendered with
 * `dangerouslySetInnerHTML`: news feed bodies, itch.io descriptions, Steam
 * "about this game" blocks and Steam system-requirement specs.
 *
 * This is the strict allowlist implementation that used to be private to
 * `components/news/newsContent.ts` as `sanitizeNewsHtml`. It now lives here so
 * the rules can't drift between callers. Unknown tags are dropped (their text
 * is kept), dangerous elements are removed with their content, attributes are
 * reduced to `href` / `src` / `alt` / `title`, and every URL must be http(s).
 * Never throws.
 */

import { stripHtml } from "./bbcode";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  divide: "÷",
  deg: "°",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
  szlig: "ß",
  ntilde: "ñ",
  aacute: "á",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  shy: "\u00ad",
};

/** Decodes the named + numeric entities that show up in feed bodies. */
export function decodeHtmlEntities(input: string): string {
  if (!input || input.indexOf("&") === -1) return input;
  return input.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named ?? match;
  });
}

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "code",
  "pre",
  "a",
  "img",
  "figure",
  "figcaption",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "sup",
  "sub",
  "div",
  "span",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

/** Elements removed together with everything inside them. */
const BLOCKED_TAGS = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "svg",
  "video",
  "audio",
  "noscript",
  "template",
  "link",
  "meta",
  "base",
];

const ALLOWED_ATTRS = new Set(["href", "src", "alt", "title"]);

const BLOCKED_TAG_PAIR_RE = new RegExp(
  `<\\s*(${BLOCKED_TAGS.join("|")})\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*\\1\\s*>`,
  "gi",
);
const BLOCKED_TAG_RE = new RegExp(
  `<\\s*\\/?\\s*(?:${BLOCKED_TAGS.join("|")})\\b[^>]*>`,
  "gi",
);

function escapeHtmlText(value: string): string {
  return value.replace(/</g, "&lt;");
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeAttrs(raw: string): string {
  const out: string[] = [];
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const name = match[1].toLowerCase();
    if (!ALLOWED_ATTRS.has(name)) continue;
    const value = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (name === "href" || name === "src") {
      const url = safeHttpUrl(decodeHtmlEntities(value));
      if (!url) continue;
      out.push(`${name}="${escapeAttr(url)}"`);
      continue;
    }
    out.push(`${name}="${escapeAttr(decodeHtmlEntities(value))}"`);
  }
  return out.length > 0 ? ` ${out.join(" ")}` : "";
}

function safeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/^(?:javascript|data|vbscript|file|blob):/i.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function sanitizeTagToken(token: string): string {
  const closing = /^<\s*\/\s*([a-zA-Z][a-zA-Z0-9:-]*)\s*>$/.exec(token);
  if (closing) {
    const tag = closing[1].toLowerCase();
    if (!ALLOWED_TAGS.has(tag) || VOID_TAGS.has(tag)) return "";
    return `</${tag}>`;
  }

  const opening = /^<\s*([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*?)>?$/.exec(token);
  if (!opening) return escapeHtmlText(token);
  const tag = opening[1].toLowerCase();
  if (!ALLOWED_TAGS.has(tag)) return "";

  const attrs = sanitizeAttrs(opening[2]);
  if (tag === "img") {
    if (!/\bsrc="/.test(attrs)) return "";
    // Rich-text bodies can contain dozens of remote images. Lazy loading and
    // async decoding keep them off the critical path; these are trusted
    // attributes added here, not caller-supplied ones.
    return `<img${attrs} loading="lazy" decoding="async">`;
  }
  if (tag === "a") return `<a${attrs} rel="noopener noreferrer">`;
  return `<${tag}${attrs}>`;
}

/**
 * Strict allowlist sanitizer for rich HTML. Unknown tags are dropped (their
 * text is kept), dangerous elements are removed with their content, and every
 * attribute/URL is checked against the allowlist above. Never throws.
 */
export function sanitizeRichHtml(html: string): string {
  if (!html) return "";
  try {
    let cleaned = html.replace(/<!--[\s\S]*?-->/g, "");

    let previous = "";
    while (previous !== cleaned) {
      previous = cleaned;
      cleaned = cleaned.replace(BLOCKED_TAG_PAIR_RE, "");
    }
    cleaned = cleaned.replace(BLOCKED_TAG_RE, "");

    const out: string[] = [];
    const tokenRe = /<[^>]*>/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(cleaned)) !== null) {
      if (match.index > last) out.push(escapeHtmlText(cleaned.slice(last, match.index)));
      out.push(sanitizeTagToken(match[0]));
      last = match.index + match[0].length;
    }
    if (last < cleaned.length) out.push(escapeHtmlText(cleaned.slice(last)));
    return out.join("");
  } catch {
    return escapeHtmlText(stripHtml(html));
  }
}

/** Previous public name of `sanitizeRichHtml`, kept as a compatibility alias. */
export const sanitizeNewsHtml = sanitizeRichHtml;
