import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, X } from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import { getVideoEmbedUrl, isDirectVideoUrl } from "../video";
import "./Speedrun.css";

export interface SpeedrunVideoPlayerProps {
  /** The run's raw video link (speedrun.com stores YouTube/Twitch/MP4 links). */
  url: string;
  /** Shown above the player, usually the run time and player names. */
  title: string;
  onClose: () => void;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

/**
 * In-app playback for a speedrun run video.
 *
 *  Reuses the trailer embed helper (`getVideoEmbedUrl`), which already
 *  normalizes YouTube shorts/live links and handles the loopback origin a
 *  packaged file:// renderer needs, plus Twitch VODs, clips and channels.
 *  Direct video files (the occasional .mp4 upload) play in a native element.
 *  Escape is owned by the parent modal so it closes the player before the
 *  details dialog.
 */
export default function SpeedrunVideoPlayer({
  url,
  title,
  onClose,
}: SpeedrunVideoPlayerProps) {
  const { t } = useLanguage();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const embedUrl = getVideoEmbedUrl(url, { autoplay: 1 });
  const directVideo = !embedUrl && isDirectVideoUrl(url);

  // Focus the close button on open and hand focus back to the play button.
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeRef.current?.focus();
    return () => opener?.focus();
  }, []);

  // The details modal traps Tab inside itself; while the player is open its
  // own small trap keeps focus on the player controls instead.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return createPortal(
    <div
      className="speedrun-video-layer"
      role="presentation"
      onMouseDown={onClose}
    >
      <div
        ref={panelRef}
        className="speedrun-video"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="speedrun-video__bar">
          <span className="speedrun-video__title" title={title}>
            {title}
          </span>
          <div className="speedrun-video__actions">
            <button
              type="button"
              className="speedrun-video__action"
              onClick={() => {
                void openUrl(url).catch(() => {
                  /* No OS handler; the embedded player still works. */
                });
              }}
            >
              <ExternalLink size={13} />
              {t("common.openInBrowser")}
            </button>
            <button
              ref={closeRef}
              type="button"
              className="speedrun-video__close"
              onClick={onClose}
              aria-label={t("common.close")}
              title={t("common.close")}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="speedrun-video__stage">
          {embedUrl ? (
            <iframe
              key={embedUrl}
              src={embedUrl}
              title={title}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          ) : directVideo ? (
            <video src={url} title={title} controls autoPlay playsInline />
          ) : (
            <p className="speedrun-video__fallback">{t("videos.invalidLink")}</p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
