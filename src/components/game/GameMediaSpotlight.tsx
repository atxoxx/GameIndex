import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useLanguage } from "../../context/LanguageContext";
import type { Game, MovieEntry } from "../../types/game";
import { steamCodeForUi } from "../../i18n/languages";
import { getVideoEmbedUrl, getVideoThumbnail } from "./video";
import { IconImage, IconMaximize, IconVideo } from "./icons";
import { getAboutBundle } from "../../utils/aboutBundle";
import { deferAfterDelayToIdle } from "../../utils/idle";

interface GameMediaSpotlightProps {
  game: Game;
  onOpenLightbox: (src: string, index?: number) => void;
  steamAppId?: number | null;
  /** Opens the Edit → Media fetch/add flow from the empty state. */
  onAddMedia?: () => void;
}

type SpotlightItem =
  | { id: string; kind: "movie"; movie: MovieEntry; label: string; thumbUrl: string | null }
  | { id: string; kind: "video"; url: string; embedUrl: string; label: string; thumbUrl: string | null }
  | { id: string; kind: "screenshot"; src: string; label: string; index: number };

/** Only thumbnails within this many items of the active one mount an <img>.
 *  A game can carry dozens of full-resolution screenshots; decoding them all
 *  at once is a large, avoidable bite of WebKit's render-process memory. */
const THUMB_DECODE_WINDOW = 8;

function HlsPlayer({ movie, isInView }: { movie: MovieEntry; isInView?: boolean }) {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const label = movie.name || t("game.mediaSpotlight.trailer");

  useEffect(() => {
    if (isInView === false && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
  }, [isInView]);

  useEffect(() => {
    const video = videoRef.current;
    const src = movie.hlsH264;
    if (!video || !src) return;

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
      return;
    }

    let hlsInstance: import("hls.js").default | null = null;
    let isCancelled = false;

    const startLoad = () => hlsInstance?.startLoad();
    const stopLoad = () => hlsInstance?.stopLoad();
    const onPlay = () => startLoad();
    const onStop = () => stopLoad();

    import("hls.js").then(({ default: Hls }) => {
      if (isCancelled || !videoRef.current) return;
      if (Hls.isSupported()) {
        // Do NOT buffer before the user presses play: hls.js defaults to
        // autoStartLoad, which fetched and appended segments at mount.
        // On WebKitGTK that spins up MSE/GStreamer pipelines for a trailer
        // nobody asked for. Loading starts on the first `play` and stops
        // on pause/end (the isInView pause below then also stops it).
        const hls = new Hls({ autoStartLoad: false });
        hlsInstance = hls;
        hls.loadSource(src);
        hls.attachMedia(videoRef.current);
        if (!videoRef.current.paused && !videoRef.current.ended) hls.startLoad();
      }
    });

    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onStop);
    video.addEventListener("ended", onStop);

    return () => {
      isCancelled = true;
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onStop);
      video.removeEventListener("ended", onStop);
      if (hlsInstance) {
        hlsInstance.destroy();
      }
    };
  }, [movie.hlsH264]);

  return (
    <video
      ref={videoRef}
      controls
      poster={movie.thumbnail || undefined}
      playsInline
      preload="none"
      aria-label={label}
      className="media-spotlight__player"
    />
  );
}

function SteamPlayer({ movie, isInView }: { movie: MovieEntry; isInView?: boolean }) {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (isInView === false && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
  }, [isInView]);

  if (movie.hlsH264 && !movie.webm && !movie.mp4) {
    return <HlsPlayer movie={movie} isInView={isInView} />;
  }
  const sources: { src: string; type: string }[] = [];
  if (movie.webm) sources.push({ src: movie.webm, type: "video/webm" });
  if (movie.mp4) sources.push({ src: movie.mp4, type: "video/mp4" });
  const label = movie.name || t("game.mediaSpotlight.trailer");

  // `preload="none"`: WebKitGTK spins up a GStreamer pipeline for the
  // "metadata" preload on mount and kept it decoding a trailer the user
  // never played (measured ~75% sustained CPU on a game page). The poster
  // still shows; pressing play loads the stream.
  return (
    <video
      ref={videoRef}
      controls
      poster={movie.thumbnail || undefined}
      playsInline
      preload="none"
      aria-label={label}
      className="media-spotlight__player"
    >
      {sources.map((s) => (
        <source key={s.src} src={s.src} type={s.type} />
      ))}
    </video>
  );
}

function GameMediaSpotlight({
  game,
  onOpenLightbox,
  steamAppId: steamAppIdProp,
  onAddMedia,
}: GameMediaSpotlightProps) {
  const { t, language } = useLanguage();
  const [movies, setMovies] = useState<MovieEntry[]>([]);
  const [moviesError, setMoviesError] = useState(false);
  const [moviesRetryNonce, setMoviesRetryNonce] = useState(0);
  const [brokenMainSrc, setBrokenMainSrc] = useState<string | null>(null);
  const [brokenThumbIds, setBrokenThumbIds] = useState<ReadonlySet<string>>(new Set());
  const [activeIndex, setActiveIndex] = useState(0);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const movieFetchRef = useRef(0);
  const [isInView, setIsInView] = useState(true);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsInView(entry.isIntersecting && entry.intersectionRatio > 0.05);
      },
      { threshold: [0, 0.05, 0.2] }
    );

    observer.observe(el);

    const handleVisibility = () => {
      if (document.hidden) {
        setIsInView(false);
      } else {
        const rect = el.getBoundingClientRect();
        const inViewport = rect.top < window.innerHeight && rect.bottom > 0;
        setIsInView(inViewport);
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  const effectiveSteamAppId = steamAppIdProp !== undefined ? steamAppIdProp : game.steamAppId;

  // Fetch Steam trailers if available. A failed fetch is distinguished from
  // an empty catalog (`moviesError`) so the UI can offer a Retry instead of
  // silently presenting "no trailers".
  useEffect(() => {
    if (!effectiveSteamAppId) {
      setMovies([]);
      setMoviesError(false);
      return;
    }
    let cancelled = false;
    const counter = ++movieFetchRef.current;
    setMoviesError(false);

    const cancelDeferredFetch = deferAfterDelayToIdle(() => {
      getAboutBundle(effectiveSteamAppId, game.name)
        .then((bundle) => {
          if (cancelled || counter !== movieFetchRef.current) return;
          const payload =
            bundle.byLanguage[steamCodeForUi(language)] ??
            bundle.byLanguage[bundle.defaultLanguage] ??
            Object.values(bundle.byLanguage)[0] ??
            null;
          setMovies(payload?.movies ?? []);
        })
        .catch(() => {
          if (!cancelled && counter === movieFetchRef.current) {
            setMoviesError(true);
          }
        });
    }, 4_000, 4_000);

    return () => {
      cancelled = true;
      cancelDeferredFetch();
    };
  }, [effectiveSteamAppId, game.name, language, moviesRetryNonce]);

  const retryTrailers = () => setMoviesRetryNonce((n) => n + 1);

  // Unified items list: trailers first, then screenshots
  const items = useMemo<SpotlightItem[]>(() => {
    const list: SpotlightItem[] = [];

    // 1. Steam trailers
    movies.forEach((m, idx) => {
      list.push({
        id: `movie-${m.id || idx}`,
        kind: "movie",
        movie: m,
        label: m.name || `${t("game.mediaSpotlight.trailer")} ${idx + 1}`,
        thumbUrl: m.thumbnail || null,
      });
    });

    // 2. Additional video URLs (if distinct and embeddable)
    (game.videos || []).forEach((url, idx) => {
      const embedUrl = getVideoEmbedUrl(url);
      if (!embedUrl) return;
      const thumb = getVideoThumbnail(url);
      const thumbUrl = thumb && thumb.kind === "youtube" ? thumb.src : null;
      list.push({
        id: `video-${idx}`,
        kind: "video",
        url,
        embedUrl,
        label: `${t("game.mediaSpotlight.trailer")} ${list.length + 1}`,
        thumbUrl,
      });
    });

    // 3. Screenshots
    (game.screenshots || []).forEach((src, idx) => {
      list.push({
        id: `screenshot-${idx}`,
        kind: "screenshot",
        src,
        label: `${t("game.mediaSpotlight.screenshot")} ${idx + 1}`,
        index: idx,
      });
    });

    return list;
  }, [movies, game.videos, game.screenshots, t]);

  // Keep active index in bounds
  const safeIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : 0;
  const activeItem = items[safeIndex] ?? null;

  // Center the active thumbnail in the filmstrip without touching ancestor
  // scroll positions. scrollIntoView also scrolls .app-main, which drags
  // the whole page down to the media section on mount.
  useEffect(() => {
    const el = filmstripRef.current;
    if (!el) return;
    const activeEl = el.children[safeIndex] as HTMLElement | undefined;
    if (!activeEl) return;
    const elRect = el.getBoundingClientRect();
    const thumbRect = activeEl.getBoundingClientRect();
    el.scrollLeft += thumbRect.left - elRect.left - elRect.width / 2 + thumbRect.width / 2;
  }, [safeIndex]);

  // Keyboard navigation
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (items.length <= 1) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setActiveIndex((prev) => (prev > 0 ? prev - 1 : items.length - 1));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setActiveIndex((prev) => (prev < items.length - 1 ? prev + 1 : 0));
    }
  };

  const handlePrev = () => {
    setActiveIndex((prev) => (prev > 0 ? prev - 1 : items.length - 1));
  };

  const handleNext = () => {
    setActiveIndex((prev) => (prev < items.length - 1 ? prev + 1 : 0));
  };

  if (!activeItem || items.length === 0) {
    // Empty state with a fetch/add-media prompt instead of vanishing.
    return (
      <section className="game-section game-media-spotlight" aria-label={t("game.mediaSpotlight.title")}>
        <div className="media-spotlight__header">
          <div className="media-spotlight__title-row">
            <span className="game-section-title__icon" aria-hidden>
              <IconImage size={18} />
            </span>
            <h2 className="media-spotlight__title">{t("game.mediaSpotlight.title")}</h2>
          </div>
        </div>
        {moviesError ? (
          <>
            <p role="alert">{t("game.mediaSpotlight.trailerFetchFailed")}</p>
            <button type="button" className="media-spotlight__action-btn" onClick={retryTrailers}>
              {t("common.retry")}
            </button>
          </>
        ) : (
          <p>{t("game.mediaSpotlight.empty")}</p>
        )}
        {onAddMedia && (
          <button type="button" className="media-spotlight__action-btn" onClick={onAddMedia}>
            {t("game.mediaSpotlight.fetchOrAdd")}
          </button>
        )}
      </section>
    );
  }

  return (
    <section
      ref={sectionRef}
      className="game-section game-media-spotlight"
      aria-label={t("game.mediaSpotlight.title")}
    >
      {/* Header bar */}
      <div className="media-spotlight__header">
        <div className="media-spotlight__title-row">
          <span className="game-section-title__icon" aria-hidden>
            {activeItem.kind === "screenshot" ? <IconImage size={18} /> : <IconVideo size={18} />}
          </span>
          <h2 className="media-spotlight__title">{t("game.mediaSpotlight.title")}</h2>
          <span className="media-spotlight__counter">
            {safeIndex + 1} / {items.length}
          </span>
        </div>

        <div className="media-spotlight__nav-actions">
          {activeItem.kind === "screenshot" && (
            <button
              type="button"
              className="media-spotlight__action-btn"
              onClick={() => onOpenLightbox(activeItem.src, activeItem.index)}
              title={t("game.mediaSpotlight.viewFullscreen")}
            >
              <IconMaximize size={15} />
              <span>{t("game.mediaSpotlight.viewFullscreen")}</span>
            </button>
          )}
          <div className="media-spotlight__arrows">
            <button
              type="button"
              className="media-spotlight__arrow"
              onClick={handlePrev}
              aria-label={t("game.mediaSpotlight.previousMedia")}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
            <button
              type="button"
              className="media-spotlight__arrow"
              onClick={handleNext}
              aria-label={t("game.mediaSpotlight.nextMedia")}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Main 16:9 Theater View */}
      <div className="media-spotlight__theater">
        {activeItem.kind === "movie" && (
          <div className="media-spotlight__video-container">
            <SteamPlayer movie={activeItem.movie} isInView={isInView} />
          </div>
        )}

        {activeItem.kind === "video" && (
          <div className="media-spotlight__video-container">
            {/* Unmount the embed when the section scrolls away or the window
                is hidden — a YouTube iframe keeps its media pipeline and
                buffers alive in the background otherwise. */}
            {isInView ? (
              <iframe
                key={activeItem.embedUrl}
                src={activeItem.embedUrl}
                title={activeItem.label}
                className="media-spotlight__iframe"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
              />
            ) : activeItem.thumbUrl ? (
              <img
                src={activeItem.thumbUrl}
                alt={activeItem.label}
                className="media-spotlight__image"
                loading="lazy"
              />
            ) : null}
          </div>
        )}

        {activeItem.kind === "screenshot" && (
          <button
            type="button"
            className="media-spotlight__image-container"
            onClick={() => onOpenLightbox(activeItem.src, activeItem.index)}
            title={t("game.mediaSpotlight.viewFullscreen")}
            aria-label={activeItem.label}
            style={{ padding: 0, border: 0, font: "inherit" }}
          >
            {brokenMainSrc === activeItem.src ? (
              <span className="media-spotlight__image media-spotlight__broken">
                <IconImage size={28} aria-hidden="true" />
                <span>{t("game.mediaSpotlight.brokenImage")}</span>
              </span>
            ) : (
              <img
                src={activeItem.src}
                alt={activeItem.label}
                className="media-spotlight__image"
                loading="eager"
                onError={() => setBrokenMainSrc(activeItem.src)}
              />
            )}
            <div className="media-spotlight__image-overlay">
              <span className="media-spotlight__expand-pill">
                <IconMaximize size={16} />
                {t("game.mediaSpotlight.viewFullscreen")}
              </span>
            </div>
          </button>
        )}
      </div>

      {/* Fetch-failed (vs empty) and per-type affordances: when one media
          type is missing but the other is present, offer the slim fetch row
          instead of silently omitting the type. */}
      {moviesError && (
        <div className="media-spotlight__fetch-row" role="alert">
          <span>{t("game.mediaSpotlight.trailerFetchFailed")}</span>
          <button type="button" className="media-spotlight__action-btn" onClick={retryTrailers}>
            {t("common.retry")}
          </button>
        </div>
      )}
      {!moviesError &&
        !items.some((item) => item.kind !== "screenshot") &&
        items.some((item) => item.kind === "screenshot") && (
          <div className="media-spotlight__fetch-row">
            <button
              type="button"
              className="media-spotlight__action-btn"
              onClick={onAddMedia ?? retryTrailers}
            >
              {t("game.mediaSpotlight.fetchTrailers")}
            </button>
          </div>
        )}
      {items.some((item) => item.kind !== "screenshot") &&
        !items.some((item) => item.kind === "screenshot") &&
        onAddMedia && (
          <div className="media-spotlight__fetch-row">
            <button
              type="button"
              className="media-spotlight__action-btn"
              onClick={onAddMedia}
            >
              {t("game.mediaSpotlight.fetchScreenshots")}
            </button>
          </div>
        )}

      {/* Thumbnail Reel Filmstrip */}
      {items.length > 1 && (
        <div className="media-spotlight__filmstrip-wrap" onKeyDown={handleKeyDown}>
          <div className="media-spotlight__filmstrip" ref={filmstripRef}>
            {items.map((item, idx) => {
              const isActive = idx === safeIndex;
              const decode = Math.abs(idx - safeIndex) <= THUMB_DECODE_WINDOW;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`media-spotlight__thumb ${isActive ? "active" : ""}`}
                  onClick={() => setActiveIndex(idx)}
                  aria-label={item.label}
                  aria-pressed={isActive}
                >
                  {item.kind === "screenshot" ? (
                    decode && !brokenThumbIds.has(item.id) ? (
                      <img
                        src={item.src}
                        alt=""
                        className="media-spotlight__thumb-img"
                        loading="lazy"
                        decoding="async"
                        onError={() =>
                          setBrokenThumbIds((prev) => new Set(prev).add(item.id))
                        }
                      />
                    ) : brokenThumbIds.has(item.id) ? (
                      <div className="media-spotlight__thumb-fallback">
                        <IconImage size={20} />
                      </div>
                    ) : null
                  ) : item.thumbUrl ? (
                    decode && !brokenThumbIds.has(item.id) ? (
                      <img
                        src={item.thumbUrl}
                        alt=""
                        className="media-spotlight__thumb-img"
                        loading="lazy"
                        decoding="async"
                        onError={() =>
                          setBrokenThumbIds((prev) => new Set(prev).add(item.id))
                        }
                      />
                    ) : brokenThumbIds.has(item.id) ? (
                      <div className="media-spotlight__thumb-fallback">
                        <IconVideo size={20} />
                      </div>
                    ) : null
                  ) : (
                    <div className="media-spotlight__thumb-fallback">
                      <IconVideo size={20} />
                    </div>
                  )}

                  {item.kind !== "screenshot" ? (
                    <span className="media-spotlight__thumb-badge media-spotlight__thumb-badge--video">
                      <svg viewBox="0 0 24 24" fill="currentColor" width="10" height="10">
                        <polygon points="5 3 19 12 5 21 5 3" />
                      </svg>
                      {t("game.mediaSpotlight.trailer")}
                    </span>
                  ) : (
                    <span className="media-spotlight__thumb-badge media-spotlight__thumb-badge--photo">
                      <IconImage size={10} />
                      {item.index + 1}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

export default memo(GameMediaSpotlight);
