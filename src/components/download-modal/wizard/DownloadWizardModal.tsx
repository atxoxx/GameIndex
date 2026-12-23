import {
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AlertTriangle } from "lucide-react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import { useDownloadActions, useDownloadLive, useDownloadSettings } from "../../../context/DownloadContext";
import { useWebviewContentFilterEnabled } from "../../../context/SettingsContext";
import { useGames } from "../../../context/GameContext";
import { useToast } from "../../../context/ToastContext";
import { useLanguage } from "../../../context/LanguageContext";
import { useGameUpdateCheck } from "../../../hooks/useGameUpdateCheck";
import { useDeferredVisibleInterval } from "../../useDeferredVisibleInterval";
import { Button } from "../../ui";
import { ConfirmModal } from "../../ui/ConfirmModal";
import type { OwnershipResult, PostAction } from "../../../types/download";
import type { SearchSourceDescriptor } from "../../../types/plugins";
import type { ResolverTorrentSelectionRequest } from "../../../../shared/resolver";
import {
  browserOnlyHoster,
  classifyUri,
  extractReleaseGroups,
  extractSourceFilters,
  filterMatches,
  formatByteSize,
  hosterNeedsBrowser,
  parseByteSize,
  sortMatches,
} from "../helpers";
import type {
  CacheCheckStatus,
  DisplayMatch,
  DownloadTypeFilter,
  IsDownloaded,
  PlatformFilter,
  SortKey,
} from "../types";
import { formatMatchPercent } from "../statusLabels";
import { buildDownloadedIndex } from "../downloaded";
import { downloadFolderFor, sanitizeFileName } from "../pathUtils";
import { useRowCacheChecks } from "../useRowCacheChecks";
import { cacheCapableProvider } from "../cacheCheck";
import { compareVersions, parseVersionFromTitle } from "../../../utils/gameVersions";
import { thumbVariantUrl } from "../../../utils/artworkUrl";
import { recommendationScore } from "../ranking";
import { useSourceReliability } from "../useSourceReliability";
import {
  DEFAULT_FILTERS,
  loadLastFilters,
  saveLastFilters,
  useFilterPresets,
  type DownloadFilters,
  type FilterPreset,
} from "../useFilterPresets";
import { OwnershipBanner } from "../OwnershipBanner";
import { ConfidenceWarning } from "../ConfidenceWarning";
import { CompareTray } from "../CompareTray";
import { CompareDrawer } from "../CompareDrawer";
import { QueuePreview } from "../QueuePreview";
import { FileSelection } from "../FileSelection";
import { ResolverCapturePanel } from "../ResolverCapturePanel";
import { resolverCaptureIsActive, resolverCapturePhase } from "../resolverCaptureState";
import {
  FetchingMetadataState,
  StartingStatus,
} from "../StepStates";
import { WizardHeader } from "./WizardHeader";
import { SiteStep } from "./SiteStep";
import { ReleaseStep } from "./ReleaseStep";
import { DownloadStep } from "./DownloadStep";
import { useWizardSearch } from "./useWizardSearch";
import { useReleaseDetail } from "./useReleaseDetail";
import { useResolverSession } from "./useResolverSession";
import {
  isStrongRelease,
  isWeakRelease,
  releaseActions,
  siteKeyOfMatch,
  type WizardStep,
} from "./wizardModel";
import "../../../styles/download.css";
import "../../../styles/download-modal.css";
import "../../../styles/download-modal-details.css";
import "../../../styles/download-modal-entries.css";
import "../../../styles/download-modal-wizard.css";

export interface DownloadModalProps {
  gameName: string;
  gameId?: string;
  gamePoster?: string;
  steamAppId?: number;
  onClose: () => void;
}

const DIALOG_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function directFileName(match: DisplayMatch, uri: string): string {
  let name = "download";
  try {
    const urlObj = new URL(uri);
    const lastSeg = urlObj.pathname.substring(urlObj.pathname.lastIndexOf("/") + 1);
    if (lastSeg && lastSeg.includes(".")) name = lastSeg;
    else name = match.title.match(/\.[a-zA-Z0-9]{2,4}$/) ? match.title : `${match.title}.zip`;
  } catch {
    name = match.title ? `${match.title}.zip` : "download.zip";
  }
  return sanitizeFileName(name);
}

function readLocalBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : raw === "true";
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: the choice still applies for this session.
  }
}

export default function DownloadWizardModal({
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
  const { activeDownloads, completedDownloads } = useDownloadLive();
  const { defaultDownloadPath, debridProvider, debridApiKey } = useDownloadSettings();
  const webviewContentFilter = useWebviewContentFilterEnabled();
  const { games } = useGames();
  const { showToast } = useToast();
  const { t } = useLanguage();
  const reliability = useSourceReliability();
  const { presets, savePreset, deletePreset } = useFilterPresets();
  const navigationContext = useContext(UNSAFE_NavigationContext);
  const navigate = useCallback(
    (to: string) => {
      navigationContext?.navigator.push(to);
    },
    [navigationContext],
  );

  const currentGame = useMemo(
    () =>
      games.find(
        (g) => g.id === gameId || (gameName && g.name.toLowerCase() === gameName.toLowerCase()),
      ) ?? null,
    [games, gameId, gameName],
  );
  const { installedVersion } = useGameUpdateCheck(currentGame, { auto: false });

  const gameHints = useMemo(() => {
    const yearText = currentGame?.releaseDate?.trim().match(/(19|20)\d{2}/)?.[0];
    const year = yearText ? Number.parseInt(yearText, 10) : null;
    const aliases = (currentGame?.alternativeNames ?? [])
      .map((alias) => alias.trim())
      .filter((alias) => alias.length > 0 && alias !== gameName)
      .slice(0, 8);
    return { releaseYear: year, aliases };
  }, [currentGame, gameName]);

  const search = useWizardSearch({
    gameName,
    steamAppId,
    hints: gameHints,
    timeoutMessage: t("downloadModal.searchTimeout"),
  });

  const [wizardStep, setWizardStep] = useState<WizardStep>("site");
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedActionUri, setSelectedActionUri] = useState<string | null>(null);
  const [expert, setExpert] = useState<boolean>(() =>
    readLocalBool("gamelib.downloadModal.expert", false),
  );

  useEffect(() => {
    writeLocal("gamelib.downloadModal.expert", String(expert));
  }, [expert]);

  const [filters, setFilters] = useState<DownloadFilters>(() => loadLastFilters());
  useEffect(() => {
    saveLastFilters(filters);
  }, [filters]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [showWeakMatches, setShowWeakMatches] = useState(false);

  const handleFiltersChange = useCallback((patch: Partial<DownloadFilters>): void => {
    setFilters((prev) => ({ ...prev, ...patch }));
    setActivePresetId(null);
  }, []);
  const handleApplyPreset = useCallback((preset: FilterPreset): void => {
    setFilters(preset.filters);
    setActivePresetId(preset.id);
  }, []);
  const handleSavePreset = useCallback(
    (name: string): void => {
      savePreset(name, filters);
      showToast(t("downloadModal.presetSaved"), "success");
    },
    [savePreset, filters, showToast, t],
  );
  const handleClearFilters = useCallback((): void => {
    setFilters((prev) => ({ ...DEFAULT_FILTERS, sortBy: prev.sortBy }));
    setActivePresetId(null);
  }, []);

  const [ownership, setOwnership] = useState<OwnershipResult | null>(null);
  const libraryNames = useMemo(() => games.map((g) => g.name), [games]);
  const libraryNamesRef = useRef(libraryNames);
  libraryNamesRef.current = libraryNames;
  const steamAppIdRef = useRef(steamAppId);
  steamAppIdRef.current = steamAppId;

  useEffect(() => {
    let cancelled = false;
    setOwnership(null);
    const appId = steamAppIdRef.current;
    const promise: Promise<OwnershipResult> =
      appId != null
        ? invoke<OwnershipResult>("check_ownership_for_ids", {
            gameName,
            steamAppId: appId,
            localLibraryNames: libraryNamesRef.current,
          })
        : invoke<OwnershipResult>("check_ownership", {
            gameName,
            localLibraryNames: libraryNamesRef.current,
          });
    promise
      .then((own) => {
        if (!cancelled) setOwnership(own);
      })
      .catch((error) => console.error("[DownloadWizard] ownership check failed:", error));
    return () => {
      cancelled = true;
    };
  }, [gameName]);

  const [processStep, setProcessStep] = useState<
    "idle" | "starting" | "fetching_metadata" | "file_selection" | "resolver_capture"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [needsBrowserHint, setNeedsBrowserHint] = useState(false);
  const [metadataTimedOut, setMetadataTimedOut] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [diskConfirmOpen, setDiskConfirmOpen] = useState(false);
  const [diskLow, setDiskLow] = useState(false);
  const [chooseFiles, setChooseFiles] = useState(false);
  const [useDebrid, setUseDebrid] = useState<boolean>(() =>
    readLocalBool("gamelib-last-use-debrid", false),
  );
  const [autoExtract, setAutoExtract] = useState<boolean>(() =>
    readLocalBool("gamelib-last-auto-extract", false),
  );
  const [createSubfolder, setCreateSubfolder] = useState<boolean>(() =>
    readLocalBool("gamelib-download-create-subfolder", true),
  );
  const [postActions, setPostActions] = useState<PostAction[] | null>(null);
  const [savePath, setSavePath] = useState<string | null>(
    () => localStorage.getItem("gamelib-last-download-path") || defaultDownloadPath || null,
  );

  useEffect(() => {
    writeLocal("gamelib-last-auto-extract", String(autoExtract));
  }, [autoExtract]);
  useEffect(() => {
    writeLocal("gamelib-last-use-debrid", String(useDebrid));
  }, [useDebrid]);
  useEffect(() => {
    writeLocal("gamelib-download-create-subfolder", String(createSubfolder));
  }, [createSubfolder]);

  const updateSavePath = useCallback((path: string): void => {
    setSavePath(path);
    writeLocal("gamelib-last-download-path", path);
  }, []);
  const updateAutoExtract = useCallback((value: boolean): void => {
    setAutoExtract(value);
    writeLocal("gamelib-last-auto-extract", String(value));
  }, []);

  // ── Torrent file-selection / resolver handoff state ──────────────────
  const [tempTorrentId, setTempTorrentId] = useState<string | null>(null);
  const tempTorrentIdRef = useRef<string | null>(null);
  tempTorrentIdRef.current = tempTorrentId;
  const tempIdReusesExistingRef = useRef(false);
  const [browserTorrentId, setBrowserTorrentId] = useState<string | null>(null);
  const [browserTorrentMatch, setBrowserTorrentMatch] = useState<DisplayMatch | null>(null);
  const [fetchedFiles, setFetchedFiles] = useState<{ name: string; size: number }[] | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<Set<number>>(new Set());
  const [fetchMode, setFetchMode] = useState<"debrid" | "p2p" | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const cancelledRef = useRef(false);
  const startAttemptedRef = useRef(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);

  useEffect(() => {
    setWizardStep("site");
    setSelectedSiteId(null);
    setSelectedId(null);
    setSelectedActionUri(null);
    setProcessStep("idle");
    setError(null);
    setNeedsBrowserHint(false);
    setMetadataTimedOut(false);
    setTempTorrentId(null);
    tempIdReusesExistingRef.current = false;
    setBrowserTorrentId(null);
    setBrowserTorrentMatch(null);
    setFetchedFiles(null);
    setFetchMode(null);
    setShowWeakMatches(false);
  }, [gameName]);

  const presentTorrentHandoff = useCallback(
    (payload: ResolverTorrentSelectionRequest): void => {
      if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
        void invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch(
          (error) => console.error("Failed to clean up handoff torrent:", error),
        );
      }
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
        sizeKind: payload.fileSize ? "stated" : "unknown",
        versionKind: "unknown",
        pluginResultId: null,
        uris: [sourceUri],
        magnet: sourceUri.startsWith("magnet:") ? sourceUri : null,
        torrentUrl: sourceUri.toLowerCase().endsWith(".torrent") ? sourceUri : undefined,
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
      setBrowserTorrentMatch(match);
      setBrowserTorrentId(id);
      setSelectedId(id);
      setSelectedSiteId(null);
      setWizardStep("download");
      setSelectedActionUri(null);
      updateSavePath(payload.savePath);
      setCreateSubfolder(false);
      updateAutoExtract(payload.autoExtract);
      setChooseFiles(true);
      setTempTorrentId(payload.downloadId);
      tempIdReusesExistingRef.current = false;
      setFetchedFiles(payload.files);
      setSelectedFiles(new Set(payload.files.map((_, index) => index)));
      setFetchMode("p2p");
      setError(null);
      setProcessStep("file_selection");
    },
    [updateAutoExtract, updateSavePath],
  );

  const handleResolverSessionEnded = useCallback(
    (payload: { partsCaptured: number; cancelled: boolean }): void => {
      void payload;
      if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
        void invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch(
          (error) => console.error("Failed to clean up resolver torrent after browser close:", error),
        );
      }
      const wasBrowserHandoff = browserTorrentId !== null;
      tempIdReusesExistingRef.current = false;
      setTempTorrentId(null);
      setBrowserTorrentId(null);
      setBrowserTorrentMatch(null);
      setFetchedFiles(null);
      setFetchMode(null);
      setError(null);
      if (wasBrowserHandoff) {
        setSelectedId(null);
        setWizardStep(selectedSiteId ? "release" : "site");
      }
      setProcessStep((current) =>
        current === "resolver_capture" ||
        current === "file_selection" ||
        current === "fetching_metadata"
          ? "idle"
          : current,
      );
    },
    [browserTorrentId, selectedSiteId],
  );

  const resolver = useResolverSession({
    gameName,
    gameId,
    gamePoster,
    savePath,
    autoExtract,
    webviewContentFilter,
    onSavePathChange: updateSavePath,
    onAutoExtractChange: updateAutoExtract,
    onTorrentHandoff: presentTorrentHandoff,
    onFinished: onClose,
    onClose,
    onSessionEnded: handleResolverSessionEnded,
  });

  const allMatches = useMemo<DisplayMatch[]>(() => {
    if (!browserTorrentMatch) return search.matches;
    if (search.matches.some((match) => match.id === browserTorrentMatch.id)) return search.matches;
    return [browserTorrentMatch, ...search.matches];
  }, [browserTorrentMatch, search.matches]);

  const displaySources = useMemo<SearchSourceDescriptor[]>(() => {
    if (search.notice && search.matches.length === 0) return [];
    if (search.sources.length > 0) return search.sources;
    // A cache-hit search can finish before its progress frame is delivered, so
    // fall back to the source identities carried by the returned rows instead
    // of showing "no sources" while results are already available.
    const byId = new Map<string, SearchSourceDescriptor>();
    for (const match of search.matches) {
      const sourceId = siteKeyOfMatch(match);
      if (byId.has(sourceId)) continue;
      const isPlugin = match.provider === "plugin";
      byId.set(sourceId, {
        sourceId,
        sourceName: isPlugin ? match.sourceName || sourceId : "Sources",
        provider: isPlugin ? "plugin" : "source",
        platformCategory: match.platformCategory,
      });
    }
    return Array.from(byId.values());
  }, [search.matches, search.notice, search.sources]);

  const selectedMatch = useMemo(
    () => allMatches.find((match) => match.id === selectedId) ?? null,
    [allMatches, selectedId],
  );

  const actions = useMemo(() => releaseActions(selectedMatch), [selectedMatch]);
  const activeAction =
    (selectedActionUri ? actions.find((action) => action.uri === selectedActionUri) : null) ??
    actions[0] ??
    null;
  const clampedActionIndex = activeAction
    ? Math.max(0, actions.findIndex((action) => action.uri === activeAction.uri))
    : 0;

  useEffect(() => {
    setSelectedActionUri(null);
  }, [selectedId]);

  useEffect(() => {
    if (!resolver.capture) {
      if (processStep === "resolver_capture") setProcessStep("idle");
      return;
    }
    if (processStep === "idle") setProcessStep("resolver_capture");
  }, [resolver.capture, processStep]);

  const detail = useReleaseDetail({
    match: selectedMatch,
    active: wizardStep === "release" || wizardStep === "download",
    query: search.backendQuery.trim() || gameName,
    aliases: gameHints.aliases,
    releaseYear: gameHints.releaseYear,
    onDetail: search.applyDetail,
  });

  // ── Derived filters / sorting ───────────────────────────────────────
  const expertFilters = expert ? filters : DEFAULT_FILTERS;
  const deferredFilterQuery = useDeferredValue(expertFilters.searchQuery);
  const reliabilityFor = useCallback(
    (sourceName: string) => reliability.get(sourceName)?.successRate ?? null,
    [reliability],
  );

  const debridConfigured = useMemo(
    () => debridProvider !== "none" && Boolean(debridApiKey),
    [debridProvider, debridApiKey],
  );
  const allDebridConfigured = useMemo(
    () =>
      debridProvider.trim().toLowerCase() === "alldebrid" &&
      Boolean(debridApiKey.trim()),
    [debridProvider, debridApiKey],
  );
  const cacheProbesAvailable = debridConfigured && cacheCapableProvider(debridProvider);
  const rowCacheStatuses = useRowCacheChecks({
    matches: allMatches,
    provider: debridProvider,
    apikey: debridApiKey,
    // The site step surfaces AllDebrid cache status per torrent source, so
    // probes run there even in Simple mode. Expert mode keeps them running
    // through the release list as before.
    enabled: cacheProbesAvailable && (expert || (wizardStep === "site" && allDebridConfigured)),
    limit: 60,
  });
  const selectedCacheStatus: CacheCheckStatus =
    (selectedId ? rowCacheStatuses.get(selectedId) : undefined) ?? "idle";

  const isAllSites = selectedSiteId === "all";
  const selectedSiteName = useMemo(() => {
    if (isAllSites) return t("downloadModal.wizardAllSites");
    if (!selectedSiteId) return "";
    return (
      search.sources.find((source) => source.sourceId === selectedSiteId)?.sourceName ??
      selectedSiteId
    );
  }, [isAllSites, selectedSiteId, search.sources, t]);

  const siteMatchesRaw = useMemo(() => {
    if (!selectedSiteId) return [];
    return allMatches.filter((match) =>
      isAllSites ? true : siteKeyOfMatch(match) === selectedSiteId,
    );
  }, [allMatches, selectedSiteId, isAllSites]);

  const filteredSiteMatches = useMemo(() => {
    const base = filterMatches(
      siteMatchesRaw,
      expertFilters.sourceFilter,
      deferredFilterQuery,
      expertFilters.platformFilter as PlatformFilter,
      expertFilters.typeFilter as DownloadTypeFilter,
      expertFilters.groupFilter,
      expertFilters.updatesOnly,
      installedVersion,
      expertFilters.directOnly,
    );
    if (expertFilters.cacheFilter === "cached" && cacheProbesAvailable) {
      return base.filter((match) => rowCacheStatuses.get(match.id) === "cached");
    }
    return base;
  }, [
    siteMatchesRaw,
    expertFilters,
    deferredFilterQuery,
    installedVersion,
    cacheProbesAvailable,
    rowCacheStatuses,
  ]);

  const isSingleSourceFiltered =
    expertFilters.sourceFilter !== "all" &&
    expertFilters.sourceFilter !== "source" &&
    expertFilters.sourceFilter !== "sources" &&
    expertFilters.sourceFilter !== "plugin" &&
    expertFilters.sourceFilter !== "plugins";

  const sortedSiteMatches = useMemo(() => {
    const effectiveSort: SortKey =
      expertFilters.sortBy === "cached" ? "recommended" : expertFilters.sortBy;
    const scoreFor = (match: DisplayMatch): number =>
      recommendationScore(match, { reliability: reliabilityFor(match.sourceName) });
    const sorted = sortMatches(
      filteredSiteMatches,
      effectiveSort,
      isSingleSourceFiltered,
      effectiveSort === "recommended" ? scoreFor : undefined,
    );
    if (expertFilters.sortBy === "cached") {
      const cacheRank = (match: DisplayMatch): number =>
        rowCacheStatuses.get(match.id) === "cached" ? 0 : 1;
      return [...sorted].sort((a, b) => cacheRank(a) - cacheRank(b));
    }
    return sorted;
  }, [
    filteredSiteMatches,
    expertFilters.sortBy,
    isSingleSourceFiltered,
    reliabilityFor,
    rowCacheStatuses,
  ]);

  const weakCount = useMemo(
    () => filteredSiteMatches.filter(isWeakRelease).length,
    [filteredSiteMatches],
  );
  const hideWeak = !showWeakMatches;
  const visibleSiteMatches = useMemo(
    () => (hideWeak ? sortedSiteMatches.filter(isStrongRelease) : sortedSiteMatches),
    [sortedSiteMatches, hideWeak],
  );
  const hiddenWeakCount = hideWeak ? weakCount : 0;

  const recommendedId = useMemo(() => {
    if (visibleSiteMatches.length === 0) return null;
    const pluginPick = visibleSiteMatches.find(
      (match) => match.provider === "plugin" && match.recommended === true,
    );
    if (pluginPick) return pluginPick.id;
    return visibleSiteMatches[0]?.id ?? null;
  }, [visibleSiteMatches]);

  useEffect(() => {
    if (wizardStep !== "release") return;
    if (visibleSiteMatches.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !visibleSiteMatches.some((match) => match.id === selectedId)) {
      setSelectedId(recommendedId ?? visibleSiteMatches[0]?.id ?? null);
    }
  }, [wizardStep, visibleSiteMatches, recommendedId, selectedId]);

  const availableGroups = useMemo(() => extractReleaseGroups(allMatches), [allMatches]);
  const platformValues = useMemo(() => {
    const values = new Set<string>();
    for (const match of allMatches) {
      const platform = match.platform?.trim();
      if (platform) values.add(platform);
    }
    return Array.from(values).sort();
  }, [allMatches]);
  const sourceFilterOptions = useMemo(
    () => extractSourceFilters(allMatches, t),
    [allMatches, t],
  );
  const newerCount = useMemo(() => {
    if (!installedVersion) return 0;
    return filteredSiteMatches.filter((match) => {
      const version = match.version?.trim() || parseVersionFromTitle(match.title);
      return version ? compareVersions(version, installedVersion) > 0 : false;
    }).length;
  }, [filteredSiteMatches, installedVersion]);

  const handleSelectSite = useCallback((sourceId: string): void => {
    setSelectedSiteId(sourceId);
    setSelectedId(null);
    setSelectedActionUri(null);
    setWizardStep("release");
  }, []);

  const handleBackendQuerySubmit = useCallback((): void => {
    search.runSearch(search.backendQuery);
  }, [search]);

  // ── Download options / disk guard ───────────────────────────────────
  const finalSavePath = useMemo(
    () => downloadFolderFor(savePath, gameName, createSubfolder),
    [savePath, gameName, createSubfolder],
  );
  const requiredBytes = useMemo(() => {
    if (!selectedMatch) return null;
    const bytes = parseByteSize(selectedMatch.fileSize);
    return bytes > 0 ? bytes : null;
  }, [selectedMatch]);

  const diskLowRef = useRef(false);
  const diskBypassRef = useRef(false);
  const diskRequiredRef = useRef<number | null>(null);
  const diskAvailableRef = useRef<number | null>(null);
  const handleDiskStateChange = useCallback(
    (state: {
      lowSpace: boolean;
      checking: boolean;
      available: number | null;
      required: number | null;
    }): void => {
      diskRequiredRef.current = state.required;
      diskAvailableRef.current = state.available;
      if (state.lowSpace !== diskLowRef.current) {
        diskLowRef.current = state.lowSpace;
        setDiskLow(state.lowSpace);
      }
    },
    [],
  );
  useEffect(() => {
    diskBypassRef.current = false;
  }, [selectedId, savePath]);

  useEffect(() => {
    if (!startAttemptedRef.current) return;
    setError(null);
    setNeedsBrowserHint(false);
  }, [selectedId, savePath]);

  // ── Downloaded / queue helpers ──────────────────────────────────────
  const targetGame = useMemo(() => {
    if (gameId) return games.find((g) => g.id === gameId);
    return games.find((g) => g.name.toLowerCase() === gameName.toLowerCase());
  }, [games, gameId, gameName]);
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
  const rawGameCover = targetGame?.coverArtUrl || targetGame?.iconUrl || gamePoster;
  const gameCover = thumbVariantUrl(rawGameCover) ?? rawGameCover;

  // ── Compare / batch state ───────────────────────────────────────────
  const MAX_COMPARE = 3;
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const compareIdSet = useMemo(() => new Set(compareIds), [compareIds]);
  const compareMatches = useMemo(
    () =>
      compareIds
        .map((id) => allMatches.find((match) => match.id === id))
        .filter((match): match is DisplayMatch => Boolean(match)),
    [compareIds, allMatches],
  );
  const batchMatches = useMemo(
    () =>
      Array.from(batchSelected)
        .map((id) => allMatches.find((match) => match.id === id))
        .filter((match): match is DisplayMatch => Boolean(match)),
    [batchSelected, allMatches],
  );
  const handleToggleCompare = useCallback(
    (id: string): void => {
      setCompareIds((prev) => {
        if (prev.includes(id)) return prev.filter((item) => item !== id);
        if (prev.length >= MAX_COMPARE) {
          showToast(t("downloadModal.compareHint"), "info");
          return prev;
        }
        return [...prev, id];
      });
    },
    [showToast, t],
  );
  const handleToggleBatch = useCallback((id: string): void => {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const handleToggleBatchMode = useCallback((): void => {
    setBatchMode((prev) => {
      if (prev) setBatchSelected(new Set());
      return !prev;
    });
  }, []);

  // ── File selection / start handlers ─────────────────────────────────
  const downloadListsRef = useRef({ active: activeDownloads, completed: completedDownloads });
  downloadListsRef.current.active = activeDownloads;
  downloadListsRef.current.completed = completedDownloads;
  const currentKnownIds = useCallback(
    () =>
      new Set(
        [...downloadListsRef.current.active, ...downloadListsRef.current.completed].map(
          (download) => download.id,
        ),
      ),
    [],
  );

  const finishOperation = useCallback((): void => {
    const next = resolver.advanceAfterTorrentHandoff();
    if (next === "capture") {
      setProcessStep("resolver_capture");
      return;
    }
    if (next === "torrent") return;
    onClose();
  }, [onClose, resolver]);

  const cancelFileListing = useCallback((): void => {
    cancelledRef.current = true;
    if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
      void invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch(
        (err) => console.error("Failed to remove list-only torrent:", err),
      );
    }
    const wasBrowserHandoff = browserTorrentId !== null;
    tempIdReusesExistingRef.current = false;
    setTempTorrentId(null);
    setFetchedFiles(null);
    setFetchMode(null);
    setBrowserTorrentId(null);
    setBrowserTorrentMatch(null);
    setError(null);
    if (wasBrowserHandoff) {
      setSelectedId(null);
      setWizardStep(selectedSiteId ? "release" : "site");
    }
    setProcessStep("idle");
    const next = resolver.advanceAfterTorrentHandoff();
    if (next === "capture") setProcessStep("resolver_capture");
  }, [browserTorrentId, resolver, selectedSiteId]);

  const handleCloseAttempt = useCallback((): void => {
    if (batchRunning || resolver.captureBusy) return;
    if (processStep === "starting") {
      setConfirmCancelOpen(true);
      return;
    }
    if (
      resolver.captureQueue.some((entry) =>
        resolverCaptureIsActive(entry.capture, entry.request),
      )
    ) {
      setConfirmCancelOpen(true);
      return;
    }
    if (processStep === "fetching_metadata" || processStep === "file_selection") {
      cancelFileListing();
      return;
    }
    onClose();
  }, [batchRunning, resolver.captureBusy, resolver.captureQueue, processStep, cancelFileListing, onClose]);

  const handleConfirmCancel = useCallback((): void => {
    setConfirmCancelOpen(false);
    cancelledRef.current = true;
    onClose();
  }, [onClose]);

  const handlePickSavePath = useCallback(async (): Promise<void> => {
    try {
      const path = await selectSavePath();
      if (!path) return;
      updateSavePath(path);
      const sessionId = resolver.session?.sessionId;
      if (sessionId) {
        await invoke("resolver_set_session_save_path", { sessionId, path }).catch((error) => {
          showToast(String(error), "error");
        });
      }
    } catch (err) {
      showToast(t("settings.couldNotOpenFolder", { error: String(err) }), "error");
    }
  }, [selectSavePath, updateSavePath, resolver.session, showToast, t]);

  const handleAutoExtractChange = useCallback(
    async (nextAutoExtract: boolean): Promise<void> => {
      updateAutoExtract(nextAutoExtract);
      const sessionId = resolver.session?.sessionId;
      if (!sessionId) return;
      try {
        await invoke("resolver_set_session_auto_extract", {
          sessionId,
          autoExtract: nextAutoExtract,
        });
      } catch (err) {
        console.error("Failed to update resolver extraction option:", err);
        showToast(String(err), "error");
      }
    },
    [resolver.session, showToast, updateAutoExtract],
  );

  const handleOpenPage = useCallback(
    async (targetUrl?: string): Promise<void> => {
      const url = targetUrl || selectedMatch?.detailUrl;
      if (!url) return;
      try {
        await openUrl(url);
      } catch (err) {
        console.error("[DownloadWizard] open page failed:", err);
        showToast(String(err), "error");
      }
    },
    [selectedMatch, showToast],
  );

  const handleStart = useCallback(async (): Promise<void> => {
    if (
      processStep === "starting" ||
      processStep === "fetching_metadata" ||
      processStep === "file_selection" ||
      resolver.session ||
      resolver.captureQueue.length > 0
    ) {
      return;
    }
    cancelledRef.current = false;
    startAttemptedRef.current = true;
    setMetadataTimedOut(false);
    setNeedsBrowserHint(false);
    if (!selectedMatch) {
      setError(t("downloadModal.pickResult"));
      return;
    }
    const match = selectedMatch;
    const actionList = releaseActions(match);
    const action =
      (selectedActionUri ? actionList.find((candidate) => candidate.uri === selectedActionUri) : null) ??
      actionList[0] ??
      null;
    if (!action) {
      setError(t("downloadModal.noLink"));
      return;
    }
    if (action.kind === "browser") {
      setError(null);
      await resolver.openBrowserResolver(action.uri, match.sourceName);
      return;
    }
    if (action.kind === "web") {
      setError(null);
      await handleOpenPage(action.uri);
      return;
    }
    if (!savePath) {
      setError(t("downloadModal.chooseSave"));
      return;
    }
    if (diskLowRef.current && !diskBypassRef.current) {
      setDiskConfirmOpen(true);
      return;
    }
    setError(null);
    try {
      const sourceUri = action.uri;
      const { isDirect, isMagnet, isTorrentFile } = classifyUri(sourceUri, match.torrentUrl);
      const debridActive = useDebrid && debridConfigured;
      if (isDirect) {
        if (browserOnlyHoster(sourceUri)) {
          setNeedsBrowserHint(true);
          setError(t("downloadModal.resolverNeedsBrowser"));
          return;
        }
        setProcessStep("starting");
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
            setProcessStep("idle");
            return;
          }
          throw directErr;
        }
        showToast(
          t("downloadModal.downloadingDirect", {
            fileName: targetFileName,
            source: match.sourceName,
          }),
          "success",
        );
        finishOperation();
        return;
      }
      if (debridActive && isMagnet) {
        setProcessStep("starting");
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
        showToast(
          t("downloadModal.downloadingDebrid", { title: match.title, source: match.sourceName }),
          "success",
        );
        finishOperation();
        return;
      }
      if (isMagnet || isTorrentFile) {
        if (chooseFiles) {
          setProcessStep("fetching_metadata");
          let newDl;
          try {
            const knownIds = currentKnownIds();
            newDl = await addDownload(
              sourceUri,
              finalSavePath,
              gameId ?? null,
              match.sourceName,
              autoExtract,
              true,
              match.referer ?? null,
              gamePoster ?? null,
              null,
            );
            tempIdReusesExistingRef.current = knownIds.has(newDl.id);
          } catch (addErr) {
            if (cancelledRef.current) return;
            setError(t("downloadModal.couldNotStart", { error: String(addErr) }));
            setProcessStep("idle");
            return;
          }
          if (cancelledRef.current) {
            if (!tempIdReusesExistingRef.current) {
              void invoke("torrent_remove", { id: newDl.id, deleteFiles: true }).catch((error) =>
                console.error("Failed to clean up cancelled temporary torrent:", error),
              );
            }
            return;
          }
          setTempTorrentId(newDl.id);
        } else {
          setProcessStep("starting");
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
          showToast(
            t("downloadModal.downloadingFrom", { title: match.title, source: match.sourceName }),
            "success",
          );
          finishOperation();
        }
      } else {
        setError(t("downloadModal.noLink"));
      }
    } catch (err) {
      if (cancelledRef.current) return;
      console.error("[DownloadWizard] download failed:", err);
      setError(String(err));
      setProcessStep("idle");
    }
  }, [
    processStep,
    resolver,
    selectedMatch,
    selectedActionUri,
    savePath,
    useDebrid,
    debridConfigured,
    finalSavePath,
    gameId,
    gamePoster,
    autoExtract,
    postActions,
    chooseFiles,
    addDirectDownload,
    addDebridDownload,
    addDownload,
    showToast,
    t,
    handleOpenPage,
    finishOperation,
    currentKnownIds,
  ]);

  const handleFetchFiles = useCallback(async (): Promise<void> => {
    if (
      processStep === "starting" ||
      processStep === "fetching_metadata" ||
      processStep === "file_selection" ||
      resolver.session ||
      resolver.captureQueue.length > 0
    ) {
      return;
    }
    if (!selectedMatch) {
      setError(t("downloadModal.pickResult"));
      return;
    }
    if (!savePath) {
      setError(t("downloadModal.chooseSave"));
      return;
    }
    const actionList = releaseActions(selectedMatch);
    const action =
      (selectedActionUri ? actionList.find((candidate) => candidate.uri === selectedActionUri) : null) ??
      actionList[0] ??
      null;
    if (!action) {
      setError(t("downloadModal.noLink"));
      return;
    }
    const sourceUri = action.uri;
    const { isMagnet, isTorrentFile } = classifyUri(sourceUri, selectedMatch.torrentUrl);
    if (!isMagnet && !isTorrentFile) {
      setError(t("downloadModal.noLink"));
      return;
    }
    cancelledRef.current = false;
    startAttemptedRef.current = true;
    setError(null);
    setMetadataTimedOut(false);
    const debridActive = useDebrid && debridConfigured && debridProvider !== "none" && Boolean(debridApiKey);
    const showListing = (files: { name: string; size: number }[]): void => {
      if (cancelledRef.current) return;
      setFetchedFiles(files);
      setSelectedFiles(new Set(files.map((_, index) => index)));
      setProcessStep("file_selection");
    };

    if (isTorrentFile) {
      setProcessStep("fetching_metadata");
      setFetchMode("p2p");
      try {
        const files = await invoke<{ name: string; size: number }[]>("torrent_list_files", {
          uri: sourceUri,
          referer: selectedMatch.referer ?? null,
        });
        showListing(files);
      } catch (err) {
        if (cancelledRef.current) return;
        setError(String(err));
        setProcessStep("idle");
      }
      return;
    }
    if (isMagnet && debridActive) {
      setProcessStep("fetching_metadata");
      setFetchMode("debrid");
      try {
        const res = await invoke<{ files: { name: string; size: number }[] }>(
          "debrid_list_files",
          { provider: debridProvider, apikey: debridApiKey, magnet: sourceUri },
        );
        showListing(res.files);
      } catch (err) {
        if (cancelledRef.current) return;
        setError(String(err));
        setProcessStep("idle");
      }
      return;
    }
    setProcessStep("fetching_metadata");
    setFetchMode("p2p");
    try {
      const knownIds = currentKnownIds();
      const download = await addDownload(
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
        if (!tempIdReusesExistingRef.current && !knownIds.has(download.id)) {
          void invoke("torrent_remove", { id: download.id, deleteFiles: true }).catch((error) =>
            console.error("Failed to clean up cancelled temporary torrent:", error),
          );
        }
        return;
      }
      tempIdReusesExistingRef.current = knownIds.has(download.id);
      setTempTorrentId(download.id);
    } catch (addErr) {
      if (cancelledRef.current) return;
      setError(t("downloadModal.couldNotStart", { error: String(addErr) }));
      setProcessStep("idle");
    }
  }, [
    processStep,
    resolver.session,
    resolver.captureQueue.length,
    selectedMatch,
    savePath,
    selectedActionUri,
    useDebrid,
    debridConfigured,
    debridProvider,
    debridApiKey,
    finalSavePath,
    gameId,
    gamePoster,
    autoExtract,
    addDownload,
    currentKnownIds,
    t,
  ]);

  const handleConfirmFileSelection = useCallback(async (): Promise<void> => {
    if (!selectedMatch) return;
    if (selectedFiles.size === 0) {
      setError(t("downloadModal.fileSelectRequired"));
      return;
    }
    const actionList = releaseActions(selectedMatch);
    const action =
      (selectedActionUri ? actionList.find((candidate) => candidate.uri === selectedActionUri) : null) ??
      actionList[0] ??
      null;
    if (!action) {
      setError(t("downloadModal.noLink"));
      return;
    }
    const sourceUri = action.uri;
    cancelledRef.current = false;
    setError(null);
    setProcessStep("starting");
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
        const knownBeforeAdd = currentKnownIds();
        const download = await addDownload(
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
          if (!knownBeforeAdd.has(download.id)) {
            void invoke("torrent_remove", { id: download.id, deleteFiles: true }).catch((error) =>
              console.error("Failed to clean up cancelled temporary torrent:", error),
            );
          }
          return;
        }
        activeId = download.id;
        tempIdReusesExistingRef.current = knownBeforeAdd.has(download.id);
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
      console.error("[DownloadWizard] file-selection download failed:", err);
      setError(String(err));
      if (startedTempId) {
        tempIdReusesExistingRef.current = startedTempReused;
        setTempTorrentId(startedTempId);
      }
      setProcessStep("file_selection");
    }
  }, [
    selectedMatch,
    selectedFiles,
    selectedActionUri,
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
    currentKnownIds,
    postActions,
    t,
  ]);

  const handleBatchDownload = useCallback(async (): Promise<void> => {
    if (!savePath || batchMatches.length === 0) return;
    setBatchConfirmOpen(false);
    setBatchRunning(true);
    let ok = 0;
    let failed = 0;
    let current = 0;
    for (const match of batchMatches) {
      current += 1;
      setBatchProgress({ current, total: batchMatches.length });
      const releaseActionList = releaseActions(match);
      const action =
        releaseActionList.find((candidate) => candidate.kind !== "browser" && candidate.kind !== "web") ??
        releaseActionList[0];
      if (!action || action.kind === "browser" || action.kind === "web") {
        failed += 1;
        continue;
      }
      try {
        const sourceUri = action.uri;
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
        console.error("[DownloadWizard] batch item failed:", err);
        failed += 1;
      }
    }
    setBatchRunning(false);
    setBatchProgress(null);
    setBatchSelected(new Set());
    if (failed === 0) showToast(t("downloadModal.batchDone", { count: ok }), "success");
    else showToast(t("downloadModal.batchPartial", { ok, failed }), "error");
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
    postActions,
    showToast,
    onClose,
    t,
  ]);

  // Metadata / file list progress (magnet list-only add or resolver handoff).
  const metadataEnteredAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (processStep !== "fetching_metadata" || !tempTorrentId) {
      metadataEnteredAtRef.current = null;
      return;
    }
    if (metadataEnteredAtRef.current == null) {
      metadataEnteredAtRef.current = Date.now();
    }
    const onFilesReady = (): boolean => {
      const download = activeDownloads.find((item) => item.id === tempTorrentId);
      if (download && download.files && download.files.length > 0) {
        setSelectedFiles(new Set(download.files.map((_, index) => index)));
        setProcessStep("file_selection");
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
        void invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch(
          (error) => console.error("Failed to clean up timed-out temporary torrent:", error),
        );
      }
      setTempTorrentId(null);
      tempIdReusesExistingRef.current = false;
      setMetadataTimedOut(true);
      setError(t("downloadModal.metadataTimeout"));
      setProcessStep("idle");
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [activeDownloads, processStep, tempTorrentId, t]);

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      if (tempTorrentIdRef.current && !tempIdReusesExistingRef.current) {
        void invoke("torrent_remove", { id: tempTorrentIdRef.current, deleteFiles: true }).catch(
          (error) => console.error("Failed to clean up temporary torrent on unmount:", error),
        );
      }
    };
  }, []);

  useEffect(() => {
    if (processStep === "starting") {
      setElapsedSec(0);
    }
  }, [processStep]);
  useDeferredVisibleInterval(
    () => setElapsedSec((seconds) => seconds + 1),
    1000,
    processStep === "starting",
  );

  useEffect(() => {
    if (processStep === "idle" && activeAction && activeAction.kind !== "magnet" && activeAction.kind !== "torrent") {
      if (chooseFiles) setChooseFiles(false);
    }
  }, [processStep, activeAction, chooseFiles]);

  // Keyboard + focus containment.
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const nestedDialogOpenRef = useRef(false);
  nestedDialogOpenRef.current = confirmCancelOpen || batchConfirmOpen || compareOpen || diskConfirmOpen;

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (nestedDialogOpenRef.current) return;
      if (processStep === "starting") return;
      if (processStep === "fetching_metadata" || processStep === "file_selection") {
        cancelFileListing();
        return;
      }
      if (processStep === "resolver_capture") return;
      if (wizardStep === "download") {
        setWizardStep("release");
        return;
      }
      if (wizardStep === "release") {
        setWizardStep("site");
        return;
      }
      handleCloseAttempt();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [processStep, wizardStep, handleCloseAttempt, cancelFileListing]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => dialog.focus({ preventScroll: true }), 40);
    const onKey = (event: KeyboardEvent): void => {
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

  // ── Derived display values ──────────────────────────────────────────
  const canGoRelease = selectedSiteId !== null;
  const canGoDownload = selectedMatch !== null;
  const visibleSourceCount = displaySources.length;
  const descriptionSiteLabel = selectedSiteName;
  const resolverCapture = resolver.capture;
  const resolverCaptureQueue = resolver.captureQueue;
  const resolverSession = resolver.session;
  const filesFetching = processStep === "fetching_metadata";

  const handleStepSelect = useCallback((step: WizardStep): void => {
    if (processStep !== "idle") return;
    if (step !== "release" && batchMode) {
      setBatchMode(false);
      setBatchSelected(new Set());
    }
    if (step === "site") setWizardStep("site");
    else if (step === "release" && selectedSiteId !== null) setWizardStep("release");
    else if (step === "download" && selectedMatch !== null) setWizardStep("download");
  }, [processStep, selectedSiteId, selectedMatch, batchMode]);

  const footerPrimaryLabel = (() => {
    if (resolverSession) return t("downloadModal.resolverBackToWebsite");
    if (activeAction?.kind === "browser") return t("downloadModal.openInBrowserResolver");
    if (activeAction?.kind === "web") return t("downloadModal.openInBrowser");
    if (chooseFiles && activeAction && (activeAction.kind === "magnet" || activeAction.kind === "torrent")) {
      return t("downloadModal.selectFiles");
    }
    if (activeAction?.kind === "direct") return t("downloadModal.wizardStartDirect");
    if (activeAction?.kind === "magnet" || activeAction?.kind === "torrent") {
      return t("downloadModal.wizardStartTorrent");
    }
    return t("downloadModal.startDownload");
  })();

  const footerPrimaryDisabled =
    !selectedMatch ||
    (!resolverSession && activeAction === null) ||
    (!resolverSession &&
      activeAction != null &&
      activeAction.kind !== "browser" &&
      activeAction.kind !== "web" &&
      !savePath);

  const handleFooterPrimary = (): void => {
    if (resolverSession) {
      void resolver.focusResolver();
      return;
    }
    if (
      chooseFiles &&
      activeAction &&
      (activeAction.kind === "magnet" || activeAction.kind === "torrent")
    ) {
      void handleFetchFiles();
      return;
    }
    void handleStart();
  };

  return createPortal(
    <>
      <div
        className="modal-backdrop dl-modal-backdrop dlm-backdrop dlw-backdrop"
        onMouseDown={() => {
          if (processStep !== "starting" && !batchRunning) handleCloseAttempt();
        }}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="modal dl-modal dlm dlw-modal"
          onMouseDown={(event) => event.stopPropagation()}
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

          <WizardHeader
            gameName={gameName}
            gameCover={gameCover}
            step={wizardStep}
            searching={search.searching}
            progress={search.progress}
            resultCount={search.matches.length}
            sourceCount={visibleSourceCount}
            expert={expert}
            canGoRelease={canGoRelease}
            canGoDownload={canGoDownload}
            onStepSelect={handleStepSelect}
            onToggleExpert={(next) => {
              setExpert(next);
              if (!next) {
                setBatchMode(false);
                setBatchSelected(new Set());
                setCompareOpen(false);
                setCompareIds([]);
                setUseDebrid(false);
                setChooseFiles(false);
                setPostActions(null);
              }
            }}
            onClose={handleCloseAttempt}
          />

          <div className={`dlw-body${processStep === "resolver_capture" ? " dlw-body--resolver" : ""}`}>
            {processStep !== "resolver_capture" && (
              <OwnershipBanner
                ownership={ownership}
                step={
                  wizardStep === "site" && search.searching && allMatches.length === 0
                    ? "checking"
                    : "results"
                }
                gameName={gameName}
                steamAppId={steamAppId}
                onOpenStore={(url) => {
                  void openUrl(url);
                }}
              />
            )}

            {processStep === "idle" && wizardStep !== "site" && (
              <ConfidenceWarning
                matches={
                  selectedMatch
                    ? [selectedMatch]
                    : visibleSiteMatches.slice(0, 5)
                }
                gameName={gameName}
              />
            )}

            {processStep === "idle" && resolverSession && (
              <div className="dlw-resolver-banner" role="status">
                <span>{t("downloadModal.resolverOpened")}</span>
                <div className="dlw-resolver-banner-actions">
                  <Button variant="ghost" size="sm" onClick={() => void resolver.focusResolver()}>
                    {t("downloadModal.wizardFocusBrowser")}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void resolver.closeResolver()}>
                    {resolverSession.partsCaptured > 0
                      ? t("downloadModal.resolverDone")
                      : t("downloadModal.resolverClose")}
                  </Button>
                </div>
              </div>
            )}

            {processStep === "resolver_capture" && resolverCapture && (
              <ResolverCapturePanel
                request={resolverCapture.request}
                capture={resolverCapture.capture}
                queue={resolverCaptureQueue.map((entry) => entry.capture)}
                activeCaptureId={resolverCapture.capture.id}
                onSelectCapture={resolver.selectCapture}
                commandError={resolver.captureError}
                busy={resolver.captureBusy}
                onChangeFolder={() => void resolver.changeFolder()}
                onToggleAutoExtract={() => void resolver.toggleAutoExtract()}
              />
            )}

            {processStep === "fetching_metadata" && (() => {
              const live = activeDownloads.find((download) => download.id === tempTorrentId);
              return (
                <FetchingMetadataState
                  variant={tempTorrentId ? "swarm" : "fast"}
                  peers={live?.peers ?? 0}
                  seeds={live?.seeds ?? 0}
                  onCancel={cancelFileListing}
                />
              );
            })()}

            {processStep === "file_selection" && (
              <FileSelection
                files={
                  fetchedFiles ??
                  activeDownloads.find((download) => download.id === tempTorrentId)?.files ??
                  []
                }
                selectedFiles={selectedFiles}
                onChange={setSelectedFiles}
              />
            )}

            {processStep === "starting" && (() => {
              const liveUri = activeAction?.uri;
              const live = liveUri
                ? activeDownloads.find((download) => download.sourceUri === liveUri)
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

            {processStep === "idle" && wizardStep === "site" && (
              <SiteStep
                sources={displaySources}
                statuses={search.statuses}
                matches={search.matches}
                searching={search.searching}
                searchError={search.searchError}
                reliabilityFor={reliability.get}
                expert={expert}
                allDebridConfigured={allDebridConfigured}
                cacheStatuses={rowCacheStatuses}
                onSelectAllSites={() => {
                  setSelectedSiteId("all");
                  setSelectedId(null);
                  setWizardStep("release");
                }}
                onSelectSite={handleSelectSite}
                onRetrySource={search.retrySource}
                onOpenUrl={(url) => {
                  void openUrl(url).catch((error) => console.error("Failed to open site:", error));
                }}
                onOpenDebridSettings={() =>
                  navigate("/settings/downloads?section=downloads-debrid")
                }
                onRetryAll={() => search.runSearch()}
              />
            )}

            {processStep === "idle" && wizardStep === "release" && (
              <ReleaseStep
                siteName={descriptionSiteLabel}
                isAllSites={isAllSites}
                releases={visibleSiteMatches}
                totalCount={siteMatchesRaw.length}
                selectedId={selectedId}
                recommendedId={recommendedId}
                onSelect={setSelectedId}
                onContinue={(matchId) => {
                  const nextId = matchId ?? selectedId;
                  if (!nextId || !allMatches.some((match) => match.id === nextId)) return;
                  if (matchId) setSelectedId(matchId);
                  setWizardStep("download");
                }}
                installedVersion={installedVersion}
                isDownloaded={isDownloaded}
                detailLoading={detail.loading}
                detailError={detail.error}
                onRetryDetail={detail.retry}
                expert={expert}
                filters={filters}
                onFiltersChange={handleFiltersChange}
                onClearFilters={handleClearFilters}
                sourceFilterOptions={sourceFilterOptions}
                groupOptions={availableGroups}
                platformValues={platformValues}
                presets={presets}
                activePresetId={activePresetId}
                onApplyPreset={handleApplyPreset}
                onSavePreset={handleSavePreset}
                onDeletePreset={deletePreset}
                batchMode={batchMode}
                onToggleBatchMode={handleToggleBatchMode}
                batchSelected={batchSelected}
                onToggleBatch={handleToggleBatch}
                compareIds={compareIdSet}
                onToggleCompare={handleToggleCompare}
                compareCount={compareMatches.length}
                onOpenCompare={() => setCompareOpen(true)}
                cacheAvailable={cacheProbesAvailable}
                cacheStatuses={rowCacheStatuses}
                newerCount={newerCount}
                shownCount={visibleSiteMatches.length}
                weakCount={weakCount}
                hiddenWeakCount={hiddenWeakCount}
                showWeakMatches={showWeakMatches}
                onToggleWeak={() => setShowWeakMatches((value) => !value)}
                backendQuery={search.backendQuery}
                onBackendQueryChange={search.setBackendQuery}
                onBackendQuerySubmit={handleBackendQuerySubmit}
              />
            )}

            {processStep === "idle" && wizardStep === "download" && (
              <DownloadStep
                match={selectedMatch}
                actions={actions}
                selectedActionIndex={clampedActionIndex}
                onSelectAction={(index) =>
                  setSelectedActionUri(actions[index]?.uri ?? null)
                }
                installedVersion={installedVersion}
                isDownloaded={isDownloaded}
                detailLoading={detail.loading}
                detailError={detail.error}
                onRetryDetail={detail.retry}
                savePath={savePath}
                gameName={gameName}
                onPickPath={() => void handlePickSavePath()}
                createSubfolder={createSubfolder}
                onToggleSubfolder={setCreateSubfolder}
                requiredBytes={requiredBytes}
                onDiskStateChange={handleDiskStateChange}
                autoExtract={autoExtract}
                onAutoExtract={(value) => void handleAutoExtractChange(value)}
                expert={expert}
                chooseFiles={chooseFiles}
                onChooseFiles={setChooseFiles}
                onSelectFiles={() => void handleFetchFiles()}
                isFetchingFiles={filesFetching}
                useDebrid={useDebrid}
                onUseDebrid={setUseDebrid}
                debridConfigured={debridConfigured}
                cacheStatus={selectedCacheStatus}
                postActions={postActions}
                onPostActionsChange={setPostActions}
                onOpenDebridSettings={() =>
                  navigate("/settings/downloads?section=downloads-debrid")
                }
              />
            )}

            {error && processStep !== "resolver_capture" && (
              <div className="dl-inline-error-banner" role="alert">
                <div className="dl-inline-error-icon">
                  <AlertTriangle size={16} aria-hidden />
                </div>
                <div className="dl-inline-error-body">
                  <p className="dl-inline-error-msg">{error}</p>
                </div>
                <div className="dl-inline-error-actions">
                  {needsBrowserHint && activeAction && activeAction.kind !== "browser" && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        const target =
                          selectedMatch?.browserUrl || activeAction.uri;
                        if (!target) return;
                        void resolver.openBrowserResolver(
                          target,
                          selectedMatch?.sourceName ?? "Browser Resolver",
                        );
                      }}
                    >
                      {t("downloadModal.resolverOpen")}
                    </Button>
                  )}
                  {metadataTimedOut && (
                    <Button variant="secondary" size="sm" onClick={() => void handleStart()}>
                      {t("downloadModal.tryAgain")}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {expert && processStep === "idle" && (
              <QueuePreview
                downloads={queueDownloads}
                onOpenDownload={() => {
                  onClose();
                  navigate("/downloads");
                }}
                onPauseDownload={pauseDownload}
                onResumeDownload={resumeDownload}
              />
            )}

            {expert && compareMatches.length > 0 && (
              <CompareTray
                matches={compareMatches}
                onRemove={(id) => setCompareIds((prev) => prev.filter((item) => item !== id))}
                onClear={() => setCompareIds([])}
                onOpen={() => setCompareOpen(true)}
              />
            )}
          </div>

          <div className="dl-modal-footer dlw-footer">
            <div className="dl-modal-footer-info">
              {processStep === "resolver_capture" && resolverCapture ? (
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
              ) : selectedMatch && wizardStep !== "site" ? (
                <span className="dl-footer-selection">
                  <span className="dl-footer-source">{selectedMatch.sourceName}</span>
                  <span className="dl-footer-sep" aria-hidden>
                    ·
                  </span>
                  <span className="dl-footer-meta">
                    {selectedMatch.fileSize || t("downloadModal.unknownSize")}
                  </span>
                  {selectedMatch.matchScore > 0 && (
                    <>
                      <span className="dl-footer-sep" aria-hidden>
                        ·
                      </span>
                      <span className="dl-footer-meta">
                        {formatMatchPercent(selectedMatch.matchScore)}
                      </span>
                    </>
                  )}
                </span>
              ) : processStep === "file_selection" ? (
                <span className="dl-footer-count-text">
                  {t("downloadModal.totalFiles", {
                    count:
                      (fetchedFiles ??
                        activeDownloads.find((download) => download.id === tempTorrentId)?.files ??
                        []).length,
                  })}
                </span>
              ) : wizardStep === "site" ? (
                <span className="dl-footer-count-text">
                  {t("downloadModal.wizardStatusReady", {
                    sites: visibleSourceCount,
                    releases: search.matches.length,
                  })}
                </span>
              ) : (
                <span className="dl-footer-count-text">&nbsp;</span>
              )}
            </div>

            <div className="dl-modal-footer-actions">
              {processStep === "resolver_capture" && resolverCapture ? (() => {
                const capture = resolverCapture.capture;
                const phase = resolverCapturePhase(capture, resolverCapture.request);
                const active = resolverCaptureIsActive(capture, resolverCapture.request);
                const imported = phase === "imported";
                const failed = phase === "failed";
                const isTorrent = capture.kind === "magnet" || capture.kind === "torrent";
                return (
                  <>
                    <Button
                      variant="ghost"
                      onClick={() => void resolver.focusResolver()}
                      disabled={resolver.captureBusy}
                    >
                      {t("downloadModal.resolverBackToWebsite")}
                    </Button>
                    {imported ? (
                      <>
                        <Button
                          variant="ghost"
                          onClick={() => void resolver.showInFolder()}
                          disabled={resolver.captureBusy}
                        >
                          {t("settings.backup.showInFolder")}
                        </Button>
                        <Button
                          variant="primary"
                          onClick={resolver.done}
                          disabled={resolver.captureBusy}
                        >
                          {t("downloadModal.resolverDone")}
                        </Button>
                      </>
                    ) : failed ? (
                      <>
                        <Button
                          variant="ghost"
                          onClick={() => void resolver.dismissCapture()}
                          disabled={resolver.captureBusy}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          variant="primary"
                          onClick={() => void resolver.retryCapture()}
                          isLoading={resolver.captureBusy}
                          disabled={!capture.retryable}
                        >
                          {t("downloadModal.tryAgain")}
                        </Button>
                      </>
                    ) : active ? (
                      phase === "downloading" ? (
                        <Button
                          variant="ghost"
                          onClick={() => void resolver.dismissCapture()}
                          disabled={resolver.captureBusy}
                        >
                          {t("common.cancel")}
                        </Button>
                      ) : null
                    ) : (
                      <>
                        <Button
                          variant="ghost"
                          onClick={() => void resolver.dismissCapture()}
                          disabled={resolver.captureBusy}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          variant="primary"
                          onClick={() => void resolver.confirmCapture()}
                          isLoading={resolver.captureBusy}
                        >
                          {isTorrent
                            ? t("downloadModal.selectFiles")
                            : t("downloadModal.startDownload")}
                        </Button>
                      </>
                    )}
                  </>
                );
              })() : processStep === "file_selection" ? (
                <>
                  <Button variant="ghost" onClick={cancelFileListing}>
                    {t("common.cancel")}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => void handleConfirmFileSelection()}
                    disabled={selectedFiles.size === 0}
                  >
                    {t("downloadModal.confirmDownload", { count: selectedFiles.size })}
                  </Button>
                </>
              ) : processStep === "fetching_metadata" || processStep === "starting" ? (
                <Button variant="ghost" onClick={handleCloseAttempt}>
                  {t("common.cancel")}
                </Button>
              ) : batchMode ? (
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
              ) : wizardStep === "site" ? (
                <Button variant="ghost" onClick={handleCloseAttempt}>
                  {t("common.close")}
                </Button>
              ) : wizardStep === "release" ? (
                <>
                  <Button
                    variant="ghost"
                    onClick={() => setWizardStep("site")}
                  >
                    {t("downloadModal.wizardBack")}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!selectedMatch}
                    onClick={() => selectedMatch && setWizardStep("download")}
                  >
                    {t("downloadModal.wizardContinue")}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    onClick={() => setWizardStep("release")}
                    disabled={Boolean(resolverSession)}
                  >
                    {t("downloadModal.wizardBack")}
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleFooterPrimary}
                    disabled={footerPrimaryDisabled}
                  >
                    {footerPrimaryLabel}
                  </Button>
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
        onConfirm={() => void handleBatchDownload()}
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
