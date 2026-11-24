// DownloadsView — System hub sub-view listing active/completed
// downloads with pause / resume / cancel actions.
//
// Cancel is destructive (removes the record and its files), so it is
// confirmed by a `ConfirmModal` — the shell's Exit uses the same
// deliberate-two-step pattern.

import { useCallback, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useLanguage } from "../../../context/LanguageContext";
import {
  useDownloadActions,
  useDownloadLive,
  type TorrentDownload,
} from "../../../context/DownloadContext";
import { useVirtualCollection } from "../../../hooks/useVirtualCollection";
import { ConfirmModal } from "../../ui/ConfirmModal";
import { BigScreenEmptyState } from "../BigScreenState";
import { useKeyedCollectionFocus } from "../useKeyedCollectionFocus";
import DownloadRow from "./DownloadRow";

const DOWNLOADS_VIRTUAL_THRESHOLD = 40;

export default function DownloadsView() {
  const { t } = useLanguage();
  const location = useLocation();
  const { downloads } = useDownloadLive();
  const { pauseDownload, resumeDownload, removeDownload } = useDownloadActions();
  const [pendingCancel, setPendingCancel] = useState<TorrentDownload | null>(null);
  const virtual = useVirtualCollection({
    items: downloads,
    getItemKey: (download) => download.id,
    estimateHeight: 160,
    threshold: DOWNLOADS_VIRTUAL_THRESHOLD,
    overscan: 1,
  });

  const itemsKey = useMemo(
    () => downloads.map((download) => download.id).join("|"),
    [downloads],
  );
  const resolveFocusKey = useCallback(
    (focusKey: string) => {
      const prefix = "download:";
      if (!focusKey.startsWith(prefix)) return null;
      const id = focusKey.slice(prefix.length);
      return id || null;
    },
    [downloads],
  );

  useKeyedCollectionFocus({
    pathname: location.pathname,
    resolveFocusKey,
    scrollToKey: virtual.scrollToKey,
    itemsKey,
  });

  const handlePause = useCallback((id: string) => {
    pauseDownload(id);
  }, [pauseDownload]);

  const handleResume = useCallback((id: string) => {
    resumeDownload(id);
  }, [resumeDownload]);

  const confirmCancel = useCallback(() => {
    if (!pendingCancel) return;
    removeDownload(pendingCancel.id, true);
    setPendingCancel(null);
  }, [pendingCancel, removeDownload]);

  const lastId = downloads[downloads.length - 1]?.id;

  return (
    <div className="bigscreen-system-section-view">
      <h3>{t("bigscreen.system.activeDownloads")}</h3>
      {downloads.length === 0 ? (
        <BigScreenEmptyState message={t("bigscreen.system.noDownloads")} />
      ) : (
        <div
          ref={virtual.containerRef}
          className="system-downloads-list"
          style={{ gap: 0 }}
          data-virtual-collection="downloads"
        >
          {virtual.active ? <div style={{ height: virtual.topSpacer }} /> : null}
          {virtual.visibleItems.map((dl) => (
            <div
              key={dl.id}
              ref={virtual.registerItem(dl.id)}
              style={dl.id === lastId ? undefined : { paddingBottom: "var(--bs-space-3)" }}
              data-virtual-row
            >
              <DownloadRow
                dl={dl}
                focusKey={`download:${dl.id}`}
                virtualKey={dl.id}
                onPause={() => handlePause(dl.id)}
                onResume={() => handleResume(dl.id)}
                onCancel={() => setPendingCancel(dl)}
              />
            </div>
          ))}
          {virtual.active ? <div style={{ height: virtual.bottomSpacer }} /> : null}
        </div>
      )}

      <ConfirmModal
        open={pendingCancel !== null}
        title={t("bigscreen.system.cancelConfirmTitle")}
        message={t("bigscreen.system.cancelConfirmBody", { name: pendingCancel?.name ?? "" })}
        confirmLabel="bigscreen.system.cancelConfirmLabel"
        onConfirm={confirmCancel}
        onCancel={() => setPendingCancel(null)}
      />
    </div>
  );
}
