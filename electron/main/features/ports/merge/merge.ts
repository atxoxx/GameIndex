/**
 * Cross-source dedupe + merge.
 *
 * Matching order (the product decision):
 *   1. repository URL (`github.com/owner/repo`, host + path, case-insensitive)
 *   2. normalized game title + canonical platform, for rows without a repo
 *
 * Two different repos for the same game are different projects and stay
 * separate - that is exactly what the modal's project switcher is for.
 */
import {
  PORT_SOURCE_PRIORITY,
  PORT_SOURCES,
  type PortLink,
  type PortProject,
  type PortSourceProject,
  type PortSourceRef,
} from "../../../../../src/types/port";
import { canonicalPlatform, canonicalTarget, sortTargets, vendorForPlatform } from "./platforms";

const PRIORITY = new Map(PORT_SOURCE_PRIORITY.map((id, index) => [id, index]));

export function normalizeTitle(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when two titles are the same game spelled at different lengths, e.g.
 * `ACE COMBAT X` and `Ace Combat X: Skies of Deception`. Only a subtitle
 * separator (or a parenthetical) may follow the short title, so `Doom` and
 * `Doom 64` stay different games.
 */
export function isSameGameTitle(a: string, b: string): boolean {
  const left = a.toLowerCase().replace(/\s+/g, " ").trim();
  const right = b.toLowerCase().replace(/\s+/g, " ").trim();
  if (!left || !right) return left === right;
  if (left === right) return true;
  const short = left.length < right.length ? left : right;
  const long = short === left ? right : left;
  return (
    long.startsWith(`${short}:`) ||
    long.startsWith(`${short} - `) ||
    long.startsWith(`${short} \u2013 `) ||
    long.startsWith(`${short} (`)
  );
}

function sameGameTitles(titles: string[]): boolean {
  if (titles.length <= 1) return true;
  return titles.every((title) => isSameGameTitle(titles[0], title));
}

/** `github:owner/repo`, or null for non-repository links. */
export function repoKeyOf(link: PortLink): string | null {
  if (link.kind !== "github" && link.kind !== "gitlab") return null;
  try {
    const url = new URL(link.url);
    const segments = url.pathname
      .split("/")
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
    if (segments.length < 2) return null;
    const owner = segments[0].toLowerCase();
    const repo = segments[1].replace(/\.git$/i, "").toLowerCase();
    if (!owner || !repo) return null;
    return `${link.kind}:${owner}/${repo}`;
  } catch {
    return null;
  }
}

export function repoKeyOfProject(project: PortSourceProject): string | null {
  for (const link of project.links) {
    const key = repoKeyOf(link);
    if (key) return key;
  }
  return null;
}

function linkKey(link: PortLink): string {
  const repo = repoKeyOf(link);
  if (repo) return repo;
  try {
    const url = new URL(link.url);
    return `${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return link.url.trim().toLowerCase().replace(/\/+$/, "");
  }
}

function uniqueLinks(entries: PortSourceProject[]): PortLink[] {
  const out: PortLink[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    for (const link of entry.links) {
      if (!/^https?:\/\//i.test(link.url)) continue;
      const key = linkKey(link);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(link);
    }
  }
  return out;
}

function uniqueSources(entries: PortSourceProject[]): PortSourceRef[] {
  const seen = new Set<string>();
  const out: PortSourceRef[] = [];
  for (const entry of entries) {
    if (seen.has(entry.source)) continue;
    seen.add(entry.source);
    out.push({
      id: entry.source,
      name: PORT_SOURCES[entry.source].name,
      url: entry.sourceUrl,
    });
  }
  return out;
}

function meaningful(value: string): boolean {
  const normal = value.trim().toLowerCase();
  return Boolean(normal) && normal !== "unknown" && normal !== "not declared" && normal !== "-";
}

function firstMeaningful(
  entries: PortSourceProject[],
  pick: (entry: PortSourceProject) => string,
): string {
  for (const entry of entries) {
    const value = pick(entry).trim();
    if (meaningful(value)) return value;
  }
  return "";
}

/**
 * Stars come from the highest-priority source that reports them, not the
 * maximum across sources: different sources count at different times, and a
 * stale inflated number from a low-trust source should not win.
 */
function firstStars(entries: PortSourceProject[]): number | null {
  for (const entry of entries) {
    if (entry.stars != null && Number.isFinite(entry.stars)) return entry.stars;
  }
  return null;
}

function firstNumber(
  entries: PortSourceProject[],
  pick: (entry: PortSourceProject) => number | null | undefined,
): number | null {
  for (const entry of entries) {
    const value = pick(entry);
    if (value != null && Number.isFinite(value)) return value;
  }
  return null;
}

function firstTextValue(
  entries: PortSourceProject[],
  pick: (entry: PortSourceProject) => string | null | undefined,
): string | null {
  for (const entry of entries) {
    const value = pick(entry)?.trim();
    if (value) return value;
  }
  return null;
}

/** Distinct notes from every merged source, primary first, capped in length. */
function mergedNotes(entries: PortSourceProject[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  let length = 0;
  for (const entry of entries) {
    const note = entry.notes?.trim();
    if (!note || seen.has(note)) continue;
    seen.add(note);
    if (length >= 2000) break;
    const room = 2000 - length;
    const piece = note.length > room ? note.slice(0, room) : note;
    parts.push(piece);
    length += piece.length + 3; // the " — " separator
  }
  return parts.join(" — ");
}

/** Screenshots from every merged source, primary first, deduped and capped. */
function mergedScreenshots(entries: PortSourceProject[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    for (const url of entry.screenshots ?? []) {
      const value = url.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

function bestRating(entries: PortSourceProject[]): number | null {
  for (const entry of entries) {
    if (entry.communityRating == null || !Number.isFinite(entry.communityRating)) continue;
    return Math.round(entry.communityRating * 10) / 10;
  }
  return null;
}

function bestRealRating(entries: PortSourceProject[]): number | null {
  for (const entry of entries) {
    if (entry.realRating != null && Number.isFinite(entry.realRating)) return entry.realRating;
  }
  return null;
}

function slug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
}

interface Cluster {
  repo: string | null;
  titleKey: string;
  entries: PortSourceProject[];
}

/** Merge per-source rows into the catalog's one-row-per-project list. */
export function mergePortSources(sourceRows: PortSourceProject[]): PortProject[] {
  const ordered = sourceRows
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const pa = PRIORITY.get(a.entry.source) ?? 99;
      const pb = PRIORITY.get(b.entry.source) ?? 99;
      return pa - pb || a.index - b.index;
    })
    .map((item) => item.entry);

  const clusters: Cluster[] = [];
  const byRepo = new Map<string, Cluster>();
  const byTitle = new Map<string, Cluster[]>();

  // A repo used for one game can merge across title spelling differences
  // ("Morrowind" vs "The Elder Scrolls III: Morrowind"). A repo used for many
  // games (CPS-2 Recomp, engines) must keep one cluster per game title.
  const titlesByRepo = new Map<string, string[]>();
  for (const entry of ordered) {
    const repo = repoKeyOfProject(entry);
    if (!repo) continue;
    const titles = titlesByRepo.get(repo) ?? [];
    titles.push(entry.game);
    titlesByRepo.set(repo, titles);
  }

  for (const entry of ordered) {
    const repo = repoKeyOfProject(entry);
    const titleKey = `${normalizeTitle(entry.game)}|${canonicalPlatform(entry.platform).toLowerCase()}`;
    const singleGameRepo = repo ? sameGameTitles(titlesByRepo.get(repo) ?? []) : false;
    const repoTitleKey = repo
      ? singleGameRepo
        ? repo
        : `${repo}|${normalizeTitle(entry.game)}`
      : null;
    const titleClusters = byTitle.get(titleKey) ?? [];

    if (repo && repoTitleKey) {
      const known = byRepo.get(repoTitleKey);
      if (known) {
        known.entries.push(entry);
        continue;
      }
      // A repo-less announcement from a higher-priority source may already
      // describe this exact project — but only adopt it when it is the sole
      // title+platform cluster, so a repo is never grafted onto the wrong
      // project's announcement when several candidates share the title.
      const orphan =
        titleClusters.length === 1 && titleClusters[0]?.repo === null
          ? titleClusters[0]
          : undefined;
      if (orphan) {
        orphan.entries.push(entry);
        orphan.repo = repo;
        byRepo.set(repoTitleKey, orphan);
        continue;
      }
      const cluster: Cluster = { repo, titleKey, entries: [entry] };
      clusters.push(cluster);
      byRepo.set(repoTitleKey, cluster);
      titleClusters.push(cluster);
      byTitle.set(titleKey, titleClusters);
      continue;
    }

    // Repo-less rows carry no identity beyond title + platform. They only
    // join an existing cluster when exactly one matches, and an empty
    // platform never merges across a different known platform (both empty
    // or equal platforms only). Zero or several matches start a new cluster
    // rather than guessing. The `byTitle` bucket already keys on
    // title+canonical platform; the explicit check guards the empty case.
    const entryPlatform = canonicalPlatform(entry.platform).toLowerCase();
    const matches = titleClusters.filter((cluster) => {
      const clusterPlatform = canonicalPlatform(cluster.entries[0]?.platform ?? "").toLowerCase();
      return (
        (entryPlatform === "" && clusterPlatform === "") || entryPlatform === clusterPlatform
      );
    });
    if (matches.length === 1) {
      matches[0]!.entries.push(entry);
      continue;
    }
    const cluster: Cluster = { repo: null, titleKey, entries: [entry] };
    clusters.push(cluster);
    titleClusters.push(cluster);
    byTitle.set(titleKey, titleClusters);
  }

  const usedIds = new Map<string, number>();
  const merged: PortProject[] = [];

  for (const cluster of clusters) {
    const entries = [...cluster.entries].sort((a, b) => {
      const pa = PRIORITY.get(a.source) ?? 99;
      const pb = PRIORITY.get(b.source) ?? 99;
      return pa - pb;
    });
    const primary = entries[0];
    if (!primary) continue;

    const platform =
      canonicalPlatform(primary.platform) ||
      canonicalPlatform(entries.find((entry) => entry.platform)?.platform ?? "");
    const game = primary.game.trim() || entries.find((entry) => entry.game.trim())?.game || "";
    if (!game) continue;

    const baseId = slug(
      cluster.repo
        ? `${cluster.repo.replace(/^[a-z]+:/, "")}-${game}`
        : `${game}-${platform}-${primary.portName}`,
    );
    const count = usedIds.get(baseId) ?? 0;
    usedIds.set(baseId, count + 1);

    // Only canonical targets survive: raw source strings are split on ,
    // or / first ("Windows/Linux"), then folded through canonicalTarget and
    // unknown noise is dropped, so `targets` and `platforms` agree.
    const targets = sortTargets(
      entries
        .flatMap((entry) => entry.targets)
        .flatMap((target) => target.split(/[,/]/))
        .map((target) => canonicalTarget(target.trim()))
        .filter((target): target is string => Boolean(target)),
    );
    const links = uniqueLinks(entries);

    merged.push({
      id: count === 0 ? baseId : `${baseId}-${count + 1}`,
      game,
      platform,
      portName: primary.portName || entries.find((entry) => entry.portName)?.portName || "",
      origin: firstMeaningful(entries, (entry) => entry.origin),
      status: firstMeaningful(entries, (entry) => entry.status),
      languages: firstMeaningful(entries, (entry) => entry.languages),
      notes: mergedNotes(entries),
      links,
      stars: firstStars(entries),
      platforms: targets,
      targets,
      imageUrl: entries.find((entry) => entry.imageUrl)?.imageUrl ?? null,
      communityRating: bestRating(entries),
      realRating: bestRealRating(entries),
      group: primary.group || vendorForPlatform(platform),
      sources: uniqueSources(entries),
      source: primary.source,
      sourceUrl: primary.sourceUrl,
      wikiUrl: entries.find((entry) => entry.wikiUrl)?.wikiUrl,
      readiness: firstNumber(entries, (entry) => entry.readiness),
      activityLabel: firstTextValue(entries, (entry) => entry.activityLabel),
      license: firstTextValue(entries, (entry) => entry.license),
      forks: firstNumber(entries, (entry) => entry.forks),
      createdAt: firstTextValue(entries, (entry) => entry.createdAt),
      updatedAt: firstTextValue(entries, (entry) => entry.updatedAt),
      screenshots: mergedScreenshots(entries),
      downloadsKnown:
        links.some(
          (link) => link.kind === "releases" || link.kind === "download" || link.kind === "itch",
        ) || entries.some((entry) => entry.downloadsKnown === true),
    });
  }

  return merged;
}
