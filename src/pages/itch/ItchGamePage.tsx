import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Check,
  Download,
  ExternalLink,
  Gamepad2,
  Heart,
  RefreshCw,
  Star,
  X,
} from "lucide-react";
import { useGames } from "../../context/GameContext";
import { useWishlistContext } from "../../context/WishlistContext";
import { useFocusTrap } from "../../components/ui/useFocusTrap";
import { ITCH_FILTER_KEY, DEFAULT_ITCH_FILTERS } from "../deals/itchConstants";

/** Trailer iframe mounts only near the viewport (lazy-load). */
function LazyTrailer({ src, title }: { src: string; title: string }) {
  const { t } = useLanguage();
  const ref = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setMounted(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setMounted(true);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="itch-trailer">
      {mounted ? (
        <iframe
          key={src}
          src={src}
          title={title}
          loading="lazy"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      ) : (
        <span className="itch-trailer__placeholder">{t("itch.trailerPlaceholder")}</span>
      )}
    </div>
  );
}
import type { ItchGameDetail } from "../../types/itch";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { usePresenceActivity } from "../../context/PresenceContext";
import { Button, Skeleton, SkeletonText } from "../../components/ui";
import { sanitizeNewsHtml } from "../../components/news/newsContent";
import { formatNumber } from "../../utils/localeFormat";
import { youtubeEmbedFromUrl } from "../../utils/youtube";
import { formatItchPrice } from "../deals/itchConstants";
import { useItchDownload } from "./useItchDownload";
import "../../styles/page-itch.css";

/**
 * The in-app itch.io game page.
 *
 * Route: `/itch/:author/:game` — the two path segments itch itself uses.
 * The page is the launch pad: play a browser build in the player window, buy on
 * itch.io, or hand a downloadable upload to the app's download engine (itch
 * resolves the actual file to a short-lived signed URL via its CSRF-protected
 * download endpoint, see `features/itch/browse.ts`).
 */
export default function ItchGamePage() {
  const { author = "", game = "" } = useParams<{ author: string; game: string }>();
  const navigate = useNavigate();
  const { t, language } = useLanguage();
  const { showToast } = useToast();

  const [detail, setDetail] = useState<ItchGameDetail | null>(null);
  const [nonce, setNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const { downloading, downloadUpload } = useItchDownload(detail);
  const [shotIndex, setShotIndex] = useState<number | null>(null);
  const shotRef = useFocusTrap(shotIndex !== null, () => setShotIndex(null));
  const { games } = useGames();
  const { toggle: toggleWishlist, isWishlisted } = useWishlistContext();

  const browseTag = useCallback(
    (tag: string) => {
      try {
        const raw = localStorage.getItem(ITCH_FILTER_KEY);
        const current = raw ? JSON.parse(raw) : {};
        localStorage.setItem(
          ITCH_FILTER_KEY,
          JSON.stringify({ ...DEFAULT_ITCH_FILTERS, ...current, query: tag, category: "all" }),
        );
      } catch {
        /* navigation still lands on the itch tab */
      }
      navigate("/deals?tab=webgames&source=itch");
    },
    [navigate],
  );

  // Discord presence: show the itch.io game (cover, author, page link) while
  // this route is open instead of the generic "browsing" line.
  usePresenceActivity(
    "itch-game",
    detail
      ? {
          kind: "itch",
          title: detail.title,
          subtitle: detail.author || undefined,
          url: detail.url,
          image: detail.coverUrl ?? undefined,
        }
      : null,
  );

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
  }, [author, game, nonce, t]);

  const openExternal = useCallback(
    async (url: string | null | undefined) => {
      if (!url) return;
      try {
        await invoke("open_deal_url", { url });
      } catch (err) {
        showToast(err instanceof Error ? err.message : t("deals.errorOpenLink"), "error");
      }
    },
    [showToast, t],
  );

  const playInApp = useCallback(async () => {
    if (!detail) return;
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

  const goBack = () => {
    if (window.history.length > 1) navigate(-1);
    else navigate("/deals");
  };

  if (loading) {
    return (
      <div className="itch-page page">
        <div className="itch-state" role="status" aria-live="polite">
          <Skeleton shape="rect" height="220px" />
          <Skeleton shape="text" width="120px" />
          <Skeleton shape="text" width="55%" height="2em" />
          <SkeletonText lines={2} lastLineWidth="40%" />
          <div style={{ display: "flex", gap: 8 }}>
            <Skeleton shape="rect" width="140px" height="36px" />
            <Skeleton shape="rect" width="120px" height="36px" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="itch-page page">
        <div className="itch-state">
          <h1>{t("itch.loadFailed")}</h1>
          <p>{error ?? t("itch.loadFailedBody")}</p>
          <div className="itch-state__actions">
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

  const price = formatItchPrice(detail.price, t("deals.freePrice"));
  const showOriginal =
    detail.originalPrice !== null &&
    detail.price !== null &&
    detail.originalPrice > detail.price;

  // The hero already states the author, rating and platforms, and the tag chips
  // have their own panel — keep the facts list for what is not shown twice.
  const DUPLICATED_INFO = new Set(["author", "rating", "platforms", "tags"]);
  const infoRows = detail.info.filter(
    (row) => !DUPLICATED_INFO.has(row.label.toLowerCase()),
  );

  const trailerSrc = detail.trailerUrl
    ? youtubeEmbedFromUrl(detail.trailerUrl) ?? detail.trailerUrl
    : null;

  const wishlistSlug = `itch-${detail.slug.replace(/\//g, "-")}`;
  const inWishlist = isWishlisted(wishlistSlug);
  const libraryMatch = games.find(
    (g) =>
      g.name.trim().toLowerCase() === detail.title.trim().toLowerCase() ||
      (g as { sourceUri?: string }).sourceUri?.includes(detail.slug),
  );

  return (
    <div className="itch-page page">
      <div
        className="itch-hero"
        style={
          detail.coverUrl
            ? { ["--itch-cover" as string]: `url("${detail.coverUrl}")` }
            : undefined
        }
      >
        <div className="itch-hero__scrim" aria-hidden="true" />

        <button type="button" className="itch-back" onClick={goBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          {t("common.back")}
        </button>

        <div className="itch-hero__body">
          <div className="itch-hero__art">
            {detail.coverUrl ? (
              <img src={detail.coverUrl} alt="" loading="eager" decoding="async" />
            ) : (
              <div className="itch-hero__art-fallback">itch.io</div>
            )}
          </div>

          <div className="itch-hero__info">
            <div className="itch-hero__badges">
              <span className="itch-badge itch-badge--brand">itch.io</span>
              {detail.playableInBrowser && (
                <span className="itch-badge itch-badge--play">
                  <Gamepad2 size={11} aria-hidden="true" />
                  {t("itch.playableInApp")}
                </span>
              )}
              {detail.onSale && (
                <span className="itch-badge itch-badge--sale">-{detail.discountPercent}%</span>
              )}
              {detail.status && <span className="itch-badge">{detail.status}</span>}
              {libraryMatch && (
                <span className="itch-badge itch-badge--owned">
                  <Check size={11} aria-hidden="true" /> {t("ports.modal.inLibrary")}
                </span>
              )}
            </div>

            <h1 className="itch-hero__title">{detail.title}</h1>

            <p className="itch-hero__author">
              {t("itch.by")}{" "}
              <button type="button" onClick={() => openExternal(detail.authorUrl)}>
                {detail.author || detail.authorUrl}
              </button>
            </p>

            <div className="itch-hero__meta">
              {detail.rating !== null && (
                <span className="itch-rating" title={`${detail.rating} / 5`}>
                  <Star size={13} fill="currentColor" aria-hidden="true" />
                  {detail.rating.toFixed(1)}
                  {detail.ratingCount !== null && (
                    <em>{t("itch.ratings", { count: formatNumber(detail.ratingCount, language) })}</em>
                  )}
                </span>
              )}
              {detail.updated && (
                <span className="itch-hero__meta-item">
                  {t("itch.updated", { when: detail.updated })}
                </span>
              )}
              {detail.platforms.length > 0 && (
                <span className="itch-hero__meta-item">{detail.platforms.join(" · ")}</span>
              )}
            </div>

            <div className="itch-hero__price">
              <span className="itch-hero__price-value">{price}</span>
              {showOriginal && (
                <span className="itch-hero__price-old">
                  {formatItchPrice(detail.originalPrice, t("deals.freePrice"))}
                </span>
              )}
            </div>

            <div className="itch-hero__actions">
              {detail.playUrl ? (
                <Button
                  size="lg"
                  isLoading={playing}
                  leftIcon={<Gamepad2 size={17} />}
                  onClick={playInApp}
                >
                  {t("itch.playInApp")}
                </Button>
              ) : (
                <Button
                  size="lg"
                  variant="secondary"
                  leftIcon={<ExternalLink size={16} />}
                  onClick={() => openExternal(detail.purchaseUrl ?? detail.url)}
                >
                  {detail.price === null ? t("itch.openOnItch") : t("itch.buyOnItch")}
                </Button>
              )}

              {detail.playUrl && (
                <Button
                  variant="secondary"
                  size="lg"
                  leftIcon={<ExternalLink size={16} />}
                  onClick={() => openExternal(detail.url)}
                >
                  {t("itch.openOnItch")}
                </Button>
              )}

              <Button
                variant={inWishlist ? "primary" : "secondary"}
                size="lg"
                leftIcon={
                  inWishlist ? <Check size={16} /> : <Heart size={16} />
                }
                onClick={() =>
                  toggleWishlist({
                    id: Number(detail.id) || 0,
                    name: detail.title,
                    slug: wishlistSlug,
                    summary: null,
                    rating: detail.rating,
                    aggregatedRating: null,
                    coverUrl: detail.coverUrl,
                    logoUrl: null,
                    genres: detail.genre ? [detail.genre] : [],
                    platforms: detail.platforms,
                    firstReleaseDate: detail.released,
                    totalRatingCount: detail.ratingCount ?? 0,
                    hypes: 0,
                  })
                }
              >
                {inWishlist ? t("itch.wishlisted") : t("nav.wishlist")}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <div className="itch-layout">
        <div className="itch-main">
          {detail.screenshots.length > 0 && (
            <section className="itch-section">
              <h2 className="itch-section__title">{t("itch.screenshots")}</h2>
              <div className="itch-shots">
                {detail.screenshots.map((shot, index) => (
                  <button
                    key={shot}
                    type="button"
                    className="itch-shot"
                    onClick={() => setShotIndex(index)}
                    aria-label={t("itch.openScreenshot")}
                    title={t("itch.openScreenshot")}
                  >
                    <img src={shot} alt="" loading="lazy" decoding="async" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {trailerSrc && (
            <section className="itch-section">
              <h2 className="itch-section__title">{t("itch.trailer")}</h2>
              <LazyTrailer src={trailerSrc} title={detail.title} />
            </section>
          )}

          {detail.descriptionHtml && (
            <section className="itch-section">
              <h2 className="itch-section__title">{t("itch.about")}</h2>
              {/* Third-party HTML: allowlist-sanitised before injection. */}
              <div
                className="itch-description"
                dangerouslySetInnerHTML={{
                  __html: sanitizeNewsHtml(detail.descriptionHtml),
                }}
              />
            </section>
          )}
        </div>

        <aside className="itch-side">
          <section className="itch-panel">
            <h2 className="itch-panel__title">{t("itch.details")}</h2>
            <dl className="itch-info">
              {infoRows.map((row) => (
                <div className="itch-info__row" key={`${row.label}-${row.value}`}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          {detail.uploads.length > 0 && (
            <section className="itch-panel">
              <h2 className="itch-panel__title">{t("itch.downloads")}</h2>
              <p className="itch-panel__hint">{t("itch.downloadsHint")}</p>
              <ul className="itch-uploads">
                {detail.uploads.map((upload) => (
                  <li className="itch-upload" key={upload.id}>
                    <div className="itch-upload__info">
                      <span className="itch-upload__name" title={upload.name}>
                        {upload.name}
                      </span>
                      <span className="itch-upload__meta">
                        {[upload.size, upload.platforms.join(" · ")]
                          .filter(Boolean)
                          .join(" — ")}
                      </span>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      isLoading={downloading === upload.id}
                      leftIcon={<Download size={14} />}
                      onClick={() => downloadUpload(upload)}
                    >
                      {t("itch.download")}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {detail.tags.length > 0 && (
            <section className="itch-panel">
              <h2 className="itch-panel__title">{t("itch.tags")}</h2>
              <div className="itch-tags">
                {detail.tags.map((tag) => (
                  <button
                    type="button"
                    className="itch-tag itch-tag--button"
                    key={tag}
                    onClick={() => browseTag(tag)}
                    title={t("itch.browseTagTitle", { tag })}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>

      {shotIndex !== null && detail.screenshots[shotIndex] &&
        createPortal(
          <div
            className="itch-shot-lightbox-backdrop"
            onClick={() => setShotIndex(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setShotIndex(null);
              if (e.key === "ArrowRight")
                setShotIndex((i) => (i === null ? i : (i + 1) % detail.screenshots.length));
              if (e.key === "ArrowLeft")
                setShotIndex((i) =>
                  i === null ? i : (i - 1 + detail.screenshots.length) % detail.screenshots.length,
                );
            }}
          >
            <div
              ref={shotRef}
              tabIndex={-1}
              className="itch-shot-lightbox"
              role="dialog"
              aria-modal="true"
              aria-label={t("itch.screenshots")}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="itch-shot-lightbox__head">
                <span>
                  {shotIndex + 1} / {detail.screenshots.length}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  leftIcon={<X size={15} />}
                  aria-label={t("common.close")}
                  title={t("common.close")}
                  onClick={() => setShotIndex(null)}
                />
              </div>
              <img src={detail.screenshots[shotIndex]} alt="" />
              <div className="itch-shot-lightbox__nav">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={detail.screenshots.length < 2}
                  onClick={() =>
                    setShotIndex((shotIndex - 1 + detail.screenshots.length) % detail.screenshots.length)
                  }
                >
                  {t("mods.discover.previous")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<ExternalLink size={13} />}
                  onClick={() => openExternal(detail.screenshots[shotIndex!])}
                >
                  {t("itch.openOriginal")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={detail.screenshots.length < 2}
                  onClick={() => setShotIndex((shotIndex + 1) % detail.screenshots.length)}
                >
                  {t("common.next")}
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
