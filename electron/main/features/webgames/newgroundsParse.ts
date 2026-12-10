/**
 * Pure parsing for the Newgrounds pages, kept apart from the fetch/cache layer
 * so it can be tested without Electron.
 */
import { cheerioSync } from "../../lib/lazyDeps";
import type { WebGameSummary } from "../../../../src/types/webgames";

const ORIGIN = "https://www.newgrounds.com";

/** Decode the entities Newgrounds puts in titles and authors. */
export function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)));
}

function absolute(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value, ORIGIN).toString();
  } catch {
    return null;
  }
}

function cardScore(text: string | undefined): number | null {
  if (!text) return null;
  const match = /Score:\s*([\d.]+)\s*\/\s*5/i.exec(text);
  const value = match ? Number(match[1]) : NaN;
  return Number.isFinite(value) ? value : null;
}

/** Parse the portal grid (`.portalsubmission-cell`) into normalised rows. */
export function parseNewgroundsCards(html: string): WebGameSummary[] {
  const $ = cheerioSync().load(html);
  const games: WebGameSummary[] = [];

  $(".portalsubmission-cell").each((_, node) => {
    const cell = $(node);
    const anchor = cell.find("a[href*='/portal/view/']").first();
    const href = anchor.attr("href");
    const id =
      cell.attr("data-hub-id") ??
      (href ? /\/portal\/view\/(\d+)/.exec(href)?.[1] : undefined);
    const title = cell.find(".card-title h4").text().trim() || anchor.attr("title")?.trim();
    if (!id || !title) return;

    const by = cell.find(".card-title span").first().text().trim();
    games.push({
      source: "newgrounds",
      id,
      slug: id,
      title: decodeEntities(title),
      author: by.replace(/^By\s+/i, "").trim() || null,
      url: absolute(href) ?? `${ORIGIN}/portal/view/${id}`,
      coverUrl: absolute(cell.find("img.card-img").first().attr("src")),
      blurb: null,
      genres: [],
      rating: cardScore(cell.find(".star-score").first().attr("title")),
      ratingCount: null,
      plays: null,
      releasedAt: null,
      // Cards cannot tell Flash from HTML5 (the game page reveals it), so the
      // detail row owns `technology`; the list only promises a framed launch.
      playMode: "framed",
      playable: true,
    });
  });

  return games;
}

/**
 * Extract the playable URL from a game page.
 *
 * The embed iframe is written into a JSON string, so it arrives escaped
 * (`src=\"https:\/\/…\"`). Flash games use the Ruffle wrapper instead, whose
 * `props` carry the `.swf` URL.
 */
export function playUrlFromPage(html: string): string | null {
  const unescaped = html.replace(/\\\//g, "/").replace(/\\"/g, '"');
  const tag =
    /<iframe[^>]*id="game_drop"[^>]*>/i.exec(unescaped)?.[0] ??
    /<iframe[^>]*src="https:\/\/uploads\.ungrounded\.net[^>]*>/i.exec(unescaped)?.[0];
  if (tag) {
    const src = /\ssrc="([^"]+)"/i.exec(tag)?.[1];
    if (src) return decodeEntities(src);
  }

  const ruffle = /ruffle_wrapper\/ruffleembed\.html\?[^"']*props=([^"'&]+)/i.exec(unescaped)?.[1];
  if (!ruffle) return null;
  try {
    const props = JSON.parse(decodeURIComponent(ruffle)) as { swf?: unknown };
    if (typeof props.swf !== "string" || !/^https?:\/\//i.test(props.swf)) return null;
    return `https://uploads.ungrounded.net/ruffle_wrapper/ruffleembed.html?props=${encodeURIComponent(
      JSON.stringify(props),
    )}`;
  } catch {
    return null;
  }
}
