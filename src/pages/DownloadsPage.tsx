import {
  lazy,
  useMemo,
  useState,
  useEffect,
  useCallback,
  useDeferredValue,
  useRef,
} from "react";
import { useDownloadActions, useDownloadLive, useDownloadSettings } from "../context/DownloadContext";
import { useToast } from "../context/ToastContext";
import { useSizeUnit } from "../hooks/useSizeUnit";
import { usePersistedState } from "../hooks/usePersistedState";
import {
  compareDownloads,
  formatBytesShort,
  isActiveStatus,
  isWithinScheduleWindow,
  matchesSearchQuery,
  matchesStatusFilter,
  type DownloadSort,
  type DownloadStatusFilter,
  type TorrentDownload,
} from "../types/download";
import BandwidthHero from "../components/downloads/BandwidthHero";
import BandwidthSparkline from "../components/downloads/BandwidthSparkline";
import DownloadsToolbar from "../components/downloads/DownloadsToolbar";
import DownloadsFilterBar, { type DownloadViewMode } from "../components/downloads/DownloadsFilterBar";
import DownloadRow from "../components/downloads/DownloadRow";
import { DownloadGridCard } from "../components/downloads/DownloadGridCard";
import TorrentDetailModal from "../components/downloads/TorrentDetailModal";
import type { DownloadMenuState } from "../components/downloads/downloadMenuState";
import ContextMenu from "../components/ui/ContextMenu";
import DownloadsTabs, { type DownloadsTabKey } from "../components/downloads/DownloadsTabs";
import DownloadsHistoryTab from "../components/downloads/DownloadsHistoryTab";
import StoreInstallsSection from "../components/downloads/StoreInstallsSection";
import PageWidget from "../components/PageWidget";
import { Button, ConfirmModal, PageHeader, Skeleton } from "../components/ui";
import { createPortal } from "react-dom";
import { DocsHelpButton } from "../components/docs/DocsHelp";
import { useLanguage } from "../context/LanguageContext";
import { useVirtualCollection } from "../hooks/useVirtualCollection";
import { useWindowedRows } from "../hooks/useWindowedRows";
import { useIdlePrefetch, usePrefetchOnIntent } from "../utils/preload";
import {
  preloadAddDownloadModal,
  preloadDownloadStatsModal,
  preloadDownloadsScheduledTab,
} from "../utils/preloads";
// Stats (61 KB), the add-download flow (37 KB) and the scheduler tab are
// all opened on demand; keeping them out of the initial downloads chunk
// means the queue paints from a third of the code.
const DownloadStatsModal = lazy(
  () => import("../components/downloads/DownloadStatsModal"),
);
const AddDownloadModal = lazy(
  () => import("../components/downloads/AddDownloadModal"),
);
const DownloadsScheduledTab = lazy(
  () => import("../components/downloads/DownloadsScheduledTab"),
);
import AsyncSurface from "../components/AsyncSurface";
import "../styles/page-downloads.css";
import "../styles/downloads-v2.css";
import "../styles/download-stats-v2.css";
import "../styles/download-scheduler-v2.css";
import "../styles/download-history-v2.css";
import "../styles/download.css";

export default function DownloadsPage() {
  const { t } = useLanguage();
  const { downloads, activeDownloads, history, loading, historyLoading } = useDownloadLive();
  const { refreshHistory, pauseDownload, resumeDownload, removeDownload } =
    useDownloadActions();
  const { schedulerConfig } = useDownloadSettings();
  const { showToast } = useToast();
  const { unit } = useSizeUnit();

  // ── Search / filter / sort / view mode state ─────────────────────
  const [query, setQuery] = useState("");
  // Typing stays immediate; the potentially large filter/sort pass follows at
  // a lower priority and never blocks the keystroke itself.
  const deferredQuery = useDeferredValue(query);
  const [statusFilter, setStatusFilter] = useState<DownloadStatusFilter>("all");
  const [sort, setSort] = useState<DownloadSort>("added-desc");
  const [viewMode, setViewMode] = usePersistedState<DownloadViewMode>(
    "gamelib.downloads.view_mode_v1",
    "detailed",
    ["detailed", "grid", "compact"],
  );
  const [activeTab, setActiveTab] = usePersistedState<DownloadsTabKey>(
    "gamelib.downloads.tab_v1",
    "active",
    ["active", "scheduled", "history"],
  );

  // ── Multi-select state ───────────────────────────────────────────
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  // Menus and the torrent detail modal outlive the virtual row that opened
  // them, so scrolling a row away cannot discard its open surface.
  const [downloadMenu, setDownloadMenu] = useState<DownloadMenuState | null>(null);
  const [detailDownloadId, setDetailDownloadId] = useState<string | null>(null);

  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;

  // ── Statistics modal state ───────────────────────────────────────
  const [statsModalOpen, setStatsModalOpen] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);

  // Both dialogs render on demand from their own state above, so warming the
  // chunk on intent never conflicts with it: the lazy element still mounts
  // only when its flag flips. The Add trigger is a Button in this file; the
  // Stats trigger lives inside BandwidthHero, so its intent is read on the
  // hero wrapper that holds it (focus bubbles from the button too).
  const addIntent = usePrefetchOnIntent(preloadAddDownloadModal);
  const statsIntent = usePrefetchOnIntent(preloadDownloadStatsModal);
  useIdlePrefetch(preloadAddDownloadModal, 3000);

  // Per-bucket counts for the filter pill badges
  const STATUS_FILTER_LABEL_KEY: Record<DownloadStatusFilter, string> = {
    all: "downloadsFilter.statusAll",
    downloading: "downloadsFilter.statusActive",
    seeding: "downloadRow.badgeSeeding",
    queued: "download.status.queued",
    paused: "downloadsFilter.statusPaused",
    completed: "downloadsFilter.statusCompleted",
    error: "downloadsFilter.statusErrored",
  };

  const counts = useMemo<Record<DownloadStatusFilter, number>>(() => {
    const c: Record<DownloadStatusFilter, number> = {
      all: downloads.length,
      downloading: 0,
      seeding: 0,
      queued: 0,
      paused: 0,
      completed: 0,
      error: 0,
    };
    for (const d of downloads) {
      if (matchesStatusFilter(d, "downloading")) c.downloading += 1;
      else if (matchesStatusFilter(d, "seeding")) c.seeding += 1;
      else if (matchesStatusFilter(d, "queued")) c.queued += 1;
      else if (matchesStatusFilter(d, "paused")) c.paused += 1;
      else if (matchesStatusFilter(d, "completed")) c.completed += 1;
      else if (matchesStatusFilter(d, "error")) c.error += 1;
    }
    return c;
  }, [downloads]);

  const comparator = useMemo(() => compareDownloads(sort), [sort]);

  // Unified filtered downloads list
  const filteredDownloads = useMemo(() => {
    return downloads
      .filter(
        (d) => matchesSearchQuery(d, deferredQuery) && matchesStatusFilter(d, statusFilter),
      )
      .sort(comparator);
  }, [downloads, deferredQuery, statusFilter, comparator]);

  const getDownloadKey = useCallback((download: TorrentDownload) => download.id, []);
  const queueVirtual = useVirtualCollection({
    items: filteredDownloads,
    getItemKey: getDownloadKey,
    estimateHeight: viewMode === "compact" ? 44 : 76,
    threshold: 40,
    overscan: 4,
    resetKey: `${viewMode}:${statusFilter}:${deferredQuery}`,
    containerKey: `downloads:${viewMode}`,
  });

  const gridRef = useRef<HTMLDivElement>(null);
  const gridWindow = useWindowedRows<HTMLDivElement>({
    containerRef: gridRef,
    itemCount: filteredDownloads.length,
    threshold: 40,
    overscan: 2,
    containerKey: `downloads-grid:${viewMode}`,
    resetKey: `${viewMode}:${statusFilter}:${deferredQuery}`,
    measure: (element) => {
      const card = element.querySelector<HTMLElement>(".dl-card");
      if (!card) return;
      const rowHeight = card.getBoundingClientRect().height;
      if (rowHeight <= 0) return;
      const style = getComputedStyle(element);
      const gap =
        Number.parseFloat(style.columnGap) ||
        Number.parseFloat(style.gap) ||
        0;
      const cardWidth = card.getBoundingClientRect().width;
      const cols =
        cardWidth > 0
          ? Math.max(1, Math.round((element.clientWidth + gap) / (cardWidth + gap)))
          : 1;
      return { rowHeight, gap, cols };
    },
  });
  const gridCols = Math.max(1, gridWindow.geometry.cols);
  const gridFirst = gridWindow.active ? gridWindow.firstRow * gridCols : 0;
  const gridLast = gridWindow.active
    ? Math.min(filteredDownloads.length, (gridWindow.lastRow + 1) * gridCols)
    : filteredDownloads.length;
  const gridTopSpace = gridWindow.active ? gridWindow.firstRow * gridWindow.rowStride : 0;
  const gridBottomSpace = gridWindow.active
    ? Math.max(0, (gridWindow.rowCount - gridWindow.lastRow - 1) * gridWindow.rowStride)
    : 0;

  const scheduledCount = useMemo(
    () => downloads.filter((d) => d.status.kind === "queued" || d.status.kind === "paused").length,
    [downloads],
  );
  const windowOpen = useMemo(
    () =>
      schedulerConfig.enabled &&
      schedulerConfig.windowEnabled &&
      isWithinScheduleWindow(schedulerConfig),
    [schedulerConfig],
  );

  // ── Confirmation modals state ────────────────────────────────────
  const [deletingContext, setDeletingContext] = useState<TorrentDownload | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const [removingContext, setRemovingContext] = useState<TorrentDownload | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);

  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  // ── Keyboard Shortcuts (Ctrl+A to select all, Esc to clear selection) ──
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea" || activeTag === "select") {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (filteredDownloads.length > 0) {
          e.preventDefault();
          setSelectedIds(new Set(filteredDownloads.map((d) => d.id)));
        }
      } else if (e.key === "Escape" && selectedIds.size > 0) {
        e.preventDefault();
        setSelectedIds(new Set());
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [filteredDownloads, selectedIds]);

  // ── Handlers ─────────────────────────────────────────────────────
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedIds(new Set(filteredDownloads.map((d) => d.id)));
  }, [filteredDownloads]);

  const handleDeselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handlePause = useCallback(async (id: string) => {
    try {
      await pauseDownload(id);
    } catch (err) {
      showToast(t("downloads.pauseFailed", { error: String(err) }), "error");
    }
  }, [pauseDownload, showToast, t]);

  const handleResume = useCallback(async (id: string) => {
    try {
      await resumeDownload(id);
    } catch (err) {
      showToast(t("downloads.resumeFailed", { error: String(err) }), "error");
    }
  }, [resumeDownload, showToast, t]);

  const handleRemove = useCallback(async (id: string) => {
    const target = downloadsRef.current.find((d) => d.id === id);
    if (target && isActiveStatus(target.status)) {
      setRemovingContext(target);
      return;
    }
    try {
      await removeDownload(id, false);
      showToast(t("downloads.removed"), "info");
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    } catch (err) {
      showToast(t("downloads.removeFailed", { error: String(err) }), "error");
    }
  }, [removeDownload, showToast, t]);

  const confirmRemoveActive = async () => {
    if (!removingContext) return;
    const target = removingContext;
    setRemovingBusy(true);
    try {
      await removeDownload(target.id, false);
      showToast(t("downloads.removedNamed", { name: target.name }), "info");
      setRemovingContext(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
    } catch (err) {
      showToast(t("downloads.removeFailed", { error: String(err) }), "error");
    } finally {
      setRemovingBusy(false);
    }
  };

  const handleDeleteFiles = useCallback((download: TorrentDownload) => {
    setDeletingContext(download);
  }, []);

  const handleToggleExpanded = useCallback((id: string) => {
    setExpandedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleMenuOpen = useCallback((state: DownloadMenuState) => {
    setDownloadMenu(state);
  }, []);

  const closeDownloadMenu = useCallback(() => setDownloadMenu(null), []);

  const handleShowDetails = useCallback((download: TorrentDownload) => {
    setDownloadMenu(null);
    setDetailDownloadId(download.id);
  }, []);

  const confirmDelete = async () => {
    if (!deletingContext) return;
    const target = deletingContext;
    setDeletingBusy(true);
    try {
      await removeDownload(target.id, true);
      showToast(
        target.autoExtract
          ? t("downloads.deletedArchives", { name: target.name })
          : t("downloads.deletedFromDisk", { name: target.name }),
        "info",
      );
      setDeletingContext(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
    } catch (err) {
      showToast(t("downloads.deleteFailed", { error: String(err) }), "error");
    } finally {
      setDeletingBusy(false);
    }
  };

  const [batchProgress, setBatchProgress] = useState<string | null>(null);

  /** Run a batch op with limited parallelism; report honest counts. */
  const runBatch = async (
    label: string,
    op: (id: string) => Promise<void>
  ): Promise<{ succeeded: number; failed: { id: string; error: string }[] }> => {
    const ids = [...selectedIds];
    const failed: { id: string; error: string }[] = [];
    let succeeded = 0;
    let done = 0;
    setBatchProgress(t("downloads.batchProgressStart", { label, total: ids.length }));
    for (let i = 0; i < ids.length; i += 4) {
      const chunk = ids.slice(i, i + 4);
      const results = await Promise.allSettled(chunk.map((id) => op(id)));
      results.forEach((result, j) => {
        if (result.status === "fulfilled") succeeded += 1;
        else failed.push({ id: chunk[j], error: String(result.reason) });
        done += 1;
      });
      setBatchProgress(t("downloads.batchProgress", { label, done, total: ids.length, succeeded }));
    }
    setBatchProgress(null);
    return { succeeded, failed };
  };

  const reportBatch = (
    label: string,
    result: { succeeded: number; failed: { id: string; error: string }[] }
  ) => {
    if (result.failed.length === 0) {
      showToast(t("downloads.batchResult", { label, succeeded: result.succeeded }), "success");
      return;
    }
    const names = result.failed
      .slice(0, 3)
      .map((f) => {
        const d = downloadsRef.current.find((x) => x.id === f.id);
        return `${d?.name ?? f.id}: ${f.error}`;
      })
      .join("; ");
    showToast(
      t("downloads.batchResultFailed", { label, succeeded: result.succeeded, failed: result.failed.length, names }),
      "error"
    );
  };

  // Batch actions on selected IDs
  const handleBatchPause = async () => {
    const result = await runBatch(t("downloads.batchPause"), pauseDownload);
    reportBatch(t("downloads.batchPaused"), result);
  };

  const handleBatchResume = async () => {
    const result = await runBatch(t("downloads.batchResume"), resumeDownload);
    reportBatch(t("downloads.batchResumed"), result);
  };

  const handleBatchRemove = async () => {
    const result = await runBatch(t("common.remove"), (id) => removeDownload(id, false));
    reportBatch(t("downloads.batchRemoved"), result);
    if (result.failed.length === 0) setSelectedIds(new Set());
    else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        result.failed.forEach((f) => next.delete(f.id));
        return next;
      });
    }
  };

  const handleBatchConfirmDelete = async () => {
    setBatchBusy(true);
    try {
      const result = await runBatch(t("common.delete"), (id) => removeDownload(id, true));
      reportBatch(t("downloads.batchDeleted"), result);
      if (result.failed.length === 0) {
        setSelectedIds(new Set());
        setBatchDeleteOpen(false);
      } else {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          result.failed.forEach((f) => next.delete(f.id));
          return next;
        });
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const clearFilters = useCallback(() => {
    setQuery("");
    setStatusFilter("all");
  }, []);

  const expandAll = useCallback(() => {
    setExpandedIds(new Set(filteredDownloads.map((d) => d.id)));
  }, [filteredDownloads]);

  const collapseAll = useCallback(() => setExpandedIds(new Set()), []);

  // Calculate sum of bytes for selected items
  const selectedBytes = useMemo(() => {
    return Array.from(selectedIds).reduce((acc, id) => {
      const d = downloads.find((item) => item.id === id);
      return acc + (d ? d.downloaded : 0);
    }, 0);
  }, [selectedIds, downloads]);

  const detailDownload = useMemo(
    () =>
      detailDownloadId
        ? downloads.find((download) => download.id === detailDownloadId) ?? null
        : null,
    [detailDownloadId, downloads],
  );

  return (
    <div className="dl-page page dlp">
      <PageWidget page="downloads" widget="downloadsHeader">
      <div className="ui-item-downloadsHeader">
        <PageHeader
          eyebrow={t("downloads.eyebrow")}
          title={t("downloads.title")}
          description={t("downloads.description")}
          actions={
            <>
              <DocsHelpButton articleId="downloads" />
              <Button
                variant="primary"
                {...addIntent}
              onClick={() => setAddModalOpen(true)}
              leftIcon={
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ width: 15, height: 15 }}
                  aria-hidden="true"
                >
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              }
            >
                {t("downloads.addDownload")}
              </Button>
            </>
          }
        />
      </div>
      </PageWidget>

      {/* Hero Control Center (persistent across tabs) */}
      <PageWidget page="downloads" widget="downloadsHero">
      <div className="ui-item-downloadsHero" {...statsIntent}>
        <BandwidthHero
          onOpenStats={() => {
            setStatsModalOpen(true);
            // Pick up rows written by completions/removals since hydration,
            // and show the loading state instead of an empty table meanwhile.
            void refreshHistory();
          }}
        />
      </div>
      </PageWidget>

      {/* Section switcher */}
      <PageWidget page="downloads" widget="downloadsTabs">
      <div className="ui-item-downloadsTabs">
        <DownloadsTabs
          activeTab={activeTab}
          onTabChange={setActiveTab}
          onTabIntent={(tab) => {
            if (tab === "scheduled") preloadDownloadsScheduledTab();
          }}
          counts={{
            active: activeDownloads.length,
            scheduled: scheduledCount,
            history: history.length,
          }}
          windowOpen={windowOpen}
        />
      </div>
      </PageWidget>

      {activeTab === "active" && (
        <>
          {/* Network sparkline */}
          <PageWidget page="downloads" widget="dashboard">
          <PageWidget page="downloads" widget="downloadsSparkline">
          <div className="ui-complete-only ui-item-dashboard ui-item-downloadsSparkline">
            <BandwidthSparkline />
          </div>
          </PageWidget>
          </PageWidget>

          {/* Filter and View Mode Switcher */}
          <PageWidget page="downloads" widget="downloadsFilter">
          <div className="ui-item-downloadsFilter">
            <DownloadsFilterBar
              query={query}
              onQueryChange={setQuery}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              sort={sort}
              onSortChange={setSort}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              counts={counts}
            />
          </div>
          </PageWidget>

      {/* Store-side transfers first: they belong to another program, so
          they sit apart from the queue GameIndex actually owns. */}
      <StoreInstallsSection />

      {/* Main Downloads List / Grid / Table Section */}
      <PageWidget page="downloads" widget="downloadsQueue">
      <section className="dl-section ui-item-downloadsQueue" aria-label={t("downloads.title")}>
        <div className="dl-section-header">
          <h3 className="dl-section-title">
            {statusFilter === "all"
              ? t("downloads.title")
              : counts[statusFilter] !== undefined
              ? `${counts[statusFilter]} ${t(STATUS_FILTER_LABEL_KEY[statusFilter])}`
              : t("downloads.title")}
            {filteredDownloads.length > 0 && (
              <span className="dl-section-count">{filteredDownloads.length}</span>
            )}
          </h3>

          <div className="dl-expand-controls">
            <Button variant="ghost" size="sm" onClick={expandAll} disabled={filteredDownloads.length === 0}>
              {t("common.expandAll")}
            </Button>
            <Button variant="ghost" size="sm" onClick={collapseAll} disabled={expandedIds.size === 0}>
              {t("common.collapseAll")}
            </Button>
          </div>

          <DownloadsToolbar
            selectedCount={selectedIds.size}
            totalVisibleCount={filteredDownloads.length}
            onSelectAll={handleSelectAll}
            onDeselectAll={handleDeselectAll}
            onPauseSelected={handleBatchPause}
            onResumeSelected={handleBatchResume}
            onRemoveSelected={handleBatchRemove}
            onDeleteSelected={() => setBatchDeleteOpen(true)}
          />
        </div>

        {batchProgress && (
          <p className="dl-batch-progress" role="status" aria-live="polite">
            {batchProgress}
          </p>
        )}

        {/* Empty States & Content Presentation */}
        {loading && downloads.length === 0 ? (
          <div className="dl-list-skeleton" role="status" aria-label={t("downloads.loading")}>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} shape="rect" height="64px" />
            ))}
          </div>
        ) : filteredDownloads.length === 0 && downloads.length > 0 ? (
          <div className="dl-list-no-match" role="status">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              style={{ width: 32, height: 32, opacity: 0.4 }}
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <p>{t("downloads.noActiveMatch")}</p>
            <Button variant="secondary" size="sm" onClick={clearFilters}>
              {t("downloads.clearSearchResetFilters")}
            </Button>
          </div>
        ) : downloads.length === 0 ? (
          <div className="dl-list-empty">
            <div className="dl-list-empty-icon-wrap">
              <svg
                className="dl-list-empty-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </div>
            <h4 className="dl-list-empty-title">{t("downloads.noActive")}</h4>
            <p className="dl-list-empty-hint">{t("downloads.noActiveHint")}</p>
            <Button
              variant="primary"
              size="sm"
              style={{ marginTop: "var(--space-sm)" }}
              {...addIntent}
              onClick={() => setAddModalOpen(true)}
            >
              {t("downloads.addDownload")}
            </Button>
          </div>
        ) : viewMode === "grid" ? (
          <div className="dl-grid-view" ref={gridRef}>
            {gridWindow.active && gridTopSpace > 0 && (
              <div
                className="dl-grid-spacer"
                aria-hidden="true"
                style={{ height: gridTopSpace }}
              />
            )}
            {filteredDownloads.slice(gridFirst, gridLast).map((d) => (
              <DownloadGridCard
                key={d.id}
                download={d}
                selected={selectedIds.has(d.id)}
                onToggleSelect={toggleSelect}
                onPause={handlePause}
                onResume={handleResume}
                onRemove={handleRemove}
                onDeleteFiles={handleDeleteFiles}
                onMenuOpen={handleMenuOpen}
              />
            ))}
            {gridWindow.active && gridBottomSpace > 0 && (
              <div
                className="dl-grid-spacer"
                aria-hidden="true"
                style={{ height: gridBottomSpace }}
              />
            )}
          </div>
        ) : (
          <div
            className={`dl-list${viewMode === "compact" ? " dl-list--compact" : ""}`}
            ref={queueVirtual.containerRef}
          >
            {queueVirtual.active && queueVirtual.topSpacer > 0 && (
              <div
                className="dl-virtual-spacer"
                aria-hidden="true"
                style={{ height: queueVirtual.topSpacer }}
              />
            )}
            {(queueVirtual.active ? queueVirtual.visibleItems : filteredDownloads).map((d) => (
              <DownloadRow
                key={d.id}
                download={d}
                compact={viewMode === "compact"}
                selected={selectedIds.has(d.id)}
                expanded={expandedIds.has(d.id)}
                onToggleSelect={toggleSelect}
                onToggleExpanded={handleToggleExpanded}
                onPause={handlePause}
                onResume={handleResume}
                onRemove={handleRemove}
                onDeleteFiles={handleDeleteFiles}
                onMenuOpen={handleMenuOpen}
                onShowDetails={handleShowDetails}
                itemRef={queueVirtual.active ? queueVirtual.registerItem(d.id) : undefined}
              />
            ))}
            {queueVirtual.active && queueVirtual.bottomSpacer > 0 && (
              <div
                className="dl-virtual-spacer"
                aria-hidden="true"
                style={{ height: queueVirtual.bottomSpacer }}
              />
            )}
          </div>
        )}
      </section>
      </PageWidget>
        </>
      )}

      {activeTab === "scheduled" && (
        <PageWidget page="downloads" widget="downloadsScheduled">
        <div className="ui-item-downloadsScheduled">
          <AsyncSurface timeoutMs={10_000}>
            <DownloadsScheduledTab />
          </AsyncSurface>
        </div>
        </PageWidget>
      )}

      {activeTab === "history" && (
        <PageWidget page="downloads" widget="downloadsHistory">
        <div className="ui-item-downloadsHistory">
          <DownloadsHistoryTab />
        </div>
        </PageWidget>
      )}

      {/* Delete Single from disk confirmation */}
      <ConfirmModal
        open={deletingContext !== null}
        title={
          deletingContext ? (
            <>
              {t("downloads.deleteDiskTitle")}{" "}
              <strong>{deletingContext.name}</strong>?
            </>
          ) : (
            t("downloads.deleteDiskTitle")
          )
        }
        message={
          deletingContext &&
          t("downloads.deleteDiskBody", {
            size: formatBytesShort(deletingContext.downloaded, unit),
            path: deletingContext.savePath,
          })
        }
        warning={
          deletingContext?.autoExtract &&
          t("downloads.deleteDiskWarning")
        }
        confirmLabel={
          deletingContext?.autoExtract
            ? t("downloads.deleteArchives")
            : t("downloads.deleteDiskLabel")
        }
        busy={deletingBusy}
        onConfirm={confirmDelete}
        onCancel={() => {
          if (!deletingBusy) setDeletingContext(null);
        }}
      />

      {/* Batch delete confirmation */}
      <ConfirmModal
        open={batchDeleteOpen}
        title={`${t("downloads.deleteDiskTitle")} (${t("downloads.countLabel", { count: selectedIds.size })})`}
        message={t("downloads.batchDeleteBody", {
          count: selectedIds.size,
          size: formatBytesShort(selectedBytes, unit),
        })}
        confirmLabel={t("downloads.deleteDiskLabel")}
        busy={batchBusy}
        onConfirm={handleBatchConfirmDelete}
        onCancel={() => {
          if (!batchBusy) setBatchDeleteOpen(false);
        }}
      />

      {/* Remove active download confirmation */}
      <ConfirmModal
        open={removingContext !== null}
        title={
          removingContext ? (
            <>
              {t("downloads.removeTitle")}{" "}
              <strong>{removingContext.name}</strong>?
            </>
          ) : (
            t("downloads.removeTitle")
          )
        }
        message={removingContext && t("downloads.removeBody")}
        confirmLabel={t("downloads.removeLabel")}
        busy={removingBusy}
        onConfirm={confirmRemoveActive}
        onCancel={() => {
          if (!removingBusy) setRemovingContext(null);
        }}
      />

      {downloadMenu && (
        <ContextMenu
          x={downloadMenu.x}
          y={downloadMenu.y}
          items={downloadMenu.items}
          onClose={closeDownloadMenu}
          ariaLabel={downloadMenu.displayName}
          header={
            <>
              <span className="context-menu-title" title={downloadMenu.displayName}>
                {downloadMenu.displayName}
              </span>
              <span className="ctx-badge">{downloadMenu.statusLabel}</span>
            </>
          }
        />
      )}

      {detailDownload && detailDownload.kind === "torrent" && (
        <TorrentDetailModal
          download={detailDownload}
          onClose={() => setDetailDownloadId(null)}
        />
      )}

      {detailDownload && detailDownload.kind !== "torrent" &&
        createPortal(
          <div className="dl-generic-detail-backdrop" onClick={() => setDetailDownloadId(null)}>
            <div
              className="dl-generic-detail"
              role="dialog"
              aria-modal="true"
              aria-label={detailDownload.name}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="dl-generic-detail__head">
                <h3>{detailDownload.name}</h3>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label={t("common.close")}
                  title={t("common.close")}
                  onClick={() => setDetailDownloadId(null)}
                >
                  ×
                </Button>
              </div>
              <dl className="dl-generic-detail__grid">
                <div>
                  <dt>{t("downloads.detailKind")}</dt>
                  <dd>{detailDownload.kind}</dd>
                </div>
                <div>
                  <dt>{t("downloads.detailStatus")}</dt>
                  <dd>{detailDownload.status.kind}</dd>
                </div>
                <div>
                  <dt>{t("downloads.detailSource")}</dt>
                  <dd>{detailDownload.sourceName || "—"}</dd>
                </div>
                <div>
                  <dt>{t("downloads.detailDownloaded")}</dt>
                  <dd>
                    {formatBytesShort(detailDownload.downloaded, unit)}
                    {detailDownload.totalSize
                      ? ` / ${formatBytesShort(detailDownload.totalSize, unit)}`
                      : ""}
                  </dd>
                </div>
                <div>
                  <dt>{t("downloads.detailSavePath")}</dt>
                  <dd title={detailDownload.savePath}>{detailDownload.savePath}</dd>
                </div>
                <div>
                  <dt>{t("downloads.detailSpeed")}</dt>
                  <dd>{formatBytesShort(detailDownload.downloadSpeed, unit)}/s</dd>
                </div>
                {detailDownload.files && detailDownload.files.length > 0 && (
                  <div>
                    <dt>{t("downloads.detailFiles")}</dt>
                    <dd>{detailDownload.files.length}</dd>
                  </div>
                )}
              </dl>
              <div className="dl-generic-detail__foot">
                <Button variant="secondary" size="sm" onClick={() => setDetailDownloadId(null)}>
                  {t("common.close")}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Download Statistics & Diagnostics Modal */}
      {statsModalOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <DownloadStatsModal
            open={statsModalOpen}
            onClose={() => setStatsModalOpen(false)}
            downloads={downloads}
            history={history}
            historyLoading={historyLoading}
            onResetStats={refreshHistory}
          />
        </AsyncSurface>
      )}

      {/* Add Download Modal */}
      {addModalOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <AddDownloadModal
            open={addModalOpen}
            onClose={() => setAddModalOpen(false)}
          />
        </AsyncSurface>
      )}
    </div>
  );
}
