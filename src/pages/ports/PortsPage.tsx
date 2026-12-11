import { lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CircuitBoard,
  Copy,
  Hammer,
  Layers,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  X,
} from "lucide-react";

import PageWidget from "../../components/PageWidget";
import AsyncSurface from "../../components/AsyncSurface";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { DocsHelpButton } from "../../components/docs/DocsHelp";
import { StatBand } from "../../components/ui/StatBand";
import { SubTabs } from "../../components/ui/SubTabs";
import { useLanguage } from "../../context/LanguageContext";
import { useSettings, type HostPlatform } from "../../context/SettingsContext";
import { useToast } from "../../context/ToastContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatNumber } from "../../utils/localeFormat";
import {
  foldSearchText,
  scoreFoldedSearchMatch,
  searchTextMatches,
} from "../../utils/search";
import { normalizeTitle } from "../../utils/gameTitle";
import MultiSelectDropdown from "../../components/ui/MultiSelectDropdown";
import { useLibraryTitleIndex } from "../../context/GameContext";
import { PORT_SOURCES, PORT_SOURCE_PRIORITY, type PortSourceId, type PortsCatalog, type PortsSyncEvent, type PortsSyncProgress } from "../../types/port";
import PortCard from "./PortCard";
import PortDetailModal from "./PortDetailModal";
import PortsVirtualGrid from "./PortsVirtualGrid";
import {
  computeNewPortKeys,
  isGroupFavourite,
  markPortsSeen,
  recordRecentlyViewedPort,
  useFavouritePortKeys,
  useHiddenPorts,
} from "./portPrefs";
import {
  formatDate,
  hasAnyRepoLink,
  parseLanguages,
  platformAccent,
  statusRank,
} from "./portFormat";
import { groupPorts, orderTargets, type PortGameGroup } from "./portGroups";
import SourceHealthPanel from "./SourceHealthPanel";
import { prefetchPortCovers } from "./usePortCover";
import "./PortsPage.css";
/** The bundled VR catalog is large; only load it when that subtab is opened. */
const VrModsTab = lazy(() => import("./vrMods/VrModsTab"));

type PortSort = "name" | "port" | "platform" | "status" | "rating" | "projects" | "updated" | "stars";
type SortDirection = "asc" | "desc";
type PortsPageTab = "ports" | "vrMods";
const PAGE_TAB_KEY = "gamelib_ports_page_tab_v1";

interface PortFilters {
  search: string;
  platform: string;
  /** Multi-select facets: empty array means "all". Legacy single strings
   *  (`status`/`origin`/`source`/`runsOn`) are migrated by the parser. */
  statuses: string[];
  origins: string[];
  sources: PortSourceId[];
  runsOn: string[];
  languages: string[];
  favourites: boolean;
  forThisPc: boolean;
  hasDownload: boolean;
  newOnly: boolean;
  showHidden: boolean;
  sort: PortSort;
  direction: SortDirection;
}

const FILTERS_KEY = "gamelib_ports_filters_v1";
/** Skip the background refresh when the merged catalog is this fresh. */
const REFRESH_AFTER_MS = 60 * 60_000;
/** Wait before applying a keystroke so the virtual grid re-filters once. */
const SEARCH_DEBOUNCE_MS = 150;
const SOURCE_IDS = new Set<string>(PORT_SOURCE_PRIORITY);

const DEFAULT_FILTERS: PortFilters = {
  search: "",
  platform: "all",
  statuses: [],
  origins: [],
  sources: [],
  runsOn: [],
  languages: [],
  favourites: false,
  forThisPc: false,
  hasDownload: false,
  newOnly: false,
  showHidden: false,
  sort: "name",
  direction: "asc",
};

/** Sorts whose natural reading is largest-first; selecting one flips to desc. */
const DESC_FIRST_SORTS = new Set<PortSort>(["rating", "projects", "updated", "stars"]);

const SORT_VALUES = new Set<string>([
  "name",
  "port",
  "platform",
  "status",
  "rating",
  "projects",
  "updated",
  "stars",
]);

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string" && entry !== "");
  }
  if (typeof value === "string" && value && value !== "all") return [value];
  return [];
}

function parseStoredFilters(raw: unknown): PortFilters {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_FILTERS;
  const value = raw as Record<string, unknown>;
  const sort: PortSort =
    typeof value.sort === "string" && SORT_VALUES.has(value.sort)
      ? (value.sort as PortSort)
      : "name";
  const sources = toStringArray(value.sources ?? value.source).filter((entry) =>
    SOURCE_IDS.has(entry),
  ) as PortSourceId[];
  return {
    search: typeof value.search === "string" ? value.search : "",
    platform: typeof value.platform === "string" ? value.platform : "all",
    statuses: toStringArray(value.statuses ?? value.status),
    origins: toStringArray(value.origins ?? value.origin),
    sources,
    runsOn: toStringArray(value.runsOn),
    languages: toStringArray(value.languages),
    favourites: value.favourites === true,
    forThisPc: value.forThisPc === true,
    hasDownload: value.hasDownload === true,
    newOnly: value.newOnly === true,
    showHidden: value.showHidden === true,
    sort,
    direction: value.direction === "desc" ? "desc" : "asc",
  };
}

function useSafeLibraryTitleIndex() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useLibraryTitleIndex();
  } catch {
    return null;
  }
}

/** Target label used by the catalog for this machine, if it is known. */
function hostTargetName(platform: HostPlatform): string | null {
  if (platform === "windows") return "Windows";
  if (platform === "linux") return "Linux";
  if (platform === "macos") return "macOS";
  return null;
}

/**
 * `useSettings` throws outside its provider (tests, component previews).
 * The "runs on this PC" shortcut is optional, so a missing provider just
 * hides it instead of taking the page down.
 */
function useHostPlatform(): HostPlatform {
  try {
    return useSettings().hostPlatform;
  } catch {
    return "unknown";
  }
}

/** One collator reused by every comparator instead of one per comparison. */
const textCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function compareText(a: string, b: string): number {
  return textCollator.compare(a, b);
}

const EMPTY_PROJECTS: PortsCatalog["projects"] = [];

interface PortSection {
  key: string;
  label: string;
  accent?: string;
  groups: PortGameGroup[];
}

/**
 * Ports - merged unofficial-port catalog.
 *
 * The main process keeps one merged catalog from five public sources. This page
 * paints the saved copy immediately, then refreshes stale sources in the
 * background (the first run fetches everything and can take a few minutes).
 * It owns search, platform/status/origin/source/runs-on filters, sorting, the
 * grouped grid and lazy cover art.
 */
export default function PortsPage() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const copyText = useCopyToClipboard();
  const favourites = useFavouritePortKeys();
  const hiddenPorts = useHiddenPorts();
  const libraryIndex = useSafeLibraryTitleIndex();
  const hostTarget = hostTargetName(useHostPlatform());

  const [catalog, setCatalog] = useState<PortsCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [progress, setProgress] = useState<PortsSyncProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PortGameGroup | null>(null);
  const [pageTab, setPageTab] = useState<PortsPageTab>(() => {
    try {
      const stored = localStorage.getItem(PAGE_TAB_KEY);
      if (stored === "ports" || stored === "vrMods") return stored;
    } catch {
      /* storage unavailable */
    }
    return "ports";
  });
  const lastEventVersion = useRef(0);
  const [filters, setFilters] = useState<PortFilters>(() => {
    try {
      const raw = localStorage.getItem(FILTERS_KEY);
      if (raw) return parseStoredFilters(JSON.parse(raw));
    } catch {
      /* storage unavailable */
    }
    return DEFAULT_FILTERS;
  });
  // The input paints immediately; the grid only re-filters after the pause so
  // typing a word costs one grouping pass instead of one per keystroke.
  const [searchInput, setSearchInput] = useState(filters.search);

  useEffect(() => {
    if (searchInput === filters.search) return;
    const timer = window.setTimeout(() => {
      setFilters((current) =>
        current.search === searchInput ? current : { ...current, search: searchInput },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, filters.search]);

  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
    } catch {
      /* ignore quota errors */
    }
  }, [filters]);

  useEffect(() => {
    try {
      localStorage.setItem(PAGE_TAB_KEY, pageTab);
    } catch {
      /* ignore quota errors */
    }
  }, [pageTab]);

  // Cross-links from the VR tab's detail modal ("See ports for this game")
  // arrive as a window event because the tabs are separate lazy surfaces.
  useEffect(() => {
    const onShowPorts = () => setPageTab("ports");
    window.addEventListener("gi:show-ports-tab", onShowPorts);
    return () => window.removeEventListener("gi:show-ports-tab", onShowPorts);
  }, []);

  const loadCached = useCallback(async (): Promise<PortsCatalog | null> => {
    try {
      const cached = await invoke<PortsCatalog>("get_ports_catalog");
      setCatalog(cached);
      return cached;
    } catch (loadError) {
      setError(String(loadError));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const refresh = useCallback(
    async (force: boolean) => {
      setRefreshing(true);
      setError(null);
      try {
        const next = await invoke<PortsCatalog>("refresh_ports_catalog", { force });
        setCatalog(next);
        if (force) {
          showToast(
            t("ports.toast.refreshed", { count: next.projects.length }),
            next.stale ? "warning" : "success",
          );
        }
        return next;
      } catch (loadError) {
        setError(String(loadError));
        return null;
      } finally {
        setRefreshing(false);
        setProgress(null);
      }
    },
    [showToast, t],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cached = await loadCached();
      if (cancelled) return;
      const needsRefresh =
        !cached ||
        cached.projects.length === 0 ||
        Date.now() - cached.fetchedAt > REFRESH_AFTER_MS;
      if (needsRefresh) void refresh(cached?.projects.length === 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadCached, refresh]);

  // The main process streams each source as it finishes, so rows appear
  // without waiting for the slowest site. Events carry a version; ignore any
  // that arrive out of order.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    void listen<PortsSyncEvent>("ports:sync", (event) => {
      const data = event.payload;
      if (cancelled || data.version <= lastEventVersion.current) return;
      lastEventVersion.current = data.version;
      setProgress(data.progress);
      setRefreshing(data.syncing);
      if (data.catalog) {
        setCatalog({ ...data.catalog, syncing: data.syncing });
        setError(null);
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* no bridge (web dev / tests) - the cached command path still works */
      });

    void invoke<PortsSyncProgress>("get_ports_sync_status")
      .then((status) => {
        if (cancelled || !status.active) return;
        setProgress(status);
        setRefreshing(true);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const projects = catalog?.projects ?? EMPTY_PROJECTS;

  // Every facet list and count in one pass over the catalog: a background
  // sync replaces `projects` wholesale, and deriving each facet separately
  // used to walk the same rows a dozen times per sync event.
  const facets = useMemo(() => {
    const platformSet = new Set<string>();
    const statusSet = new Set<string>();
    const originSet = new Set<string>();
    const targetSet = new Set<string>();
    const languageSet = new Set<string>();
    const platformCounts: Record<string, number> = {};
    const statusCounts: Record<string, number> = {};
    const originCounts: Record<string, number> = {};
    const sourceCounts: Record<string, number> = {};
    const targetCounts: Record<string, number> = {};
    const languageCounts: Record<string, number> = {};
    const bump = (counts: Record<string, number>, value: string) => {
      counts[value] = (counts[value] ?? 0) + 1;
    };
    for (const project of projects) {
      if (project.platform) {
        platformSet.add(project.platform);
        bump(platformCounts, project.platform);
      }
      if (project.status) {
        statusSet.add(project.status);
        bump(statusCounts, project.status);
      }
      if (project.origin) {
        originSet.add(project.origin);
        bump(originCounts, project.origin);
      }
      for (const source of project.sources ?? []) bump(sourceCounts, source.id);
      for (const target of project.platforms ?? []) {
        bump(targetCounts, target);
        if (target) targetSet.add(target);
      }
      for (const language of parseLanguages(project.languages)) {
        languageSet.add(language);
        bump(languageCounts, language);
      }
    }
    return {
      platforms: [...platformSet].sort(compareText),
      statuses: [...statusSet].sort(
        (a, b) => statusRank(a) - statusRank(b) || compareText(a, b),
      ),
      origins: [...originSet].sort(compareText),
      targets: orderTargets([...targetSet]),
      languagesList: [...languageSet].sort(compareText),
      platformCounts,
      statusCounts,
      originCounts,
      sourceCounts,
      targetCounts,
      languageCounts,
    };
  }, [projects]);

  const {
    platforms,
    statuses,
    origins,
    targets,
    languagesList,
    platformCounts,
    statusCounts,
    originCounts,
    sourceCounts,
    targetCounts,
    languageCounts,
  } = facets;

  // A saved filter can point at a platform/status/source that no longer exists
  // (renamed sections, a project removed, a source offline). Reset just those
  // facets so no dropdown renders blank.
  useEffect(() => {
    if (!catalog) return;
    setFilters((current) => {
      const platform =
        current.platform !== "all" && !platforms.includes(current.platform)
          ? "all"
          : current.platform;
      const known = (values: string[], options: string[]) =>
        values.filter((value) => options.includes(value));
      const nextStatuses = known(current.statuses, statuses);
      const nextOrigins = known(current.origins, origins);
      const nextRunsOn = current.runsOn.filter(
        (value) => value === hostTarget || targets.includes(value),
      );
      const nextLanguages = known(current.languages, languagesList);
      if (
        platform === current.platform &&
        nextStatuses.length === current.statuses.length &&
        nextOrigins.length === current.origins.length &&
        nextRunsOn.length === current.runsOn.length &&
        nextLanguages.length === current.languages.length
      ) {
        return current;
      }
      return {
        ...current,
        platform,
        statuses: nextStatuses,
        origins: nextOrigins,
        runsOn: nextRunsOn,
        languages: nextLanguages,
      };
    });
  }, [catalog, platforms, statuses, origins, targets, hostTarget, languagesList]);

  // Folded search fields per project, rebuilt only when the catalog changes,
  // so a keystroke never folds the whole catalog again. Accent-folding comes
  // from the shared search engine (`foldSearchText` strips diacritics).
  const searchIndex = useMemo(() => {
    const index = new Map<
      string,
      {
        game: string;
        portName: string;
        other: string;
        haystack: string;
        /** Lowercased parsed languages, for the language facet filter. */
        languages: string[];
      }
    >();
    for (const project of projects) {
      const game = foldSearchText(project.game);
      const portName = foldSearchText(project.portName);
      const other = foldSearchText(
        [
          project.platform,
          project.group,
          project.origin,
          project.status,
          project.languages,
          project.notes,
          ...(project.sources ?? []).map((source) => source.name),
        ].join(" "),
      );
      index.set(project.id, {
        game,
        portName,
        other,
        haystack: `${game} ${portName} ${other}`,
        languages: parseLanguages(project.languages).map((value) => value.toLowerCase()),
      });
    }
    return index;
  }, [projects]);

  // Split the facets out of `filters` so toggling favourites (which does not
  // touch the project list) does not invalidate the filtered/grouped memos.
  const {
    search: searchQuery,
    platform: platformFilter,
    statuses: statusFilters,
    origins: originFilters,
    sources: sourceFilters,
    runsOn: runsOnFilters,
    languages: languageFilters,
    forThisPc,
    hasDownload,
  } = filters;

  const hasProjectFilters =
    searchQuery.trim().length > 0 ||
    platformFilter !== "all" ||
    statusFilters.length > 0 ||
    originFilters.length > 0 ||
    sourceFilters.length > 0 ||
    runsOnFilters.length > 0 ||
    languageFilters.length > 0 ||
    forThisPc ||
    hasDownload;

  // Per-project relevance: title hits outrank project-name hits, which
  // outrank buried metadata hits. Exact substring matches keep working as
  // the fallback path via the folded haystack + `searchTextMatches`.
  const projectScores = useMemo(() => {
    const scores = new Map<string, number>();
    const foldedQuery = foldSearchText(searchQuery);
    if (!foldedQuery) return scores;
    for (const project of projects) {
      const fields = searchIndex.get(project.id);
      if (!fields) continue;
      const titleScore = scoreFoldedSearchMatch(foldedQuery, fields.game);
      const portScore = scoreFoldedSearchMatch(foldedQuery, fields.portName);
      const otherScore = scoreFoldedSearchMatch(foldedQuery, fields.other);
      let score = -1;
      if (titleScore >= 0) score = Math.max(score, titleScore * 3);
      if (portScore >= 0) score = Math.max(score, portScore * 2);
      if (otherScore >= 0) score = Math.max(score, otherScore);
      scores.set(project.id, score);
    }
    return scores;
  }, [projects, searchIndex, searchQuery]);

  const foldedQueryTokens = useMemo(
    () => foldSearchText(searchQuery).split(" ").filter(Boolean),
    [searchQuery],
  );

  const filtered = useMemo(() => {
    if (!hasProjectFilters) return projects;
    const query = searchQuery.trim();
    const wantedLanguages = languageFilters.map((value) => value.toLowerCase());
    return projects.filter((project) => {
      if (platformFilter !== "all" && project.platform !== platformFilter) return false;
      if (statusFilters.length > 0 && !statusFilters.includes(project.status)) return false;
      if (originFilters.length > 0 && !originFilters.includes(project.origin)) return false;
      if (
        sourceFilters.length > 0 &&
        !(project.sources ?? []).some((source) => sourceFilters.includes(source.id))
      ) {
        return false;
      }
      if (
        runsOnFilters.length > 0 &&
        !(project.platforms ?? []).some((target) => runsOnFilters.includes(target))
      ) {
        return false;
      }
      if (wantedLanguages.length > 0) {
        const own = searchIndex.get(project.id)?.languages ?? [];
        if (!wantedLanguages.some((value) => own.includes(value))) return false;
      }
      if (forThisPc) {
        if (!hostTarget) return false;
        if (!(project.platforms ?? []).includes(hostTarget)) return false;
        if (statusRank(project.status) !== 0) return false;
      }
      if (hasDownload && !hasAnyRepoLink(project)) return false;
      if (!query) return true;
      const fields = searchIndex.get(project.id);
      if (!fields) return false;
      // Legacy debounced substring path (now accent-folded) stays as the
      // exact-match fallback; fuzzy/typo tolerance comes from the scorer
      // and the shared `searchTextMatches` matcher.
      const substringHit =
        foldedQueryTokens.length > 0 &&
        foldedQueryTokens.every((token) => fields.haystack.includes(token));
      if (substringHit) return true;
      if ((projectScores.get(project.id) ?? -1) >= 0) return true;
      return searchTextMatches(query, [project.game, project.portName, fields.other]);
    });
  }, [
    projects,
    hasProjectFilters,
    searchIndex,
    searchQuery,
    foldedQueryTokens,
    projectScores,
    platformFilter,
    statusFilters,
    originFilters,
    sourceFilters,
    runsOnFilters,
    languageFilters,
    forThisPc,
    hasDownload,
    hostTarget,
  ]);

  const allGroups = useMemo(() => groupPorts(projects), [projects]);

  // Favourites apply after grouping: a group's key is what the star stores, so
  // toggling the filter only trims the list and never rebuilds the catalog.
  // With no project filter active, reuse the unfiltered groups instead of
  // running the grouping pass a second time over the same rows.
  const groupedFiltered = useMemo(
    () => (hasProjectFilters ? groupPorts(filtered) : allGroups),
    [hasProjectFilters, filtered, allGroups],
  );

  // NEW since last visit: computed once on mount from the previous visit's
  // snapshot, then the snapshot is replaced with the current catalog keys
  // immediately (no delayed mark-seen timer).
  const [newKeys, setNewKeys] = useState<Set<string>>(() => new Set());
  const newComputedRef = useRef(false);
  useEffect(() => {
    if (newComputedRef.current || allGroups.length === 0) return;
    newComputedRef.current = true;
    const keys = allGroups.map((group) => group.key);
    setNewKeys(computeNewPortKeys(keys));
    markPortsSeen(keys);
  }, [allGroups]);

  const filteredGroups = useMemo(() => {
    let groups = groupedFiltered;
    if (filters.favourites) {
      groups = groups.filter((group) => isGroupFavourite(group, favourites));
    }
    if (filters.newOnly) {
      groups = groups.filter((group) => newKeys.has(group.key));
    }
    if (!filters.showHidden && hiddenPorts.size > 0) {
      groups = groups.filter((group) => !hiddenPorts.has(group.key));
    }
    return groups;
  }, [
    groupedFiltered,
    filters.favourites,
    filters.newOnly,
    filters.showHidden,
    favourites,
    newKeys,
    hiddenPorts,
  ]);

  // Best search score per group (max across its projects), for ranking.
  const groupScores = useMemo(() => {
    const scores = new Map<string, number>();
    if (projectScores.size === 0) return scores;
    for (const group of filteredGroups) {
      let best = -1;
      for (const project of group.projects) {
        const score = projectScores.get(project.id) ?? -1;
        if (score > best) best = score;
      }
      scores.set(group.key, best);
    }
    return scores;
  }, [filteredGroups, projectScores]);

  const sortedGroups = useMemo(() => {
    const direction = filters.direction === "asc" ? 1 : -1;
    // Parse each updated-at once instead of per comparison (n log n parses).
    const updatedTimes = new Map<string, number>();
    if (filters.sort === "updated") {
      for (const group of filteredGroups) {
        updatedTimes.set(group.key, group.updatedAt ? new Date(group.updatedAt).getTime() : 0);
      }
    }
    const compare = (a: PortGameGroup, b: PortGameGroup): number => {
      switch (filters.sort) {
        case "port":
          return compareText(a.primary.portName, b.primary.portName);
        case "platform":
          return compareText(a.platform, b.platform) || compareText(a.game, b.game);
        case "status":
          return statusRank(a.status) - statusRank(b.status) || compareText(a.game, b.game);
        case "rating": {
          // Natural ascending order (worst first); DESC_FIRST_SORTS flips
          // the page to descending when this sort is picked, so the arrow
          // and its tooltip always describe the visible order.
          const stars = (a.stars ?? -1) - (b.stars ?? -1);
          if (stars !== 0) return stars;
          const rating = (a.communityRating ?? -1) - (b.communityRating ?? -1);
          return rating !== 0 ? rating : compareText(a.game, b.game);
        }
        case "projects": {
          const count = a.projects.length - b.projects.length;
          return count !== 0 ? count : compareText(a.game, b.game);
        }
        case "stars": {
          const stars = (a.stars ?? -1) - (b.stars ?? -1);
          return stars !== 0 ? stars : compareText(a.game, b.game);
        }
        case "updated": {
          const ta = updatedTimes.get(a.key) ?? 0;
          const tb = updatedTimes.get(b.key) ?? 0;
          return ta !== tb ? ta - tb : compareText(a.game, b.game);
        }
        default:
          return compareText(a.game, b.game);
      }
    };
    const sorted = [...filteredGroups].sort((x, y) => compare(x, y) * direction);
    // While searching with the default name sort, title hits rank first.
    if (searchQuery.trim() && filters.sort === "name" && groupScores.size > 0) {
      sorted.sort((x, y) => {
        const sx = groupScores.get(x.key) ?? -1;
        const sy = groupScores.get(y.key) ?? -1;
        if (sx !== sy) return sy - sx;
        return compare(x, y) * direction;
      });
    }
    return sorted;
  }, [filteredGroups, filters.sort, filters.direction, searchQuery, groupScores]);

  // Warm the first screenful of covers in one batch. Source-supplied images
  // bypass this entirely; the rest resolve through SteamGridDB.
  useEffect(() => {
    if (sortedGroups.length === 0) return;
    prefetchPortCovers(sortedGroups.slice(0, 96).map((group) => group.game));
  }, [sortedGroups]);

  const sections = useMemo<PortSection[]>(() => {
    if (filters.sort === "platform") {
      const buckets = new Map<string, PortGameGroup[]>();
      for (const group of sortedGroups) {
        const key = group.platform || t("ports.unknownPlatform");
        const bucket = buckets.get(key) ?? [];
        bucket.push(group);
        buckets.set(key, bucket);
      }
      const keys = [...buckets.keys()];
      if (filters.direction === "desc") keys.reverse();
      return keys.map((key) => ({
        key,
        label: key,
        accent: platformAccent(key),
        groups: buckets.get(key) ?? [],
      }));
    }

    if (filters.sort === "status") {
      const buckets = new Map<string, PortGameGroup[]>();
      for (const group of sortedGroups) {
        const key = group.status || t("ports.status.unknown");
        const bucket = buckets.get(key) ?? [];
        bucket.push(group);
        buckets.set(key, bucket);
      }
      const keys = [...buckets.keys()].sort((a, b) => statusRank(a) - statusRank(b));
      if (filters.direction === "desc") keys.reverse();
      return keys.map((key) => ({
        key,
        label: key,
        groups: buckets.get(key) ?? [],
      }));
    }

    return [{ key: "all", label: "", groups: sortedGroups }];
  }, [sortedGroups, filters.sort, filters.direction, t]);

  const stats = useMemo(() => {
    let playable = 0;
    let building = 0;
    for (const group of allGroups) {
      const rank = statusRank(group.status);
      if (rank === 0) playable += 1;
      else if (rank >= 1 && rank <= 4) building += 1;
    }
    return {
      games: allGroups.length,
      projects: projects.length,
      playable,
      building,
      platforms: platforms.length,
    };
  }, [allGroups, projects.length, platforms.length]);

  const patchFilters = useCallback((patch: Partial<PortFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  }, []);

  const clearFilters = useCallback(() => {
    setSearchInput("");
    setFilters({ ...DEFAULT_FILTERS });
  }, []);

  const clearSearch = useCallback(() => {
    setSearchInput("");
    setFilters((current) => (current.search ? { ...current, search: "" } : current));
  }, []);

  const openGroup = useCallback((group: PortGameGroup) => {
    recordRecentlyViewedPort(group.key);
    setSelected(group);
  }, []);

  const libraryTitles = useMemo(() => {
    if (!libraryIndex) return null;
    const titles = new Set<string>();
    for (const key of libraryIndex.byTitle.keys()) titles.add(key);
    return titles;
  }, [libraryIndex]);

  const isInLibrary = useCallback(
    (group: PortGameGroup) =>
      !!libraryTitles &&
      (libraryTitles.has(group.key) ||
        libraryTitles.has(normalizeTitle(group.game)) ||
        libraryTitles.has(normalizeTitle(group.primary.game))),
    [libraryTitles],
  );

  const closeSelected = useCallback(() => setSelected(null), []);

  const handleCatalog = useCallback((next: PortsCatalog) => {
    setCatalog(next);
    // A successful source retry means the page is no longer showing a
    // failure; drop the refresh banner without waiting for a full sync.
    setError(null);
  }, []);

  // The modal navigates through the list currently on screen (sorted, filtered).
  const selectedIndex = useMemo(
    () => (selected ? sortedGroups.findIndex((group) => group.key === selected.key) : -1),
    [selected, sortedGroups],
  );
  const canNavigate = useMemo(
    () => ({
      prev: selectedIndex > 0,
      next: selectedIndex >= 0 && selectedIndex < sortedGroups.length - 1,
    }),
    [selectedIndex, sortedGroups.length],
  );

  // Stable so the memoised virtual grid can skip remapping mounted rows on
  // unrelated page renders (search typing, sync progress, star toggles).
  const renderGroup = useCallback(
    (group: PortGameGroup) => (
      <PortCard
        group={group}
        isNew={newKeys.has(group.key)}
        inLibrary={isInLibrary(group)}
        onOpen={openGroup}
      />
    ),
    [newKeys, isInLibrary, openGroup],
  );
  const navigateSelected = useCallback(
    (direction: -1 | 1) => {
      setSelected((current) => {
        if (!current) return current;
        const index = sortedGroups.findIndex((group) => group.key === current.key);
        const next = index + direction;
        return index >= 0 && next >= 0 && next < sortedGroups.length
          ? sortedGroups[next]
          : current;
      });
    },
    [sortedGroups],
  );

  const hasFilters =
    filters.search.trim().length > 0 ||
    filters.platform !== "all" ||
    filters.statuses.length > 0 ||
    filters.origins.length > 0 ||
    filters.sources.length > 0 ||
    filters.runsOn.length > 0 ||
    filters.languages.length > 0 ||
    filters.favourites ||
    filters.forThisPc ||
    filters.hasDownload ||
    filters.newOnly ||
    filters.showHidden;

  // Scroll-to-top key: applied search/sort/facets only, so toggling favourites
  // keeps the viewport and a typed word only resets once the debounce lands.
  const resetKey = [
    searchQuery,
    platformFilter,
    statusFilters.join(","),
    originFilters.join(","),
    sourceFilters.join(","),
    runsOnFilters.join(","),
    languageFilters.join(","),
    filters.forThisPc ? "pc" : "",
    filters.hasDownload ? "dl" : "",
    filters.newOnly ? "new" : "",
    filters.sort,
    filters.direction,
  ].join("\u0000");

  const progressSources = progress?.sources ?? [];
  const finishedSources = progressSources.filter((source) => source.finished);
  const activeSource = progressSources.find((source) => !source.finished);
  const activeLabel = activeSource
    ? activeSource.total > 0
      ? t("ports.syncingProgress", {
          source: PORT_SOURCES[activeSource.id].name,
          done: activeSource.done,
          total: activeSource.total,
        })
      : t("ports.syncingSource", { source: PORT_SOURCES[activeSource.id].name })
    : "";
  const syncLabel =
    progressSources.length > 0
      ? `${t("ports.syncingCount", {
          done: finishedSources.length,
          total: progressSources.length,
        })}${activeLabel ? ` · ${activeLabel}` : ""}`
      : t("ports.syncing");
  const failedSources = (catalog?.sources ?? []).filter((source) => !source.ok);

  return (
    <>
      <SubTabs
        className="ports-page__tabs"
        ariaLabel={`${t("ports.tab.ports")} / ${t("ports.tab.vrMods")}`}
        value={pageTab}
        onChange={(next) => setPageTab(next as PortsPageTab)}
        items={[
          { id: "ports", label: t("ports.tab.ports"), icon: CircuitBoard },
          { id: "vrMods", label: t("ports.tab.vrMods"), icon: Sparkles },
        ]}
      />
      {pageTab === "vrMods" ? (
        <AsyncSurface
          timeoutMs={10_000}
          fallback={
            <div className="ports-page" role="status" aria-label={t("ports.vrMods.loading")}>
              <div className="ports-grid" aria-busy="true">
                {Array.from({ length: 12 }).map((_, index) => (
                  <div key={index} className="ports-card ports-card--skeleton">
                    <span className="ports-card__art" />
                    <span className="ports-card__body">
                      <span className="ports-skeleton-line" />
                      <span className="ports-skeleton-line is-short" />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          }
        >
          <VrModsTab />
        </AsyncSurface>
      ) : (
      <div className="ports-page">
      <PageWidget page="ports" widget="portsHeader">
        <div className="ui-item-portsHeader">
          <PageHeader
            eyebrow={t("ports.eyebrow")}
            title={t("ports.title")}
            description={t("ports.subtitle")}
            icon={<CircuitBoard size={22} />}
            actions={
              <>
                <DocsHelpButton articleId="ports" />
                {refreshing ? (
                  <span className="ports-sync" role="status">
                    <span className="ports-sync__spinner" aria-hidden />
                    {syncLabel}
                  </span>
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<RefreshCw size={15} />}
                  isLoading={refreshing}
                  onClick={() => void refresh(true)}
                >
                  {t("ports.refresh")}
                </Button>
              </>
            }
          />
        </div>
      </PageWidget>

      {catalog && catalog.stale ? (
        <div className="ports-stale" role="status">
          <span>
            {t("ports.stale", { date: formatDate(new Date(catalog.fetchedAt).toISOString(), language) ?? "" })}
            {failedSources.length > 0
              ? ` · ${failedSources.map((source) => source.name).join(", ")}`
              : ""}
          </span>
          <Button variant="ghost" size="sm" onClick={() => void refresh(true)}>
            {t("ports.retry")}
          </Button>
        </div>
      ) : null}

      {/* A failed background refresh keeps the saved rows on screen; only a
          failure with no data at all replaces the page with an error. */}
      {error && projects.length > 0 ? (
        <div className="ports-refresh-error" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <span title={error}>{t("ports.refreshFailed")}</span>
          <Button variant="ghost" size="sm" onClick={() => void refresh(true)}>
            {t("ports.retry")}
          </Button>
        </div>
      ) : null}

      {catalog && catalog.sources.length > 0 ? (
        <SourceHealthPanel
          sources={catalog.sources}
          refreshing={refreshing}
          onCatalog={handleCatalog}
        />
      ) : null}

      {projects.length > 0 ? (
        <PageWidget page="ports" widget="portsStats">
          <div className="ui-item-portsStats">
            <StatBand
              ariaLabel={t("ports.stats.label")}
              items={[
                {
                  id: "games",
                  label: t("ports.stats.games"),
                  value: stats.games,
                  detail: t("ports.stats.projectsDetail", { count: stats.projects }),
                  icon: <Layers size={14} />,
                  tone: "accent",
                },
                {
                  id: "playable",
                  label: t("ports.stats.playable"),
                  value: stats.playable,
                  icon: <CheckCircle2 size={14} />,
                  tone: "success",
                },
                {
                  id: "building",
                  label: t("ports.stats.building"),
                  value: stats.building,
                  icon: <Hammer size={14} />,
                  tone: "warning",
                },
                {
                  id: "platforms",
                  label: t("ports.stats.platforms"),
                  value: stats.platforms,
                  icon: <CircuitBoard size={14} />,
                },
              ]}
            />
          </div>
        </PageWidget>
      ) : null}

      <PageWidget page="ports" widget="portsToolbar">
        <div className="ui-item-portsToolbar ports-toolbar">
          <label className="ports-search">
            <Search size={15} aria-hidden />
            <input
              type="search"
              value={searchInput}
              placeholder={t("ports.searchPlaceholder")}
              aria-label={t("ports.searchPlaceholder")}
              onChange={(event) => setSearchInput(event.target.value)}
            />
            {searchInput ? (
              <button
                type="button"
                className="ports-search__clear"
                onClick={clearSearch}
                aria-label={t("ports.clearSearch")}
                title={t("ports.clearSearch")}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </label>

          <div className="ports-toolbar__selects">
            <label className="ports-select">
              <span>{t("ports.filter.originalPlatform")}</span>
              <select
                value={filters.platform}
                onChange={(event) => patchFilters({ platform: event.target.value })}
              >
                <option value="all">{t("ports.filter.allPlatforms")}</option>
                {platforms.map((platform) => (
                  <option key={platform} value={platform}>
                    {platform} ({platformCounts[platform] ?? 0})
                  </option>
                ))}
              </select>
            </label>

            <div className="ports-select">
              <span>{t("ports.filter.status")}</span>
              <MultiSelectDropdown
                label={t("ports.filter.status")}
                placeholder={t("ports.filter.allStatuses")}
                options={statuses}
                selected={filters.statuses}
                onChange={(next) => patchFilters({ statuses: next })}
                counts={statusCounts}
                clearLabel={t("ports.clearFilters")}
                showSearch={false}
              />
            </div>

            <div className="ports-select">
              <span>{t("ports.filter.origin")}</span>
              <MultiSelectDropdown
                label={t("ports.filter.origin")}
                placeholder={t("ports.filter.allOrigins")}
                options={origins}
                selected={filters.origins}
                onChange={(next) => patchFilters({ origins: next })}
                counts={originCounts}
                clearLabel={t("ports.clearFilters")}
                showSearch={false}
              />
            </div>

            <div className="ports-select">
              <span>{t("ports.filter.source")}</span>
              <MultiSelectDropdown
                label={t("ports.filter.source")}
                placeholder={t("ports.filter.allSources")}
                options={PORT_SOURCE_PRIORITY.map((id) => ({
                  value: id,
                  label: PORT_SOURCES[id].name,
                }))}
                selected={filters.sources}
                onChange={(next) =>
                  patchFilters({ sources: next as PortSourceId[] })
                }
                counts={sourceCounts}
                clearLabel={t("ports.clearFilters")}
                showSearch={false}
              />
            </div>

            <div className="ports-select">
              <span>{t("ports.filter.runsOn")}</span>
              <MultiSelectDropdown
                label={t("ports.filter.runsOn")}
                placeholder={t("ports.filter.anyPlatform")}
                options={[
                  ...(hostTarget
                    ? [
                        {
                          value: hostTarget,
                          label: t("ports.filter.thisPc", { platform: hostTarget }),
                        },
                      ]
                    : []),
                  ...targets
                    .filter((target) => target !== hostTarget)
                    .map((target) => ({ value: target, label: target })),
                ]}
                selected={filters.runsOn}
                onChange={(next) => patchFilters({ runsOn: next })}
                counts={targetCounts}
                clearLabel={t("ports.clearFilters")}
                showSearch={false}
              />
            </div>

            <div className="ports-select">
              <span>{t("ports.facts.language")}</span>
              <MultiSelectDropdown
                label={t("ports.facts.language")}
                placeholder={t("ports.filter.allLanguages")}
                options={languagesList}
                selected={filters.languages}
                onChange={(next) => patchFilters({ languages: next })}
                counts={languageCounts}
                clearLabel={t("ports.clearFilters")}
              />
            </div>

            <label className="ports-select">
              <span>{t("ports.sort.label")}</span>
              <select
                value={filters.sort}
                aria-label={`${t("ports.sort.label")} · ${filters.direction === "asc" ? t("ports.sort.asc") : t("ports.sort.desc")}`}
                onChange={(event) => {
                  const sort = event.target.value as PortSort;
                  patchFilters({
                    sort,
                    direction: DESC_FIRST_SORTS.has(sort) ? "desc" : filters.direction,
                  });
                }}
              >
                <option value="name">{t("ports.sort.name")}</option>
                <option value="port">{t("ports.sort.port")}</option>
                <option value="platform">{t("ports.sort.platform")}</option>
                <option value="status">{t("ports.sort.status")}</option>
                <option value="rating">{t("ports.sort.rating")}</option>
                <option value="projects">{t("ports.sort.projects")}</option>
                <option value="updated">{t("ports.sort.updatedRecently")}</option>
                <option value="stars">{t("ports.sort.starsShort")}</option>
              </select>
            </label>

            <button
              type="button"
              className="ports-direction"
              onClick={() =>
                patchFilters({ direction: filters.direction === "asc" ? "desc" : "asc" })
              }
              title={`${filters.sort} · ${filters.direction === "asc" ? t("ports.sort.asc") : t("ports.sort.desc")}`}
              aria-label={`${filters.sort} · ${filters.direction === "asc" ? t("ports.sort.asc") : t("ports.sort.desc")}`}
            >
              {filters.direction === "asc" ? (
                <ArrowUp size={16} aria-hidden="true" />
              ) : (
                <ArrowDown size={16} aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              className="ports-favourites-btn"
              aria-pressed={filters.favourites}
              title={t("ports.filter.favourites")}
              onClick={() => patchFilters({ favourites: !filters.favourites })}
            >
              <Star
                size={15}
                aria-hidden="true"
                fill={filters.favourites ? "currentColor" : "none"}
              />
              {t("ports.filter.favourites")}
            </button>

            <button
              type="button"
              className="ports-favourites-btn"
              aria-pressed={filters.forThisPc}
              disabled={!hostTarget}
              title={
                hostTarget
                  ? t("ports.filter.runsOnPlayable", { platform: hostTarget })
                  : t("ports.filter.thisPcUnknown")
              }
              onClick={() => patchFilters({ forThisPc: !filters.forThisPc })}
            >
              {t("ports.filter.forThisPc")}
            </button>
            <button
              type="button"
              className="ports-favourites-btn"
              aria-pressed={filters.hasDownload}
              title={t("ports.filter.hasDownloadLink")}
              onClick={() => patchFilters({ hasDownload: !filters.hasDownload })}
            >
              {t("ports.filter.hasDownload")}
            </button>
            <button
              type="button"
              className="ports-favourites-btn"
              aria-pressed={filters.newOnly}
              title={t("ports.filter.newSinceVisit")}
              onClick={() => patchFilters({ newOnly: !filters.newOnly })}
            >
              {t("ports.filter.newOnly")}{newKeys.size > 0 ? ` (${newKeys.size})` : ""}
            </button>
            <button
              type="button"
              className="ports-favourites-btn"
              aria-pressed={filters.showHidden}
              title={t("ports.filter.showHiddenGames")}
              onClick={() => patchFilters({ showHidden: !filters.showHidden })}
            >
              {t("ports.filter.hiddenCount", { count: hiddenPorts.size })}
            </button>
          </div>

          <div className="ports-toolbar__meta">
            <span aria-live="polite">
              {t("ports.resultCount", {
                shown: sortedGroups.length,
                total: allGroups.length,
              })}
            </span>
            {catalog ? (
              <span>
                {t("ports.updated", {
                  date: formatDate(new Date(catalog.fetchedAt).toISOString(), language) ?? "-",
                })}
              </span>
            ) : null}
            {hasFilters ? (
              <button
                type="button"
                className="ports-link-btn"
                onClick={clearFilters}
              >
                {t("ports.clearFilters")}
              </button>
            ) : null}
          </div>
        </div>
      </PageWidget>

      <PageWidget page="ports" widget="portsGrid">
        <div className="ui-item-portsGrid">
          {loading ? (
            <div className="ports-grid" aria-busy="true" aria-label={t("ports.loading")}>
              {Array.from({ length: 12 }).map((_, index) => (
                <div key={index} className="ports-card ports-card--skeleton">
                  <span className="ports-card__art" />
                  <span className="ports-card__body">
                    <span className="ports-skeleton-line" />
                    <span className="ports-skeleton-line is-short" />
                  </span>
                </div>
              ))}
            </div>
          ) : projects.length === 0 && refreshing ? (
            <div className="ports-empty ports-empty--sync">
              <span className="ports-sync__spinner ports-sync__spinner--lg" aria-hidden />
              <h2>{t("ports.firstSync.title")}</h2>
              <p>{t("ports.firstSync.body")}</p>
              <span className="ports-sync__progress">{syncLabel}</span>
              {progressSources.length > 0 ? (
                <div className="ports-sync-list">
                  {progressSources.map((source) => (
                    <div
                      key={source.id}
                      className={`ports-sync-row${source.finished ? " is-done" : ""}${
                        source.finished && !source.ok ? " is-failed" : ""
                      }`}
                    >
                      <span className="ports-sync-row__name">
                        {PORT_SOURCES[source.id].name}
                      </span>
                      <span className="ports-sync-row__state">
                        {source.finished && !source.ok
                          ? t("ports.syncFailed")
                          : source.finished
                            ? t("ports.syncDone")
                            : source.total > 0
                              ? `${formatNumber(source.done, language)} / ${formatNumber(source.total, language)}`
                              : t("ports.syncWaiting")}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : projects.length === 0 && error ? (
            <div className="ports-empty ports-empty--error">
              <CircuitBoard size={38} strokeWidth={1.4} aria-hidden="true" />
              <h2>{t("ports.error.title")}</h2>
              <p>{t("ports.error.friendly")}</p>
              <p className="ports-error__hint">{t("ports.error.hint")}</p>
              <div className="ports-error__actions">
                <Button variant="primary" onClick={() => void refresh(true)}>
                  {t("ports.retry")}
                </Button>
                <Button
                  variant="secondary"
                  leftIcon={<Copy size={14} />}
                  onClick={() => void copyText(error)}
                >
                  {t("ports.error.copyDetails")}
                </Button>
              </div>
            </div>
          ) : sortedGroups.length === 0 ? (
            <div className="ports-empty">
              <Search size={34} strokeWidth={1.4} aria-hidden="true" />
              <h2>{t("ports.empty.title")}</h2>
              <p>{t("ports.empty.body")}</p>
              {hasFilters ? (
                <Button variant="secondary" onClick={clearFilters}>
                  {t("ports.clearFilters")}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="ports-sections">
              <PortsVirtualGrid
                sections={sections}
                resetKey={resetKey}
                renderGroup={renderGroup}
              />
            </div>
          )}
        </div>
      </PageWidget>

      {selected ? (
        <PortDetailModal
          group={selected}
          onClose={closeSelected}
          onNavigate={navigateSelected}
          canNavigate={canNavigate}
          inLibrary={isInLibrary(selected)}
        />
      ) : null}
      </div>
      )}
    </>
  );
}
