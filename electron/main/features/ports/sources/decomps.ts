/**
 * decomps.net adapter.
 *
 * The directory is plain server-rendered HTML with no JSON API. Listing pages
 * (`/?p=N&f=1`) carry the game, origin, repository, language, notes and stars of
 * every project, but the supported targets ("Runs on") only exist on each game
 * page (`/game/<slug>-<id>`). A crawl is therefore two phases: rows first, then
 * one game-page request per distinct game to warp targets back onto its rows.
 *
 * Grouping by game matters: a page of 100 rows covers far fewer distinct games,
 * so enrichment costs a few hundred requests instead of ~1.3K.
 */
import { cheerioSync } from "../../../lib/lazyDeps";

import type { PortSourceProject } from "../../../../../src/types/port";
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

const SITE = "https://decomps.net";
/** The site paginates at 100 rows; it currently ends around page 14. */
const MAX_LIST_PAGES = 30;
const MAX_PROJECTS = 5000;
/** Enrichment is the slow phase; six parallel game pages keeps the site happy. */
const GAME_PAGE_CONCURRENCY = 6;
/** More failures than this and the catalog would be too thin to trust. */
const MAX_GAME_PAGE_FAILURE_RATIO = 0.2;

const ORIGIN_CLASS =
  /(?:^|\s)k-(?:decompilation|recompilation|port|disassembly|reimplementation)(?:\s|$)/;
const PLATFORM_CLASS = /(?:^|\s)pc\d+(?:\s|$)/;
/** `span.kind` texts the game page uses for run targets when it has no title. */
const KNOWN_TARGETS = new Set([
  "Windows",
  "Linux",
  "macOS",
  "Mac OS",
  "Mac OS X",
  "Steam Deck",
  "Android",
  "iOS",
  "iPadOS",
  "Switch",
  "Nintendo Switch",
  "Wii U",
  "Web",
  "Browser",
  "FreeBSD",
  "BSD",
  "PS Vita",
  "PlayStation Vita",
]);

function listUrl(page: number): string {
  return `${SITE}/?p=${page}&f=1`;
}

/**
 * Normalize a repository reference to `github:owner/repo` / `gitlab:owner/repo`.
 *
 * The listing only links to the site's own `/progress/<owner>/<repo>` pages, so
 * the host has to be inferred: decomps.net indexes GitHub-hosted projects
 * (a GitLab mirror, when one exists, is mentioned in the notes, not linked).
 * Full links and already-normalized keys are accepted too, which keeps the
 * helper usable for both adapters' markup.
 */
export function repoKeyFromHref(href: string): string {
  const value = cleanText(href);
  if (!value) return "";

  const explicit = value.match(/^(github|gitlab):\s*([\w.-]+\/[\w.-]+)$/i);
  if (explicit) return `${explicit[1].toLowerCase()}:${explicit[2].toLowerCase()}`;

  let url: URL;
  try {
    url = new URL(value, SITE);
  } catch {
    return "";
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let hostKind: "github" | "gitlab" | null = null;
  if (host === "github.com") hostKind = "github";
  else if (host === "gitlab.com") hostKind = "gitlab";
  else if (host === "decomps.net") hostKind = "github";
  if (!hostKind) return "";

  const segments = url.pathname.split("/").filter(Boolean);
  const offset = segments[0]?.toLowerCase() === "progress" ? 1 : 0;
  const owner = segments[offset] ?? "";
  const repo = (segments[offset + 1] ?? "").replace(/\.git$/i, "");
  if (!owner || !repo) return "";

  // GitHub and GitLab both treat owner/repo case-insensitively; lowercasing is
  // what makes a listing row and its game-page row share one key.
  return `${hostKind}:${owner}/${repo}`.toLowerCase();
}

/** Canonical repo URL for a key (the listing itself only links to `/progress`). */
function repoUrlFromKey(key: string): string {
  const separator = key.indexOf(":");
  if (separator < 0) return "";
  const host = key.slice(0, separator);
  const path = key.slice(separator + 1);
  if (host === "gitlab") return `https://gitlab.com/${path}`;
  return `https://github.com/${path}`;
}

/**
 * Repo URL from a `/progress/<owner>/<repo>` link. The normalized key is
 * lowercased for matching, so the displayed URL is rebuilt from the original
 * href to keep the repository's real casing (`diasurgical/DevilutionX`).
 */
function repoUrlFromRepoHref(href: string, key: string): string {
  const segments = cleanText(href).split(/[?#]/)[0].split("/").filter(Boolean);
  const offset = segments[0]?.toLowerCase() === "progress" ? 1 : 0;
  const owner = segments[offset] ?? "";
  const repo = (segments[offset + 1] ?? "").replace(/\.git$/i, "");
  if (!owner || !repo) return repoUrlFromKey(key);
  const host = key.startsWith("gitlab:") ? "https://gitlab.com" : "https://github.com";
  return `${host}/${owner}/${repo}`;
}

interface DecompsRow {
  project: PortSourceProject;
  /** Game page the row's targets come from. */
  gameUrl: string;
  repoKey: string;
}

/**
 * Parse listing rows. Kept internal (with the game URL) so `fetchDecompsProjects`
 * can enrich later without re-parsing; the exported wrapper drops it.
 */
function parseRows(html: string, pageUrl: string): DecompsRow[] {
  const $ = cheerioSync().load(html);
  const rows: DecompsRow[] = [];

  $("div.row.thr").each((_, element) => {
    const row = $(element);
    // Game pages reuse `.row.thr` for their project cards; those are not rows.
    if (row.hasClass("gprow")) return;

    const heading = row.find("h3.pj-t").first();
    const gameAnchor = heading.find("a.lnk").first();
    const game = cleanText(gameAnchor.text());
    if (!game) return;

    let platform = "";
    let origin = "";
    heading.find("span.kind").each((__, chip) => {
      const classes = $(chip).attr("class") ?? "";
      const text = cleanText($(chip).text());
      if (!origin && ORIGIN_CLASS.test(classes)) origin = text;
      if (!platform && PLATFORM_CLASS.test(classes)) platform = text;
    });

    const repoAnchor = row.find('a.tl[href^="/progress/"]').first();
    const progressHref = repoAnchor.attr("href") ?? "";
    const repoLabel = cleanText(repoAnchor.text());
    const repoKey = repoKeyFromHref(progressHref);

    // `owner/repo · C++` or `owner/repo · AI-assisted · C`: the label comes
    // first, everything after it describes the code. Joining instead of taking
    // the tail keeps the "AI-assisted" marker the site shows for those repos.
    const hint = cleanText(row.find("p.hint").first().text());
    const languages = hint
      .split(/[·•]/)
      .slice(1)
      .map((part) => cleanText(part))
      .filter(Boolean)
      .join(", ");

    const gameUrl = absoluteUrl(pageUrl, gameAnchor.attr("href"));
    const sourceUrl = repoKey ? absoluteUrl(SITE, progressHref) : gameUrl;
    const repoUrl = repoKey ? repoUrlFromRepoHref(progressHref, repoKey) : "";
    // The row's thumbnail (`/media/thumbs/<id>.jpg`) is the game's cover art.
    const thumb = cleanText(row.find("img.pj-th").first().attr("src"));
    // The meta line carries the source's own activity wording ("active 2
    // years ago"); keep it verbatim instead of inventing a date.
    let activityLabel: string | null = null;
    row.find(".thr-meta span").each((__, span) => {
      if (activityLabel) return;
      const text = cleanText($(span).text());
      if (/active/i.test(text)) activityLabel = text;
    });

    rows.push({
      gameUrl,
      repoKey,
      project: {
        source: "decomps",
        sourceUrl,
        game,
        platform,
        // The site names a project after its repository.
        portName: repoLabel || game,
        origin,
        status: "",
        languages,
        notes: cleanText(row.find("p.f14.muted.lh15").first().text()),
        links: repoUrl
          ? [
              {
                label: repoLabel || repoUrl,
                url: repoUrl,
                kind: repoKey.startsWith("gitlab:") ? "gitlab" : "github",
              },
            ]
          : [],
        stars: parseStarText(row.find('.thr-meta span[title^="Stars"]').first().text()),
        targets: [],
        imageUrl: thumb ? absoluteUrl(SITE, thumb) : null,
        communityRating: null,
        realRating: null,
        group: "",
        readiness: null,
        activityLabel,
        // License/forks/dates only exist on the game page; enrichment fills
        // the license in there when the hint line carries one.
        license: null,
        forks: null,
        createdAt: null,
        updatedAt: null,
        screenshots: [],
        downloadsKnown: false,
      },
    });
  });

  return rows;
}

export function parseDecompsList(html: string, pageUrl: string): PortSourceProject[] {
  return parseRows(html, pageUrl).map((row) => row.project);
}

/** Enrichment facts read from one game-page project row. */
export interface DecompsGamePageProject {
  targets: string[];
  stars: number | null;
  license: string | null;
  activityLabel: string | null;
  /** Actual GitHub/GitLab href from the row ("Open on GitHub"), when present. */
  repoUrl: string | null;
}

/**
 * License segment of a game-page hint line (`owner/repo · C · CC0-1.0 · 100%
 * matched`). Segments before it are the repo label and the language(s) the
 * listing already reported; the matched-percentage segment is not a license.
 * Only license-shaped segments qualify, so a language can never be misfiled.
 */
function licenseFromHint(text: string): string | null {
  const parts = text
    .split(/[·•]/)
    .map((part) => cleanText(part))
    .filter(Boolean);
  for (const part of parts.slice(1)) {
    if (/%\s*matched/i.test(part)) continue;
    if (/^ai-assisted$/i.test(part)) continue;
    if (
      /^(cc0|cc-by|cc by|mit|mit-0|isc|bsd|apache|gpl|lgpl|agpl|mpl|unlicense|wtfpl|zlib|bsl|epl|eupl|ofl)\b/i.test(
        part,
      )
    ) {
      return part;
    }
    // Versioned SPDX ids (e.g. `GPL-3.0-or-later` shapes with a digit).
    if (/^[A-Za-z][A-Za-z0-9.+-]*\d[A-Za-z0-9.+-]*$/.test(part) && part.length <= 32) {
      return part;
    }
  }
  return null;
}

/**
 * Parse one game page into `repo key -> runs-on targets + stars + license`.
 *
 * The game page shows the same projects as the listing but adds a chip per
 * target, plus exact star counts as `data-stars` on the row (the listing only
 * shows a rounded "9K"). It also carries the hint line with license and
 * matched percentage, the activity wording, and the real repository anchor
 * ("Open on GitHub") that the listing's fabricated URL can only guess at.
 */
export function parseDecompsGamePage(html: string): Map<string, DecompsGamePageProject> {
  const $ = cheerioSync().load(html);
  const result = new Map<string, DecompsGamePageProject>();

  $("div.row.thr.gprow").each((_, element) => {
    const row = $(element);
    // The real repository anchor wins over the /progress link when present;
    // it also supplies the key for rows whose progress link is missing.
    const repoAnchor = row
      .find('a[href^="http"]')
      .filter((__, anchor) => /(?:github|gitlab)\.com/i.test($(anchor).attr("href") ?? ""))
      .first();
    const repoUrl = cleanText(repoAnchor.attr("href")) || null;
    const key =
      repoKeyFromHref(row.find('a.tl[href^="/progress/"]').first().attr("href") ?? "") ||
      (repoUrl ? repoKeyFromHref(repoUrl) : "");
    if (!key) return;

    const targets: string[] = [];
    row.find("h3.pj-t span.kind").each((__, chip) => {
      const classes = $(chip).attr("class") ?? "";
      // `k-port` / `k-decompilation` describe the project, not a target.
      if (/(?:^|\s)k-/.test(classes)) return;
      const text = cleanText($(chip).text());
      if (!text) return;
      const titled = /^runs on/i.test($(chip).attr("title") ?? "");
      if (titled || KNOWN_TARGETS.has(text)) targets.push(text);
    });

    const rawStars = (row.attr("data-stars") ?? "").trim();
    const exactStars = /^\d+$/.test(rawStars) ? Number(rawStars) : null;
    const stars =
      exactStars ?? parseStarText(row.find('.thr-meta span[title^="Stars"]').first().text());

    let activityLabel: string | null = null;
    row.find(".thr-meta span").each((__, span) => {
      if (activityLabel) return;
      const text = cleanText($(span).text());
      if (/active/i.test(text)) activityLabel = text;
    });

    const hintText =
      cleanText(row.find("p.hint.pj-one").first().text()) ||
      cleanText(row.find("p.hint").first().text());
    const license = hintText ? licenseFromHint(hintText) : null;

    result.set(key, {
      targets: [...new Set(targets)],
      stars,
      license,
      activityLabel,
      repoUrl,
    });
  });

  return result;
}

/** Last path segment of a repo key, used as a lenient enrichment fallback. */
function repoNameOf(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1);
}

export async function fetchDecompsProjects(
  options: SourceFetchOptions = {},
): Promise<PortSourceProject[]> {
  const rows: DecompsRow[] = [];

  for (
    let page = 1;
    page <= MAX_LIST_PAGES && rows.length < MAX_PROJECTS;
    page += 1
  ) {
    if (options.isCancelled?.()) break;
    const response = await httpText(listUrl(page), { timeoutMs: 20_000, retries: 1 });
    if (!response.ok) {
      throw new Error(`decomps.net listing page ${page} returned HTTP ${response.status}`);
    }
    const pageRows = parseRows(response.text, response.url || listUrl(page));
    if (pageRows.length === 0) break;
    rows.push(...pageRows);
    options.onProgress?.({ done: Math.min(rows.length, MAX_PROJECTS), total: 0 });
  }

  if (rows.length === 0) {
    if (options.isCancelled?.()) return [];
    throw new Error("decomps.net returned no project rows");
  }

  const limited = rows.slice(0, MAX_PROJECTS);

  // Group by game so each game page is fetched once for every row it carries.
  const games = new Map<string, { url: string; rowIndexes: number[] }>();
  limited.forEach((row, index) => {
    const entry = games.get(row.gameUrl) ?? { url: row.gameUrl, rowIndexes: [] };
    entry.rowIndexes.push(index);
    games.set(row.gameUrl, entry);
  });

  const gameList = [...games.values()];
  let done = 0;
  let failures = 0;
  const fetched = await mapPool(
    gameList,
    GAME_PAGE_CONCURRENCY,
    async (game): Promise<Map<string, DecompsGamePageProject> | null> => {
      try {
        // Cooperative cancellation: rows keep their listing data untargeted.
        if (options.isCancelled?.()) return null;
        const response = await httpText(game.url, { timeoutMs: 20_000, retries: 1 });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return parseDecompsGamePage(response.text);
      } catch {
        // A missing game page only costs those rows their targets; the listing
        // already gave us everything else, so keep them (unless too many fail).
        failures += 1;
        return null;
      } finally {
        done += 1;
        options.onProgress?.({ done, total: games.size });
      }
    },
  );

  fetched.forEach((targetsByRepo, index) => {
    if (!targetsByRepo) return;
    for (const rowIndex of gameList[index].rowIndexes) {
      const row = limited[rowIndex];
      let match = targetsByRepo.get(row.repoKey);
      if (!match && row.repoKey) {
        // Fallback: the same repository spelled with different owner casing or
        // reached through a fork alias. The game page only lists this game's
        // projects, so matching the repo name inside it is safe.
        const name = repoNameOf(row.repoKey);
        for (const [key, value] of targetsByRepo) {
          if (repoNameOf(key) === name) {
            match = value;
            break;
          }
        }
      }
      if (!match && targetsByRepo.size === 1) {
        // Last resort: a single-project game page cannot belong to another row.
        match = targetsByRepo.values().next().value;
      }
      if (!match) continue;
      row.project.targets = match.targets;
      if (match.stars !== null) row.project.stars = match.stars;
      if (match.license) row.project.license = match.license;
      if (match.activityLabel) row.project.activityLabel = match.activityLabel;
      if (match.repoUrl) {
        // Prefer the game page's actual anchor over the listing's fabricated
        // github.com/<owner>/<repo> guess (host kind can differ, e.g. GitLab).
        const link = {
          label: row.project.links[0]?.label || match.repoUrl,
          url: match.repoUrl,
          kind: linkKindForUrl(match.repoUrl),
        };
        if (row.project.links.length > 0) row.project.links[0] = link;
        else row.project.links.push(link);
      }
      row.project.downloadsKnown = hasDownloadLink(row.project.links);
    }
  });

  if (failures > 0) options.onDegraded?.(failures);

  if (failures / Math.max(1, games.size) > MAX_GAME_PAGE_FAILURE_RATIO) {
    throw new Error(
      `decomps.net: ${failures} of ${games.size} game pages failed, above the ${Math.round(
        MAX_GAME_PAGE_FAILURE_RATIO * 100,
      )}% budget`,
    );
  }
  if (failures > 0) {
    console.warn(
      `decomps.net: skipped ${failures} of ${games.size} game pages; those rows keep empty targets`,
    );
  }

  return limited.map((row) => row.project);
}
