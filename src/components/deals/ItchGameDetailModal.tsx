import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, ExternalLink, Gamepad2, RefreshCw, Star } from "lucide-react";
import type { ItchGameDetail, ItchGameSummary } from "../../types/itch";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { sanitizeRichHtml } from "../../utils/sanitizeHtml";
import { formatNumber } from "../../utils/localeFormat";
import { storeTint } from "../../pages/deals/dealsConstants";
import { formatItchPrice } from "../../pages/deals/itchConstants";
import { useItchDownload } from "../../pages/itch/useItchDownload";
import { Button } from "../ui";
import DealModalShell, { DealModalSection, DealModalStat } from "./DealModalShell";
import "../../styles/page-itch.css";

interface ItchGameDetailModalProps {
  game: ItchGameSummary | null;
  onClose: () => void;
  onOpenUrl: (url: string | null | undefined) => void;
}

/**
 * itch.io game detail modal.
 *
 * Cards open this instead of the full route; the detail is fetched on open and
 * the same play/download actions as the page are offered in the footer and the
 * Downloads section.
 */
export default function ItchGameDetailModal({
  game,
  onClose,
  onOpenUrl,
}: ItchGameDetailModalProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();

  const [detail, setDetail] = useState<ItchGameDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [playing, setPlaying] = useState(false);
  const { downloading, downloadUpload } = useItchDownload(detail);

  useEffect(() => {
    if (!game) {
      setDetail(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setDetail(null);
    setError(null);
    setLoading(true);

    invoke<ItchGameDetail>("fetch_itch_game_detail", { url: game.slug })
      .then((value) => {
        if (!cancelled) setDetail(value);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [game, nonce]);

  const view = detail ?? game;
  const price = formatItchPrice(
    detail ? detail.price : game?.price ?? null,
    t("deals.freePrice"),
  );
  const playable = Boolean(detail?.playUrl);

  const play = useCallback(async () => {
    if (!detail?.playUrl) return;
    setPlaying(true);
    try {
      await invoke("open_itch_player", {
        gameId: detail.id || detail.slug,
        title: detail.title,
        playUrl: detail.playUrl,
        pageUrl: detail.url,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("itch.playFailed"), "error");
    } finally {
      setPlaying(false);
    }
  }, [detail, showToast, t]);

  if (!view) return null;

  const year = detail?.released ? new Date(detail.released).getFullYear() : null;
  const buyUrl = detail?.purchaseUrl ?? detail?.url ?? game?.url;

  return (
    <DealModalShell
      open={Boolean(game)}
      onClose={onClose}
      title={view.title}
      subtitle={view.author ? `${t("itch.by")} ${view.author}` : null}
      image={view.coverUrl}
      tint={storeTint("itch.io")}
      badges={
        <>
          <span className="itch-badge itch-badge--brand">itch.io</span>
          {view.onSale && view.discountPercent > 0 && (
            <span className="itch-badge itch-badge--sale">-{view.discountPercent}%</span>
          )}
          {view.playableInBrowser && (
            <span className="itch-badge itch-badge--play">
              <Gamepad2 size={11} aria-hidden="true" />
              {t("itch.playableInApp")}
            </span>
          )}
        </>
      }
      stats={
        <>
          {detail?.rating !== null && detail?.rating !== undefined && (
            <DealModalStat
              label={t("webgames.rating")}
              value={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <Star size={12} fill="currentColor" aria-hidden="true" />
                  {detail.rating.toFixed(1)}
                </span>
              }
              hint={
                detail.ratingCount !== null
                  ? t("itch.ratings", { count: formatNumber(detail.ratingCount, language) })
                  : undefined
              }
              tone="accent"
            />
          )}
          <DealModalStat label={t("deals.price")} value={price} />
          {year !== null && <DealModalStat label={t("webgames.released")} value={year} />}
        </>
      }
      footerLeft={
        <Button
          variant="secondary"
          size="md"
          leftIcon={<ExternalLink size={15} />}
          onClick={() => onOpenUrl(detail?.url ?? game?.url)}
        >
          {t("itch.openOnItch")}
        </Button>
      }
      footerRight={
        playable ? (
          <Button
            variant="primary"
            size="md"
            leftIcon={<Gamepad2 size={15} />}
            isLoading={playing}
            onClick={() => void play()}
          >
            {t("itch.playInApp")}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="md"
            leftIcon={<ExternalLink size={15} />}
            onClick={() => onOpenUrl(buyUrl)}
          >
            {t("itch.buyOnItch")}
          </Button>
        )
      }
    >
      {loading && (
        <p className="webgame-modal__status" role="status">
          {t("itch.loading")}
        </p>
      )}

      {error && (
        <div className="webgame-modal__status" role="alert">
          <span>{error}</span>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw size={14} />}
            onClick={() => setNonce((value) => value + 1)}
          >
            {t("common.retry")}
          </Button>
        </div>
      )}

      {!loading && !error && detail?.descriptionHtml && (
        <DealModalSection title={t("itch.about")}>
          <div
            className="itch-description"
            /* Third-party HTML: allowlist-sanitised before injection. */
            dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(detail.descriptionHtml) }}
          />
        </DealModalSection>
      )}

      {!loading && detail && detail.screenshots.length > 0 && (
        <DealModalSection title={t("itch.screenshots")}>
          <div className="itch-shots">
            {detail.screenshots.slice(0, 8).map((shot) => (
              <button
                key={shot}
                type="button"
                className="itch-shot"
                onClick={() => onOpenUrl(shot)}
                aria-label={t("itch.openScreenshot")}
                title={t("itch.openScreenshot")}
              >
                <img src={shot} alt="" loading="lazy" decoding="async" />
              </button>
            ))}
          </div>
        </DealModalSection>
      )}

      {!loading && detail && detail.tags.length > 0 && (
        <DealModalSection title={t("itch.tags")}>
          <div className="itch-tags">
            {detail.tags.map((tag) => (
              <span className="itch-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        </DealModalSection>
      )}

      {!loading && detail && detail.uploads.length > 0 && (
        <DealModalSection title={t("itch.downloads")}>
          <p className="itch-panel__hint">{t("itch.downloadsHint")}</p>
          <ul className="itch-uploads">
            {detail.uploads.map((upload) => (
              <li className="itch-upload" key={upload.id}>
                <div className="itch-upload__info">
                  <span className="itch-upload__name" title={upload.name}>
                    {upload.name}
                  </span>
                  <span className="itch-upload__meta">
                    {[upload.size, upload.platforms.join(" · ")].filter(Boolean).join(" - ")}
                  </span>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  isLoading={downloading === upload.id}
                  leftIcon={<Download size={14} />}
                  onClick={() => void downloadUpload(upload)}
                >
                  {t("itch.download")}
                </Button>
              </li>
            ))}
          </ul>
        </DealModalSection>
      )}
    </DealModalShell>
  );
}
