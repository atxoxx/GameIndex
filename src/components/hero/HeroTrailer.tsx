import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { useAnimatedMediaEnabled } from "../../context/SettingsContext";
import { youtubeEmbedUrl, youtubeVideoId } from "../../utils/youtube";

/**
 * HeroTrailer
 *
 * Cinematic video layer for the hero banners. Two rendering modes:
 *   - Big-screen / `autoplay`: muted, looping, inline (no controls) —
 *     sits behind the hero text as ambient motion.
 *   - Interactive (default, desktop): a poster + play button. Clicking
 *     swaps in the real player (YouTube iframe or native <video>).
 *
 * Always respects `prefers-reduced-motion` — no autoplay, static poster.
 * The hero's still art (`poster`) is used as the frame so the layout
 * never collapses when there is no video or playback is idle.
 */

type Parsed =
  | { kind: "youtube"; id: string }
  | { kind: "file"; src: string }
  | null;

function parseSource(raw: string | null | undefined): Parsed {
  if (!raw) return null;
  const url = raw.trim();
  const youtubeId = youtubeVideoId(url);
  if (youtubeId) return { kind: "youtube", id: youtubeId };
  if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(url)) return { kind: "file", src: url };
  return null;
}

function youtubeEmbed(id: string, autoplay: boolean, mute: boolean): string {
  return youtubeEmbedUrl(id, {
    autoplay,
    mute,
    loop: true,
    playlist: id,
    rel: false,
    modestbranding: true,
    playsinline: true,
  });
}

export interface HeroTrailerProps {
  /** A single video URL or YouTube ID. */
  src?: string | null;
  /** Still frame shown before playback / when idle (banner/cover). */
  poster?: string | null;
  /** Big-screen behavior: muted ambient autoplay loop. */
  autoplay?: boolean;
  className?: string;
}

function HeroTrailerBase({
  src,
  poster,
  autoplay = false,
  className,
}: HeroTrailerProps) {
  const { t } = useLanguage();
  const parsed = useMemo(() => parseSource(src), [src]);
  const [activated, setActivated] = useState(false);
  // A click-to-play activation belongs to the trailer it was made on: the
  // hero reuses this instance across rotations, so carry-over would autoplay
  // the next game's trailer (unmuted on YouTube) without a click.
  useEffect(() => {
    setActivated(false);
  }, [src]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isInView, setIsInView] = useState(true);

  const reduceMotion = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    []
  );

  useEffect(() => {
    const el = containerRef.current;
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

  const animatedMediaEnabled = useAnimatedMediaEnabled();
  const shouldAutoplay = autoplay && !reduceMotion && animatedMediaEnabled;
  const playing = shouldAutoplay || activated;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (!isInView) {
      video.pause();
    } else if (shouldAutoplay) {
      video.play().catch(() => {});
    }
  }, [isInView, shouldAutoplay]);

  // WebKitGTK keeps a removed <video>'s pipeline and its buffered frames alive
  // while the element is still playing, so every navigation away from a hero
  // left one more decoder behind. The YouTube branch below unmounts its iframe
  // for the same reason; the native element needs the explicit detach.
  const isFileTrailer = parsed?.kind === "file";
  useEffect(() => {
    if (!isFileTrailer) return;
    const video = videoRef.current;
    if (!video) return;
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [isFileTrailer]);

  // An unparseable trailer URL must not blank the hero: fall back to the
  // still frame so the spotlight keeps its artwork.
  if (!parsed) {
    if (!poster) return null;
    return (
      <div ref={containerRef} className={`hero-trailer${className ? ` ${className}` : ""}`} aria-hidden>
        <img className="hero-trailer__poster" src={poster} alt="" aria-hidden="true" />
      </div>
    );
  }

  if (parsed.kind === "file") {
    return (
      <div
        ref={containerRef}
        className={`hero-trailer${className ? ` ${className}` : ""}`}
        aria-hidden={!playing}
      >
        <video
          ref={videoRef}
          className="hero-trailer__video"
          src={parsed.src}
          poster={poster ?? undefined}
          autoPlay={shouldAutoplay && isInView}
          muted
          loop
          playsInline
          controls={activated && !shouldAutoplay}
          onClick={() => !shouldAutoplay && setActivated(true)}
        />
        {!playing && (
          <button
            type="button"
            className="hero-trailer__play"
            aria-label={t("game.playTrailer")}
            onClick={() => setActivated(true)}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
          </button>
        )}
      </div>
    );
  }

  // YouTube. The wrapper carries `containerRef` so the visibility
  // observer actually attaches (it previously never did, letting the
  // autoplaying iframe run when the hero was scrolled away or the window
  // hidden — leaking GStreamer/WebKit media pipelines). Ambient autoplay
  // unmounts the iframe when out of view; a user-activated trailer stays.
  return (
    <div
      ref={containerRef}
      className={`hero-trailer${className ? ` ${className}` : ""}`}
      aria-hidden={!playing}
    >
      {playing && (isInView || activated) ? (
        <iframe
          key={`${parsed.id}-${shouldAutoplay ? "ambient" : "active"}`}
          className="hero-trailer__video"
          src={youtubeEmbed(parsed.id, true, shouldAutoplay)}
          title={t("game.trailer")}
          frameBorder={0}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      ) : (
        <>
          {poster && (
            <img className="hero-trailer__poster" src={poster} alt="" aria-hidden="true" />
          )}
          <button
            type="button"
            className="hero-trailer__play"
            aria-label={t("game.playTrailer")}
            onClick={() => setActivated(true)}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
          </button>
        </>
      )}
    </div>
  );
}

/** Memoised: all props are primitives; the hero rotation re-renders around it. */
export default memo(HeroTrailerBase);
