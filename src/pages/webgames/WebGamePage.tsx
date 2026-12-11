import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  EyeOff,
  Link2,
  Play,
  RefreshCw,
  Star,
} from "lucide-react";
import type { WebGameDetail, WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button, ConfirmModal, Skeleton, SkeletonText } from "../../components/ui";
import ImageLightbox from "../../components/game/ImageLightbox";
import { formatNumber } from "../../utils/localeFormat";
import { sanitizeRichHtml } from "../../utils/sanitizeHtml";
import {
  rememberWebGamePlayed,
  useRecentWebGames,
  useWebGameFavourites,
  useWebGameHidden,
} from "../../utils/webGamePrefs";
import "../../styles/page-webgame.css";

interface Failure {
  message: string;
  rateLimited: boolean;
  badRoute?: boolean;
}

/**
 * Backend fields the shared types do not carry yet (playMode/technology on
 * summaries, stale/alsoOnGames on details). Read defensively so the page
 * keeps working with older payloads that omit them.
 */
type PlayMode = "framed" | "top-level" | "external" | "none";
type SummaryExtras = { playMode?: PlayMode; technology?: string | null };
type DetailExtras = SummaryExtras & {
  stale?: boolean;
  alsoOnGames?: WebGameSummary[];
};

function isHiddenKey(hiddenKeys: unknown, key: string): boolean {
  if (hiddenKeys instanceof Set) return hiddenKeys.has(key);
  if (Array.isArray(hiddenKeys)) return hiddenKeys.includes(key);
  return false;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function toFailure(error: unknown): Failure {
  const message = describeError(error);
  return {
    message,
    rateLimited: /rate.?limit|too many requests|\b429\b/i.test(message),
  };
}

/** Keep only the summary fields when recording a game as recently played. */
function summaryFromDetail(detail: WebGameDetail): WebGameSummary {
  return {
    source: detail.source,
    id: detail.id,
    slug: detail.slug,
    title: detail.title,
    author: detail.author,
    url: detail.url,
    coverUrl: detail.coverUrl,
    blurb: detail.blurb,
    genres: detail.genres,
    rating: detail.rating,
    ratingCount: detail.ratingCount,
    plays: detail.plays,
    likes: detail.likes,
    minAge: detail.minAge,
    releasedAt: detail.releasedAt,
    playMode: detail.playMode,
    technology: detail.technology,
    playable: detail.playable,
    alsoOn: detail.alsoOn,
  };
}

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
  const location = useLocation();
  const recent = useRecentWebGames();
  const { t } = useLanguage();
  const { showToast } = useToast();
  const copyText = useCopyToClipboard();

  const [detail, setDetail] = useState<WebGameDetail | null>(null);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [nonce, setNonce] = useState(0);
  const [starting, setStarting] = useState(false);
  const [confirmingAdult, setConfirmingAdult] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  const favourites = useWebGameFavourites();
  const hiddenState = useWebGameHidden();
  // The route always carries a known portal id in practice; the loaded detail
  // is preferred once it lands, the route params cover bad/loading links.
  const favKey = `${detail?.source ?? source}:${detail?.id ?? id}`;
  const isFavourite = favourites.isFavourite(favKey);
  const isHidden = isHiddenKey(hiddenState.hiddenKeys, favKey);

  // Spawn's detail endpoint is page-addressed. The modal passes the URL in
  // route state; a direct visit can still match the recently played row. The
  // ref keeps a later recent-store update (playing the game) from refetching.
  const routePageUrl = (location.state as { webGameUrl?: unknown } | null)?.webGameUrl;
  const matchedRecent = recent.find(
    (entry) => entry.game.source === source && entry.game.id === id,
  );
  const pageUrlHint =
    typeof routePageUrl === "string" && routePageUrl.trim()
      ? routePageUrl
      : matchedRecent?.game.url ?? null;
  const pageUrlHintRef = useRef(pageUrlHint);
  pageUrlHintRef.current = pageUrlHint;

  useEffect(() => {
    if (!source || !id) {
      setLoading(false);
      setDetail(null);
      setDetailKey(null);
      setFailure({ message: t("webgames.badRoute"), rateLimited: false, badRoute: true });
      return;
    }
    let cancelled = false;
    setLoading(true);
    setDetail(null);
    setDetailKey(null);
    setFailure(null);
    setLightboxIndex(null);
    setConfirmingAdult(false);
    const hint = pageUrlHintRef.current;
    invoke<WebGameDetail>("fetch_webgame_detail", {
      source,
      id,
      ...(source === "spawn" && hint ? { pageUrl: hint } : {}),
      // Only explicit retries bypass the detail cache; first visits stay cheap.
      ...(nonce > 0 ? { refresh: true } : {}),
    })
      .then((value) => {
        if (cancelled) return;
        setDetail(value);
        setDetailKey(`${source}:${id}`);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFailure(toFailure(err));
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

  const openExternal = useCallback(async () => {
    if (!detail) return;
    const target =
      detail.source === "spawn"
        ? (detail.playUrl ?? `${detail.url}/play`)
        : detail.url;
    try {
      await invoke("open_deal_url", { url: target });
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("deals.errorOpenLink"), "error");
    }
  }, [detail, showToast, t]);

  const toggleFavourite = useCallback(() => {
    if (detail) favourites.toggle(summaryFromDetail(detail));
  }, [detail, favourites]);

  const hideThisGame = useCallback(() => {
    if (isHidden) {
      hiddenState.unhide(favKey);
      return;
    }
    hiddenState.hide(favKey);
    if (window.history.length > 1) navigate(-1);
    else navigate("/deals");
  }, [favKey, hiddenState, isHidden, navigate]);

  // The deals controller mirrors tab/source/q into the URL on mount, so a
  // chip click is just a navigation to that route with the label as `q`.
  const browseTag = useCallback(
    (label: string, sourceOverride?: string) => {
      const params = new URLSearchParams({ tab: "webgames", q: label });
      const browseSource = sourceOverride ?? detail?.source ?? source;
      if (browseSource) params.set("source", browseSource);
      navigate(`/deals?${params.toString()}`);
    },
    [detail?.source, navigate, source],
  );

  const copyGameLink = useCallback(async () => {
    const targetSource = detail?.source ?? source;
    const targetId = detail?.id ?? id;
    if (!targetSource || !targetId) return;
    const route = `/webgames/${targetSource}/${targetId}`;
    const link =
      typeof window !== "undefined"
        ? `${window.location.origin}${window.location.pathname}#${route}`
        : route;
    const copied = await copyText(link);
    if (copied) {
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    }
  }, [copyText, detail?.id, detail?.source, id, source]);

  const play = useCallback(async () => {
    if (!detail) return;
    setStarting(true);
    try {
      await invoke("open_webgame_player", {
        source: detail.source,
        gameId: detail.id,
        title: detail.title,
        pageUrl: detail.url,
        ...(detail.source === "spawn"
          ? { playUrl: detail.playUrl ?? `${detail.url}/play` }
          : {}),
      });
      rememberWebGamePlayed(summaryFromDetail(detail));
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("webgames.playFailed"), "error");
    } finally {
      setStarting(false);
    }
  }, [detail, showToast, t]);

  const adult = (detail?.minAge ?? 0) >= 18;
  const requestPlay = useCallback(() => {
    if (adult) {
      setConfirmingAdult(true);
      return;
    }
    void play();
  }, [adult, play]);

  const copyDiagnostics = useCallback(() => {
    if (!failure) return;
    const diagnostics = [
      `source: ${source || "-"}`,
      `id: ${id || "-"}`,
      `url: ${detail?.url ?? "-"}`,
      `error: ${failure.message}`,
    ].join("\n");
    void copyText(diagnostics);
  }, [copyText, detail?.url, failure, id, source]);

  const goBack = () => {
    if (window.history.length > 1) navigate(-1);
    else navigate("/deals");
  };

  if (loading) {
    return (
      <div className="webgame-page page">
        <div className="webgame-state" role="status" aria-live="polite">
          <p>{t("webgames.loading")}</p>
        </div>

        <div className="webgame-hero" aria-hidden="true">
          <div className="webgame-hero__art">
            <Skeleton shape="rect" height="220px" />
          </div>
          <div className="webgame-hero__body">
            <Skeleton shape="text" width="120px" />
            <Skeleton shape="text" width="55%" height="2em" />
            <SkeletonText lines={2} lastLineWidth="40%" />
            <div className="webgame-tags">
              <Skeleton
                shape="rect"
                width="72px"
                height="22px"
                style={{ borderRadius: "999px" }}
              />
              <Skeleton
                shape="rect"
                width="96px"
                height="22px"
                style={{ borderRadius: "999px" }}
              />
              <Skeleton
                shape="rect"
                width="64px"
                height="22px"
                style={{ borderRadius: "999px" }}
              />
            </div>
            <div className="webgame-hero__actions">
              <Skeleton shape="rect" width="120px" height="36px" />
              <Skeleton shape="rect" width="140px" height="36px" />
              <Skeleton shape="rect" width="160px" height="36px" />
            </div>
          </div>
        </div>

        <section className="webgame-section" aria-hidden="true">
          <h2>{t("webgames.about")}</h2>
          <SkeletonText lines={5} />
        </section>

        <section className="webgame-section" aria-hidden="true">
          <h2>{t("webgames.screenshots")}</h2>
          <div className="webgame-shots">
            <Skeleton shape="rect" height="140px" />
            <Skeleton shape="rect" height="140px" />
          </div>
        </section>
      </div>
    );
  }

  if (failure) {
    const portalName = source ? t(`webgames.source.${source}`) : "—";
    const hint = failure.badRoute
      ? t("webgames.badRoute")
      : failure.rateLimited
        ? t("webgames.rateLimited", { source: portalName, seconds: 60 })
        : t("webgames.errorHint");

    return (
      <div className="webgame-page page">
        <button type="button" className="webgame-back" onClick={goBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          {t("common.back")}
        </button>

        <div className="webgame-error" role="alert">
          <h1 className="webgame-error__title">{t("webgames.errorTitle")}</h1>
          <p className="webgame-error__hint">{hint}</p>
          <p className="webgame-error__meta">
            <span className="webgame-modal__source">{portalName}</span>
            {id && <span>{id}</span>}
          </p>
          <div className="webgame-error__actions">
            {!failure.badRoute && (
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Copy size={14} />}
                onClick={copyDiagnostics}
              >
                {t("ports.error.copyDetails")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<RefreshCw size={14} />}
              onClick={() => {
                setFailure(null);
                setLoading(true);
                setNonce((value) => value + 1);
              }}
            >
              {t("common.retry")}
            </Button>
          </div>
          {!failure.badRoute && (
            <details className="webgame-error__details">
              <summary>{t("common.details")}</summary>
              <pre>{failure.message}</pre>
            </details>
          )}
        </div>
      </div>
    );
  }

  // Ignore a detail row left from the previous route until the new fetch runs.
  if (!detail || detailKey !== `${source}:${id}`) return null;

  const favouriteLabel = t(
    isFavourite ? "ports.favourite.remove" : "ports.favourite.add",
  );
  const screenshots = detail.screenshots;
  // Spawn pages cannot be framed; the player opens their `/play` URL top-level.
  const playable =
    detail.source === "spawn"
      ? Boolean(detail.playUrl) || detail.playable
      : detail.embeddable;
  const detailExtras = detail as WebGameDetail & DetailExtras;
  // Explicit backend mode wins; older payloads fall back to the legacy
  // embeddable/playable derivation so framed and Spawn games still play.
  const playMode: PlayMode =
    detailExtras.playMode ??
    (playable ? (detail.source === "spawn" ? "top-level" : "framed") : "none");
  const isExternal = playMode === "external";
  const technology = detailExtras.technology ?? null;
  const author = detail.author;
  const alsoOnGames = (detailExtras.alsoOnGames ?? []).filter(
    (candidate) => candidate.source !== detail.source,
  );
  const alsoOnSources = (detail.alsoOn ?? []).filter(
    (candidate) => candidate !== detail.source,
  );
  const alsoOnPortalNames = (
    alsoOnGames.length > 0
      ? alsoOnGames.map((candidate) => candidate.source)
      : alsoOnSources
  )
    .map((candidate) => t(`webgames.source.${candidate}`))
    .join(", ");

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
          <span className="webgame-hero__source">{t(`webgames.source.${detail.source}`)}</span>
          {detail.minAge !== undefined && detail.minAge >= 18 && (
            <span className="webgame-hero__source">{t("webgames.adultBadge")}</span>
          )}
          <h1 className="webgame-hero__title">{detail.title}</h1>
          {detailExtras.stale && (
            <p className="webgame-note">{t("webgames.showingCachedInfo")}</p>
          )}
          {author && (
            <p className="webgame-hero__author">
              <button
                type="button"
                className="webgame-tag"
                title={author}
                onClick={() => browseTag(author)}
              >
                {author}
              </button>
            </p>
          )}

          <div className="webgame-hero__stats">
            {detail.rating !== null && (
              <span className="webgame-stat">
                <Star size={13} aria-hidden="true" />
                {detail.rating.toFixed(1)}
                {detail.ratingCount ? ` (${formatNumber(detail.ratingCount)})` : ""}
              </span>
            )}
            {detail.likes !== undefined && detail.likes > 0 && (
              <span className="webgame-stat">
                {t("webgames.likes")}: {formatNumber(detail.likes)}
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
            {technology && <span className="webgame-stat">{technology}</span>}
          </div>

          {detail.genres.length > 0 && (
            <div className="webgame-tags">
              {detail.genres.slice(0, 8).map((genre) => (
                <button
                  type="button"
                  className="webgame-tag"
                  key={genre}
                  onClick={() => browseTag(genre)}
                >
                  {genre}
                </button>
              ))}
            </div>
          )}

          <div className="webgame-hero__actions">
            <Button
              variant="primary"
              size="md"
              leftIcon={
                isExternal ? <ExternalLink size={15} /> : <Play size={15} />
              }
              isLoading={starting}
              disabled={playMode === "none"}
              title={
                playMode === "none" ? t("webgames.notPlayableHint") : undefined
              }
              onClick={isExternal ? () => void openExternal() : requestPlay}
            >
              {playMode === "none"
                ? t("webgames.notPlayable")
                : isExternal
                  ? t("webgames.openPageShort")
                  : t("webgames.play")}
            </Button>
            <Button
              variant="secondary"
              size="md"
              leftIcon={<ExternalLink size={15} />}
              onClick={() => void openPortal()}
            >
              {t("webgames.openPortal")}
            </Button>
            <Button
              variant="ghost"
              size="md"
              active={isFavourite}
              aria-pressed={isFavourite}
              leftIcon={<Star size={15} fill={isFavourite ? "currentColor" : "none"} />}
              onClick={toggleFavourite}
            >
              {favouriteLabel}
            </Button>
            <Button
              variant="ghost"
              size="md"
              active={linkCopied}
              leftIcon={
                linkCopied ? <Check size={15} /> : <Link2 size={15} />
              }
              onClick={() => void copyGameLink()}
            >
              {linkCopied ? t("common.copied") : t("webgames.copyLink")}
            </Button>
            <Button
              variant="ghost"
              size="md"
              active={isHidden}
              aria-pressed={isHidden}
              leftIcon={<EyeOff size={15} />}
              onClick={hideThisGame}
            >
              {t(isHidden ? "webgames.unhideThisGame" : "webgames.hideThisGame")}
            </Button>
          </div>

          {playMode === "none" && (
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

      {screenshots.length > 0 && (
        <section className="webgame-section">
          <h2>{t("webgames.screenshots")}</h2>
          <div className="webgame-shots">
            {screenshots.map((url, index) => (
              <button
                key={`${url}-${index}`}
                type="button"
                className="webgame-shot"
                aria-label={t("screenshots.openAria", { n: index + 1 })}
                onClick={() => setLightboxIndex(index)}
              >
                <img src={url} alt="" loading="lazy" decoding="async" />
              </button>
            ))}
          </div>
        </section>
      )}

      {detail.tags.length > 0 && (
        <section className="webgame-section">
          <h2>{t("webgames.tags")}</h2>
          <div className="webgame-tags">
            {detail.tags.map((tag) => (
              <button
                type="button"
                className="webgame-tag"
                key={tag}
                onClick={() => browseTag(tag)}
              >
                {tag}
              </button>
            ))}
          </div>
        </section>
      )}

      {(alsoOnGames.length > 0 || alsoOnSources.length > 0) && (
        <section className="webgame-section">
          <h2>{t("webgames.alsoOn", { sources: alsoOnPortalNames })}</h2>
          <div className="webgame-tags">
            {alsoOnGames.length > 0
              ? alsoOnGames.map((candidate) => (
                  <button
                    key={`${candidate.source}:${candidate.id}`}
                    type="button"
                    className="webgame-tag"
                    onClick={() =>
                      navigate(`/webgames/${candidate.source}/${candidate.id}`, {
                        state: { webGameUrl: candidate.url },
                      })
                    }
                  >
                    {t(`webgames.source.${candidate.source}`)}
                  </button>
                ))
              : alsoOnSources.map((candidate) => (
                  <button
                    key={candidate}
                    type="button"
                    className="webgame-tag"
                    title={`${detail.title} — ${t(`webgames.source.${candidate}`)}`}
                    onClick={() => browseTag(detail.title, candidate)}
                  >
                    {t(`webgames.source.${candidate}`)}
                  </button>
                ))}
          </div>
        </section>
      )}

      {screenshots.length > 0 && (
        <ImageLightbox
          images={screenshots}
          currentIndex={lightboxIndex ?? 0}
          isOpen={lightboxIndex !== null}
          onClose={() => setLightboxIndex(null)}
          onSelectIndex={setLightboxIndex}
          title={detail.title}
        />
      )}

      <ConfirmModal
        open={confirmingAdult}
        title={t("webgames.adultConfirmTitle")}
        message={t("webgames.adultConfirmBody", { game: detail.title })}
        confirmLabel={t("webgames.adultConfirmAction")}
        confirmVariant="primary"
        onConfirm={() => {
          setConfirmingAdult(false);
          void play();
        }}
        onCancel={() => setConfirmingAdult(false)}
      />
    </div>
  );
}
