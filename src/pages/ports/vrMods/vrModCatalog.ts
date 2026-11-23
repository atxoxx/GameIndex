/**
 * Derived, read-only view of one loaded VR mods catalogue.
 *
 * Grouping ~2,400 games, sorting them five ways and building per-group search
 * metadata costs ~70 ms. Building this index inside a `useMemo` keyed on the
 * fetched snapshot runs that work once per load (or retry) instead of on every
 * keystroke, filter change or scroll frame.
 */
import type { VrModGameGroup, VrModsCatalog } from "../../../types/vrMod";
import { groupVrMods } from "./vrModData";

export interface VrGroupMeta {
  /** Pre-joined, lowercased text used by the token search. */
  haystack: string;
  platforms: Set<string>;
  sources: Set<string>;
}

export interface VrCatalogIndex {
  catalog: VrModsCatalog;
  groups: VrModGameGroup[];
  /**
   * Groups pre-sorted by game title, mod name, newest entry, mod count and
   * repository count. The three "most first" orders (`dateOrder`, `modsOrder`,
   * `reposOrder`) read as their label says on the ascending direction, exactly
   * like `date` always has; the page's direction toggle reverses them.
   */
  nameOrder: VrModGameGroup[];
  modOrder: VrModGameGroup[];
  dateOrder: VrModGameGroup[];
  modsOrder: VrModGameGroup[];
  reposOrder: VrModGameGroup[];
  meta: Map<string, VrGroupMeta>;
  /** Platforms present in the catalogue, alphabetically. */
  platforms: string[];
  stats: {
    games: number;
    mods: number;
    repos: number;
    sources: number;
  };
}

export function buildVrCatalogIndex(catalog: VrModsCatalog): VrCatalogIndex {
  const groups = groupVrMods(catalog.entries ?? []);
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

  const nameOrder = [...groups].sort((a, b) => collator.compare(a.title, b.title));
  const modOrder = [...groups].sort(
    (a, b) =>
      collator.compare(a.entries[0]?.modName ?? "", b.entries[0]?.modName ?? "") ||
      collator.compare(a.title, b.title),
  );
  const dateOrder = [...groups].sort(
    (a, b) => (b.date ?? "").localeCompare(a.date ?? "") || collator.compare(a.title, b.title),
  );
  // `githubLinks` is already deduped per group, so its length is the number of
  // distinct repositories; both counts tie-break on the game title so the
  // order is stable across loads.
  const modsOrder = [...groups].sort(
    (a, b) => b.entries.length - a.entries.length || collator.compare(a.title, b.title),
  );
  const reposOrder = [...groups].sort(
    (a, b) =>
      b.githubLinks.length - a.githubLinks.length || collator.compare(a.title, b.title),
  );

  const meta = new Map<string, VrGroupMeta>();
  for (const group of groups) {
    meta.set(group.key, {
      haystack: [
        group.title,
        ...group.platforms,
        ...group.sources.map((source) => source.name),
        ...group.entries.flatMap((entry) => [entry.modName, entry.description, entry.author ?? ""]),
      ]
        .join(" ")
        .toLowerCase(),
      platforms: new Set(group.platforms),
      sources: new Set(group.sources.map((source) => source.id)),
    });
  }

  return {
    catalog,
    groups,
    nameOrder,
    modOrder,
    dateOrder,
    modsOrder,
    reposOrder,
    meta,
    platforms: [...new Set(groups.flatMap((group) => group.platforms))].sort((a, b) =>
      collator.compare(a, b),
    ),
    stats: {
      games: groups.length,
      mods: catalog.entries?.length ?? 0,
      repos: new Set(
        groups.flatMap((group) => group.githubLinks.map((link) => link.repoKey ?? link.url)),
      ).size,
      sources: catalog.sources?.length ?? 0,
    },
  };
}
