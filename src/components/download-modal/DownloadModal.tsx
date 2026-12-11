// Download flow modal — opened from a Download button on the
// GamePage, StoreGameDetail, or anywhere else. Orchestrates:
//
//   1. `check_ownership`        — warn if the user owns the game on
//                                 Steam/Epic so they're nudged to
//                                 support the developers first
//   2. `sources_search_game`    — fuzzy-match the game name against
//                                 every enabled source's cache
//   3. (optional) `torrent_select_save_path` — open folder picker
//   4. `torrent_add`            — enqueue the download
//
// State machine (the `step` field):
//   `checking`  → fetch ownership + search in parallel
//   `results`   → user picks a source result, then a save path
//   `starting`  → torrent_add in flight
//   `error`     → unrecoverable error (e.g. save path selection
//                 cancelled, torrent_add rejected)
//   `resolver_capture` → confirm/progress for a GameIndex Browser download
//
// The view is composed from small units under `./download-modal`
// (header, toolbar, results pane, detail inspector, compare tray,
// queue preview, step states) so this file stays focused on the
// orchestration: state, backend calls, and keyboard handling.

import { useState, useEffect, useCallback, useContext, useRef, useMemo, useDeferredValue, startTransition } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDownloadActions, useDownloadLive, useDownloadSettings } from "../../context/DownloadContext";
import { useWebviewContentFilterEnabled } from "../../context/SettingsContext";
import { searchDownloadsStream } from "../../context/SourceContext";
import "../../styles/download-modal.css";
import { useGames } from "../../context/GameContext";
import { useGameUpdateCheck } from "../../hooks/useGameUpdateCheck";
import { useDeferredVisibleInterval } from "../useDeferredVisibleInterval";
import { useToast } from "../../context/ToastContext";
import { useLanguage } from "../../context/LanguageContext";
import { AlertTriangle, X } from "lucide-react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import { Button } from "../ui";
import { ConfirmModal } from "../ui/ConfirmModal";
import { type OwnershipResult, type PostAction } from "../../types/download";
import {
  browserOnlyHoster,
  classifyUri,
  extractReleaseGroups,
  extractSourceFilters,
  filterMatches,
  formatByteSize,
  hosterNeedsBrowser,
  mergeDuplicateResults,
  parseByteSize,
  resolveSourceUri,
  sortMatches,
  stableMatchId,
  webUrlFor,
} from "./helpers";
import type {
  CacheFilter,
  DownloadStep,
  SortKey,
  DisplayMatch,
  CacheCheckStatus,
  PlatformFilter,
  DownloadTypeFilter,
  IsDownloaded,
} from "./types";
import { formatMatchPercent, isStrongMatch, isWeakMatch } from "./statusLabels";
import { buildDownloadedIndex } from "./downloaded";
import { downloadFolderFor, sanitizeFileName } from "./pathUtils";
import { useRowCacheChecks } from "./useRowCacheChecks";
import { cacheCapableProvider } from "./cacheCheck";
import type { DownloadSearchResult, SearchProgressEvent } from "../../types/plugins";
import type {
  ResolverCaptureConfirmationRequest,
  ResolverCaptureListUpdate,
  ResolverCaptureView,
  ResolverTorrentSelectionRequest,
} from "../../../shared/resolver";
import { OwnershipBanner } from "./OwnershipBanner";
import { ConfidenceWarning } from "./ConfidenceWarning";
import { DownloadHeader } from "./DownloadHeader";
import { DownloadToolbar } from "./DownloadToolbar";
import { ResultsPane } from "./ResultsPane";
import { SourceNavigator } from "./SourceNavigator";
import type { SourceNavEntry } from "./sourceNavigation";
import { groupMatchesBySource } from "./sourceNavigation";
import { DetailPanel } from "./DetailPanel";
import { CompareTray } from "./CompareTray";
import { CompareDrawer } from "./CompareDrawer";
import { QueuePreview } from "./QueuePreview";
import { FileSelection } from "./FileSelection";
import { ResolverCapturePanel } from "./ResolverCapturePanel";
import { resolverCaptureIsActive, resolverCapturePhase } from "./resolverCaptureState";
import {
  CheckingState,
  EmptyState,
  ErrorState,
  FetchingMetadataState,
  StartingStatus,
} from "./StepStates";
import { parseQuery } from "./searchQuery";
import { compareVersions, parseVersionFromTitle } from "../../utils/gameVersions";
import { thumbVariantUrl } from "../../utils/artworkUrl";
import { rankByRecommendation, recommendationScore } from "./ranking";
import "../../styles/download.css";
import { useSourceReliability } from "./useSourceReliability";
import {
  DEFAULT_FILTERS,
  loadLastFilters,
  saveLastFilters,
  useFilterPresets,
  type DownloadFilters,
  type FilterPreset,
} from "./useFilterPresets";

export interface DownloadModalProps {
  /** The game to look up. Required. */
  gameName: string;
  /** Optional: when set, the new download is tagged with this
   *  GameContext id so the progress panel can deep-link back. */
  gameId?: string;
  /** Optional: poster of the game page this download started from,
   *  persisted on the download record so the Downloads page can show
   *  the same artwork. */
  gamePoster?: string;
  /** Optional: Steam AppID — used by the ownership check to look
   *  up Steam-specific ownership data. */
  steamAppId?: number;
  onClose: () => void;
}

const MAX_COMPARE = 3;

/** Shared empty variants list so `selectedVariants` keeps identity when no
 *  source group is selected (a fresh `[]` per render would defeat the
 *  memoized DetailPanel on every progress tick). */
const EMPTY_MATCHES: DisplayMatch[] = [];

/** Focusable elements the dialog Tab trap cycles through (DetailDrawer contract). */
const DIALOG_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Best-effort target filename for a direct-link download. */
function directFileName(match: DisplayMatch, uri: string): string {
  let name = "download";
  try {
    const urlObj = new URL(uri);
    const lastSeg = urlObj.pathname.substring(urlObj.pathname.lastIndexOf("/") + 1);
    if (lastSeg && lastSeg.includes(".")) {
      name = lastSeg;
    } else {
      name = match.title.match(/\.[a-zA-Z0-9]{2,4}$/) ? match.title : `${match.title}.zip`;
    }
  } catch {
    name = match.title ? `${match.title}.zip` : "download.zip";
  }
  return sanitizeFileName(name);
}

export default function DownloadModal({
  gameName,
  gameId,
  gamePoster,
  steamAppId,
  onClose,
}: DownloadModalProps) {
  const {
    addDownload,
    addDirectDownload,
    addDebridDownload,
    selectSavePath,
    startSelectedDownload,
    pauseDownload,
    resumeDownload,
  } = useDownloadActions();
  // Router-optional navigation: useNavigate throws outside a <Router>, and
  // this modal gets rendered bare in tests/storybook-style mounts. The
  // navigation context (HashRouter in AppProviders) provides push directly.
  const navigationContext = useContext(UNSAFE_NavigationContext);
  const navigate = useCallback(
    (to: string) => {
      navigationContext?.navigator.push(to);
    },
    [navigationContext],
  );
  const { activeDownloads, completedDownloads } = useDownloadLive();
  const { defaultDownloadPath, debridProvider, debridApiKey } = useDownloadSettings();
  const webviewContentFilter = useWebviewContentFilterEnabled();
  const { games } = useGames();
  const { showToast } = useToast();
  const { t } = useLanguage();
  const reliability = useSourceReliability();
  const { presets, savePreset, deletePreset } = useFilterPresets();

  const currentGame = useMemo(() => {
    return games.find((g) => g.id === gameId || (gameName && g.name.toLowerCase() === gameName.toLowerCase())) ?? null;
  }, [games, gameId, gameName]);
  const { installedVersion } = useGameUpdateCheck(currentGame);

  // Identity hints for the download search: the game's release year and
  // its IGDB/local alternative names sharpen backend scoring (year
  // mismatch penalties, alias-perfect matches).
  const gameHints = useMemo(() => {
    const yearText = currentGame?.releaseDate?.trim().match(/(19|20)\d{2}/)?.[0];
    const year = yearText ? Number.parseInt(yearText, 10) : null;
    const aliases = (currentGame?.alternativeNames ?? [])
      .map((a) => a.trim())
      .filter((a) => a.length > 0 && a !== gameName)
      .slice(0, 8);
    return { releaseYear: year, aliases };
  }, [currentGame, gameName]);

  const [step, setStep] = useState<DownloadStep>("checking");
  const [ownership, setOwnership] = useState<OwnershipResult | null>(null);
  const [matches, setMatches] = useState<DisplayMatch[]>([]);
  const [searchProgress, setSearchProgress] = useState<{
    completed: number;
    total: number;
    activeSource: string;
    isDone: boolean;
  } | null>(null);
  // Backend search query — editable in the toolbar and re-runnable. Seeded
  // with the game name; the filter box (`searchQuery` below) only narrows
  // already-loaded results and stays separate.
  const [backendQuery, setBackendQuery] = useState(gameName);
  // Per-source search failures (backend error rows), surfaced in a strip
  // instead of silently contributing no results.
  const [failedSources, setFailedSources] = useState<
    Array<{ sourceName: string; error: string }>
  >([]);
  const [failedDismissed, setFailedDismissed] = useState(false);
  /** "Nothing configured" notice row text, routed to the no-sources state. */
  const [sourcesNotice, setSourcesNotice] = useState<string | null>(null);

  // Filters — seeded from the previous session so the modal reopens
  // where the user left off.
  const [sourceFilter, setSourceFilter] = useState<string>(() => loadLastFilters().sourceFilter);
  const [groupFilter, setGroupFilter] = useState<string>(() => loadLastFilters().groupFilter);
  const [searchQuery, setSearchQuery] = useState<string>(() => loadLastFilters().searchQuery);
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>(() => loadLastFilters().platformFilter);
  const [typeFilter, setTypeFilter] = useState<DownloadTypeFilter>(() => loadLastFilters().typeFilter);
  const [cacheFilter, setCacheFilter] = useState<CacheFilter>(() => loadLastFilters().cacheFilter ?? "all");
  const [updatesOnly, setUpdatesOnly] = useState<boolean>(() => loadLastFilters().updatesOnly);
  const [directOnly, setDirectOnly] = useState<boolean>(() => loadLastFilters().directOnly ?? false);
  const [sortBy, setSortBy] = useState<SortKey>(() => loadLastFilters().sortBy);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedSourceGroups, setExpandedSourceGroups] = useState<Set<string>>(
    new Set(),
  );
  const [selectedMirrorIndex, setSelectedMirrorIndex] = useState<number>(0);
  const [savePath, setSavePath] = useState<string | null>(() => {
    return (
      localStorage.getItem("gamelib-last-download-path") ||
      defaultDownloadPath ||
      null
    );
  });
  const [error, setError] = useState<string | null>(null);

  const [chooseFiles, setChooseFiles] = useState(false);
  const [autoExtract, setAutoExtract] = useState<boolean>(() => {
    try {
      return localStorage.getItem("gamelib-last-auto-extract") === "true";
    } catch {
      return false;
    }
  });
  const [compactTab, setCompactTab] = useState<"results" | "details">("results");
  const [createSubfolder, setCreateSubfolder] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem("gamelib-download-create-subfolder");
      return raw === null ? true : raw === "true";
    } catch {
      return true;
    }
  });
  const [useDebrid, setUseDebrid] = useState<boolean>(() => {
    try {
      return localStorage.getItem("gamelib-last-use-debrid") === "true";
    } catch {
      return false;
    }
  });
  const [tempTorrentId, setTempTorrentId] = useState<string | null>(null);
  const [browserTorrentId, setBrowserTorrentId] = useState<string | null>(null);
  const [browserTorrentMatch, setBrowserTorrentMatch] = useState<DisplayMatch | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<Set<number>>(new Set());
  const [fetchedFiles, setFetchedFiles] = useState<{ name: string; size: number }[] | null>(null);
  const [fetchMode, setFetchMode] = useState<"debrid" | "p2p" | null>(null);
  const [showWeakMatches, setShowWeakMatches] = useState(false);
  const [metadataTimedOut, setMetadataTimedOut] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  // Post-download actions configured in the detail panel, attached to the
  // real start of every download this modal launches (null = none set).
  const [postActions, setPostActions] = useState<PostAction[] | null>(null);
  // Low-disk-space guard: SavePathPicker (via DetailPanel) reports its
  // probe here; starting with too little space asks first unless bypassed.
  const [diskLow, setDiskLow] = useState(false);
  const [diskConfirmOpen, setDiskConfirmOpen] = useState(false);
  const diskLowRef = useRef(false);
  const diskBypassRef = useRef(false);
  const diskRequiredRef = useRef<number | null>(null);
  const diskAvailableRef = useRef<number | null>(null);
  const handleDiskStateChange = useCallback(
    (s: {
      lowSpace: boolean;
      checking: boolean;
      available: number | null;
      required: number | null;
    }) => {
      diskRequiredRef.current = s.required;
      diskAvailableRef.current = s.available;
      if (s.lowSpace !== diskLowRef.current) {
        diskLowRef.current = s.lowSpace;
        setDiskLow(s.lowSpace);
      }
    },
    [],
  );
  // A new selection or folder gets a fresh disk-space decision.
  useEffect(() => {
    diskBypassRef.current = false;
  }, [selectedId, savePath]);

  // ── Compare ───────────────────────────────────────────────────────
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);

  // ── Batch selection ───────────────────────────────────────────────
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);

  // ── Filter presets ────────────────────────────────────────────────
  const [activePresetId, setActivePresetId] = useState<string | null>(null);

  const [resolverSession, setResolverSession] = useState<{
    sessionId: string;
    status: "opening" | "capturing" | "done" | "error";
    partsCaptured: number;
  } | null>(null);
  const [resolverCaptureQueue, setResolverCaptureQueue] = useState<Array<{
    request: ResolverCaptureConfirmationRequest;
    capture: ResolverCaptureView;
  }>>([]);
  const [activeResolverCaptureId, setActiveResolverCaptureId] = useState<string | null>(null);
  const [torrentHandoffQueue, setTorrentHandoffQueue] = useState<ResolverTorrentSelectionRequest[]>([]);
  const torrentHandoffQueueRef = useRef(torrentHandoffQueue);
  const activeTorrentHandoffIdRef = useRef<string | null>(null);
  const resolverCapture = useMemo(
    () => resolverCaptureQueue.find((entry) => entry.capture.id === activeResolverCaptureId) ?? null,
    [resolverCaptureQueue, activeResolverCaptureId],
  );
  const [resolverCaptureBusy, setResolverCaptureBusy] = useState(false);
  const [resolverCaptureError, setResolverCaptureError] = useState<string | null>(null);
  const resolverSessionIdRef = useRef<string | null>(null);
  // Sessions detached by a file-capture confirm: unmount cleanup must not
  // close them, or the background staging download would be cancelled.
  const detachedSessionIdsRef = useRef<Set<string>>(new Set());
  const resolverOpeningRef = useRef(false);
  const resolverCaptureQueueRef = useRef(resolverCaptureQueue);
  const activeResolverCaptureIdRef = useRef(activeResolverCaptureId);
  const resolverCaptureRef = useRef(resolverCapture);
  const resolverCaptureBusyRef = useRef(false);
  const resolverRetryCaptureIdRef = useRef<string | null>(null);
  const stepRef = useRef(step);
  resolverSessionIdRef.current = resolverSession?.sessionId ?? null;
  resolverCaptureQueueRef.current = resolverCaptureQueue;
  torrentHandoffQueueRef.current = torrentHandoffQueue;
  activeResolverCaptureIdRef.current = activeResolverCaptureId;
  resolverCaptureRef.current = resolverCapture;
  stepRef.current = step;
  const [needsBrowserHint, setNeedsBrowserHint] = useState(false);

  // Composite filter object shared by the toolbar + presets.
  const filters: DownloadFilters = useMemo(
    () => ({
      searchQuery,
      sourceFilter,
      groupFilter,
      platformFilter,
      typeFilter,
      cacheFilter,
      updatesOnly,
      directOnly,
      sortBy,
    }),
    [
      searchQuery,
      sourceFilter,
      groupFilter,
      platformFilter,
      typeFilter,
      cacheFilter,
      updatesOnly,
      directOnly,
      sortBy,
    ],
  );

  const applyFilters = useCallback((next: DownloadFilters) => {
    setSearchQuery(next.searchQuery);
    setSourceFilter(next.sourceFilter);
    setGroupFilter(next.groupFilter);
    setPlatformFilter(next.platformFilter);
    setTypeFilter(next.typeFilter);
    setCacheFilter(next.cacheFilter ?? "all");
    setUpdatesOnly(next.updatesOnly);
    setDirectOnly(next.directOnly ?? false);
    setSortBy(next.sortBy);
  }, []);

  const handleFiltersChange = useCallback(
    (patch: Partial<DownloadFilters>) => {
      applyFilters({ ...filters, ...patch });
      setActivePresetId(null);
    },
    [filters, applyFilters],
  );

  // Row click selection. On the compact (tabbed) layout, picking a row also
  // reveals its inspector — otherwise save path/options stay hidden behind
  // the Configure tab the user may never open.
  const handleSelectResult = useCallback((id: string) => {
    setSelectedId(id);
    if (window.matchMedia("(max-width: 1000px)").matches) {
      setCompactTab("details");
    }
  }, []);

  useEffect(() => {
    saveLastFilters(filters);
  }, [filters]);

  useEffect(() => {
    try {
      localStorage.setItem("gamelib-last-auto-extract", String(autoExtract));
    } catch {
      // Storage may be unavailable; the option still applies this session.
    }
  }, [autoExtract]);

  useEffect(() => {
    try {
      localStorage.setItem("gamelib-last-use-debrid", String(useDebrid));
    } catch {
      // Storage may be unavailable; the option still applies this session.
    }
  }, [useDebrid]);

  useEffect(() => {
    try {
      localStorage.setItem("gamelib-download-create-subfolder", String(createSubfolder));
    } catch {
      // Storage may be unavailable; the choice still applies this session.
    }
  }, [createSubfolder]);

  const handleApplyPreset = useCallback(
    (preset: FilterPreset) => {
      applyFilters(preset.filters);
      setActivePresetId(preset.id);
    },
    [applyFilters],
  );

  const handleSavePreset = useCallback(
    (name: string) => {
      savePreset(name, filters);
      showToast(t("downloadModal.presetSaved"), "success");
    },
    [savePreset, filters, showToast, t],
  );

  const reliabilityFor = useCallback(
    (sourceName: string) => reliability.get(sourceName)?.successRate ?? null,
    [reliability],
  );

  const debridConfigured = useMemo(() => {
    return debridProvider !== "none" && !!debridApiKey;
  }, [debridProvider, debridApiKey]);

  // Cache availability is independent of the download toggle: once a
  // cache-capable provider is configured, every checkable result is probed
  // so its cached/uncached verdict is always visible. The toggle only
  // decides whether the download itself is routed through the provider.
  const cacheProbesAvailable = debridConfigured && cacheCapableProvider(debridProvider);

  // Automatic per-row debrid cache probes for every checkable result.
  const rowCacheStatuses = useRowCacheChecks({
    matches,
    provider: debridProvider,
    apikey: debridApiKey,
    enabled: cacheProbesAvailable,
    limit: 60,
  });
  const cacheFilterAvailable = cacheProbesAvailable;

  // Available source filter options extracted from raw matches
  const sourceFilterOptions = useMemo(
    () => extractSourceFilters(matches, t),
    [matches, t],
  );

  // The top source rail is an alternate entry point for the same
  // `sourceFilter` state, so clicking a tab and the filter popover can never
  // disagree. `extractSourceFilters` already leads with the aggregate "all"
  // bucket, so this is a straight projection (adding another "all" here
  // produced a duplicate "All sources" tab).
  const sourceNavEntries = useMemo<SourceNavEntry[]>(
    () =>
      sourceFilterOptions.map((option) => ({
        id: option.id,
        label: option.label,
        count: option.count,
        provider:
          option.provider === "all"
            ? ("all" as const)
            : option.provider === "plugin"
              ? ("plugin" as const)
              : ("source" as const),
      })),
    [sourceFilterOptions],
  );
  // Real distinct sources, not filter buckets: the header should not count the
  // aggregate "Built-in"/"Plugins" rows as extra sources.
  const sourceNavCount = useMemo(() => {
    const ids = new Set<string>();
    for (const m of matches) ids.add(m.sourceId || m.sourceName);
    return ids.size;
  }, [matches]);

  const availableGroups = useMemo(() => extractReleaseGroups(matches), [matches]);

  // Distinct real platform ids present in the results, for the toolbar's
  // platform filter options.
  const platformValues = useMemo(() => {
    const values = new Set<string>();
    for (const m of matches) {
      const platform = m.platform?.trim();
      if (platform) values.add(platform);
    }
    return Array.from(values).sort();
  }, [matches]);

  // Typing in the filter must never wait for a few hundred rows to re-match;
  // the input updates immediately and the list catches up in a transition.
  const deferredSearchQuery = useDeferredValue(searchQuery);

  // Filter raw matches by every active filter.
  const filteredMatches = useMemo(() => {
    const base = filterMatches(
      matches,
      sourceFilter,
      deferredSearchQuery,
      platformFilter,
      typeFilter,
      groupFilter,
      updatesOnly,
      installedVersion,
      directOnly,
    );
    if (cacheFilterAvailable && cacheFilter === "cached") {
      return base.filter((m) => rowCacheStatuses.get(m.id) === "cached");
    }
    return base;
  }, [
    matches,
    sourceFilter,
    deferredSearchQuery,
    platformFilter,
    typeFilter,
    groupFilter,
    updatesOnly,
    installedVersion,
    directOnly,
    cacheFilter,
    cacheFilterAvailable,
    rowCacheStatuses,
  ]);

  const isSingleSourceFiltered =
    sourceFilter !== "all" &&
    sourceFilter !== "source" &&
    sourceFilter !== "sources" &&
    sourceFilter !== "plugin" &&
    sourceFilter !== "plugins";

  const parsedQuery = useMemo(() => parseQuery(searchQuery), [searchQuery]);

  // Releases carrying a version newer than the installed build.
  const newerCount = useMemo(() => {
    if (!installedVersion) return 0;
    return filteredMatches.filter((m) => {
      // Match the updates-only filter (and the rows' "newer" badge): an
      // explicit plugin version wins over the title heuristic.
      const ver = m.version?.trim() || parseVersionFromTitle(m.title);
      return ver ? compareVersions(ver, installedVersion) > 0 : false;
    }).length;
  }, [filteredMatches, installedVersion]);

  // Collapse low-confidence source hits behind the weak-match accordion
  // unless the user is actively narrowing the list.
  const isSearching = Boolean(searchQuery.trim());
  const weakCount = useMemo(
    () => filteredMatches.filter(isWeakMatch).length,
    [filteredMatches],
  );
  // The list is only trimmed when nothing is narrowing it, so a weak result
  // the user explicitly filtered for is never hidden.
  const weakMatchesHidden =
    !showWeakMatches &&
    !isSingleSourceFiltered &&
    sourceFilter === "all" &&
    groupFilter === "all" &&
    !isSearching;
  const visibleMatches = useMemo(
    () => (weakMatchesHidden ? filteredMatches.filter(isStrongMatch) : filteredMatches),
    [filteredMatches, weakMatchesHidden],
  );
  const hiddenWeakCount = weakMatchesHidden ? weakCount : 0;

  const scoreFor = useCallback(
    (m: DisplayMatch) =>
      recommendationScore(m, {
        reliability: reliabilityFor(m.sourceName),
      }),
    [reliabilityFor],
  );

  const sortedMatches = useMemo(() => {
    const effectiveSort = sortBy === "cached" ? "recommended" : sortBy;
    const base = sortMatches(
      visibleMatches,
      effectiveSort,
      isSingleSourceFiltered,
      effectiveSort === "recommended" ? scoreFor : undefined,
    );
    if (sortBy === "cached") {
      // Stable partition: cached releases first, latest probe last-resort.
      const rank = (m: DisplayMatch) => (rowCacheStatuses.get(m.id) === "cached" ? 0 : 1);
      return [...base].sort((a, b) => rank(a) - rank(b));
    }
    return base;
  }, [visibleMatches, sortBy, isSingleSourceFiltered, scoreFor, rowCacheStatuses]);

  // Grouped results view: one card per source. Group order follows the sorted
  // results so the recommended release stays first; all groups start collapsed.
  const sourceGroups = useMemo(
    () =>
      groupMatchesBySource(
        sortedMatches,
        { plugin: t("downloadModal.pluginResults") },
        { order: "input", pluginGroups: true },
      ),
    [sortedMatches, t],
  );

  // Smart default: the top-ranked result is badged and auto-selected.
  // A plugin hit that explicitly flags itself `recommended` wins first;
  // otherwise the pick is the top row of the visible sorted list, so the
  // badge can never disagree with the order on screen.
  const recommendedId = useMemo(() => {
    if (filteredMatches.length === 0) return null;
    const pluginPick = filteredMatches.find(
      (m) => m.provider === "plugin" && m.recommended === true,
    );
    if (pluginPick) return pluginPick.id;
    if (sortedMatches.length > 0) return sortedMatches[0].id;
    const ranked = rankByRecommendation(filteredMatches, (m) => ({
      reliability: reliabilityFor(m.sourceName),
    }));
    return ranked[0]?.id ?? null;
  }, [filteredMatches, sortedMatches, reliabilityFor]);

  const selectedMatch = useMemo(
    () =>
      matches.find((m) => m.id === selectedId) ??
      (browserTorrentMatch?.id === selectedId ? browserTorrentMatch : null),
    [matches, selectedId, browserTorrentMatch],
  );

  const selectedSourceGroup = useMemo(
    () =>
      sourceGroups.find((group) =>
        group.matches.some((match) => match.id === selectedId),
      ) ?? null,
    [sourceGroups, selectedId],
  );
  const selectedVariants = selectedSourceGroup?.matches ?? EMPTY_MATCHES;

  // Rows actually present in the DOM, in group order. Keyboard navigation must
  // follow collapsed groups instead of the flat `sortedMatches` list.
  const visibleResultIds = useMemo(() => {
    const ids: string[] = [];
    for (const group of sourceGroups) {
      if (expandedSourceGroups.has(group.id) && group.matches.length > 1) {
        for (const match of group.matches) ids.push(match.id);
        continue;
      }
      const representative = group.matches[0];
      if (representative) ids.push(representative.id);
    }
    return ids;
  }, [sourceGroups, expandedSourceGroups]);

  const handleToggleSourceGroup = useCallback((id: string) => {
    setExpandedSourceGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    setSelectedMirrorIndex(0);
  }, [selectedId]);

  const fileSelectionEligible = useMemo(() => {
    if (!selectedMatch) return false;
    const uri = resolveSourceUri(selectedMatch, selectedMirrorIndex);
    if (!uri) return false;
    const { isMagnet, isTorrentFile } = classifyUri(uri, selectedMatch.torrentUrl);
    return isMagnet || isTorrentFile;
  }, [selectedMatch, selectedMirrorIndex]);
  const wantFileSelection = chooseFiles && fileSelectionEligible;

  const finalSavePath = useMemo(
    () => downloadFolderFor(savePath, gameName, createSubfolder),
    [savePath, gameName, createSubfolder],
  );

  const requiredBytes = useMemo(() => {
    if (!selectedMatch) return null;
    const bytes = parseByteSize(selectedMatch.fileSize);
    return bytes > 0 ? bytes : null;
  }, [selectedMatch]);

  useEffect(() => {
    if (browserTorrentId) return;
    if (sortedMatches.length > 0) {
      if (!selectedId || !sortedMatches.some((m) => m.id === selectedId)) {
        setSelectedId(sortedMatches[0].id);
      }
    } else {
      setSelectedId(null);
    }
  }, [sortedMatches, selectedId, browserTorrentId]);

  const handleClearFilters = useCallback(() => {
    applyFilters({ ...DEFAULT_FILTERS, sortBy });
    setActivePresetId(null);
  }, [applyFilters, sortBy]);

  // The detail panel reuses the selected release's row verdict instead of
  // issuing a second probe for the same magnet.
  const selectedCacheStatus: CacheCheckStatus =
    (selectedMatch ? rowCacheStatuses.get(selectedMatch.id) : undefined) ?? "idle";

  const selectedWebUrl = useMemo(
    () => webUrlFor(selectedMatch ?? undefined),
    [selectedMatch],
  );

  // A plain download needs a folder; web/browser-resolved matches don't
  // (they land wherever the browser flow puts them).
  const needsSavePath =
    Boolean(selectedMatch) && !selectedWebUrl && !selectedMatch?.browserUrl;

  useEffect(() => {
    const match = matches.find((m) => m.id === selectedId);
    if (!match) return;
    const { isDirect } = classifyUri(resolveSourceUri(match, 0), match.torrentUrl);
    if (isDirect && chooseFiles) setChooseFiles(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, matches, chooseFiles]);

  useEffect(() => {
    if (step === "fetching_metadata" || step === "file_selection") return;
    setFetchedFiles(null);
    setFetchMode(null);
  }, [selectedId, selectedMirrorIndex, useDebrid, step]);

  const metadataEnteredAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (step !== "fetching_metadata" || !tempTorrentId) {
      metadataEnteredAtRef.current = null;
      return;
    }
    if (metadataEnteredAtRef.current == null) {
      metadataEnteredAtRef.current = Date.now();
    }
    const onFilesReady = () => {
      const dl = activeDownloads.find((d) => d.id === tempTorrentId);
      if (dl && dl.files && dl.files.length > 0) {
        setSelectedFiles(new Set(dl.files.map((_, i) => i)));
        setStep("file_selection");
        return true;
      }
      return false;
    };
    if (onFilesReady()) return;
    const elapsed = Date.now() - metadataEnteredAtRef.current;
    const remaining = Math.max(0, 30_000 - elapsed);
    const timeout = window.setTimeout(() => {
      if (cancelledRef.current) return;
      if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
        invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch((e) =>
          console.error("Failed to clean up timed-out temporary torrent:", e),
        );
      }
      setTempTorrentId(null);
      tempIdReusesExistingRef.current = false;
      setMetadataTimedOut(true);
      setError(t("downloadModal.metadataTimeout"));
      setStep("results");
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [activeDownloads, step, tempTorrentId, t]);

  const startAttemptedRef = useRef(false);
  const cancelledRef = useRef(false);
  const resultsListRef = useRef<HTMLDivElement | null>(null);
  // Ids the downloads list already tracked as of the latest render. A
  // list-only add that returns one of these ids means "preview file
  // selection for an EXISTING download" — its cleanup paths must not
  // remove (and, with deleteFiles, wipe) a download the user owns.
  // The id set is built lazily at action time instead of on every render:
  // the modal re-renders on each progress tick, and a fresh Set per render
  // was pure allocation churn.
  const downloadListsRef = useRef<{
    active: typeof activeDownloads;
    completed: typeof completedDownloads;
  }>({ active: [], completed: [] });
  downloadListsRef.current.active = activeDownloads;
  downloadListsRef.current.completed = completedDownloads;
  const currentKnownIds = useCallback(
    () =>
      new Set(
        [...downloadListsRef.current.active, ...downloadListsRef.current.completed].map(
          (d) => d.id,
        ),
      ),
    [],
  );
  // True when tempTorrentId points at a pre-existing download (reuse
  // case) rather than a freshly created placeholder.
  const tempTorrentIdRef = useRef<string | null>(null);
  const tempIdReusesExistingRef = useRef(false);
  tempTorrentIdRef.current = tempTorrentId;
  const [elapsedSec, setElapsedSec] = useState(0);

  const namesKey = useMemo(
    () => games.map((g) => g.name).sort().join("\u0000"),
    [games],
  );
  const localLibraryNames = useMemo(
    () => games.map((g) => g.name),
    [namesKey],
  );

  // Library rows churn while the modal is open (background enrichment, detail
  // loads, artwork normalisation, renames elsewhere in the library). The search
  // is keyed by the game identity only, so the latest hints and library names
  // live in refs: making `runSearch` depend on their identities would restart
  // the search and wipe the visible results every time metadata arrived.
  const searchHintsRef = useRef(gameHints);
  searchHintsRef.current = gameHints;
  const libraryNamesRef = useRef(localLibraryNames);
  libraryNamesRef.current = localLibraryNames;
  const steamAppIdRef = useRef(steamAppId);
  steamAppIdRef.current = steamAppId;
  const backendQueryRef = useRef(gameName);
  backendQueryRef.current = backendQuery;
  /** Dialog root for the focus trap (see the mount effect below). */
  const dialogRef = useRef<HTMLDivElement | null>(null);
  /** Nested dialogs (confirm/compare) own focus while open; the trap yields. */
  const nestedDialogOpenRef = useRef(false);
  nestedDialogOpenRef.current =
    confirmCancelOpen || batchConfirmOpen || compareOpen || diskConfirmOpen;
  // Bumped for every search. Listeners from a superseded search are ignored so
  // a slow, older stream can never flip the step or blank the visible results
  // after a newer search has taken over.
  const searchGenerationRef = useRef(0);
  /** The id of the streaming search currently owned by this modal. */
  const searchIdRef = useRef<string | null>(null);
  /** Watchdog for a wedged stream; cleared on completion and on unmount. */
  const searchTimeoutRef = useRef<number | null>(null);
  /** Streaming-publish throttle: at most one list publish per 200ms while
   *  frames stream in, so merge/sort/render churn can't starve typing. */
  const publishTimerRef = useRef<number | null>(null);
  const lastPublishAtRef = useRef(0);
  /** Latest translator, read only when the timeout fires (keeps runSearch stable). */
  const tRef = useRef(t);
  tRef.current = t;

  // ── Step 1: ownership check + streaming source search in parallel ──
  const runSearch = useCallback(async (customQuery?: string) => {
    const query = (customQuery ?? backendQueryRef.current).trim() || gameName;
    const generation = ++searchGenerationRef.current;
    const isStale = () => generation !== searchGenerationRef.current;
    lastPublishAtRef.current = 0;
    if (publishTimerRef.current !== null) {
      window.clearTimeout(publishTimerRef.current);
      publishTimerRef.current = null;
    }

    // A modal reopen or retry must cancel the previous stream instead of
    // leaving it running in the main process (it would compete for the plugin
    // sandboxes and the network with the new search).
    const previousSearchId = searchIdRef.current;
    if (previousSearchId) {
      void invoke("search_downloads_stream", {
        searchId: previousSearchId,
        cancel: true,
        query,
      }).catch(() => {});
    }
    const searchId = `modal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    searchIdRef.current = searchId;

    setStep("checking");
    setError(null);
    setOwnership(null);
    setMatches([]);
    setSelectedId(null);
    setBrowserTorrentId(null);
    setSearchProgress(null);
    setFailedSources([]);
    setFailedDismissed(false);
    setSourcesNotice(null);

    // Several sources can hang; a terminal frame is promised, but this cap
    // guarantees the modal cannot sit on "0/N" forever if the backend wedges.
    if (searchTimeoutRef.current !== null) {
      window.clearTimeout(searchTimeoutRef.current);
      searchTimeoutRef.current = null;
    }
    const timeout = window.setTimeout(() => {
      if (isStale()) return;
      searchTimeoutRef.current = null;
      void invoke("search_downloads_stream", {
        searchId,
        cancel: true,
        query,
      }).catch(() => {});
      setError(tRef.current("downloadModal.searchTimeout"));
      setStep("error");
    }, 90_000);
    searchTimeoutRef.current = timeout;

    // Read the remaining inputs from refs so a late metadata/steam-id update
    // cannot recreate this callback and re-run the search under the user.
    const appId = steamAppIdRef.current;

    try {
      const ownershipPromise: Promise<OwnershipResult> = appId != null
        ? invoke<OwnershipResult>("check_ownership_for_ids", {
            gameName,
            steamAppId: appId,
            localLibraryNames: libraryNamesRef.current,
          })
        : invoke<OwnershipResult>("check_ownership", {
            gameName,
            localLibraryNames: libraryNamesRef.current,
          });

      ownershipPromise
        .then((own) => {
          if (!isStale()) setOwnership(own);
        })
        .catch((e) => console.error("[DownloadModal] ownership check failed:", e));

      const accumulatedRaw: DownloadSearchResult[] = [];

      /** Turn backend rows into display rows. Shared by the streaming frames
       *  and the command's return value, which carry the same rows. Streaming
       *  calls are throttled (trailing publish of the live accumulated array);
       *  the final reply publishes immediately with force. */
      const publish = (rows: DownloadSearchResult[], force = false): void => {
        if (!force) {
          const now = Date.now();
          if (now - lastPublishAtRef.current < 200) {
            if (publishTimerRef.current === null) {
              publishTimerRef.current = window.setTimeout(() => {
                publishTimerRef.current = null;
                if (!isStale()) publish(accumulatedRaw, true);
              }, 200);
            }
            return;
          }
        }
        lastPublishAtRef.current = Date.now();
        if (publishTimerRef.current !== null) {
          window.clearTimeout(publishTimerRef.current);
          publishTimerRef.current = null;
        }
        // Per-source failures arrive as error rows, not results: collect
        // them for the failed-sources strip and keep them out of the list.
        const failures = rows.filter(
          (r) => r.error || r.id?.startsWith("error:"),
        );
        if (failures.length > 0) {
          setFailedSources((prev) => {
            const seen = new Set(prev.map((f) => f.sourceName));
            const next = [...prev];
            for (const failure of failures) {
              if (seen.has(failure.sourceName)) continue;
              seen.add(failure.sourceName);
              next.push({
                sourceName: failure.sourceName,
                error: failure.error ?? failure.description ?? "",
              });
            }
            return next;
          });
        }
        // The "nothing configured" notice is not a result: route it to the
        // no-sources empty state instead of rendering it as a 100% match.
        const notices = rows.filter(
          (r) => r.notice || r.id?.startsWith("notice:"),
        );
        if (notices.length > 0) {
          setSourcesNotice(notices[0].notice ?? notices[0].description ?? "");
        }
        const visibleRows = rows.filter(
          (r) =>
            !r.error &&
            !r.id?.startsWith("error:") &&
            !r.notice &&
            !r.id?.startsWith("notice:"),
        );
        // Cross-provider dedupe: the same release listed by several
        // sources/plugins collapses into its best row (mirrors kept).
        // Backend order is preserved as-is: display ranking (the
        // recommendation sort) is applied downstream in one unified pass,
        // so no sources-first partition happens here anymore.
        const merged = mergeDuplicateResults(visibleRows);
        const ordered = merged;
        const withIds: DisplayMatch[] = ordered.map((m) => ({
          ...m,
          id: stableMatchId(m),
        }));
        // Streaming frames are not urgent: keep typing, scrolling and row
        // selection responsive while a large result set is published.
        startTransition(() => setMatches(withIds));
        setStep((curr) => (curr === "checking" ? "results" : curr));
      };

      const streamed = await searchDownloadsStream(
        query,
        appId,
        (progressEvt: SearchProgressEvent) => {
          if (isStale()) return;

          setSearchProgress({
            completed: progressEvt.completedSources,
            total: progressEvt.totalSources,
            activeSource: progressEvt.sourceName,
            isDone: progressEvt.isDone,
          });

          if (progressEvt.newResults && progressEvt.newResults.length > 0) {
            accumulatedRaw.push(...progressEvt.newResults);
            publish(accumulatedRaw);
          }

          if (progressEvt.isDone) {
            setStep((curr) => (curr === "checking" ? "results" : curr));
          }
        },
        searchHintsRef.current,
        searchId,
      ).catch((e: unknown) => {
        console.error("[DownloadModal] searchDownloadsStream failed:", e);
        return [];
      });

      if (isStale()) return;

      // The command's reply is not ordered against the `search-downloads-progress`
      // frames. A search served from the in-memory plugin cache finishes in a few
      // milliseconds, so the reply can land first and `searchDownloadsStream`
      // unsubscribes before the terminal frame (which carries every row) is
      // dispatched — the modal then showed "no results" although the search found
      // matches. The reply holds the same merged list, so publish it as the
      // authoritative final set.
      if (streamed.length > 0) {
        publish(streamed, true);
      }
      setStep((curr) => (curr === "checking" ? "results" : curr));
    } catch (err) {
      if (isStale()) return;
      console.error("[DownloadModal] initial checks failed:", err);
      setError(String(err));
      setStep("error");
    } finally {
      window.clearTimeout(timeout);
      if (searchTimeoutRef.current === timeout) searchTimeoutRef.current = null;
    }
  }, [gameName, searchDownloadsStream]);

  useEffect(() => {
    setBackendQuery(gameName);
    backendQueryRef.current = gameName;
    runSearch();
    return () => {
      if (searchTimeoutRef.current !== null) {
        window.clearTimeout(searchTimeoutRef.current);
        searchTimeoutRef.current = null;
      }
      if (publishTimerRef.current !== null) {
        window.clearTimeout(publishTimerRef.current);
        publishTimerRef.current = null;
      }
      const id = searchIdRef.current;
      searchIdRef.current = null;
      if (!id) return;
      void invoke("search_downloads_stream", {
        searchId: id,
        cancel: true,
        query: backendQueryRef.current,
      }).catch(() => {});
    };
  }, [runSearch, gameName]);

  // Stable wrappers for the memoized ResultsPane: inline arrows in its JSX
  // would change identity on every modal render (including progress ticks)
  // and defeat the pane's memo, re-rendering up to a full page of rows.
  const handleSortChange = useCallback(
    (key: SortKey) => handleFiltersChange({ sortBy: key }),
    [handleFiltersChange],
  );
  const handleToggleWeak = useCallback(() => {
    setShowWeakMatches((v) => !v);
  }, []);
  const handleRetrySearch = useCallback(() => {
    void runSearch();
  }, [runSearch]);

  // Cancel the in-flight streaming search and land on whatever results
  // have already been published. Bumping the generation makes the stream
  // listener ignore any late frames from the cancelled search.
  const cancelSearch = useCallback(() => {
    searchGenerationRef.current += 1;
    if (searchIdRef.current) {
      void invoke("search_downloads_stream", {
        searchId: searchIdRef.current,
        cancel: true,
        query: backendQueryRef.current,
      }).catch(() => {});
    }
    if (searchTimeoutRef.current !== null) {
      window.clearTimeout(searchTimeoutRef.current);
      searchTimeoutRef.current = null;
    }
    if (publishTimerRef.current !== null) {
      window.clearTimeout(publishTimerRef.current);
      publishTimerRef.current = null;
    }
    setSearchProgress(null);
    setStep("results");
  }, []);

  const presentTorrentHandoff = useCallback((payload: ResolverTorrentSelectionRequest) => {
    const remaining = torrentHandoffQueueRef.current.filter(
      (item) => item.captureId !== payload.captureId,
    );
    torrentHandoffQueueRef.current = remaining;
    setTorrentHandoffQueue(remaining);
    activeTorrentHandoffIdRef.current = payload.captureId;

    const id = `resolver:${payload.captureId}`;
    const sourceUri = payload.sourceUri;
    const match: DisplayMatch = {
      id,
      sourceName: payload.sourceName,
      sourceId: "gameindex-browser",
      pluginId: "gameindex-browser",
      title: payload.title,
      matchTitle: payload.title,
      fileSize: payload.fileSize,
      uris: [sourceUri],
      magnet: sourceUri.startsWith("magnet:") ? sourceUri : null,
      torrentUrl: sourceUri.toLowerCase().endsWith(".torrent")
        ? sourceUri
        : undefined,
      uploadDate: null,
      matchScore: 1,
      isNew: false,
      provider: "plugin",
      platformCategory: "pc",
      detailUrl: undefined,
      referer: payload.referer ?? undefined,
      fileList: payload.files,
      recommended: true,
    };
    setMatches((previous) => [
      match,
      ...previous.filter((candidate) => candidate.id !== id),
    ]);
    setBrowserTorrentMatch(match);
    setBrowserTorrentId(id);
    setSelectedId(id);
    setSelectedMirrorIndex(0);
    setSavePath(payload.savePath);
    setCreateSubfolder(false);
    setAutoExtract(payload.autoExtract);
    setChooseFiles(true);
    setTempTorrentId(payload.downloadId);
    tempIdReusesExistingRef.current = false;
    setFetchedFiles(payload.files);
    setSelectedFiles(new Set(payload.files.map((_, index) => index)));
    setFetchMode("p2p");
    setResolverCaptureError(null);
    setError(null);
    setStep("file_selection");
  }, []);

  const cancelFileListing = useCallback(() => {
    cancelledRef.current = true;
    if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
      invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch((e) =>
        console.error("Failed to remove list-only torrent:", e),
      );
    }
    tempIdReusesExistingRef.current = false;
    setTempTorrentId(null);
    setFetchedFiles(null);
    setFetchMode(null);
    setBrowserTorrentId(null);
    setBrowserTorrentMatch(null);
    activeTorrentHandoffIdRef.current = null;
    const nextTorrent = torrentHandoffQueueRef.current[0];
    if (nextTorrent) {
      presentTorrentHandoff(nextTorrent);
      return;
    }
    const nextCapture = resolverCaptureQueueRef.current[0];
    if (nextCapture) {
      activeResolverCaptureIdRef.current = nextCapture.capture.id;
      setActiveResolverCaptureId(nextCapture.capture.id);
      setStep("resolver_capture");
      return;
    }
    setStep("results");
  }, [presentTorrentHandoff]);

  const handleCloseAttempt = useCallback(() => {
    if (batchRunning || resolverCaptureBusy) return;
    if (step === "starting") {
      setConfirmCancelOpen(true);
      return;
    }
    if (resolverCaptureQueue.some((entry) =>
      resolverCaptureIsActive(entry.capture, entry.request),
    )) {
      setConfirmCancelOpen(true);
      return;
    }
    if (step === "fetching_metadata" || step === "file_selection") {
      cancelFileListing();
      return;
    }
    onClose();
  }, [batchRunning, resolverCaptureBusy, step, resolverCaptureQueue, onClose, cancelFileListing]);

  const handleConfirmCancel = useCallback(() => {
    setConfirmCancelOpen(false);
    cancelledRef.current = true;
    onClose();
  }, [onClose]);

  const handlePickSavePath = useCallback(async () => {
    try {
      const path = await selectSavePath();
      if (path) {
        setSavePath(path);
        localStorage.setItem("gamelib-last-download-path", path);
        if (resolverSession) {
          await invoke("resolver_set_session_save_path", {
            sessionId: resolverSession.sessionId,
            path,
          });
        }
      }
    } catch (err) {
      showToast(t("settings.couldNotOpenFolder", { error: String(err) }), "error");
    }
  }, [selectSavePath, resolverSession, showToast, t]);

  const handleAutoExtractChange = useCallback(async (nextAutoExtract: boolean) => {
    setAutoExtract(nextAutoExtract);
    localStorage.setItem("gamelib-last-auto-extract", String(nextAutoExtract));
    if (!resolverSession) return;
    try {
      await invoke("resolver_set_session_auto_extract", {
        sessionId: resolverSession.sessionId,
        autoExtract: nextAutoExtract,
      });
    } catch (err) {
      console.error("Failed to update resolver extraction option:", err);
      showToast(String(err), "error");
    }
  }, [resolverSession, showToast]);

  // Stable form for the memoized DetailPanel (see handleSortChange above).
  const handleAutoExtractValue = useCallback(
    (value: boolean) => {
      void handleAutoExtractChange(value);
    },
    [handleAutoExtractChange],
  );

  const handleOpenPage = useCallback(
    async (targetUrl?: string) => {
      const url = targetUrl || selectedWebUrl || selectedMatch?.detailUrl;
      if (!url) return;
      try {
        await openUrl(url);
        showToast(t("downloadModal.openedInDefaultBrowser"), "info");
      } catch (err) {
        console.error("[DownloadModal] open page failed:", err);
        showToast(String(err), "error");
      }
    },
    [selectedWebUrl, selectedMatch, showToast, t],
  );

  const handleOpenBrowserResolver = useCallback(
    async (targetUrl?: string) => {
      if (
        batchRunning ||
        step === "starting" ||
        step === "fetching_metadata" ||
        step === "file_selection"
      ) return;
      const urlToOpen =
        targetUrl ||
        selectedMatch?.browserUrl ||
        selectedWebUrl ||
        (selectedMatch ? resolveSourceUri(selectedMatch, selectedMirrorIndex) : null) ||
        selectedMatch?.detailUrl;
      if (!urlToOpen || resolverOpeningRef.current) return;
      resolverOpeningRef.current = true;

      try {
        const res = await invoke<{
          sessionId: string;
          ok: boolean;
          reused?: boolean;
          navigated?: boolean;
          partsCaptured?: number;
          message?: string;
        }>(
          "open_download_resolver",
          {
            url: urlToOpen,
            gameName,
            gameId: gameId ?? null,
            gamePoster: gamePoster ?? null,
            savePath: savePath ?? null,
            autoExtract,
            sourceName: selectedMatch?.sourceName || "Browser Resolver",
            contentFilter: webviewContentFilter,
          },
        );

        if (!res.ok) {
          showToast(t("downloadModal.resolverAlreadyOpen"), "info");
          return;
        }
        if (res.reused && resolverSession?.sessionId === res.sessionId) {
          showToast(t("downloadModal.resolverAlreadyOpen"), "info");
          return;
        }
        setResolverSession({
          sessionId: res.sessionId,
          status: "opening",
          partsCaptured: res.partsCaptured ?? 0,
        });
        showToast(t("downloadModal.resolverOpened"), "info");
      } catch (err) {
        console.error("[DownloadModal] resolver open failed:", err);
        setResolverSession(null);
        showToast(t("downloadModal.resolverError", { error: String(err) }), "error");
      } finally {
        resolverOpeningRef.current = false;
      }
    },
    [
      selectedWebUrl,
      selectedMatch,
      selectedMirrorIndex,
      gameName,
      gameId,
      savePath,
      autoExtract,
      showToast,
      t,
      webviewContentFilter,
      resolverSession,
      batchRunning,
      step,
    ],
  );

  const activateResolverCapture = useCallback((captureId: string | null) => {
    activeResolverCaptureIdRef.current = captureId;
    setActiveResolverCaptureId(captureId);
  }, []);

  const replaceResolverCaptureQueue = useCallback((
    next: Array<{ request: ResolverCaptureConfirmationRequest; capture: ResolverCaptureView }>,
  ) => {
    resolverCaptureQueueRef.current = next;
    setResolverCaptureQueue(next);
  }, []);

  const removeResolverCapture = useCallback((captureId: string) => {
    const next = resolverCaptureQueueRef.current.filter(
      (entry) => entry.capture.id !== captureId,
    );
    if (next.length === resolverCaptureQueueRef.current.length) return;
    replaceResolverCaptureQueue(next);
    if (activeResolverCaptureIdRef.current === captureId) {
      activateResolverCapture(next[0]?.capture.id ?? null);
    }
    if (next.length === 0) {
      setStep((current) => current === "resolver_capture" ? "results" : current);
    }
  }, [activateResolverCapture, replaceResolverCaptureQueue]);

  const finishOperation = useCallback(() => {
    activeTorrentHandoffIdRef.current = null;
    const nextTorrent = torrentHandoffQueueRef.current[0];
    if (nextTorrent) {
      presentTorrentHandoff(nextTorrent);
      return;
    }
    const next = resolverCaptureQueueRef.current[0];
    if (next) {
      activateResolverCapture(next.capture.id);
      setStep("resolver_capture");
      return;
    }
    onClose();
  }, [activateResolverCapture, onClose, presentTorrentHandoff]);

  useEffect(() => {
    let disposed = false;
    const pendingUnlisteners: Array<Promise<() => void>> = [];

    pendingUnlisteners.push(listen<{
      sessionId: string;
      filename?: string;
      partIndex?: number;
      partsCaptured?: number;
    }>("download-intercepted", (event) => {
      if (disposed || event.payload.sessionId !== resolverSessionIdRef.current) return;
      const p = event.payload;
      setResolverSession((prev) => {
        if (!prev || prev.sessionId !== p.sessionId) return prev;
        return {
          ...prev,
          status: "capturing",
          partsCaptured: p.partsCaptured ?? p.partIndex ?? prev.partsCaptured + 1,
        };
      });
      if (p.filename) {
        showToast(t("downloadModal.resolverCaptured", { filename: p.filename }), "success");
      }
    }));

    pendingUnlisteners.push(listen<ResolverCaptureConfirmationRequest>(
      "resolver-capture-confirmation-requested",
      (event) => {
        if (disposed || event.payload.sessionId !== resolverSessionIdRef.current) return;
        const payload = event.payload;
        const existing = resolverCaptureQueueRef.current;
        const next = existing.some((entry) => entry.capture.id === payload.capture.id)
          ? existing.map((entry) => entry.capture.id === payload.capture.id
            ? { request: payload, capture: payload.capture }
            : entry)
          : [...existing, { request: payload, capture: payload.capture }];
        replaceResolverCaptureQueue(next);
        if (!activeResolverCaptureIdRef.current) {
          activateResolverCapture(payload.capture.id);
        }
        setResolverCaptureError(null);
        setResolverSession((prev) => prev ? { ...prev, status: "capturing" } : prev);
        if (!["starting", "fetching_metadata", "file_selection"].includes(stepRef.current)) {
          setStep("resolver_capture");
        }
      },
    ));

    pendingUnlisteners.push(listen<ResolverCaptureListUpdate>(
      "resolver-capture-updated",
      (event) => {
        if (disposed || event.payload.sessionId !== resolverSessionIdRef.current) return;
        if (event.payload.savePath) {
          setSavePath(event.payload.savePath);
          localStorage.setItem("gamelib-last-download-path", event.payload.savePath);
        }
        if (event.payload.autoExtract !== undefined) {
          setAutoExtract(event.payload.autoExtract);
          localStorage.setItem(
            "gamelib-last-auto-extract",
            String(event.payload.autoExtract),
          );
        }
        const next = resolverCaptureQueueRef.current.flatMap((entry) => {
          const capture = event.payload.captures.find(
            (candidate) => candidate.id === entry.capture.id ||
              (entry.capture.groupKey && candidate.groupKey === entry.capture.groupKey),
          );
          const request = {
            ...entry.request,
            savePath: event.payload.savePath ?? entry.request.savePath,
            autoExtract: event.payload.autoExtract ?? entry.request.autoExtract,
          };
          if (capture) return [{ request, capture }];
          return resolverRetryCaptureIdRef.current === entry.capture.id
            ? [{ request, capture: entry.capture }]
            : [];
        });
        replaceResolverCaptureQueue(next);
        if (
          activeResolverCaptureIdRef.current &&
          !next.some((entry) => entry.capture.id === activeResolverCaptureIdRef.current)
        ) {
          activateResolverCapture(next[0]?.capture.id ?? null);
        }
        if (next.length === 0) {
          setStep((current) => current === "resolver_capture" ? "results" : current);
        }
      },
    ));

    pendingUnlisteners.push(listen<ResolverTorrentSelectionRequest>(
      "resolver-torrent-selection-requested",
      (event) => {
        if (disposed || event.payload.sessionId !== resolverSessionIdRef.current) return;
        const payload = event.payload;
        removeResolverCapture(payload.captureId);
        const queued = torrentHandoffQueueRef.current.some(
          (item) => item.captureId === payload.captureId,
        )
          ? torrentHandoffQueueRef.current
          : [...torrentHandoffQueueRef.current, payload];
        torrentHandoffQueueRef.current = queued;
        setTorrentHandoffQueue(queued);
        if (!activeTorrentHandoffIdRef.current) {
          presentTorrentHandoff(payload);
        }
      },
    ));

    pendingUnlisteners.push(listen<{
      sessionId: string;
      partsCaptured?: number;
      cancelled?: boolean;
    }>("resolver-session-ended", (event) => {
      if (disposed || event.payload.sessionId !== resolverSessionIdRef.current) return;
      const p = event.payload;
      setResolverSession(null);
      if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
        invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch((e) =>
          console.error("Failed to clean up resolver torrent after browser close:", e)
        );
        setTempTorrentId(null);
      }
      tempIdReusesExistingRef.current = false;
      replaceResolverCaptureQueue([]);
      activateResolverCapture(null);
      torrentHandoffQueueRef.current.forEach((payload) => {
        invoke("torrent_remove", { id: payload.downloadId, deleteFiles: true }).catch((e) =>
          console.error("Failed to clean up resolver torrent after browser close:", e)
        );
      });
      torrentHandoffQueueRef.current = [];
      setTorrentHandoffQueue([]);
      activeTorrentHandoffIdRef.current = null;
      setBrowserTorrentId(null);
      setBrowserTorrentMatch(null);
      setFetchedFiles(null);
      setFetchMode(null);
      setResolverCaptureError(null);
      setStep((current) =>
        current === "resolver_capture" ||
        current === "file_selection" ||
        current === "fetching_metadata"
          ? "results"
          : current,
      );
      if (p.cancelled && (p.partsCaptured ?? 0) === 0) {
        showToast(t("downloadModal.resolverNoCapture"), "info");
      }
    }));

    return () => {
      disposed = true;
      void Promise.all(pendingUnlisteners).then((stops) => {
        stops.forEach((stop) => stop());
      });
    };
  }, [
    t,
    showToast,
    activateResolverCapture,
    removeResolverCapture,
    replaceResolverCaptureQueue,
    presentTorrentHandoff,
  ]);

  const handleCloseResolver = useCallback(async () => {
    if (!resolverSession) return;
    const { sessionId } = resolverSession;
    try {
      await invoke("close_download_resolver", { sessionId });
    } catch (err) {
      console.error("[DownloadModal] close resolver failed:", err);
    }
  }, [resolverSession]);

  useEffect(() => {
    return () => {
      const sessionId = resolverSessionIdRef.current;
      if (!sessionId || detachedSessionIdsRef.current.has(sessionId)) return;
      void invoke("close_download_resolver", { sessionId }).catch((err) => {
        console.error("[DownloadModal] close owned resolver failed:", err);
      });
    };
  }, []);

  const handleResolverCancel = useCallback(async () => {
    const pending = resolverCaptureRef.current;
    if (!pending || resolverCaptureBusyRef.current) return;
    resolverCaptureBusyRef.current = true;
    setResolverCaptureBusy(true);
    try {
      await invoke("resolver_dismiss_session_capture", {
        sessionId: pending.request.sessionId,
        captureId: pending.capture.id,
      });
      if (resolverCaptureQueueRef.current.some(
        (entry) => entry.capture.id === pending.capture.id,
      )) {
        removeResolverCapture(pending.capture.id);
      }
      setResolverCaptureError(null);
      await invoke("resolver_focus_session", { sessionId: pending.request.sessionId });
    } catch (err) {
      if (resolverCaptureRef.current?.capture.id === pending.capture.id) {
        setResolverCaptureError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      resolverCaptureBusyRef.current = false;
      setResolverCaptureBusy(false);
    }
  }, [removeResolverCapture]);

  const handleResolverConfirm = useCallback(async () => {
    const pending = resolverCaptureRef.current;
    if (!pending || resolverCaptureBusyRef.current) return;
    resolverCaptureBusyRef.current = true;
    setResolverCaptureBusy(true);
    setResolverCaptureError(null);
    try {
      await invoke("resolver_confirm_session_capture", {
        sessionId: pending.request.sessionId,
        captureId: pending.capture.id,
      });
      const isFileCapture =
        pending.capture.kind === "file" || pending.capture.kind === "multipart";
      // File captures finish in the background: detach the resolver
      // session (hidden window keeps staging; progress shows in the
      // downloads popover via the placeholder record) and close — unless
      // a torrent handoff is being presented, whose selection flow owns
      // closing. Torrent/magnet confirms stay for file selection.
      if (isFileCapture && !activeTorrentHandoffIdRef.current) {
        await invoke("resolver_detach_session", {
          sessionId: pending.request.sessionId,
        });
        detachedSessionIdsRef.current.add(pending.request.sessionId);
        showToast(
          t("downloadModal.downloadingDirect", {
            fileName: pending.capture.filename,
            source: pending.capture.host || pending.capture.filename,
          }),
          "success",
        );
        if (torrentHandoffQueueRef.current.length > 0) {
          finishOperation();
        } else {
          onClose();
        }
        return;
      }
      replaceResolverCaptureQueue(resolverCaptureQueueRef.current.map((entry) =>
        entry.capture.id === pending.capture.id
          ? { ...entry, request: { ...entry.request, paused: false, started: false } }
          : entry,
      ));
    } catch (err) {
      if (resolverCaptureRef.current?.capture.id === pending.capture.id) {
        setResolverCaptureError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      resolverCaptureBusyRef.current = false;
      setResolverCaptureBusy(false);
    }
  }, [replaceResolverCaptureQueue, showToast, t, onClose, finishOperation]);

  const handleResolverRetry = useCallback(async () => {
    const pending = resolverCaptureRef.current;
    if (!pending || resolverCaptureBusyRef.current) return;
    const matchesPending = (candidate: ResolverCaptureView) =>
      candidate.id === pending.capture.id ||
      (pending.capture.groupKey && candidate.groupKey === pending.capture.groupKey);
    resolverCaptureBusyRef.current = true;
    resolverRetryCaptureIdRef.current = pending.capture.id;
    setResolverCaptureBusy(true);
    setResolverCaptureError(null);
    try {
      const capture = await invoke<ResolverCaptureView | null>(
        "resolver_retry_session_capture",
        { sessionId: pending.request.sessionId, captureId: pending.capture.id },
      );
      const current = resolverCaptureRef.current?.capture;
      if (!current || !matchesPending(current)) return;
      if (!capture) {
        setResolverCaptureError(t("downloadModal.resolverNotRetryable"));
        return;
      }
      const next = resolverCaptureQueueRef.current.map((entry) =>
        matchesPending(entry.capture)
          ? {
              request: { ...entry.request, capture, paused: false, started: false },
              capture,
            }
          : entry,
      );
      replaceResolverCaptureQueue(next);
      activateResolverCapture(capture.id);
    } catch (err) {
      const current = resolverCaptureRef.current?.capture;
      if (current && matchesPending(current)) {
        setResolverCaptureError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      resolverRetryCaptureIdRef.current = null;
      resolverCaptureBusyRef.current = false;
      setResolverCaptureBusy(false);
    }
  }, [activateResolverCapture, replaceResolverCaptureQueue, t]);

  const handleResolverChangeFolder = useCallback(async () => {
    const pending = resolverCaptureRef.current;
    if (!pending || resolverCaptureBusyRef.current) return;
    resolverCaptureBusyRef.current = true;
    setResolverCaptureBusy(true);
    setResolverCaptureError(null);
    try {
      const nextPath = await invoke<string>("resolver_set_session_save_path", {
        sessionId: pending.request.sessionId,
      });
      replaceResolverCaptureQueue(resolverCaptureQueueRef.current.map((entry) =>
        entry.request.sessionId === pending.request.sessionId
          ? { ...entry, request: { ...entry.request, savePath: nextPath } }
          : entry,
      ));
      setSavePath(nextPath);
      localStorage.setItem("gamelib-last-download-path", nextPath);
    } catch (err) {
      setResolverCaptureError(err instanceof Error ? err.message : String(err));
    } finally {
      resolverCaptureBusyRef.current = false;
      setResolverCaptureBusy(false);
    }
  }, [replaceResolverCaptureQueue]);

  const handleResolverToggleAutoExtract = useCallback(async () => {
    const pending = resolverCaptureRef.current;
    if (!pending || resolverCaptureBusyRef.current) return;
    const nextAutoExtract = !pending.request.autoExtract;
    resolverCaptureBusyRef.current = true;
    setResolverCaptureBusy(true);
    setResolverCaptureError(null);
    try {
      await invoke("resolver_set_session_auto_extract", {
        sessionId: pending.request.sessionId,
        autoExtract: nextAutoExtract,
      });
      replaceResolverCaptureQueue(resolverCaptureQueueRef.current.map((entry) =>
        entry.request.sessionId === pending.request.sessionId
          ? { ...entry, request: { ...entry.request, autoExtract: nextAutoExtract } }
          : entry,
      ));
      setAutoExtract(nextAutoExtract);
      localStorage.setItem("gamelib-last-auto-extract", String(nextAutoExtract));
    } catch (err) {
      setResolverCaptureError(err instanceof Error ? err.message : String(err));
    } finally {
      resolverCaptureBusyRef.current = false;
      setResolverCaptureBusy(false);
    }
  }, [replaceResolverCaptureQueue]);

  const handleResolverDone = useCallback(() => {
    const pending = resolverCaptureRef.current;
    if (!pending || resolverCaptureBusyRef.current) return;
    const hasMore = resolverCaptureQueueRef.current.length > 1;
    removeResolverCapture(pending.capture.id);
    setResolverCaptureError(null);
    if (!hasMore) onClose();
  }, [onClose, removeResolverCapture]);

  const handleResolverSelectCapture = useCallback((captureId: string) => {
    if (!resolverCaptureQueueRef.current.some((entry) => entry.capture.id === captureId)) return;
    activateResolverCapture(captureId);
    setResolverCaptureError(null);
    setStep("resolver_capture");
  }, [activateResolverCapture]);

  const handleResolverShowInFolder = useCallback(async () => {
    const pending = resolverCaptureRef.current;
    if (!pending) return;
    try {
      await invoke("open_folder", { path: pending.request.savePath });
    } catch (err) {
      setResolverCaptureError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleBackToResolver = useCallback(async () => {
    const sessionId = resolverSessionIdRef.current;
    if (!sessionId) return;
    try {
      await invoke("resolver_focus_session", { sessionId });
    } catch (err) {
      console.error("[DownloadModal] focus resolver failed:", err);
    }
  }, []);

  const handleStart = useCallback(async () => {
    if (
      step === "starting" ||
      step === "fetching_metadata" ||
      resolverSession ||
      resolverCaptureQueueRef.current.length > 0
    ) return;
    cancelledRef.current = false;
    startAttemptedRef.current = true;
    setMetadataTimedOut(false);
    setNeedsBrowserHint(false);
    if (!selectedMatch) {
      setError(t("downloadModal.pickResult"));
      return;
    }
    const match = selectedMatch;
    const sourceUri = resolveSourceUri(match, selectedMirrorIndex);
    const webUrl = webUrlFor(match);
    // A browserUrl is an explicit statement that the source needs a real
    // browser session (Turnstile, countdown, interstitial). Prefer it over a
    // gated endpoint that merely happens to be stored in torrentUrl.
    if (match.browserUrl) {
      setError(null);
      await handleOpenBrowserResolver(match.browserUrl);
      return;
    }
    if (!sourceUri && webUrl) {
      setError(null);
      await handleOpenPage(webUrl);
      return;
    }
    if (!savePath) {
      setError(t("downloadModal.chooseSave"));
      return;
    }
    if (!sourceUri) {
      setError(t("downloadModal.noLink"));
      return;
    }
    // Low disk space: ask before starting (refs mirror the SavePathPicker
    // probe so this callback's deps don't churn on every probe result).
    if (diskLowRef.current && !diskBypassRef.current) {
      setDiskConfirmOpen(true);
      return;
    }
    setError(null);
    try {
      const { isDirect, isMagnet } = classifyUri(sourceUri, match.torrentUrl);
      const debridActive = useDebrid && debridConfigured;

      if (isDirect) {
        if (browserOnlyHoster(sourceUri)) {
          // A plugin may have supplied the exact challenge page for this
          // host; opening it in the resolver is more useful than just
          // showing a "needs browser" error the user has to act on.
          if (match.browserUrl) {
            setError(null);
            await handleOpenBrowserResolver(match.browserUrl);
            return;
          }
          setNeedsBrowserHint(true);
          setError(t("downloadModal.resolverNeedsBrowser"));
          setStep("results");
          return;
        }
        setStep("starting");
        const targetFileName = directFileName(match, sourceUri);
        const fullSavePath = `${finalSavePath}/${targetFileName}`.replace(/\\/g, "/");

        try {
          await addDirectDownload(
            sourceUri,
            fullSavePath,
            gameId ?? null,
            match.sourceName,
            autoExtract,
            match.uris,
            debridActive,
            match.referer ?? null,
            gamePoster ?? null,
            postActions,
            match.checksums ?? null,
          );
        } catch (directErr) {
          if (hosterNeedsBrowser(sourceUri)) {
            setNeedsBrowserHint(true);
            setError(t("downloadModal.resolverNeedsBrowser"));
            setStep("results");
            return;
          }
          throw directErr;
        }
        showToast(
          t("downloadModal.downloadingDirect", { fileName: targetFileName, source: match.sourceName }),
          "success",
        );
        finishOperation();
        return;
      }

      if (debridActive && isMagnet) {
        setStep("starting");
        await addDebridDownload(sourceUri, finalSavePath, gameId ?? null, match.sourceName, autoExtract, gamePoster ?? null, null, postActions);
        showToast(
          t("downloadModal.downloadingDebrid", { title: match.title, source: match.sourceName }),
          "success",
        );
        finishOperation();
        return;
      }

      if (chooseFiles) {
        setStep("fetching_metadata");
        let newDl;
        try {
          const knownIds = currentKnownIds();
          newDl = await addDownload(sourceUri, finalSavePath, gameId ?? null, match.sourceName, autoExtract, true, match.referer ?? null, gamePoster ?? null, null);
          tempIdReusesExistingRef.current = knownIds.has(newDl.id);
        } catch (addErr) {
          if (cancelledRef.current) return;
          console.error("[DownloadModal] list-only add failed:", addErr);
          setError(t("downloadModal.couldNotStart", { error: String(addErr) }));
          setStep("results");
          return;
        }
        if (cancelledRef.current) {
          if (!tempIdReusesExistingRef.current) {
            invoke("torrent_remove", { id: newDl.id, deleteFiles: true }).catch((e) =>
              console.error("Failed to clean up cancelled temporary torrent:", e)
            );
          }
          return;
        }
        setTempTorrentId(newDl.id);
      } else {
        setStep("starting");
        await addDownload(sourceUri, finalSavePath, gameId ?? null, match.sourceName, autoExtract, false, match.referer ?? null, gamePoster ?? null, postActions);
        showToast(
          t("downloadModal.downloadingFrom", { title: match.title, source: match.sourceName }),
          "success",
        );
        finishOperation();
      }
    } catch (err) {
      if (cancelledRef.current) return;
      console.error("[DownloadModal] download failed:", err);
      setError(String(err));
      setStep("results");
    }
  }, [
    savePath,
    selectedMatch,
    selectedMirrorIndex,
    addDownload,
    addDirectDownload,
    addDebridDownload,
    finalSavePath,
    gameId,
    gamePoster,
    showToast,
    resolverSession,
    finishOperation,
    chooseFiles,
    autoExtract,
    useDebrid,
    debridConfigured,
    handleOpenPage,
    handleOpenBrowserResolver,
    step,
    t,
    currentKnownIds,
    postActions,
  ]);

  const handleFetchFiles = useCallback(async () => {
    if (
      step === "starting" ||
      step === "fetching_metadata" ||
      step === "file_selection" ||
      resolverSession ||
      resolverCaptureQueueRef.current.length > 0
    ) return;
    if (!selectedMatch) {
      setError(t("downloadModal.pickResult"));
      return;
    }
    if (!savePath) {
      setError(t("downloadModal.chooseSave"));
      return;
    }
    const sourceUri = resolveSourceUri(selectedMatch, selectedMirrorIndex);
    if (!sourceUri) {
      setError(t("downloadModal.noLink"));
      return;
    }
    cancelledRef.current = false;
    startAttemptedRef.current = true;
    setError(null);
    setMetadataTimedOut(false);

    const { isMagnet, isTorrentFile } = classifyUri(sourceUri, selectedMatch.torrentUrl);
    const debridActive =
      useDebrid && debridConfigured && debridProvider !== "none" && !!debridApiKey;

    const showListing = (files: { name: string; size: number }[]) => {
      if (cancelledRef.current) return;
      setFetchedFiles(files);
      setSelectedFiles(new Set(files.map((_, i) => i)));
      setStep("file_selection");
    };

    if (isTorrentFile) {
      setStep("fetching_metadata");
      setFetchMode("p2p");
      try {
        const files = await invoke<{ name: string; size: number }[]>("torrent_list_files", {
          uri: sourceUri,
          referer: selectedMatch.referer ?? null,
        });
        showListing(files);
      } catch (err) {
        if (cancelledRef.current) return;
        console.error("[DownloadModal] torrent file list failed:", err);
        setError(String(err));
        setStep("results");
      }
      return;
    }

    if (isMagnet && debridActive) {
      setStep("fetching_metadata");
      setFetchMode("debrid");
      try {
        const res = await invoke<{ files: { name: string; size: number }[] }>(
          "debrid_list_files",
          {
            provider: debridProvider,
            apikey: debridApiKey,
            magnet: sourceUri,
          },
        );
        showListing(res.files);
      } catch (err) {
        if (cancelledRef.current) return;
        console.error("[DownloadModal] debrid file list failed:", err);
        setError(String(err));
        setStep("results");
      }
      return;
    }

    if (isMagnet || isTorrentFile) {
      setStep("fetching_metadata");
      setFetchMode("p2p");
      try {
        const knownIds = currentKnownIds();
        const dl = await addDownload(
          sourceUri,
          finalSavePath,
          gameId ?? null,
          selectedMatch.sourceName,
          autoExtract,
          true,
          selectedMatch.referer ?? null,
          gamePoster ?? null,
        );
        if (cancelledRef.current) {
          if (!tempIdReusesExistingRef.current && !knownIds.has(dl.id)) {
            invoke("torrent_remove", { id: dl.id, deleteFiles: true }).catch((e) =>
              console.error("Failed to clean up cancelled temporary torrent:", e),
            );
          }
          return;
        }
        tempIdReusesExistingRef.current = knownIds.has(dl.id);
        setTempTorrentId(dl.id);
      } catch (addErr) {
        if (cancelledRef.current) return;
        console.error("[DownloadModal] list-only add failed:", addErr);
        setError(t("downloadModal.couldNotStart", { error: String(addErr) }));
        setStep("results");
      }
      return;
    }

    setError(t("downloadModal.noLink"));
  }, [
    step,
    selectedMatch,
    savePath,
    selectedMirrorIndex,
    useDebrid,
    debridConfigured,
    debridProvider,
    debridApiKey,
    finalSavePath,
    gameId,
    gamePoster,
    autoExtract,
    addDownload,
    resolverSession,
    t,
    currentKnownIds,
  ]);

  const handleConfirmFileSelection = useCallback(async () => {
    if (!selectedMatch) return;
    if (selectedFiles.size === 0) {
      setError(t("downloadModal.fileSelectRequired"));
      return;
    }
    const sourceUri = resolveSourceUri(selectedMatch, selectedMirrorIndex);
    if (!sourceUri) {
      setError(t("downloadModal.noLink"));
      return;
    }
    cancelledRef.current = false;
    setError(null);
    setStep("starting");
    // The temp-torrent handle is detached before `startSelectedDownload`
    // (so an unmount mid-start cannot delete the launching download). If
    // that start fails, the catch below re-attaches it — otherwise the
    // file list (which reads through `tempTorrentId` for live listings)
    // comes back empty and the orphaned list-only torrent leaks.
    let startedTempId: string | null = null;
    let startedTempReused = false;
    try {
      if (fetchMode === "debrid") {
        await addDebridDownload(
          sourceUri,
          finalSavePath,
          gameId ?? null,
          selectedMatch.sourceName,
          autoExtract,
          gamePoster ?? null,
          Array.from(selectedFiles),
          postActions,
        );
        showToast(t("downloadModal.startedWithFileSelection"), "success");
        finishOperation();
        return;
      }
      let activeId = tempTorrentId;
      if (!activeId) {
        // Snapshot the known ids before the add (as the other list-only
        // paths do): after `addDownload` resolves, the optimistic merge
        // may already have published `dl.id`, so a post-await membership
        // test cannot tell a reused download from a fresh temp.
        const knownBeforeAdd = currentKnownIds();
        const dl = await addDownload(
          sourceUri,
          finalSavePath,
          gameId ?? null,
          selectedMatch.sourceName,
          autoExtract,
          true,
          selectedMatch.referer ?? null,
          gamePoster ?? null,
          null,
        );
        if (cancelledRef.current) {
          if (!knownBeforeAdd.has(dl.id)) {
            invoke("torrent_remove", { id: dl.id, deleteFiles: true }).catch((e) =>
              console.error("Failed to clean up cancelled temporary torrent:", e),
            );
          }
          return;
        }
        activeId = dl.id;
        tempIdReusesExistingRef.current = knownBeforeAdd.has(dl.id);
        setTempTorrentId(activeId);
      }
      startedTempId = activeId;
      startedTempReused = tempIdReusesExistingRef.current;
      tempIdReusesExistingRef.current = false;
      setTempTorrentId(null);
      await startSelectedDownload(activeId, Array.from(selectedFiles), autoExtract, postActions);
      showToast(t("downloadModal.startedWithFileSelection"), "success");
      finishOperation();
    } catch (err) {
      if (cancelledRef.current) return;
      console.error("[DownloadModal] file-selection download failed:", err);
      setError(String(err));
      // Re-attach the detached temp handle (see `startedTempId`): the
      // listing is read through it, and the unmount cleanup must still be
      // able to remove the list-only torrent if the user backs out.
      if (startedTempId) {
        tempIdReusesExistingRef.current = startedTempReused;
        setTempTorrentId(startedTempId);
      }
      setStep("file_selection");
    }
  }, [
    selectedMatch,
    selectedMirrorIndex,
    selectedFiles,
    fetchMode,
    tempTorrentId,
    finalSavePath,
    gameId,
    gamePoster,
    autoExtract,
    addDownload,
    addDebridDownload,
    startSelectedDownload,
    showToast,
    finishOperation,
    t,
    currentKnownIds,
    postActions,
  ]);

  useEffect(() => {
    if (startAttemptedRef.current) {
      setError(null);
      setNeedsBrowserHint(false);
    }
  }, [selectedId, savePath]);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
        invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch((e) =>
          console.error("Failed to clean up temporary torrent on unmount:", e)
        );
      }
      torrentHandoffQueueRef.current.forEach((payload) => {
        invoke("torrent_remove", { id: payload.downloadId, deleteFiles: true }).catch((e) =>
          console.error("Failed to clean up queued resolver torrent on unmount:", e)
        );
      });
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && step !== "starting") {
        if (step === "fetching_metadata" || step === "file_selection") {
          cancelFileListing();
        } else {
          handleCloseAttempt();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [step, handleCloseAttempt, cancelFileListing]);

  // Focus containment, mirroring DetailDrawer: move focus into the dialog on
  // open, trap Tab inside it, lock body scroll, and restore focus to the
  // opener on close. Nested dialogs (confirm/compare) keep their own traps
  // while open, so the trap yields to them.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => dialog.focus({ preventScroll: true }), 40);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || nestedDialogOpenRef.current) return;
      const nodes = Array.from(
        dialog.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE),
      ).filter((node) => node.offsetParent !== null || node === document.activeElement);
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (step !== "results" && step !== "starting") return;
    if (visibleResultIds.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
      if (e.key === "Enter") {
        if (step === "results" && selectedId != null) {
          const target = e.target as HTMLElement | null;
          const isInteractive = !!target?.closest("input, select, textarea, button, a");
          const isResultCard = !!target?.closest(".dl-result-card, .dl-result-row");
          if (isResultCard && !isInteractive) handleStart();
        }
        return;
      }
      // Native controls (version/mirror pickers, footer and inspector
      // buttons) own their arrow keys; only arrows aimed at the results
      // list — or nowhere in particular — move the row selection.
      const target = e.target as HTMLElement | null;
      const inResults = target?.closest(".dl-results-scrollable-list");
      if (!inResults && target?.closest("input, select, textarea, button, a")) return;
      e.preventDefault();
      setSelectedId((prevId) => {
        const baseIdx = visibleResultIds.findIndex((id) => id === prevId);
        const base = baseIdx < 0 ? -1 : baseIdx;
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const next = Math.min(
          visibleResultIds.length - 1,
          Math.max(0, base + delta),
        );
        const nextId = visibleResultIds[next];
        const cards = resultsListRef.current?.querySelectorAll<HTMLElement>(
          ".dl-result-card",
        );
        const el = cards
          ? Array.from(cards).find((card) => card.dataset.dlMatchId === nextId)
          : undefined;
        el?.scrollIntoView({ block: "nearest" });
        el?.focus({ preventScroll: true });
        return nextId;
      });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [step, visibleResultIds, selectedId, handleStart]);

  // The sequence banner's elapsed counter starts at 0 and advances after a
  // full second (deferred first tick); it stops while the window is hidden.
  useDeferredVisibleInterval(
    () => setElapsedSec((s) => s + 1),
    1000,
    step === "starting",
  );
  useEffect(() => {
    if (step !== "starting") setElapsedSec(0);
  }, [step]);

  const targetGame = useMemo(() => {
    if (gameId) return games.find((g) => g.id === gameId);
    return games.find((g) => g.name.toLowerCase() === gameName.toLowerCase());
  }, [games, gameId, gameName]);

  // Match by stable identity (library game id, info hash, game name), not by
  // an exact release-title comparison.
  const downloadedIndex = useMemo(
    () =>
      buildDownloadedIndex(completedDownloads, {
        gameId: targetGame?.id ?? gameId ?? null,
        gameName,
      }),
    [completedDownloads, targetGame, gameId, gameName],
  );

  const isDownloaded = useCallback<IsDownloaded>(
    (match) => downloadedIndex.has(match),
    [downloadedIndex],
  );

  const queueDownloads = useMemo(
    () => [...activeDownloads, ...completedDownloads],
    [activeDownloads, completedDownloads],
  );

  const statusChip = useMemo(() => {
    switch (step) {
      case "checking":
        return { label: t("downloadModal.stepSearching"), tone: "muted" as const };
      case "results":
        return { label: t("downloadModal.stepReady"), tone: "success" as const };
      case "starting":
        return { label: t("downloadModal.stepStarting"), tone: "accent" as const };
      case "fetching_metadata":
        return { label: t("downloadModal.stepPreparing"), tone: "accent" as const };
      case "file_selection":
        return { label: t("downloadModal.stepSelectFiles"), tone: "accent" as const };
      case "resolver_capture": {
        const phase = resolverCapture
          ? resolverCapturePhase(resolverCapture.capture, resolverCapture.request)
          : "awaiting-confirmation";
        if (phase === "imported") {
          return { label: t("downloadModal.resolverCompleteTitle"), tone: "success" as const };
        }
        if (phase === "failed") {
          return { label: t("downloadModal.resolverFailedTitle"), tone: "danger" as const };
        }
        if (phase === "importing") {
          return { label: t("downloadModal.resolverImporting"), tone: "accent" as const };
        }
        if (phase === "downloading") {
          return { label: t("downloadModal.resolverDownloadingTitle"), tone: "accent" as const };
        }
        return {
          label: resolverCapture?.capture.kind === "magnet" ||
            resolverCapture?.capture.kind === "torrent"
            ? t("downloadModal.resolverTorrentConfirmTitle")
            : t("downloadModal.resolverFileConfirmTitle"),
          tone: "accent" as const,
        };
      }
      case "error":
        return { label: t("downloadModal.stepError"), tone: "danger" as const };
    }
  }, [step, resolverCapture, t]);

  const showResultsUI = step === "results" || step === "starting";
  const filesFetching = step === "fetching_metadata";
  const rawGameCover = targetGame?.coverArtUrl || targetGame?.iconUrl || gamePoster;
  // Header avatar + blurred glow only; the thumb variant is plenty sharp.
  const gameCover = thumbVariantUrl(rawGameCover) ?? rawGameCover;

  const hasActiveFilters =
    sourceFilter !== "all" ||
    groupFilter !== "all" ||
    platformFilter !== "all" ||
    typeFilter !== "all" ||
    updatesOnly ||
    directOnly ||
    Boolean(searchQuery.trim());

  // ── Compare handlers ──────────────────────────────────────────────
  const compareIdSet = useMemo(() => new Set(compareIds), [compareIds]);
  const compareMatches = useMemo(
    () =>
      compareIds
        .map((id) => matches.find((m) => m.id === id))
        .filter((m): m is DisplayMatch => Boolean(m)),
    [compareIds, matches],
  );
  const handleToggleCompare = useCallback(
    (id: string) => {
      setCompareIds((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        if (prev.length >= MAX_COMPARE) {
          showToast(t("downloadModal.compareHint"), "info");
          return prev;
        }
        return [...prev, id];
      });
    },
    [showToast, t],
  );

  // ── Batch handlers ────────────────────────────────────────────────
  const batchMatches = useMemo(
    () =>
      Array.from(batchSelected)
        .map((id) => matches.find((m) => m.id === id))
        .filter((m): m is DisplayMatch => Boolean(m)),
    [batchSelected, matches],
  );

  const handleToggleBatch = useCallback((id: string) => {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleBatchMode = useCallback(() => {
    setBatchMode((prev) => {
      if (prev) setBatchSelected(new Set());
      return !prev;
    });
  }, []);

  const handleBatchDownload = useCallback(async () => {
    if (!savePath || batchMatches.length === 0) return;
    setBatchConfirmOpen(false);
    setBatchRunning(true);
    let ok = 0;
    let failed = 0;
    let current = 0;
    for (const match of batchMatches) {
      current += 1;
      setBatchProgress({ current, total: batchMatches.length });
      const sourceUri = resolveSourceUri(match, 0);
      if (!sourceUri) {
        failed += 1;
        continue;
      }
      try {
        const { isDirect, isMagnet, isTorrentFile } = classifyUri(sourceUri, match.torrentUrl);
        const debridActive = useDebrid && debridConfigured;
        if (isDirect) {
          const targetFileName = directFileName(match, sourceUri);
          const fullSavePath = `${finalSavePath}/${targetFileName}`.replace(/\\/g, "/");
          await addDirectDownload(
            sourceUri,
            fullSavePath,
            gameId ?? null,
            match.sourceName,
            autoExtract,
            match.uris,
            debridActive,
            match.referer ?? null,
            gamePoster ?? null,
            postActions,
            match.checksums ?? null,
          );
        } else if (isMagnet && debridActive) {
          await addDebridDownload(
            sourceUri,
            finalSavePath,
            gameId ?? null,
            match.sourceName,
            autoExtract,
            gamePoster ?? null,
            null,
            postActions,
          );
        } else if (isMagnet || isTorrentFile) {
          await addDownload(
            sourceUri,
            finalSavePath,
            gameId ?? null,
            match.sourceName,
            autoExtract,
            false,
            match.referer ?? null,
            gamePoster ?? null,
            postActions,
          );
        } else {
          failed += 1;
          continue;
        }
        ok += 1;
      } catch (err) {
        console.error("[DownloadModal] batch item failed:", err);
        failed += 1;
      }
    }
    setBatchRunning(false);
    setBatchProgress(null);
    setBatchSelected(new Set());
    if (failed === 0) {
      showToast(t("downloadModal.batchDone", { count: ok }), "success");
    } else {
      showToast(t("downloadModal.batchPartial", { ok, failed }), "error");
    }
    if (ok > 0) onClose();
  }, [
    savePath,
    batchMatches,
    useDebrid,
    debridConfigured,
    finalSavePath,
    gameId,
    gamePoster,
    autoExtract,
    addDirectDownload,
    addDebridDownload,
    addDownload,
    showToast,
    onClose,
    t,
    postActions,
  ]);

  return createPortal(
    <>
      <div
        className="modal-backdrop dl-modal-backdrop dlm-backdrop"
        onMouseDown={() => {
          if (step !== "starting" && !batchRunning) {
            handleCloseAttempt();
          }
        }}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="modal dl-modal dlm"
          onMouseDown={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label={t("downloadButton.download")}
        >
          {gameCover && (
            <div
              className="dl-modal-backdrop-glow"
              style={{ backgroundImage: `url(${gameCover})` }}
              aria-hidden
            />
          )}

          <DownloadHeader
            gameName={gameName}
            gameCover={gameCover}
            statusChip={statusChip}
            resultCount={matches.length}
            sourceCount={sourceNavCount}
            subtitle={t("downloadModal.availableDownloads")}
            searchProgress={
              searchProgress && !searchProgress.isDone
                ? { completed: searchProgress.completed, total: searchProgress.total }
                : null
            }
            onClose={handleCloseAttempt}
          />

          <div className={`dl-modal-body${step === "resolver_capture" ? " dl-modal-body--resolver" : ""}`}>
            {step !== "resolver_capture" && (
              <OwnershipBanner
                ownership={ownership}
                step={step}
                gameName={gameName}
                steamAppId={steamAppId}
                onOpenStore={(url) => {
                  void openUrl(url);
                }}
              />
            )}

            {showResultsUI && <ConfidenceWarning matches={matches} gameName={gameName} />}

            {showResultsUI && failedSources.length > 0 && !failedDismissed && (
              <div className="dl-failed-strip" role="alert">
                <AlertTriangle size={15} aria-hidden />
                <div className="dl-failed-strip-body">
                  <span className="dl-failed-strip-title">
                    {t("downloadModal.failedSourcesTitle", {
                      count: failedSources.length,
                      plural: failedSources.length !== 1 ? "sources" : "source",
                    })}
                    {" — "}
                    {failedSources.map((failure) => failure.sourceName).join(", ")}
                  </span>
                  <span className="dl-failed-strip-hint">
                    {t("downloadModal.failedSourcesHint")}
                  </span>
                </div>
                <Button variant="secondary" size="sm" onClick={() => runSearch()}>
                  {t("downloadModal.tryAgain")}
                </Button>
                <button
                  type="button"
                  className="dl-failed-strip-dismiss"
                  onClick={() => setFailedDismissed(true)}
                  aria-label={t("common.close")}
                  title={t("common.close")}
                >
                  <X size={14} aria-hidden />
                </button>
              </div>
            )}

            {step === "checking" && (
              <CheckingState searchProgress={searchProgress} onCancel={cancelSearch} />
            )}

            {step === "error" && <ErrorState error={error} onRetry={() => runSearch()} />}

            {step === "resolver_capture" && resolverCapture && (
              <ResolverCapturePanel
                request={resolverCapture.request}
                capture={resolverCapture.capture}
                queue={resolverCaptureQueue.map((entry) => entry.capture)}
                activeCaptureId={resolverCapture.capture.id}
                onSelectCapture={handleResolverSelectCapture}
                commandError={resolverCaptureError}
                busy={resolverCaptureBusy}
                onChangeFolder={() => void handleResolverChangeFolder()}
                onToggleAutoExtract={() => void handleResolverToggleAutoExtract()}
              />
            )}

            {showResultsUI && (
              <>
                <SourceNavigator
                  entries={sourceNavEntries}
                  activeSource={sourceFilter}
                  onSelect={(id) => handleFiltersChange({ sourceFilter: id })}
                  totalCount={matches.length}
                  ariaLabel={t("downloadModal.sourceRailAria")}
                />

                <div className="dl-compact-view-switch" role="tablist">
                  <button
                    type="button"
                    className={`dl-compact-switch-btn${compactTab === "results" ? " active" : ""}`}
                    onClick={() => setCompactTab("results")}
                    role="tab"
                    aria-selected={compactTab === "results"}
                  >
                    {t("downloadModal.sourceResults", {
                      count: matches.length,
                      s: matches.length !== 1 ? "s" : "",
                    })}
                  </button>
                  <button
                    type="button"
                    className={`dl-compact-switch-btn${compactTab === "details" ? " active" : ""}`}
                    onClick={() => setCompactTab("details")}
                    role="tab"
                    aria-selected={compactTab === "details"}
                  >
                    {t("downloadModal.configHeader")}
                  </button>
                </div>

                <div className="dl-results-split-layout">
                  <div
                    className={`dl-results-pane${compactTab !== "results" ? " compact-hidden" : ""}`}
                    ref={resultsListRef}
                  >
                    {matches.length > 0 && (
                      <>
                      {selectedMatch && (
                        <div className="dl-compact-summary" title={finalSavePath}>
                          <span>{selectedMatch.sourceName}</span>
                          <span aria-hidden>·</span>
                          <span>{selectedMatch.fileSize}</span>
                          <span aria-hidden>·</span>
                          <span>{finalSavePath}</span>
                        </div>
                      )}
                      <DownloadToolbar
                        filters={filters}
                        onChange={handleFiltersChange}
                        onClearFilters={handleClearFilters}
                        sourceFilterOptions={sourceFilterOptions}
                        groupOptions={availableGroups}
                        platformValues={platformValues}
                        compareCount={compareMatches.length}
                        onOpenCompare={() => setCompareOpen(true)}
                        installedVersion={installedVersion}
                        newerCount={newerCount}
                        shownCount={sortedMatches.length}
                        totalCount={matches.length}
                        presets={presets}
                        activePresetId={activePresetId}
                        onApplyPreset={handleApplyPreset}
                        onSavePreset={handleSavePreset}
                        onDeletePreset={deletePreset}
                        batchMode={batchMode}
                        onToggleBatchMode={handleToggleBatchMode}
                        selectedCount={batchSelected.size}
                        cacheAvailable={cacheFilterAvailable}
                        backendQuery={backendQuery}
                        onBackendQueryChange={setBackendQuery}
                        onBackendQuerySubmit={() => runSearch(backendQuery)}
                      />
                      </>
                    )}
                    {sourcesNotice && matches.length === 0 ? (
                      <EmptyState kind="no-sources" onRetry={() => runSearch()} />
                    ) : (
                    <ResultsPane
                      matches={sortedMatches}
                      selectedId={selectedId}
                      onSelect={handleSelectResult}
                      sortBy={filters.sortBy}
                      onSortChange={handleSortChange}
                      isDownloaded={isDownloaded}
                      installedVersion={installedVersion}
                      highlightQuery={parsedQuery}
                      reliabilityFor={reliability.get}
                      recommendedId={recommendedId}
                      batchMode={batchMode}
                      batchSelected={batchSelected}
                      onToggleBatch={handleToggleBatch}
                      compareIds={compareIdSet}
                      onToggleCompare={handleToggleCompare}
                      totalRawMatchesCount={matches.length}
                      searchProgress={searchProgress}
                      hasActiveFilters={hasActiveFilters}
                      onClearFilters={handleClearFilters}
                      weakCount={weakCount}
                      hiddenWeakCount={hiddenWeakCount}
                      showWeakMatches={showWeakMatches}
                      onToggleWeak={handleToggleWeak}
                      cacheStatuses={rowCacheStatuses}
                      onRetrySearch={handleRetrySearch}
                      groups={sourceGroups}
                      expandedGroups={expandedSourceGroups}
                      onToggleGroup={handleToggleSourceGroup}
                    />
                    )}
                  </div>

                  <div
                    className={`dl-detail-column${compactTab !== "details" ? " compact-hidden" : ""}`}
                  >
                    <DetailPanel
                      match={selectedMatch}
                      selectedMirrorIndex={selectedMirrorIndex}
                      onSelectMirror={setSelectedMirrorIndex}
                      installedVersion={installedVersion}
                      isDownloaded={isDownloaded}
                      savePath={savePath}
                      gameName={gameName}
                      onPickPath={handlePickSavePath}
                      createSubfolder={createSubfolder}
                      onToggleSubfolder={setCreateSubfolder}
                      requiredBytes={requiredBytes}
                      autoExtract={autoExtract}
                      onAutoExtract={handleAutoExtractValue}
                      chooseFiles={chooseFiles}
                      onChooseFiles={setChooseFiles}
                      onSelectFiles={handleFetchFiles}
                      isFetchingFiles={filesFetching}
                      useDebrid={useDebrid}
                      onUseDebrid={setUseDebrid}
                      debridConfigured={debridConfigured}
                      cacheStatus={selectedCacheStatus}
                      onOpenPage={handleOpenPage}
                      onOpenBrowserResolver={handleOpenBrowserResolver}
                      resolverActive={!!resolverSession}
                      resolverPartsCaptured={resolverSession?.partsCaptured ?? 0}
                      variants={selectedVariants}
                      selectedVariantId={selectedId}
                      onSelectVariant={setSelectedId}
                      variantsDisabled={
                        step !== "results" ||
                        batchRunning ||
                        Boolean(resolverSession)
                      }
                      recommended={
                        selectedMatch ? selectedMatch.id === recommendedId : false
                      }
                      postActions={postActions}
                      onPostActionsChange={setPostActions}
                      onOpenDebridSettings={() =>
                        navigate("/settings/downloads?section=downloads-debrid")
                      }
                      onDiskStateChange={handleDiskStateChange}
                    />
                    <QueuePreview
                      downloads={queueDownloads}
                      onOpenDownload={(id) => {
                        void id;
                        onClose();
                        navigate("/downloads");
                      }}
                      onPauseDownload={pauseDownload}
                      onResumeDownload={resumeDownload}
                    />
                  </div>
                </div>
              </>
            )}

            {error && step === "results" && (
              <div className="dl-inline-error-banner" role="alert">
                <div className="dl-inline-error-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                </div>
                <div className="dl-inline-error-body">
                  <p className="dl-inline-error-msg">{error}</p>
                </div>
                <div className="dl-inline-error-actions">
                  {needsBrowserHint && (
                    <Button variant="primary" size="sm" onClick={() => handleOpenBrowserResolver()}>
                      {t("downloadModal.resolverOpen")}
                    </Button>
                  )}
                  {metadataTimedOut && (
                    <Button variant="secondary" size="sm" onClick={() => handleStart()}>
                      {t("downloadModal.tryAgain")}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {step === "fetching_metadata" && (() => {
              const live = activeDownloads.find((d) => d.id === tempTorrentId);
              return (
                <FetchingMetadataState
                  variant={tempTorrentId ? "swarm" : "fast"}
                  peers={live?.peers ?? 0}
                  seeds={live?.seeds ?? 0}
                  onCancel={cancelFileListing}
                />
              );
            })()}

            {step === "file_selection" && (
              <FileSelection
                files={fetchedFiles ?? activeDownloads.find((d) => d.id === tempTorrentId)?.files ?? []}
                selectedFiles={selectedFiles}
                onChange={setSelectedFiles}
              />
            )}

            {step === "starting" && (() => {
              const liveUri = resolveSourceUri(selectedMatch ?? undefined, selectedMirrorIndex);
              const live = liveUri
                ? activeDownloads.find((d) => d.sourceUri === liveUri)
                : undefined;
              return (
                <StartingStatus
                  match={selectedMatch}
                  elapsedSec={elapsedSec}
                  peers={live?.peers ?? 0}
                  seeds={live?.seeds ?? 0}
                  onCancel={() => setConfirmCancelOpen(true)}
                />
              );
            })()}

            <CompareTray
              matches={compareMatches}
              onRemove={(id) => setCompareIds((prev) => prev.filter((x) => x !== id))}
              onClear={() => setCompareIds([])}
              onOpen={() => setCompareOpen(true)}
            />
          </div>

          {/* Modal Footer */}
          <div className="dl-modal-footer">
            <div className="dl-modal-footer-info">
              {step === "resolver_capture" && resolverCapture ? (
                <span className="dl-footer-count-text" title={resolverCapture.capture.filename}>
                  {resolverCapture.capture.filename}
                </span>
              ) : batchRunning && batchProgress ? (
                <span className="dl-footer-count-text">
                  {t("downloadModal.batchStarting", {
                    current: batchProgress.current,
                    total: batchProgress.total,
                  })}
                </span>
              ) : batchMode ? (
                <span className="dl-footer-count-text">
                  {t("downloadModal.batchSelected", { count: batchSelected.size })}
                </span>
              ) : selectedMatch ? (
                <span className="dl-footer-selection">
                  <span className="dl-footer-source">{selectedMatch.sourceName}</span>
                  <span className="dl-footer-sep" aria-hidden>·</span>
                  <span className="dl-footer-meta">
                    {selectedMatch.fileSize || t("downloadModal.unknownSize")}
                  </span>
                  {selectedMatch.matchScore > 0 && (
                    <>
                      <span className="dl-footer-sep" aria-hidden>·</span>
                      <span className="dl-footer-meta">
                        {formatMatchPercent(selectedMatch.matchScore)}
                      </span>
                    </>
                  )}
                </span>
              ) : step === "file_selection" ? (
                <span className="dl-footer-count-text">
                  {t("downloadModal.totalFiles", {
                    count: (fetchedFiles ?? activeDownloads.find((d) => d.id === tempTorrentId)?.files ?? [])
                      .length,
                  })}
                </span>
              ) : step === "results" && matches.length > 0 ? (
                <span className="dl-footer-count-text">
                  {t("downloadModal.sourceResults", {
                    count: matches.length,
                    s: matches.length !== 1 ? "s" : "",
                  })}
                </span>
              ) : (
                <span className="dl-footer-count-text">&nbsp;</span>
              )}
              {step === "results" && !batchMode && (
                <span className="dl-keyboard-hints">
                  {t("downloadModal.keyboardHints")}
                </span>
              )}
            </div>

            <div className="dl-modal-footer-actions">
              {step === "resolver_capture" && resolverCapture ? (() => {
                const capture = resolverCapture.capture;
                const phase = resolverCapturePhase(capture, resolverCapture.request);
                const active = resolverCaptureIsActive(capture, resolverCapture.request);
                const imported = phase === "imported";
                const failed = phase === "failed";
                const isTorrent = capture.kind === "magnet" || capture.kind === "torrent";
                return (
                  <>
                    <Button variant="ghost" onClick={handleBackToResolver} disabled={resolverCaptureBusy}>
                      {t("downloadModal.resolverBackToWebsite")}
                    </Button>
                    {imported ? (
                      <>
                        <Button
                          variant="ghost"
                          onClick={() => void handleResolverShowInFolder()}
                          disabled={resolverCaptureBusy}
                        >
                          {t("settings.backup.showInFolder")}
                        </Button>
                        <Button variant="primary" onClick={handleResolverDone} disabled={resolverCaptureBusy}>
                          {t("downloadModal.resolverDone")}
                        </Button>
                      </>
                    ) : failed ? (
                      <>
                        <Button
                          variant="ghost"
                          onClick={handleResolverCancel}
                          disabled={resolverCaptureBusy}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          variant="primary"
                          onClick={handleResolverRetry}
                          isLoading={resolverCaptureBusy}
                          disabled={!capture.retryable}
                        >
                          {t("downloadModal.tryAgain")}
                        </Button>
                      </>
                    ) : active ? (
                      phase === "downloading" ? (
                        <Button
                          variant="ghost"
                          onClick={handleResolverCancel}
                          disabled={resolverCaptureBusy}
                        >
                          {t("common.cancel")}
                        </Button>
                      ) : null
                    ) : (
                      <>
                        <Button
                          variant="ghost"
                          onClick={handleResolverCancel}
                          disabled={resolverCaptureBusy}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          variant="primary"
                          onClick={handleResolverConfirm}
                          isLoading={resolverCaptureBusy}
                        >
                          {isTorrent
                            ? t("downloadModal.selectFiles")
                            : t("downloadModal.startDownload")}
                        </Button>
                      </>
                    )}
                  </>
                );
              })() : (
                <>
              {resolverSession && (
                <Button
                  variant="secondary"
                  onClick={() => handleCloseResolver()}
                  leftIcon={
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <circle cx="12" cy="12" r="10" />
                      <line x1="2" y1="12" x2="22" y2="12" />
                      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                    </svg>
                  }
                >
                  {resolverSession.partsCaptured > 0
                    ? t("downloadModal.resolverDone")
                    : t("downloadModal.resolverClose")}
                </Button>
              )}

              {batchMode ? (
                <>
                  <Button variant="ghost" onClick={handleToggleBatchMode} disabled={batchRunning}>
                    {t("common.cancel")}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={batchSelected.size === 0 || batchRunning || Boolean(resolverSession)}
                    isLoading={batchRunning}
                    onClick={() => setBatchConfirmOpen(true)}
                  >
                    {t("downloadModal.batchDownload", { count: batchSelected.size })}
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" onClick={() => handleCloseAttempt()}>
                    {t("common.cancel")}
                  </Button>
                  {step === "file_selection" ? (
                    <Button
                      variant="primary"
                      onClick={handleConfirmFileSelection}
                      disabled={selectedFiles.size === 0}
                    >
                      {t("downloadModal.confirmDownload", { count: selectedFiles.size })}
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      onClick={resolverSession
                        ? handleBackToResolver
                        : wantFileSelection
                          ? handleFetchFiles
                          : handleStart}
                      disabled={
                        step === "starting" ||
                        step === "checking" ||
                        step === "fetching_metadata" ||
                        (!resolverSession && selectedMatch == null) ||
                        (!resolverSession && needsSavePath && !savePath)
                      }
                      isLoading={step === "starting"}
                      leftIcon={
                        step !== "starting" ? (
                          selectedWebUrl ? (
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                              <polyline points="15 3 21 3 21 9" />
                              <line x1="10" y1="14" x2="21" y2="3" />
                            </svg>
                          ) : (
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                              <polyline points="8 17 12 21 16 17" />
                              <line x1="12" y1="12" x2="12" y2="21" />
                              <path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.29" />
                            </svg>
                          )
                        ) : undefined
                      }
                    >
                      {(() => {
                        if (resolverSession)
                          return t("downloadModal.resolverBackToWebsite");
                        if (selectedMatch?.browserUrl)
                          return t("downloadModal.openInBrowserResolver");
                        if (selectedWebUrl) return t("downloadModal.openInBrowser");
                        if (wantFileSelection) return t("downloadModal.selectFiles");
                        return t("downloadModal.startDownload");
                      })()}
                    </Button>
                  )}
                </>
              )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {compareOpen && (
        <CompareDrawer
          matches={compareMatches}
          onClose={() => setCompareOpen(false)}
          onSelect={setSelectedId}
          installedVersion={installedVersion}
          reliabilityFor={reliability.get}
        />
      )}

      <ConfirmModal
        open={confirmCancelOpen}
        title={t("downloadModal.cancelTitle")}
        message={t("downloadModal.cancelBody")}
        confirmLabel={t("downloadModal.cancelDownload")}
        cancelLabel={t("downloadModal.keepWaiting")}
        onConfirm={handleConfirmCancel}
        onCancel={() => setConfirmCancelOpen(false)}
      />

      <ConfirmModal
        open={batchConfirmOpen}
        title={t("downloadModal.batchConfirmTitle", { count: batchMatches.length })}
        message={t("downloadModal.batchConfirmBody", { count: batchMatches.length })}
        confirmLabel={t("downloadModal.batchConfirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={handleBatchDownload}
        onCancel={() => setBatchConfirmOpen(false)}
      />

      <ConfirmModal
        open={diskConfirmOpen && diskLow}
        title={t("downloadModal.diskSpaceConfirmTitle")}
        message={t("downloadModal.diskSpaceConfirmBody", {
          required: formatByteSize(diskRequiredRef.current),
          available: formatByteSize(diskAvailableRef.current),
        })}
        confirmLabel={t("downloadModal.startDownload")}
        confirmVariant="primary"
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          diskBypassRef.current = true;
          setDiskConfirmOpen(false);
          void handleStart();
        }}
        onCancel={() => setDiskConfirmOpen(false)}
      />
    </>,
    document.body,
  );
}
