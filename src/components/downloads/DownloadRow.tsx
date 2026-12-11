import React, { useCallback, useMemo, type ReactNode, type Ref } from "react";
import { Info, MoreHorizontal, RotateCcw } from "lucide-react";
import { useSizeUnit } from "../../hooks/useSizeUnit";
import { useSpeedUnit } from "../../hooks/useSpeedUnit";
import { useDownloadCoverArt } from "../../hooks/useDownloadCoverArt";
import { useDownloadActions } from "../../context/DownloadContext";
import { useGameActions } from "../../context/GameContext";
import { useToast } from "../../context/ToastContext";
import { useLanguage } from "../../context/LanguageContext";
import { useVirtualCollection } from "../../hooks/useVirtualCollection";
import type { ContextMenuItem } from "../ui/ContextMenu";
import { useDownloadMenuItems } from "./downloadMenu";
import type { DownloadMenuState } from "./downloadMenuState";
import {
  PlayIcon,
  PauseIcon,
  ChevronIcon,
  PeersIcon,
  SeedsIcon,
  GameFallbackIcon,
} from "./DownloadIcons";
import {
  formatBytesPerSecond,
  formatBytesShort,
  formatProgress,
  getStatusError,
  getStatusLabel,
  getStatusClassSuffix,
  getActivityMessage,
  getDownloadDisplayName,
  isActiveStatus,
  formatEta,
  type TorrentDownload,
} from "../../types/download";

interface DownloadRowProps {
  download: TorrentDownload;
  compact?: boolean;
  selected?: boolean;
  expanded?: boolean;
  onToggleSelect?: (id: string) => void;
  onToggleExpanded?: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRemove: (id: string) => void;
  onDeleteFiles: (download: TorrentDownload) => void;
  onMenuOpen?: (state: DownloadMenuState) => void;
  onShowDetails?: (download: TorrentDownload) => void;
  itemRef?: Ref<HTMLDivElement>;
}

interface PrimaryAction {
  tone: "play" | "pause" | "resume" | "stop" | "retry";
  label: string;
  icon: ReactNode;
  onSelect: () => void;
}

export const DownloadRow = React.memo(
  ({
    download,
    compact = false,
    selected = false,
    expanded = false,
    onToggleSelect,
    onToggleExpanded,
    onPause,
    onResume,
    onRemove,
    onDeleteFiles,
    onMenuOpen,
    onShowDetails,
    itemRef,
  }: DownloadRowProps) => {
    const { unit: sizeUnit } = useSizeUnit();
    const { unit: speedUnit } = useSpeedUnit();
    const { launchGame } = useGameActions();
    const { updateSelectedFiles, setSeeding, retryDownload } = useDownloadActions();
    const { showToast } = useToast();
    const { t } = useLanguage();

    // Resolve game artwork from library or automated metadata search
    const { matchedGame, coverArtUrl: artworkUrl } = useDownloadCoverArt(download);

    const downloadMenuItems = useDownloadMenuItems(download, {
      matchedGame,
      onPause,
      onResume,
      onRemove,
      onDeleteFiles,
    });

    const status = download.status;
    const isPaused = status.kind === "paused";
    const isCompleted = status.kind === "completed";
    const isError = status.kind === "error";
    const isSeeding = status.kind === "seeding";
    const isDirect = download.kind === "direct" || download.kind === "debrid";
    const isPlayable = isCompleted && matchedGame && matchedGame.installed;

    const menuItems = useMemo<ContextMenuItem[]>(() => {
      return [
        {
          id: "torrent-details",
          label: t("torrentDetail.open"),
          icon: <Info size={15} />,
          onSelect: () => onShowDetails?.(download),
        },
        { id: "sep-details", separator: true },
        ...downloadMenuItems,
      ];
    }, [download, download.kind, downloadMenuItems, onShowDetails, t]);

    const handleToggleFile = useCallback(
      async (idx: number) => {
        if (!download.files) return;

        const currentSelected = download.files
          .map((f, i) => ({ selected: f.selected, index: i }))
          .filter((item) => item.selected)
          .map((item) => item.index);

        let newSelected: number[];
        if (download.files[idx].selected) {
          if (currentSelected.length <= 1) {
            showToast(t("downloadModal.fileSelectRequired"), "error");
            return;
          }
          newSelected = currentSelected.filter((i) => i !== idx);
        } else {
          newSelected = [...currentSelected, idx];
        }

        try {
          await updateSelectedFiles(download.id, newSelected);
        } catch (err) {
          showToast(t("downloadRow.fileSelectionFailed", { error: String(err) }), "error");
        }
      },
      [download.files, download.id, showToast, t, updateSelectedFiles],
    );

    // Stable labels object: a fresh `{ select }` per render would defeat the
    // memoized file list below on every progress tick.
    const fileLabels = useMemo(
      () => ({
        select: (name: string) => t("downloadRow.selectItem", { name }),
      }),
      [t],
    );

    const indeterminate = download.progress == null && isActiveStatus(status);
    const fileSelectionLocked =
      isCompleted || (download.kind === "debrid" && isActiveStatus(status));
    const errorMessage = getStatusError(status);
    const activity = getActivityMessage(download, t);
    const displayName = getDownloadDisplayName(download, t);

    const isStalledActivity =
      !isDirect &&
      status.kind === "downloading" &&
      download.peers > 0 &&
      download.downloadSpeed === 0 &&
      (download.totalSize ?? 0) > 0;

    // Swarm Health Calculation (0 to 4 bars)
    const swarmHealth = useMemo(() => {
      if (isDirect) return 4;
      if (isCompleted || isPaused) return 0;
      if (isStalledActivity) return 1;
      if (download.peers >= 15 || download.seeds >= 10) return 4;
      if (download.peers >= 5 || download.seeds >= 3) return 3;
      if (download.peers > 0 || download.seeds > 0) return 2;
      return 1;
    }, [isDirect, isCompleted, isPaused, isStalledActivity, download.peers, download.seeds]);

    const rowClass = [
      "dlrow",
      !onToggleSelect && "dlrow--no-check",
      compact && "dlrow--compact",
      selected && "dlrow--selected",
      isError && "dlrow--error",
      isCompleted && "dlrow--completed",
      isPaused && "dlrow--paused",
      isSeeding && "dlrow--seeding",
      indeterminate && "dlrow--indeterminate",
    ]
      .filter(Boolean)
      .join(" ");

    const handleLaunch = async () => {
      if (!matchedGame) return;
      try {
        await launchGame(matchedGame);
      } catch (err) {
        showToast(t("gameContext.launchFailed", { error: String(err) }), "error");
      }
    };

    const handleRetry = async () => {
      try {
        await retryDownload(download.id);
      } catch (err) {
        showToast(t("downloadRow.retryFailed", { error: String(err) }), "error");
      }
    };

    const handleStopSeeding = async () => {
      try {
        await setSeeding(download.id, false);
      } catch (err) {
        showToast(t("downloadRow.stopSeedingFailed", { error: String(err) }), "error");
      }
    };

    // One contextual primary per row; everything else lives in the menu.
    let primary: PrimaryAction | null = null;
    if (isPlayable) {
      primary = {
        tone: "play",
        label: t("game.play"),
        icon: <PlayIcon style={{ width: 12, height: 12 }} />,
        onSelect: handleLaunch,
      };
    } else if (isPaused) {
      primary = {
        tone: "resume",
        label: t("downloadRow.resume"),
        icon: <PlayIcon style={{ width: 12, height: 12 }} />,
        onSelect: () => onResume(download.id),
      };
    } else if (isSeeding) {
      primary = {
        tone: "stop",
        label: t("downloadRow.stopSeeding"),
        icon: <PauseIcon style={{ width: 12, height: 12 }} />,
        onSelect: handleStopSeeding,
      };
    } else if (isError) {
      primary = {
        tone: "retry",
        label: t("downloadRow.retry"),
        icon: <RotateCcw size={13} />,
        onSelect: handleRetry,
      };
    } else if (isActiveStatus(status)) {
      primary = {
        tone: "pause",
        label: t("downloadRow.pause"),
        icon: <PauseIcon style={{ width: 12, height: 12 }} />,
        onSelect: () => onPause(download.id),
      };
    }

    const eta =
      isActiveStatus(status) && download.downloadSpeed > 0 && download.totalSize != null
        ? formatEta(download.downloaded, download.totalSize, download.downloadSpeed, t)
        : "";

    const openMenuAt = (x: number, y: number) => {
      onMenuOpen?.({
        download,
        x,
        y,
        items: menuItems,
        displayName,
        statusLabel: getStatusLabel(status, t),
      });
    };

    const openMenuFromButton = (e: React.MouseEvent<HTMLButtonElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      openMenuAt(rect.right - 6, rect.bottom + 4);
    };

    return (
      <div
        className="dlrow-wrap"
        ref={itemRef}
        data-download-id={download.id}
        data-virtual-key={download.id}
      >
        <div
          className={rowClass}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenuAt(e.clientX, e.clientY);
          }}
        >
          {onToggleSelect && (
            <div className="dlrow-check" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                checked={selected}
                onChange={() => onToggleSelect(download.id)}
                aria-label={t("downloadRow.selectItem", { name: displayName })}
              />
            </div>
          )}

          <div className="dlrow-thumb" title={displayName}>
            {artworkUrl ? (
              <img
                src={artworkUrl}
                alt={displayName}
                className="dlrow-thumb-img"
                loading="lazy"
                decoding="async"
              />
            ) : (
              <div className="dlrow-thumb-ph">
                <GameFallbackIcon style={{ width: 18, height: 18 }} />
              </div>
            )}
          </div>

          <div className="dlrow-main">
            <div className="dlrow-head">
              <span className="dlrow-name" title={displayName}>
                {displayName}
              </span>

              <span
                className={`dlrow-status dlrow-status--${getStatusClassSuffix(status)}`}
                title={getStatusLabel(status, t)}
              >
                {getStatusLabel(status, t)}
              </span>

              {download.kind === "direct" && (
                <span className="dlrow-badge dlrow-badge--direct">{t("downloadRow.badgeDirect")}</span>
              )}
              {download.kind === "debrid" && (
                <span className="dlrow-badge dlrow-badge--debrid">{t("downloadRow.badgeDebrid")}</span>
              )}
              {download.kind === "debrid" && download.debridCached && (
                <span className="dlrow-badge dlrow-badge--cached">{t("downloadRow.badgeCached")}</span>
              )}

              <span className="dlrow-source" title={t("downloadRow.sourceTitle", { source: download.sourceName })}>
                {download.sourceName}
              </span>
            </div>

            <div className="dlrow-line">
              <div className="dlrow-bar">
                <div
                  className={`dlrow-bar-fill${status.kind === "downloading" ? " is-active" : ""}`}
                  style={{
                    width: indeterminate
                      ? "30%"
                      : `${Math.max(0, Math.min(100, (download.progress ?? 0) * 100))}%`,
                  }}
                />
              </div>
              <span className="dlrow-pct">{formatProgress(download.progress)}</span>
              <span className="dlrow-size">
                {formatBytesShort(download.downloaded, sizeUnit)}
                {download.totalSize != null && ` / ${formatBytesShort(download.totalSize, sizeUnit)}`}
              </span>
            </div>

            {isError && errorMessage ? (
              <div className="dlrow-error" role="alert">
                {errorMessage}
              </div>
            ) : (
              <div className="dlrow-meta">
                {isStalledActivity && activity && (
                  <span className="dlrow-meta-item dlrow-warn">{activity}</span>
                )}

                <span className="dlrow-meta-item dlrow-speed">
                  {isActiveStatus(status) && download.downloadSpeed > 0 ? (
                    <>↓ {formatBytesPerSecond(download.downloadSpeed, speedUnit)}</>
                  ) : isSeeding && download.uploadSpeed > 0 ? (
                    <>↑ {formatBytesPerSecond(download.uploadSpeed, speedUnit)}</>
                  ) : (
                    <span className="dlrow-speed-muted">
                      {isPaused
                        ? t("download.status.paused")
                        : isCompleted
                          ? t("downloadRow.done")
                          : "—"}
                    </span>
                  )}
                  {isActiveStatus(status) && download.uploadSpeed > 0 && (
                    <span className="dlrow-speed-up">
                      ↑ {formatBytesPerSecond(download.uploadSpeed, speedUnit)}
                    </span>
                  )}
                </span>

                {eta && <span className="dlrow-meta-item dlrow-eta">{eta}</span>}

                {isSeeding && (
                  <span className="dlrow-meta-item">
                    {t("downloadRow.seedingUploaded", {
                      size: formatBytesShort(download.uploaded ?? 0, sizeUnit),
                    })}
                  </span>
                )}

                {!isDirect && (download.peers > 0 || download.seeds > 0) && (
                  <span className="dlrow-meta-item dlrow-swarm">
                    <span title={t("downloadRow.peersInSwarm")}>
                      <PeersIcon style={{ width: 11, height: 11 }} />
                      {download.peers}
                    </span>
                    <span title={t("downloadRow.seeds")}>
                      <SeedsIcon style={{ width: 11, height: 11 }} />
                      {download.seeds}
                    </span>
                    {swarmHealth > 0 && (
                      <span
                        className={`dlrow-health dlrow-health--${swarmHealth}`}
                        title={t("downloadRow.swarmHealthTitle")}
                        aria-hidden="true"
                      >
                        <i />
                        <i />
                        <i />
                        <i />
                      </span>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="dlrow-actions">
            {download.files && download.files.length > 0 && (
              <button
                type="button"
                className={`dlrow-icon dlrow-disclosure${expanded ? " is-open" : ""}`}
                onClick={() => onToggleExpanded?.(download.id)}
                title={expanded ? t("downloadRow.hideFiles") : t("downloadRow.showFiles")}
                aria-label={expanded ? t("downloadRow.hideFiles") : t("downloadRow.showFiles")}
                aria-expanded={expanded}
              >
                <ChevronIcon style={{ width: 13, height: 13 }} />
              </button>
            )}

            {primary && (
              <button
                type="button"
                className={`dlrow-primary dlrow-primary--${primary.tone}`}
                onClick={primary.onSelect}
                title={primary.label}
              >
                {primary.icon}
                <span className="dlrow-primary-label">{primary.label}</span>
              </button>
            )}

            <button
              type="button"
              className="dlrow-icon dlrow-more"
              onClick={openMenuFromButton}
              title={t("downloads.rowActions")}
              aria-label={t("downloads.rowActions")}
              aria-haspopup="menu"
            >
              <MoreHorizontal size={15} />
            </button>
          </div>
        </div>

        {/* Collapsible Files Selection Drawer */}
        {expanded && download.files && download.files.length > 0 && (
          <div className="dlrow-files">
            <VirtualFileList
              downloadId={download.id}
              files={download.files}
              locked={fileSelectionLocked}
              sizeUnit={sizeUnit}
              onToggleFile={handleToggleFile}
              labels={fileLabels}
            />
          </div>
        )}
      </div>
    );
  },
);

interface VirtualFileListProps {
  downloadId: string;
  files: NonNullable<TorrentDownload["files"]>;
  locked: boolean;
  sizeUnit: ReturnType<typeof useSizeUnit>["unit"];
  onToggleFile: (index: number) => void;
  labels: { select: (name: string) => string };
}

interface IndexedFile {
  file: NonNullable<TorrentDownload["files"]>[number];
  index: number;
}

const FILE_VIRTUALIZE_AFTER = 30;
const FILE_ROW_ESTIMATE = 43;

interface VirtualFileRowProps {
  file: IndexedFile["file"];
  index: number;
  locked: boolean;
  sizeUnit: VirtualFileListProps["sizeUnit"];
  onToggleFile: (index: number) => void;
  labels: VirtualFileListProps["labels"];
  itemRef?: (element: HTMLElement | null) => void;
  virtualActive: boolean;
}

// Memoized per-file row: the progress merge reuses unchanged file objects,
// so on a tick that patches file A's progress only A re-renders instead of
// the whole visible file list.
const VirtualFileRow = React.memo(function VirtualFileRow({
  file,
  index,
  locked,
  sizeUnit,
  onToggleFile,
  labels,
  itemRef,
  virtualActive,
}: VirtualFileRowProps) {
  const isSkipped = !file.selected;
  return (
    <div
      className={`dl-file-item${isSkipped ? " dl-file-item--skipped" : ""}`}
      ref={itemRef}
      data-file-index={index}
      data-virtual-key={virtualActive ? String(index) : undefined}
    >
      <input
        type="checkbox"
        className="dl-file-checkbox"
        checked={file.selected}
        disabled={locked}
        onChange={() => onToggleFile(index)}
        aria-label={labels.select(file.name)}
      />
      <span
        className={`dl-file-name${isSkipped ? " dl-file-name--skipped" : ""}`}
        title={file.name}
      >
        {file.name}
      </span>
      <span className="dl-file-size">{formatBytesShort(file.size, sizeUnit)}</span>
      <div className="dl-file-progress-bar">
        <div
          className="dl-file-progress-fill"
          style={{
            width: `${Math.max(0, Math.min(100, (file.progress ?? 0) * 100))}%`,
          }}
        />
      </div>
      <span className="dl-file-percentage">
        {file.progress != null ? `${Math.round(file.progress * 100)}%` : "—"}
      </span>
    </div>
  );
});

const VirtualFileList = React.memo(function VirtualFileList({
  downloadId,
  files,
  locked,
  sizeUnit,
  onToggleFile,
  labels,
}: VirtualFileListProps) {
  const items = useMemo<IndexedFile[]>(
    () => files.map((file, index) => ({ file, index })),
    [files],
  );
  const getItemKey = React.useCallback((item: IndexedFile) => String(item.index), []);
  const virtual = useVirtualCollection({
    items,
    getItemKey,
    estimateHeight: FILE_ROW_ESTIMATE,
    threshold: FILE_VIRTUALIZE_AFTER,
    overscan: 4,
    scrollOwner: "self",
    resetKey: downloadId,
    containerKey: `${downloadId}:files`,
  });
  const visible = virtual.active ? virtual.visibleItems : items;

  return (
    <div className="dl-files-list" ref={virtual.containerRef}>
      {virtual.active && virtual.topSpacer > 0 && (
        <div className="dl-virtual-spacer" aria-hidden="true" style={{ height: virtual.topSpacer }} />
      )}
      {visible.map(({ file, index }) => (
        <VirtualFileRow
          key={index}
          file={file}
          index={index}
          locked={locked}
          sizeUnit={sizeUnit}
          onToggleFile={onToggleFile}
          labels={labels}
          itemRef={virtual.active ? virtual.registerItem(String(index)) : undefined}
          virtualActive={virtual.active}
        />
      ))}
      {virtual.active && virtual.bottomSpacer > 0 && (
        <div
          className="dl-virtual-spacer"
          aria-hidden="true"
          style={{ height: virtual.bottomSpacer }}
        />
      )}
    </div>
  );
});

DownloadRow.displayName = "DownloadRow";

export default DownloadRow;
