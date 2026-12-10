// BigScreenWebGamePage — minimal Big Screen variant for
// `/webgames/:source/:id`. Fetches the same detail payload as the desktop
// WebGamePage and offers the portal page as the primary action (the
// in-app player window flow stays desktop-only). Everything deeper
// (screenshots, tags, favourites/hidden, lightbox) remains desktop-only
// for now.

import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import type { WebGameDetail } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useToastOptional } from "../../context/ToastContext";
import BigScreenBackHeader from "./BigScreenBackHeader";
import BigScreenGameSummary from "./BigScreenGameSummary";

export default function BigScreenWebGamePage() {
  const { source = "", id = "" } = useParams<{ source: string; id: string }>();
  const { t } = useLanguage();
  const toast = useToastOptional();
  const [detail, setDetail] = useState<WebGameDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!source || !id) {
      setLoading(false);
      setError(t("webgames.badRoute"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    invoke<WebGameDetail>("fetch_webgame_detail", { source, id })
      .then((value) => {
        if (!cancelled) setDetail(value);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setDetail(null);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, id, t]);

  const openExternal = useCallback(async () => {
    if (!detail) return;
    const target =
      detail.source === "spawn"
        ? (detail.playUrl ?? `${detail.url}/play`)
        : detail.url;
    try {
      await invoke("open_deal_url", { url: target });
    } catch (err) {
      toast?.showToast(err instanceof Error ? err.message : t("deals.errorOpenLink"), "error");
    }
  }, [detail, toast, t]);

  if (loading) {
    return (
      <div className="bigscreen-fallback-page">
        <BigScreenBackHeader title={id} />
        <div className="bigscreen-fallback-scroll">
          <p className="bigscreen-modal-body-text" role="status">{t("webgames.loading")}</p>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="bigscreen-fallback-page">
        <BigScreenBackHeader title={id} />
        <div className="bigscreen-fallback-scroll">
          <p className="bigscreen-modal-body-text">{error ?? t("webgames.loadFailed")}</p>
        </div>
      </div>
    );
  }

  return (
    <BigScreenGameSummary
      title={detail.title}
      subtitle={detail.author ?? undefined}
      description={detail.blurb}
      coverUrl={detail.coverUrl}
      primaryLabel={detail.playable ? t("webgames.play") : t("webgames.openPortal")}
      onPrimary={() => void openExternal()}
    />
  );
}
