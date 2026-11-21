import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, Play, RefreshCw } from "lucide-react";
import type { WebGameDetail, WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { formatNumber } from "../../utils/localeFormat";
import { sanitizeRichHtml } from "../../utils/sanitizeHtml";
import { webGameTint } from "../../pages/deals/dealsConstants";
import { Button } from "../ui";
import DealModalShell, { DealModalSection, DealModalStat } from "./DealModalShell";
import "../../styles/page-webgame.css";

interface WebGameDetailModalProps {
  game: WebGameSummary | null;
  onClose: () => void;
  onOpenUrl: (url: string | null | undefined) => void;
}

/**
 * Web-game detail modal.
 *
 * Cards open this instead of navigating: the grid keeps its scroll position and
 * the portal's detail page is only fetched for the game the reader picked.
 */
export default function WebGameDetailModal({
  game,
  onClose,
  onOpenUrl,
}: WebGameDetailModalProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();

  const [detail, setDetail] = useState<WebGameDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [starting, setStarting] = useState(false);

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

    invoke<WebGameDetail>("fetch_webgame_detail", { source: game.source, id: game.id })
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

  const view: WebGameSummary | null = detail ?? game;
  const playable = detail ? detail.embeddable : Boolean(game?.playable);

  const play = useCallback(async () => {
    if (!game) return;
    setStarting(true);
    try {
      await invoke("open_webgame_player", {
        source: game.source,
        gameId: game.id,
        title: game.title,
        pageUrl: game.url,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("webgames.playFailed"), "error");
    } finally {
      setStarting(false);
    }
  }, [game, showToast, t]);

  if (!view) return null;

  const year = view.releasedAt ? new Date(view.releasedAt).getFullYear() : null;
  const tags = detail ? Array.from(new Set([...detail.genres, ...detail.tags])) : view.genres;

  return (
    <DealModalShell
      open={Boolean(game)}
      onClose={onClose}
      title={view.title}
      subtitle={view.author}
      image={view.coverUrl}
      tint={webGameTint(view.source)}
      badges={
        <span className="webgame-modal__source">{t(`webgames.source.${view.source}`)}</span>
      }
      stats={
        <>
          {view.rating !== null && (
            <DealModalStat
              label={t("webgames.rating")}
              value={view.rating.toFixed(1)}
              hint={view.ratingCount ? t("webgames.ratings", { count: view.ratingCount }) : undefined}
              tone="accent"
            />
          )}
          {view.plays !== null && view.plays > 0 && (
            <DealModalStat label={t("webgames.playsShort")} value={formatNumber(view.plays)} />
          )}
          {year !== null && <DealModalStat label={t("webgames.released")} value={year} />}
        </>
      }
      footerLeft={
        <Button
          variant="secondary"
          size="md"
          leftIcon={<ExternalLink size={15} />}
          onClick={() => onOpenUrl(view.url)}
        >
          {t("webgames.openPortal")}
        </Button>
      }
      footerRight={
        <Button
          variant="primary"
          size="md"
          leftIcon={<Play size={15} />}
          isLoading={starting}
          disabled={!playable}
          onClick={() => void play()}
        >
          {playable ? t("webgames.play") : t("webgames.notPlayable")}
        </Button>
      }
    >
      {loading && (
        <p className="webgame-modal__status" role="status">
          {t("webgames.loading")}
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

      {!loading && !error && detail?.descriptionHtml ? (
        <DealModalSection title={t("webgames.about")}>
          <div
            className="webgame-description"
            /* Portal HTML passes through the shared allowlist sanitizer. */
            dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(detail.descriptionHtml) }}
          />
        </DealModalSection>
      ) : !loading && !error && view.blurb ? (
        <DealModalSection title={t("webgames.about")}>
          <p className="webgame-description">{view.blurb}</p>
        </DealModalSection>
      ) : null}

      {!loading && tags.length > 0 && (
        <DealModalSection title={t("webgames.tags")}>
          <div className="webgame-tags">
            {tags.map((tag) => (
              <span className="webgame-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        </DealModalSection>
      )}

      {!loading && detail && detail.screenshots.length > 0 && (
        <DealModalSection title={t("webgames.screenshots")}>
          <div className="webgame-shots">
            {detail.screenshots.map((url) => (
              <img key={url} src={url} alt="" loading="lazy" decoding="async" />
            ))}
          </div>
        </DealModalSection>
      )}

      {!loading && !error && !playable && (
        <p className="webgame-modal__note">{t("webgames.notPlayableHint")}</p>
      )}
    </DealModalShell>
  );
}
