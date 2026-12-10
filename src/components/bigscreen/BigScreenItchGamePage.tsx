// BigScreenItchGamePage — minimal Big Screen variant for
// `/itch/:author/:game`. Fetches the same detail payload as the desktop
// ItchGamePage and offers the same two headline actions (play in the
// player window when a browser build exists, otherwise / additionally
// open the itch page externally). Everything deeper (uploads,
// screenshots, trailer) remains desktop-only for now.

import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import type { ItchGameDetail } from "../../types/itch";
import { useLanguage } from "../../context/LanguageContext";
import { useToastOptional } from "../../context/ToastContext";
import BigScreenBackHeader from "./BigScreenBackHeader";
import BigScreenGameSummary from "./BigScreenGameSummary";

export default function BigScreenItchGamePage() {
  const { author = "", game = "" } = useParams<{ author: string; game: string }>();
  const { t } = useLanguage();
  const toast = useToastOptional();
  const [detail, setDetail] = useState<ItchGameDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!author || !game) {
      setLoading(false);
      setError(t("itch.badRoute"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    invoke<ItchGameDetail>("fetch_itch_game_detail", { url: `${author}/${game}` })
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
  }, [author, game, t]);

  const openExternal = useCallback(
    async (url: string | null | undefined) => {
      if (!url) return;
      try {
        await invoke("open_deal_url", { url });
      } catch (err) {
        toast?.showToast(err instanceof Error ? err.message : t("deals.errorOpenLink"), "error");
      }
    },
    [toast, t],
  );

  const playInApp = useCallback(async () => {
    if (!detail?.playUrl) return;
    try {
      await invoke("open_itch_player", {
        gameId: detail.id || detail.slug,
        title: detail.title,
        playUrl: detail.playUrl,
        pageUrl: detail.url,
      });
    } catch (err) {
      toast?.showToast(err instanceof Error ? err.message : t("itch.playFailed"), "error");
    }
  }, [detail, toast, t]);

  if (loading) {
    return (
      <div className="bigscreen-fallback-page">
        <BigScreenBackHeader title={game} />
        <div className="bigscreen-fallback-scroll">
          <p className="bigscreen-modal-body-text" role="status">{t("itch.loading")}</p>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="bigscreen-fallback-page">
        <BigScreenBackHeader title={game} />
        <div className="bigscreen-fallback-scroll">
          <p className="bigscreen-modal-body-text">{error ?? t("itch.loadFailed")}</p>
        </div>
      </div>
    );
  }

  const hasPlayBuild = Boolean(detail.playUrl);
  return (
    <BigScreenGameSummary
      title={detail.title}
      subtitle={detail.author || undefined}
      description={detail.blurb}
      coverUrl={detail.coverUrl}
      primaryLabel={hasPlayBuild ? t("itch.playInApp") : t("common.openInBrowser")}
      onPrimary={hasPlayBuild ? () => void playInApp() : () => void openExternal(detail.url)}
      secondaryLabel={hasPlayBuild ? t("common.openInBrowser") : undefined}
      onSecondary={hasPlayBuild ? () => void openExternal(detail.url) : undefined}
    />
  );
}
