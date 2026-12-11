import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CircuitBoard,
  Copy,
  GitBranch,
  Layers,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  X,
} from "lucide-react";

import { Button } from "../../../components/ui/Button";
import { PageHeader } from "../../../components/ui/PageHeader";
import { StatBand } from "../../../components/ui/StatBand";
import { useLanguage } from "../../../context/LanguageContext";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import type { VrModGameGroup, VrModKind, VrModsCatalog, VrSourceId } from "../../../types/vrMod";
import PortsVirtualGrid, { type PortsVirtualSection } from "../PortsVirtualGrid";
import { formatDate } from "../portFormat";
import VrModCard from "./VrModCard";
import VrModDetailModal from "./VrModDetailModal";
import { loadVrModsCatalog, resetVrModAssetCache } from "./vrModAssets";
import { buildVrCatalogIndex, type VrGroupMeta } from "./vrModCatalog";
import VrSourceHealthPanel from "./VrSourceHealthPanel";
import { computeNewVrModKeys, markVrModsSeen, useFavouriteVrMods } from "./vrModPrefs";
import "./VrMods.css";

type VrSort = "name" | "mod" | "date" | "mods" | "repos";
type SortDirection = "asc" | "desc";

interface VrFilters {
  search: string;
  kind: VrModKind | "all";
  platform: string;
  source: VrSourceId | "all";
  favourites: boolean;
  sort: VrSort;
  direction: SortDirection;
}

/** The facet half of `VrFilters`: everything except favourites and sort. */
interface VrFacets {
  kind: VrModKind | "all";
  platform: string;
  source: VrSourceId | "all";
}

const FILTERS_KEY = "gamelib_vr_mods_filters_v1";
const KIND_IDS = new Set<string>(["dedicated", "uevr", "conversion", "unknown"]);
const SOURCE_IDS = new Set<string>(["vrportnews", "pcvrcentral"]);
const SORT_IDS = new Set<string>(["name", "mod", "date", "mods", "repos"]);
/** Wait before applying a keystroke so the virtual grid re-filters once. */
const SEARCH_DEBOUNCE_MS = 150;
/** How long NEW badges stay marked before the visit is recorded. */
const MARK_SEEN_DELAY_MS = 8_000;

const EMPTY_KEYS = new Set<string>();

const DEFAULT_FILTERS: VrFilters = {
  search: "",
  kind: "all",
  platform: "all",
  source: "all",
  favourites: false,
  sort: "name",
  direction: "asc",
};

function parseStoredFilters(raw: unknown): VrFilters {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_FILTERS;
  const value = raw as Record<string, unknown>;
  return {
    search: typeof value.search === "string" ? value.search : "",
    kind: typeof value.kind === "string" && KIND_IDS.has(value.kind) ? (value.kind as VrModKind) : "all",
    platform: typeof value.platform === "string" ? value.platform : "all",
    source:
      typeof value.source === "string" && SOURCE_IDS.has(value.source)
        ? (value.source as VrSourceId)
        : "all",
    favourites: value.favourites === true,
    sort: typeof value.sort === "string" && SORT_IDS.has(value.sort) ? (value.sort as VrSort) : "name",
    direction: value.direction === "desc" ? "desc" : "asc",
  };
}

function matchesFilters(
  group: VrModGameGroup,
  facets: VrFacets,
  tokens: string[],
  meta: Map<string, VrGroupMeta>,
): boolean {
  if (facets.kind !== "all" && !group.kinds.includes(facets.kind)) return false;
  const groupMeta = meta.get(group.key);
  if (facets.platform !== "all" && !groupMeta?.platforms.has(facets.platform)) return false;
  if (facets.source !== "all" && !groupMeta?.sources.has(facets.source)) return false;
  if (tokens.length === 0) return true;
  const haystack = groupMeta?.haystack ?? group.title.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/**
 * The catalog is fetched as an asset (see `vrModAssets`) instead of being part
 * of the lazy tab chunk. `buildVrCatalogIndex` then groups and sorts it once per
 * load, so filtering stays a cheap pass over pre-sorted arrays.
 */
export default function VrModsTab() {
  const { t, language } = useLanguage();
  const copyText = useCopyToClipboard();
  const favourites = useFavouriteVrMods();
  const [catalog, setCatalog] = useState<VrModsCatalog | null>(null);
  /** A load that failed with nothing on screen: replaces the page. */
  const [fatalError, setFatalError] = useState<string | null>(null);
  /** A failed reload with a catalog already on screen: non-blocking banner. */
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const [selected, setSelected] = useState<VrModGameGroup | null>(null);
  const [filters, setFilters] = useState<VrFilters>(() => {
    try {
      const raw = localStorage.getItem(FILTERS_KEY);
      if (raw) return parseStoredFilters(JSON.parse(raw));
    } catch {
      /* storage unavailable */
    }
    return DEFAULT_FILTERS;
  });
  // The input paints immediately; the grid only re-filters after the pause so
  // typing a word costs one pass instead of one per keystroke.
  const [searchInput, setSearchInput] = useState(filters.search);
  const hasCatalogRef = useRef(false);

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
    let mounted = true;
    setReloading(true);
    setReloadError(null);
    loadVrModsCatalog()
      .then((loaded) => {
        if (!mounted) return;
        hasCatalogRef.current = true;
        setCatalog(loaded);
        setFatalError(null);
      })
      .catch((error: unknown) => {
        if (!mounted) return;
        const message = error instanceof Error ? error.message : String(error);
        // Keep whatever the user is already looking at; only a failure with no
        // catalog at all is worth replacing the page.
        if (hasCatalogRef.current) setReloadError(message);
        else setFatalError(message);
      })
      .finally(() => {
        if (mounted) setReloading(false);
      });
    return () => {
      mounted = false;
    };
  }, [reloadToken]);

  const index = useMemo(
    () => (catalog ? buildVrCatalogIndex(catalog) : null),
    [catalog],
  );

  // The asset loader memoises the parsed promise for the session. A user-driven
  // reload means "fetch it again", so drop the memo first; a failed fetch has
  // already cleared it inside the loader.
  const reload = useCallback(() => {
    resetVrModAssetCache();
    setReloading(true);
    setReloadToken((token) => token + 1);
  }, []);

  const {
    search: searchQuery,
    kind: kindFilter,
    platform: platformFilter,
    source: sourceFilter,
    favourites: favouritesFilter,
    sort,
    direction,
  } = filters;

  const tokens = useMemo(
    () => searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [searchQuery],
  );

  // Sort + facet filters. Favourites are deliberately *not* part of this memo:
  // starring trims the visible list below without rebuilding the sorted arrays.
  const orderedGroups = useMemo(() => {
    if (!index) return [];
    const base =
      sort === "mods"
        ? index.modsOrder
        : sort === "repos"
          ? index.reposOrder
          : sort === "mod"
            ? index.modOrder
            : sort === "date"
              ? index.dateOrder
              : index.nameOrder;
    const facets: VrFacets = {
      kind: kindFilter,
      platform: platformFilter,
      source: sourceFilter,
    };
    const matched = base.filter((group) => matchesFilters(group, facets, tokens, index.meta));
    return direction === "desc" ? matched.reverse() : matched;
  }, [index, sort, direction, kindFilter, platformFilter, sourceFilter, tokens]);

  // Favourites apply after sorting/filtering: a group key is what the star
  // stores, so toggling the filter only trims the list.
  const sortedGroups = useMemo(
    () =>
      favouritesFilter
        ? orderedGroups.filter((group) => favourites.has(group.key))
        : orderedGroups,
    [orderedGroups, favouritesFilter, favourites],
  );

  const sections = useMemo<PortsVirtualSection<VrModGameGroup>[]>(
    () => [{ key: "all", label: "", groups: sortedGroups }],
    [sortedGroups],
  );

  const patchFilters = useCallback((patch: Partial<VrFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  }, []);
  const openGroup = useCallback((group: VrModGameGroup) => setSelected(group), []);

  const clearSearch = useCallback(() => {
    setSearchInput("");
    setFilters((current) => (current.search ? { ...current, search: "" } : current));
  }, []);

  const clearFilters = useCallback(() => {
    setSearchInput("");
    setFilters({ ...DEFAULT_FILTERS });
  }, []);

  // NEW badges are computed once per catalog shape, then recorded after the
  // visit (or on unmount) so they stay visible while the tab is open.
  const computedNewKeys = useMemo(
    () => (index ? computeNewVrModKeys(index.groups.map((group) => group.key)) : EMPTY_KEYS),
    [index],
  );
  // A reload can add rows after the 8 s mark; union instead of replacing so the
  // badges already on screen last for the whole visit.
  const newKeysRef = useRef<Set<string>>(new Set());
  const newKeys = useMemo(() => {
    let grew = false;
    for (const key of computedNewKeys) {
      if (!newKeysRef.current.has(key)) {
        newKeysRef.current.add(key);
        grew = true;
      }
    }
    return grew ? new Set(newKeysRef.current) : newKeysRef.current;
  }, [computedNewKeys]);
  const seenKeysRef = useRef<string[]>([]);
  const mountedAtRef = useRef(Date.now());
  useEffect(() => {
    if (!index || index.groups.length === 0) return;
    const keys = index.groups.map((group) => group.key);
    seenKeysRef.current = keys;
    const timer = window.setTimeout(() => markVrModsSeen(keys), MARK_SEEN_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [index]);
  useEffect(
    () => () => {
      // StrictMode's development double-mount runs this immediately; a real
      // visit is long enough that recording it on leave is safe.
      if (Date.now() - mountedAtRef.current < 1_000) return;
      if (seenKeysRef.current.length > 0) markVrModsSeen(seenKeysRef.current);
    },
    [],
  );

  const closeSelected = useCallback(() => setSelected(null), []);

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
  // unrelated tab renders (search typing, star toggles).
  const renderGroup = useCallback(
    (group: VrModGameGroup) => (
      <VrModCard group={group} isNew={newKeys.has(group.key)} onOpen={openGroup} />
    ),
    [newKeys, openGroup],
  );
  const navigateSelected = useCallback(
    (step: -1 | 1) => {
      setSelected((current) => {
        if (!current) return current;
        const from = sortedGroups.findIndex((group) => group.key === current.key);
        const next = from + step;
        return from >= 0 && next >= 0 && next < sortedGroups.length
          ? sortedGroups[next]
          : current;
      });
    },
    [sortedGroups],
  );

  const hasFilters =
    searchQuery.trim().length > 0 ||
    kindFilter !== "all" ||
    platformFilter !== "all" ||
    sourceFilter !== "all" ||
    favouritesFilter;

  // Scroll-to-top key: applied search/sort/facets only, so starring keeps the
  // viewport and a typed word only resets once the debounce lands.
  const resetKey = [
    searchQuery,
    kindFilter,
    platformFilter,
    sourceFilter,
    sort,
    direction,
  ].join("\u0000");

  const header = (
    <PageHeader
      eyebrow={t("ports.vrMods.eyebrow")}
      title={t("ports.vrMods.title")}
      description={t("ports.vrMods.subtitle")}
      icon={<Sparkles size={22} />}
      actions={
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<RefreshCw size={15} />}
          isLoading={reloading}
          onClick={reload}
        >
          {t("ports.refresh")}
        </Button>
      }
    />
  );

  // The catalogue arrives over fetch; until then the tab shows the same
  // skeleton shape the lazily-loaded page used, and a retryable error after.
  if (!index) {
    return (
      <div className="ports-page vrmods-page">
        {header}
        {fatalError ? (
          <div className="ports-empty ports-empty--error">
            <CircuitBoard size={38} strokeWidth={1.4} aria-hidden="true" />
            <h2>{t("ports.error.title")}</h2>
            <p>{t("ports.vrMods.error.friendly")}</p>
            <p className="ports-error__hint">{t("ports.error.hint")}</p>
            <div className="ports-error__actions">
              <Button variant="primary" isLoading={reloading} onClick={reload}>
                {t("ports.retry")}
              </Button>
              <Button
                variant="secondary"
                leftIcon={<Copy size={14} />}
                onClick={() => void copyText(fatalError)}
              >
                {t("ports.error.copyDetails")}
              </Button>
            </div>
          </div>
        ) : (
          <div role="status" aria-label={t("ports.vrMods.loading")}>
            <div className="ports-grid" aria-busy="true">
              {Array.from({ length: 12 }).map((_, skeletonIndex) => (
                <div key={skeletonIndex} className="ports-card ports-card--skeleton">
                  <span className="ports-card__art" />
                  <span className="ports-card__body">
                    <span className="ports-skeleton-line" />
                    <span className="ports-skeleton-line is-short" />
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  const stats = index.stats;
  // Old snapshots may predate `sources`; the panel is optional, not structural.
  const catalogSources = index.catalog.sources ?? [];

  return (
    <div className="ports-page vrmods-page">
      {header}

      {index.catalog.stale ? (
        <div className="ports-stale" role="status">
          <span>{t("ports.vrMods.stale")}</span>
          <Button variant="ghost" size="sm" onClick={reload}>
            {t("ports.retry")}
          </Button>
        </div>
      ) : null}

      {/* A failed reload keeps the snapshot on screen; the raw error stays in
          the title so the friendly banner text can be translated. */}
      {reloadError ? (
        <div className="ports-refresh-error" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <span title={reloadError}>{t("ports.vrMods.refreshFailed")}</span>
          <Button variant="ghost" size="sm" isLoading={reloading} onClick={reload}>
            {t("ports.retry")}
          </Button>
        </div>
      ) : null}

      {catalogSources.length > 0 ? (
        <VrSourceHealthPanel
          sources={catalogSources}
          generatedAt={index.catalog.generatedAt}
          reloading={reloading}
          onReload={reload}
        />
      ) : null}

      {stats.games > 0 ? (
        <StatBand
          ariaLabel={t("ports.stats.label")}
          items={[
            { id: "games", label: t("ports.vrMods.stats.games"), value: stats.games, icon: <Layers size={14} />, tone: "accent" },
            { id: "mods", label: t("ports.vrMods.stats.mods"), value: stats.mods, icon: <Sparkles size={14} /> },
            { id: "repos", label: t("ports.vrMods.stats.repos"), value: stats.repos, icon: <GitBranch size={14} />, tone: "success" },
            { id: "sources", label: t("ports.vrMods.stats.sources"), value: stats.sources, icon: <CircuitBoard size={14} /> },
          ]}
        />
      ) : null}

      <div className="ports-toolbar">
        <label className="ports-search">
          <Search size={15} aria-hidden />
          <input
            type="search"
            value={searchInput}
            placeholder={t("ports.vrMods.searchPlaceholder")}
            aria-label={t("ports.vrMods.searchPlaceholder")}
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
            <span>{t("ports.vrMods.filter.kind")}</span>
            <select
              value={kindFilter}
              onChange={(event) => patchFilters({ kind: event.target.value as VrModKind | "all" })}
            >
              <option value="all">{t("ports.vrMods.filter.allKinds")}</option>
              {(["dedicated", "uevr", "conversion", "unknown"] as VrModKind[]).map((kind) => (
                <option key={kind} value={kind}>
                  {t(
                    kind === "dedicated"
                      ? "ports.vrMods.kind.dedicated"
                      : kind === "uevr"
                        ? "ports.vrMods.kind.uevr"
                        : kind === "conversion"
                          ? "ports.vrMods.kind.conversion"
                          : "ports.vrMods.kind.unknown",
                  )}
                </option>
              ))}
            </select>
          </label>

          {/* This is the VR platform the mod targets (PCVR, Quest, Pico...),
              not the original game platform the Ports tab filters on. */}
          <label className="ports-select">
            <span>{t("ports.vrMods.filter.vrPlatform")}</span>
            <select
              value={platformFilter}
              onChange={(event) => patchFilters({ platform: event.target.value })}
            >
              <option value="all">{t("ports.filter.allPlatforms")}</option>
              {index.platforms.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>

          <label className="ports-select">
            <span>{t("ports.vrMods.filter.source")}</span>
            <select
              value={sourceFilter}
              onChange={(event) => patchFilters({ source: event.target.value as VrSourceId | "all" })}
            >
              <option value="all">{t("ports.vrMods.filter.allSources")}</option>
              {(["vrportnews", "pcvrcentral"] as VrSourceId[]).map((id) => (
                <option key={id} value={id}>
                  {id === "vrportnews" ? "VR Port News" : "PCVR Central"}
                </option>
              ))}
            </select>
          </label>

          <label className="ports-select">
            <span>{t("ports.vrMods.sort.label")}</span>
            <select
              value={sort}
              onChange={(event) => patchFilters({ sort: event.target.value as VrSort })}
            >
              <option value="name">{t("ports.vrMods.sort.name")}</option>
              <option value="mod">{t("ports.vrMods.sort.mod")}</option>
              <option value="date">{t("ports.vrMods.sort.date")}</option>
              <option value="mods">{t("ports.vrMods.sort.mods")}</option>
              <option value="repos">{t("ports.vrMods.sort.repos")}</option>
            </select>
          </label>

          <button
            type="button"
            className="ports-direction"
            onClick={() =>
              patchFilters({ direction: direction === "asc" ? "desc" : "asc" })
            }
            title={direction === "asc" ? t("ports.vrMods.sort.asc") : t("ports.vrMods.sort.desc")}
            aria-label={direction === "asc" ? t("ports.vrMods.sort.asc") : t("ports.vrMods.sort.desc")}
          >
            {direction === "asc" ? (
              <ArrowUp size={16} aria-hidden="true" />
            ) : (
              <ArrowDown size={16} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className="ports-favourites-btn"
            aria-pressed={favouritesFilter}
            title={t("ports.filter.favourites")}
            onClick={() => patchFilters({ favourites: !favouritesFilter })}
          >
            <Star size={15} aria-hidden="true" fill={favouritesFilter ? "currentColor" : "none"} />
            {t("ports.filter.favourites")}
          </button>
        </div>

        <div className="ports-toolbar__meta">
          <span>
            {t("ports.vrMods.resultCount", { shown: sortedGroups.length, total: stats.games })}
          </span>
          <span>
            {t("ports.vrMods.updated", {
              date: formatDate(new Date(index.catalog.generatedAt).toISOString(), language) ?? "-",
            })}
          </span>
          {hasFilters ? (
            <button type="button" className="ports-link-btn" onClick={clearFilters}>
              {t("ports.vrMods.clearFilters")}
            </button>
          ) : null}
        </div>
      </div>

      {sortedGroups.length === 0 ? (
        <div className="ports-empty">
          <Search size={34} strokeWidth={1.4} aria-hidden="true" />
          <h2>{t("ports.vrMods.empty.title")}</h2>
          <p>{t("ports.vrMods.empty.body")}</p>
          {hasFilters ? (
            <Button variant="secondary" onClick={clearFilters}>
              {t("ports.vrMods.clearFilters")}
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

      {selected ? (
        <VrModDetailModal
          group={selected}
          onClose={closeSelected}
          onNavigate={navigateSelected}
          canNavigate={canNavigate}
        />
      ) : null}
    </div>
  );
}
