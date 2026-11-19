import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, CircuitBoard, GitBranch, Layers, Search, Sparkles, X } from "lucide-react";

import { Button } from "../../../components/ui/Button";
import { PageHeader } from "../../../components/ui/PageHeader";
import { StatBand } from "../../../components/ui/StatBand";
import { useLanguage } from "../../../context/LanguageContext";
import type { VrModGameGroup, VrModKind, VrModsCatalog, VrSourceId } from "../../../types/vrMod";
import PortsVirtualGrid, { type PortsVirtualSection } from "../PortsVirtualGrid";
import { formatDate } from "../portFormat";
import VrModCard from "./VrModCard";
import VrModDetailModal from "./VrModDetailModal";
import { loadVrModsCatalog } from "./vrModAssets";
import { buildVrCatalogIndex, type VrGroupMeta } from "./vrModCatalog";
import "./VrMods.css";

type VrSort = "name" | "mod" | "date";
type SortDirection = "asc" | "desc";

interface VrFilters {
  search: string;
  kind: VrModKind | "all";
  platform: string;
  source: VrSourceId | "all";
  sort: VrSort;
  direction: SortDirection;
}

const FILTERS_KEY = "gamelib_vr_mods_filters_v1";
const KIND_IDS = new Set<string>(["dedicated", "uevr", "conversion", "unknown"]);
const SOURCE_IDS = new Set<string>(["vrportnews", "pcvrcentral"]);

const DEFAULT_FILTERS: VrFilters = {
  search: "",
  kind: "all",
  platform: "all",
  source: "all",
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
    sort: value.sort === "mod" || value.sort === "date" ? (value.sort as VrSort) : "name",
    direction: value.direction === "desc" ? "desc" : "asc",
  };
}

function matchesFilters(
  group: VrModGameGroup,
  filters: VrFilters,
  tokens: string[],
  meta: Map<string, VrGroupMeta>,
): boolean {
  if (filters.kind !== "all" && !group.kinds.includes(filters.kind)) return false;
  const groupMeta = meta.get(group.key);
  if (filters.platform !== "all" && !groupMeta?.platforms.has(filters.platform)) return false;
  if (filters.source !== "all" && !groupMeta?.sources.has(filters.source)) return false;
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
  const [catalog, setCatalog] = useState<VrModsCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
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

  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
    } catch {
      /* ignore quota errors */
    }
  }, [filters]);

  useEffect(() => {
    let mounted = true;
    setLoadError(null);
    loadVrModsCatalog()
      .then((loaded) => {
        if (mounted) setCatalog(loaded);
      })
      .catch((error: unknown) => {
        if (mounted) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      mounted = false;
    };
  }, [reloadToken]);

  const index = useMemo(
    () => (catalog ? buildVrCatalogIndex(catalog) : null),
    [catalog],
  );

  const retryLoad = useCallback(() => {
    setLoadError(null);
    setReloadToken((token) => token + 1);
  }, []);

  const tokens = useMemo(
    () => filters.search.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [filters.search],
  );

  const sortedGroups = useMemo(() => {
    if (!index) return [];
    const base =
      filters.sort === "mod"
        ? index.modOrder
        : filters.sort === "date"
          ? index.dateOrder
          : index.nameOrder;
    const matched = base.filter((group) => matchesFilters(group, filters, tokens, index.meta));
    return filters.direction === "desc" ? matched.reverse() : matched;
  }, [index, filters, tokens]);

  const sections = useMemo<PortsVirtualSection<VrModGameGroup>[]>(
    () => [{ key: "all", label: "", groups: sortedGroups }],
    [sortedGroups],
  );

  const patchFilters = useCallback((patch: Partial<VrFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  }, []);
  const openGroup = useCallback((group: VrModGameGroup) => setSelected(group), []);

  const hasFilters =
    filters.search.trim().length > 0 ||
    filters.kind !== "all" ||
    filters.platform !== "all" ||
    filters.source !== "all";

  const header = (
    <PageHeader
      eyebrow={t("ports.vrMods.eyebrow")}
      title={t("ports.vrMods.title")}
      description={t("ports.vrMods.subtitle")}
      icon={<Sparkles size={22} />}
    />
  );

  // The catalogue arrives over fetch; until then the tab shows the same
  // skeleton shape the lazily-loaded page used, and a retryable error after.
  if (!index) {
    return (
      <div className="ports-page vrmods-page">
        {header}
        {loadError ? (
          <div className="ports-empty ports-empty--error">
            <CircuitBoard size={38} strokeWidth={1.4} aria-hidden="true" />
            <h2>{t("ports.error.title")}</h2>
            <p>{loadError}</p>
            <Button variant="primary" onClick={retryLoad}>
              {t("ports.retry")}
            </Button>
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

  return (
    <div className="ports-page vrmods-page">
      {header}

      {index.catalog.stale ? (
        <div className="ports-stale" role="status">
          <span>{t("ports.vrMods.stale")}</span>
        </div>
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
            value={filters.search}
            placeholder={t("ports.vrMods.searchPlaceholder")}
            aria-label={t("ports.vrMods.searchPlaceholder")}
            onChange={(event) => patchFilters({ search: event.target.value })}
          />
          {filters.search ? (
            <button
              type="button"
              className="ports-search__clear"
              onClick={() => patchFilters({ search: "" })}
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
              value={filters.kind}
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

          <label className="ports-select">
            <span>{t("ports.vrMods.filter.platform")}</span>
            <select
              value={filters.platform}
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
              value={filters.source}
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
              value={filters.sort}
              onChange={(event) => patchFilters({ sort: event.target.value as VrSort })}
            >
              <option value="name">{t("ports.vrMods.sort.name")}</option>
              <option value="mod">{t("ports.vrMods.sort.mod")}</option>
              <option value="date">{t("ports.vrMods.sort.date")}</option>
            </select>
          </label>

          <button
            type="button"
            className="ports-direction"
            onClick={() =>
              patchFilters({ direction: filters.direction === "asc" ? "desc" : "asc" })
            }
            title={filters.direction === "asc" ? t("ports.vrMods.sort.asc") : t("ports.vrMods.sort.desc")}
            aria-label={filters.direction === "asc" ? t("ports.vrMods.sort.asc") : t("ports.vrMods.sort.desc")}
          >
            {filters.direction === "asc" ? (
              <ArrowUp size={16} aria-hidden="true" />
            ) : (
              <ArrowDown size={16} aria-hidden="true" />
            )}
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
            <button type="button" className="ports-link-btn" onClick={() => setFilters({ ...DEFAULT_FILTERS })}>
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
            <Button variant="secondary" onClick={() => setFilters({ ...DEFAULT_FILTERS })}>
              {t("ports.vrMods.clearFilters")}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="ports-sections">
          <PortsVirtualGrid
            sections={sections}
            resetKey={JSON.stringify(filters)}
            renderGroup={(group) => <VrModCard group={group} onOpen={openGroup} />}
          />
        </div>
      )}

      {selected ? (
        <VrModDetailModal group={selected} onClose={() => setSelected(null)} />
      ) : null}
    </div>
  );
}
