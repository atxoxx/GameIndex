import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ItchGameDetail, ItchUpload } from "../../types/itch";
import { useLanguage } from "../../context/LanguageContext";
import { useDownloads } from "../../context/DownloadContext";
import { useToast } from "../../context/ToastContext";

/**
 * The itch.io download hand-off, shared by the game page and the detail modal.
 *
 * itch resolves a short-lived signed URL for an upload; the resolver also
 * returns the file name with the extension the CDN actually serves.
 */
export function useItchDownload(detail: ItchGameDetail | null) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { defaultDownloadPath, addDirectDownload } = useDownloads();
  const [downloading, setDownloading] = useState<string | null>(null);

  const downloadUpload = useCallback(
    async (upload: ItchUpload) => {
      if (!detail) return;
      if (!defaultDownloadPath) {
        showToast(t("itch.setDownloadFolder"), "error");
        return;
      }
      setDownloading(upload.id);
      try {
        const target = await invoke<{ url: string; external: boolean; fileName: string }>(
          "resolve_itch_download",
          { url: detail.url, uploadId: upload.id, fileName: upload.name },
        );
        const folder = defaultDownloadPath.replace(/[\\/]+$/, "");
        // itch labels uploads ("Windows build"); the resolver appends the
        // extension the CDN actually serves, so archives land as .zip/.rar.
        const fileName = target.fileName || upload.name;
        const savePath = `${folder}/${fileName}`;
        await addDirectDownload(
          target.url,
          savePath,
          null,
          "itch.io",
          /\.(zip|rar|7z|tar|gz|bz2|xz)$/i.test(fileName),
        );
        showToast(t("itch.downloadQueued", { name: fileName }), "success");
      } catch (err) {
        showToast(err instanceof Error ? err.message : t("itch.downloadFailed"), "error");
      } finally {
        setDownloading(null);
      }
    },
    [detail, defaultDownloadPath, addDirectDownload, showToast, t],
  );

  return { downloading, downloadUpload };
}
