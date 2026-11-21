import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, ExternalLink, Loader2, Play, RefreshCw, Star } from "lucide-react";
import type { WebGameDetail } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { Button } from "../../components/ui";
import { formatNumber } from "../../utils/localeFormat";
import { sanitizeRichHtml } from "../../utils/sanitizeHtml";
import "../../styles/page-webgame.css";

/**
 * In-app game page for the web-game portals.
 *
 * Route: `/webgames/:source/:id`. The portal page, the play target and the
 * metadata all come from the backend adapter for that source; this page only
 * renders them and asks the shared player window to start the game.
 */
export default function WebGamePage() {
  const { source = "", id = "" } = useParams<{ source: string; id: string }>();
  const navigate = useNavigate();
  const { t } = useLanguage();
  const { showToast } = useToast();

  const [detail, setDetail] = useState<WebGameDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [starting, setStarting] = useState(false);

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
  }, [source, id, nonce, t]);

  const openPortal = useCallback(async () => {
    if (!detail) return;
    try {
      await invoke("open_deal_url", { url: detail.url });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("deals.errorOpenLink"), "error");
    }
  }, [detail, showToast, t]);

  const play = useCallback(async () => {
    if (!detail) return;
    setStarting(true);
    try {
      await invoke("open_webgame_player", {
        source: detail.source,
        gameId: detail.id,
        title: detail.title,
        pageUrl: detail.url,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("webgames.playFailed"), "error");
    } finally {
      setStarting(false);
    }
  }, [detail, showToast, t]);

  const goBack = () => {
    if (window.history.length > 1) navigate(-1);
    else navigate("/deals");
  };

  if (loading) {
    return (
      <div className="webgame-page page">
        <div className="webgame-state" role="status" aria-live="polite">
          <Loader2 size={22} className="webgame-state__spinner" aria-hidden="true" />
          <p>{t("webgames.loading")}</p>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="webgame-page page">
        <div className="webgame-state">
          <h1>{t("webgames.loadFailed")}</h1>
          <p>{error ?? t("webgames.loadFailedBody")}</p>
          <div className="webgame-state__actions">
            <Button variant="secondary" onClick={goBack} leftIcon={<ArrowLeft size={15} />}>
              {t("common.back")}
            </Button>
            <Button onClick={() => setNonce((value) => value + 1)} leftIcon={<RefreshCw size={15} />}>
              {t("common.retry")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="webgame-page page">
      <button type="button" className="webgame-back" onClick={goBack}>
        <ArrowLeft size={15} aria-hidden="true" />
        {t("common.back")}
      </button>

      <div className="webgame-hero">
        <div className="webgame-hero__art">
          {detail.coverUrl ? (
            <img src={detail.coverUrl} alt="" loading="lazy" decoding="async" />
          ) : (
            <div className="webgame-hero__art-fallback">{detail.source}</div>
          )}
        </div>

        <div className="webgame-hero__body">
          <span className="webgame-hero__source">{detail.source}</span>
          <h1 className="webgame-hero__title">{detail.title}</h1>
          {detail.author && <p className="webgame-hero__author">{detail.author}</p>}

          <div className="webgame-hero__stats">
            {detail.rating !== null && (
              <span className="webgame-stat">
                <Star size={13} aria-hidden="true" />
                {detail.rating.toFixed(1)}
                {detail.ratingCount ? ` (${formatNumber(detail.ratingCount)})` : ""}
              </span>
            )}
            {detail.plays !== null && detail.plays > 0 && (
              <span className="webgame-stat">
                {t("webgames.plays", { count: formatNumber(detail.plays) })}
              </span>
            )}
            {detail.releasedAt && (
              <span className="webgame-stat">
                {new Date(detail.releasedAt).getFullYear()}
              </span>
            )}
          </div>

          {detail.genres.length > 0 && (
            <div className="webgame-tags">
              {detail.genres.slice(0, 8).map((genre) => (
                <span className="webgame-tag" key={genre}>
                  {genre}
                </span>
              ))}
            </div>
          )}

          <div className="webgame-hero__actions">
            <Button
              variant="primary"
              size="md"
              leftIcon={<Play size={15} />}
              isLoading={starting}
              disabled={!detail.embeddable}
              onClick={() => void play()}
            >
              {detail.embeddable ? t("webgames.play") : t("webgames.notPlayable")}
            </Button>
            <Button
              variant="secondary"
              size="md"
              leftIcon={<ExternalLink size={15} />}
              onClick={() => void openPortal()}
            >
              {t("webgames.openPortal")}
            </Button>
          </div>

          {!detail.embeddable && (
            <p className="webgame-note">{t("webgames.notPlayableHint")}</p>
          )}
        </div>
      </div>

      {detail.descriptionHtml ? (
        <section className="webgame-section">
          <h2>{t("webgames.about")}</h2>
          <div
            className="webgame-description"
            // Portal HTML passes through the shared allowlist sanitizer.
            dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(detail.descriptionHtml) }}
          />
        </section>
      ) : detail.blurb ? (
        <section className="webgame-section">
          <h2>{t("webgames.about")}</h2>
          <p>{detail.blurb}</p>
        </section>
      ) : null}

      {detail.screenshots.length > 0 && (
        <section className="webgame-section">
          <h2>{t("webgames.screenshots")}</h2>
          <div className="webgame-shots">
            {detail.screenshots.map((url) => (
              <img key={url} src={url} alt="" loading="lazy" decoding="async" />
            ))}
          </div>
        </section>
      )}

      {detail.tags.length > 0 && (
        <section className="webgame-section">
          <h2>{t("webgames.tags")}</h2>
          <div className="webgame-tags">
            {detail.tags.map((tag) => (
              <span className="webgame-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
