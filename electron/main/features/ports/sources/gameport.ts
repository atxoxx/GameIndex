/**
 * gameport.games adapter.
 *
 * The site is a TanStack Start app: every page is fully server-rendered HTML
 * (there is no public JSON API), so the listing cards and project pages can be
 * parsed directly. The explore listing is paginated at 48 cards; the project
 * page carries the details the listing lacks (games with their original
 * platform, community rating, exact stars, languages, description, notes and
 * links).
 *
 * Enrichment fetches one page per project (~7.1K), which is why the crawl uses a
 * small pool and tolerates a slice of failures instead of dropping rows.
 */
import type { CheerioAPI } from "cheerio";
import { cheerioSync } from "../../../lib/lazyDeps";

import type { PortLink, PortSourceProject } from "../../../../../src/types/port";
import { httpText } from "../../../lib/http";
import type { SourceFetchOptions } from "./types";
import {
  absoluteUrl,
  cleanText,
  hasDownloadLink,
  linkKindForUrl,
  mapPool,
  parseStarText,
} from "./util";

const SITE = "https://gameport.games";
const MAX_LIST_PAGES = 200;
const MAX_PROJECTS = 12000;
const DETAIL_CONCURRENCY = 8;
/** Above this share of failed project pages the crawl is not worth caching. */
const MAX_DETAIL_FAILURE_RATIO = 0.15;

/** One card as the explore listing renders it (the raw, pre-detail shape). */
export interface RawGameportCard {
  /** Project id, the last segment of `/projects/<id>`. */
  id: string;
  /** Composed title, e.g. `osu +3`. */
  title: string;
  /** Repository URL, e.g. `https://github.com/ppy/osu`. */
  repoUrl: string;
  /** Games the project covers, comma-separated, when the card lists them. */
  gamesText: string;
  /** First kind chip, e.g. `Engine reimplementation`. */
  origin: string;
  /** Status chip, e.g. `Playable`. */
  status: string;
  /** GitHub star count from the card. */
  stars: number | null;
  /** 0-100 readiness score from the tier chip (e.g. `Polished 98`). */
  score: number | null;
  image: string;
}

function projectUrl(id: string): string {
  return `${SITE}/projects/${id}`;
}

function exploreUrl(page: number): string {
  return `${SITE}/explore?page=${page}`;
}

function repoUrlFromText(text: string): string {
  const value = cleanText(text);
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  return `https://${value.replace(/^\/+/, "")}`;
}

function repoNameFromUrl(url: string): string {
  try {
    return new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
  } catch {
    return "";
  }
}

/** Strip the card's ` +N` game-count suffix from a composed title. */
function titleWithoutCount(title: string): string {
  return cleanText(title.replace(/\s*\+\d+$/, ""));
}

/** Split a `gamesText` list into names, dropping an ` +N` tail. */
function gamesFromText(text: string): string[] {
  return cleanText(text.replace(/\s*\+\d+$/, ""))
    .split(",")
    .map((game) => cleanText(game))
    .filter(Boolean);
}

/**
 * Gameport kinds use shorter labels than the merged catalog's origin buckets.
 * `Static recompilation`/`Matching decompilation` are the site's precise names
 * for the two families the catalog calls Recompilation and Decompilation.
 */
function mapOrigin(text: string): string {
  const value = cleanText(text);
  if (!value) return "";
  if (/recompil/i.test(value)) return "Recompilation";
  if (/decompil/i.test(value)) return "Decompilation";
  if (/disassembl/i.test(value)) return "Disassembly";
  if (/source[- ]port|native port/i.test(value)) return "Source port";
  if (/wrapper/i.test(value)) return "Wrapper";
  // Engine reimplementations, remakes and rewrites are recreations of the game
  // rather than ports of its code.
  if (/reimplementation|remake|rewrite|engine/i.test(value)) return "Recreation";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** `unknown` is the site's "not reviewed" placeholder, not a status. */
function normalizeStatus(text: string): string {
  const value = cleanText(text);
  if (!value || /^unknown$/i.test(value)) return "";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Parse an explore listing into cards.
 *
 * Cards are `ul li a[href^="/projects/"]`; the anchor's `title` is the composed
 * title, `span.truncate.font-mono` is the repository, and the remaining
 * `span.truncate` is either the games list (multi-game cards, whose title ends
 * in ` +N`) or the project description (single-game cards). Only the games form
 * is kept in `gamesText`, so a description cannot leak in as a game name.
 */
export function parseGameportList(html: string): RawGameportCard[] {
  const $ = cheerioSync().load(html);
  const cards: RawGameportCard[] = [];
  const seen = new Set<string>();

  $('ul li a[href^="/projects/"]').each((_, element) => {
    const anchor = $(element);
    const href = anchor.attr("href") ?? "";
    const id = href.slice("/projects/".length).split(/[/?#]/)[0] ?? "";
    const title = cleanText(anchor.attr("title"));
    if (!id || !title || seen.has(id)) return;
    seen.add(id);

    const truncates = anchor.find("span.truncate");
    const subtitle = cleanText(
      truncates
        .filter((__, span) => !$(span).hasClass("font-mono"))
        .slice(1)
        .first()
        .text(),
    );

    // The tier chip nests the score in a mono span; the stars chip has the mono
    // class on itself, so `span[title] > span.font-mono` only matches tiers.
    const scoreText = cleanText(anchor.find("span[title] > span.font-mono").first().text());
    const statusChip = anchor
      .find(".bg-accent-tint")
      // A tier chip can share the accent tint; the status chip has no children.
      .filter((__, span) => $(span).find("span").length === 0)
      .first();

    cards.push({
      id,
      title,
      repoUrl: repoUrlFromText(cleanText(truncates.filter(".font-mono").first().text())),
      gamesText: /\+\d+$/.test(title) ? subtitle : "",
      origin: cleanText(anchor.find(".brand-chip").first().text()),
      status: cleanText(statusChip.text()),
      stars: parseStarText(anchor.find('span[title="GitHub stars"]').first().text()),
      score: /^\d+$/.test(scoreText) ? Number(scoreText) : null,
      image: anchor.find("img").first().attr("src") ?? "",
    });
  });

  return cards;
}

/** Value cell of an aside block, found by its uppercase label. */
function asideValue($: CheerioAPI, label: string) {
  const blocks = $("main aside > div").filter((_, element) => {
    const block = $(element);
    return cleanText(block.find("div").first().text()).toLowerCase() === label.toLowerCase();
  });
  return blocks.first().find("div.mt-1").first();
}

/** First `<section>` whose `<h2>` starts with `heading` (e.g. `Games`, `Notes`). */
function sectionByHeading($: CheerioAPI, heading: string) {
  return $("main section")
    .filter((_, element) => cleanText($(element).find("h2").first().text()).startsWith(heading))
    .first();
}

/**
 * Every image under `<main>` on a project page, in order: the first is the
 * game's portrait art (the IGDB cover the listing card also shows), the rest
 * are screenshots. Header/nav icons live outside `<main>`, and data URIs are
 * not usable cover URLs.
 */
function detailImages($: CheerioAPI): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  $("main img[src]").each((_, element) => {
    const src = cleanText($(element).attr("src"));
    if (!src || src.startsWith("data:")) return;
    const absolute = absoluteUrl(SITE, src);
    if (!absolute || seen.has(absolute)) return;
    seen.add(absolute);
    urls.push(absolute);
  });
  return urls;
}

/** A card without a usable detail page still becomes a row, minus the extras. */
function projectFromCard(card: RawGameportCard): PortSourceProject {
  const game = gamesFromText(card.gamesText)[0] ?? titleWithoutCount(card.title);
  const repoUrl = card.repoUrl;
  const links: PortLink[] = repoUrl
    ? [{ label: repoUrl.replace(/^https?:\/\//i, ""), url: repoUrl, kind: linkKindForUrl(repoUrl) }]
    : [];
  return {
    source: "gameport",
    sourceUrl: projectUrl(card.id),
    game,
    platform: "",
    portName: repoNameFromUrl(repoUrl) || game,
    origin: mapOrigin(card.origin),
    status: normalizeStatus(card.status),
    languages: "",
    notes: "",
    links,
    stars: card.stars,
    targets: [],
    imageUrl: card.image || null,
    communityRating: null,
    realRating: null,
    group: "",
    readiness: card.score,
    activityLabel: null,
    license: null,
    forks: null,
    createdAt: null,
    updatedAt: null,
    screenshots: [],
    downloadsKnown: hasDownloadLink(links),
  };
}

/**
 * Map one project page onto a row.
 *
 * Every selector degrades to the card data: a page that lost its Games section
 * still produces a project with the list's game name and an empty platform,
 * because dropping the row would lose its repo/stars/rating entirely.
 */
export function parseGameportDetail(html: string, card: RawGameportCard): PortSourceProject {
  const $ = cheerioSync().load(html);
  const header = $("main header").first();

  const title = cleanText(header.find("h1").first().text()) || card.title;
  const origin = mapOrigin(cleanText(header.find("a.brand-chip").first().text()) || card.origin);
  const statusChip = header
    .find(".bg-accent-tint")
    .filter((__, span) => $(span).find("span").length === 0)
    .first();
  const status =
    normalizeStatus(statusChip.text()) ||
    normalizeStatus(cleanText(asideValue($, "Status").text())) ||
    normalizeStatus(card.status);

  // Games: each `<li>` is a name plus a `/systems/<id>` chip with the label the
  // site uses for the game's original platform ("Nintendo 64", "PlayStation 2").
  const firstGame = sectionByHeading($, "Games").find("ul > li").first();
  const gameFromPage = cleanText(firstGame.find("span.font-medium").first().text());
  const platformFromPage = cleanText(firstGame.find('a[href^="/systems/"]').first().text());
  const game = gameFromPage || gamesFromText(card.gamesText)[0] || titleWithoutCount(card.title);
  const platform = platformFromPage;

  // Repository block: `owner/repo`, then a line with stars/forks/licence
  // ("19,378 stars · 2,877 forks · MIT") and a "Created 31 July 2014." line.
  const repository = asideValue($, "Repository");
  const repoFull = cleanText(repository.find("span.font-mono").first().text());
  const repoLine = cleanText(repository.find("span.text-ink-2").first().text());
  const starsMatch = repoLine.match(/([\d,.]+)\s*stars/i);
  const stars = (starsMatch ? parseStarText(starsMatch[1]) : null) ?? card.stars;
  const forksMatch = repoLine.match(/([\d,.]+)\s*forks/i);
  const forks = forksMatch ? parseStarText(forksMatch[1]) : null;
  const license =
    repoLine
      .split(/[·•]/)
      .map((part) => cleanText(part))
      .find((part) => part && !/stars/i.test(part) && !/forks/i.test(part)) ?? null;
  const createdMatch = cleanText(repository.text()).match(
    /Created\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})/i,
  );
  const createdMs = createdMatch ? Date.parse(createdMatch[1]) : NaN;
  const createdAt = Number.isFinite(createdMs) ? new Date(createdMs).toISOString() : null;
  const repoName = repoFull.split("/").filter(Boolean).pop() || repoNameFromUrl(card.repoUrl);

  const site = asideValue($, "Site").find("a[href]").first().attr("href") ?? "";
  const repoHref = header.find('a[href^="http"]').first().attr("href") ?? "";
  const repoUrl = repoHref || card.repoUrl;

  const links: PortLink[] = [];
  for (const url of [repoUrl, site]) {
    const value = cleanText(url);
    if (!value || links.some((link) => link.url === value)) continue;
    links.push({
      label: value.replace(/^https?:\/\//i, "").replace(/\/$/, ""),
      url: value,
      kind: linkKindForUrl(value),
    });
  }

  const description = cleanText(header.find("p").first().text());
  const notes = sectionByHeading($, "Notes")
    .find("ul > li")
    .toArray()
    .map((item) => cleanText($(item).text()))
    .filter(Boolean);

  // Community rating is a 0-5 value ("4.8 / 5"); unrated projects omit the block
  // entirely or render it without a value.
  const ratingText = cleanText(asideValue($, "Community rating").text());
  const ratingMatch = ratingText.match(/(\d+(?:\.\d+)?)\s*\/\s*5/);
  const communityRating = ratingMatch
    ? Math.round(Number(ratingMatch[1]) * 10) / 10
    : null;

  // Readiness: the detail page's meter is authoritative, the listing card's
  // tier chip is the fallback (already parsed into `card.score`).
  const meterValue = cleanText($('main div[role="meter"][aria-valuenow]').first().attr("aria-valuenow"));
  const meterScore = /^\d+$/.test(meterValue) ? Number(meterValue) : null;
  const readinessRaw = meterScore ?? card.score;
  const readiness =
    readinessRaw != null && Number.isFinite(readinessRaw)
      ? Math.max(0, Math.min(100, Math.round(readinessRaw)))
      : null;

  // The listing card's IGDB cover stays the primary image; the detail page's
  // remaining images (beyond that cover) become screenshots, capped at four.
  const images = detailImages($);
  const imageUrl = card.image || images[0] || null;
  const screenshots = images.filter((url) => url !== imageUrl).slice(0, 4);

  return {
    source: "gameport",
    sourceUrl: projectUrl(card.id),
    game,
    platform,
    // The site's project name is the repo name; the title only wraps it with the
    // game it was made for ("Lego Island (Isle Decomp)").
    portName: repoName || titleWithoutCount(title),
    origin,
    status,
    languages: cleanText(asideValue($, "Languages").text()),
    notes: [description, ...notes].filter(Boolean).join(" — "),
    links,
    stars,
    // Gameport lists the game's original system, not the port's targets.
    targets: [],
    imageUrl,
    communityRating,
    realRating: null,
    group: "",
    readiness,
    activityLabel: null,
    license,
    forks,
    createdAt,
    updatedAt: null,
    screenshots,
    downloadsKnown: hasDownloadLink(links),
  };
}

export async function fetchGameportProjects(
  options: SourceFetchOptions = {},
): Promise<PortSourceProject[]> {
  const cards: RawGameportCard[] = [];
  const seen = new Set<string>();

  for (let page = 1; page <= MAX_LIST_PAGES && cards.length < MAX_PROJECTS; page += 1) {
    if (options.isCancelled?.()) break;
    const response = await httpText(exploreUrl(page), { timeoutMs: 20_000, retries: 1 });
    if (!response.ok) {
      throw new Error(`gameport.games explore page ${page} returned HTTP ${response.status}`);
    }
    const pageCards = parseGameportList(response.text);
    if (pageCards.length === 0) break;
    for (const card of pageCards) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
      if (cards.length >= MAX_PROJECTS) break;
    }
    options.onProgress?.({ done: cards.length, total: 0 });
  }

  if (cards.length === 0) {
    // A cancelled crawl that never got a page is a partial run, not a failure.
    if (options.isCancelled?.()) return [];
    throw new Error("gameport.games returned no project cards");
  }

  let done = 0;
  let failures = 0;
  const projects = await mapPool(cards, DETAIL_CONCURRENCY, async (card) => {
    try {
      // Cooperative cancellation: stop fetching detail pages between cards and
      // keep the listing data, exactly like a failed detail page.
      if (options.isCancelled?.()) return projectFromCard(card);
      const response = await httpText(projectUrl(card.id), { timeoutMs: 20_000, retries: 1 });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseGameportDetail(response.text, card);
    } catch {
      // Fall back to the listing card: the row keeps its repo, stars and status.
      failures += 1;
      return projectFromCard(card);
    } finally {
      done += 1;
      options.onProgress?.({ done, total: cards.length });
    }
  });

  if (failures > 0) options.onDegraded?.(failures);

  if (failures / Math.max(1, cards.length) > MAX_DETAIL_FAILURE_RATIO) {
    throw new Error(
      `gameport.games: ${failures} of ${cards.length} project pages failed, above the ${Math.round(
        MAX_DETAIL_FAILURE_RATIO * 100,
      )}% budget`,
    );
  }
  if (failures > 0) {
    console.warn(
      `gameport.games: skipped ${failures} of ${cards.length} project pages; those rows keep listing data`,
    );
  }

  return projects;
}
