import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  Copy,
  FolderOpen,
  Loader2,
  Scissors,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../../context/LanguageContext";
import { useOverlayMediaSrc } from "./useOverlayMediaSrc";
import { useOverlayFocusTrap } from "../overlayFocusTrap";

interface OverlayClipPreviewProps {
  paths: string[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onOpenFolder?: (path: string) => void;
}

/** Mirrors the backend `capture_clip_info` payload. */
interface ClipInfoResult {
  path: string;
  durationMs: number;
  width: number;
  height: number;
  sizeBytes: number | null;
  createdAt: number;
}

/** The clip the backend just wrote; same shape as `ClipInfo` in the context. */
interface TrimmedClip {
  filePath: string;
  fileName: string;
  gameTitle: string;
  timestamp: number;
  durationMs: number;
  width: number;
  height: number;
  kind: string;
}

/** Shortest selectable trim window, matching the backend's own floor. */
const MIN_TRIM_SECONDS = 0.25;

function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Quick playback for a captured clip inside the overlay.
 *
 * Muted + looping autoplay is the only autoplay WebView2 allows, so a preview
 * starts silently and the native controls take over for sound, seeking and
 * pausing. Escape closes; arrows page the list unless the video itself has
 * focus, where they belong to the player — or unless a trim control is
 * focused, where they belong to the slider. A trim strip under the video
 * writes a shortened copy next to the original.
 */
export function OverlayClipPreview({
  paths,
  index,
  onIndexChange,
  onClose,
  onOpenFolder,
}: OverlayClipPreviewProps) {
  const { t } = useLanguage();
  const current = paths[index];
  const { src, onError, failed } = useOverlayMediaSrc(current ?? "");

  const [info, setInfo] = useState<ClipInfoResult | null>(null);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);
  const [precise, setPrecise] = useState(false);
  const [trimBusy, setTrimBusy] = useState(false);
  const [trimError, setTrimError] = useState("");
  const [trimmed, setTrimmed] = useState<TrimmedClip | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useOverlayFocusTrap(dialogRef, { active: Boolean(current) });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  // Load the clip's metadata for the header and the trim bounds. A null/failed
  // response just leaves the trim controls disabled.
  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    setInfo(null);
    setStartSec(0);
    setEndSec(0);
    setTrimError("");
    setTrimmed(null);
    setCopied(false);

    invoke<ClipInfoResult | null>("capture_clip_info", { path: current })
      .then((result) => {
        if (cancelled) return;
        setInfo(result);
        const duration = result ? Math.max(0, result.durationMs / 1000) : 0;
        setStartSec(0);
        setEndSec(duration);
      })
      .catch(() => {
        if (cancelled) return;
        setInfo(null);
      });

    return () => {
      cancelled = true;
    };
  }, [current]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
        return;
      }
      if (document.activeElement instanceof HTMLVideoElement) return;
      // Sliders and the precise checkbox own their arrow keys.
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(".overlay-clip-trim")
      ) {
        return;
      }
      if (event.key === "ArrowRight" && paths.length > 1) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onIndexChange((index + 1) % paths.length);
      } else if (event.key === "ArrowLeft" && paths.length > 1) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onIndexChange((index - 1 + paths.length) % paths.length);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [index, paths.length, onClose, onIndexChange]);

  if (!current) return null;

  const fileName = current.split(/[/\\]/).pop() ?? "Clip";
  const durationSec = info ? Math.max(0, info.durationMs / 1000) : 0;
  const trimDisabled =
    trimBusy || !info || durationSec < MIN_TRIM_SECONDS;
  const selectionSec = Math.max(0, endSec - startSec);

  const handleStartChange = (value: number) => {
    const maxStart = Math.max(0, endSec - MIN_TRIM_SECONDS);
    setStartSec(Math.min(Math.max(0, value), maxStart));
  };

  const handleEndChange = (value: number) => {
    const minEnd = startSec + MIN_TRIM_SECONDS;
    setEndSec(Math.min(Math.max(value, minEnd), durationSec));
  };

  const handleTrim = async () => {
    if (!current || !info || trimDisabled) return;
    const durationMs = Math.max(0, Math.round(info.durationMs));
    const startMs = Math.min(Math.round(startSec * 1000), durationMs);
    const endMs = Math.min(
      Math.max(Math.round(endSec * 1000), startMs + MIN_TRIM_SECONDS * 1000),
      durationMs
    );
    setTrimBusy(true);
    setTrimError("");
    setTrimmed(null);
    try {
      const result = await invoke<TrimmedClip>("capture_trim_clip", {
        path: current,
        startMs,
        endMs,
        reencode: precise,
      });
      if (result?.filePath) setTrimmed(result);
    } catch (err) {
      const detail =
        typeof err === "string" ? err : err instanceof Error ? err.message : "";
      setTrimError(detail);
    } finally {
      setTrimBusy(false);
    }
  };

  const handleCopyPath = async () => {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch {
      // The HUD webview may not expose the clipboard; staying quiet is fine.
    }
  };

  return createPortal(
    <div
      ref={dialogRef}
      className="overlay-screenshot-lightbox overlay-clip-preview"
      role="dialog"
      aria-modal="true"
      aria-label={t("overlay.recording.preview")}
      // The panel header underneath is a window drag region; a portalled layer
      // over it inherits those pixels and swallows clicks (the close button did
      // nothing). Opt the whole lightbox out of the drag region.
      data-tauri-drag-region="false"
      onClick={onClose}
    >
      <header
        className="overlay-screenshot-lightbox__chrome"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="overlay-lightbox__back"
          onClick={onClose}
          title={t("overlay.recording.previewClose")}
          aria-label={t("overlay.recording.previewClose")}
        >
          <X size={13} aria-hidden="true" />
          {t("overlay.recording.previewClose")}
        </button>
        <span className="overlay-screenshot-lightbox__title" title={fileName}>
          {fileName}
        </span>
        {info && (
          <span
            className="overlay-clip-preview__duration"
            title={t("overlay.recording.clipDuration", {
              duration: formatClock(durationSec),
            })}
          >
            {t("overlay.recording.clipDuration", {
              duration: formatClock(durationSec),
            })}
          </span>
        )}
        <span className="overlay-lightbox__counter">
          {index + 1} / {paths.length}
        </span>
        {onOpenFolder && (
          <div className="overlay-screenshot-lightbox__actions">
            <button
              type="button"
              className="overlay-btn-mini"
              onClick={() => onOpenFolder(current)}
              title={t("overlay.recording.openFolder")}
              aria-label={t("overlay.recording.openFolder")}
            >
              <FolderOpen size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </header>

      <div
        className="overlay-screenshot-lightbox__stage"
        onClick={(event) => event.stopPropagation()}
      >
        {index > 0 && (
          <button
            type="button"
            className="overlay-lightbox__nav overlay-lightbox__nav--prev"
            onClick={() => onIndexChange(index - 1)}
            aria-label={t("community.prevImage")}
          >
            ‹
          </button>
        )}

        <div className="overlay-screenshot-lightbox__image-wrap">
          {failed ? (
            <div className="overlay-clip-preview__failed">
              <AlertTriangle size={22} aria-hidden="true" />
              <p>{t("overlay.recording.previewFailed")}</p>
              {onOpenFolder && (
                <button
                  type="button"
                  className="overlay-btn-mini"
                  onClick={() => onOpenFolder(current)}
                >
                  <FolderOpen size={12} aria-hidden="true" />
                  {t("overlay.recording.openFolder")}
                </button>
              )}
            </div>
          ) : (
            <video
              key={current}
              src={src}
              className="overlay-clip-preview__video"
              controls
              autoPlay
              muted
              loop
              playsInline
              onError={onError}
            />
          )}
        </div>

        {index < paths.length - 1 && (
          <button
            type="button"
            className="overlay-lightbox__nav overlay-lightbox__nav--next"
            onClick={() => onIndexChange(index + 1)}
            aria-label={t("community.nextImage")}
          >
            ›
          </button>
        )}
      </div>

      <div
        className="overlay-clip-trim"
        data-tauri-drag-region="false"
        onClick={(event) => event.stopPropagation()}
      >
        <span className="overlay-clip-trim__title">
          <Scissors size={12} aria-hidden="true" />
          {t("overlay.recording.trimTitle")}
        </span>

        <label className="overlay-clip-trim__group">
          <span className="overlay-clip-trim__label">
            {t("overlay.recording.trimStart")}
          </span>
          <input
            type="range"
            className="overlay-clip-trim__range"
            min={0}
            max={durationSec || 0}
            step={0.1}
            value={Math.min(startSec, durationSec)}
            onChange={(event) => handleStartChange(Number(event.target.value))}
            disabled={trimDisabled}
            aria-label={t("overlay.recording.trimStart")}
          />
          <span className="overlay-clip-trim__time">{formatClock(startSec)}</span>
        </label>

        <label className="overlay-clip-trim__group">
          <span className="overlay-clip-trim__label">
            {t("overlay.recording.trimEnd")}
          </span>
          <input
            type="range"
            className="overlay-clip-trim__range"
            min={0}
            max={durationSec || 0}
            step={0.1}
            value={Math.min(endSec, durationSec)}
            onChange={(event) => handleEndChange(Number(event.target.value))}
            disabled={trimDisabled}
            aria-label={t("overlay.recording.trimEnd")}
          />
          <span className="overlay-clip-trim__time">{formatClock(endSec)}</span>
        </label>

        <div className="overlay-clip-trim__actions">
          <label className="overlay-clip-trim__precise">
            <input
              type="checkbox"
              checked={precise}
              onChange={(event) => setPrecise(event.target.checked)}
              disabled={trimBusy}
            />
            {t("overlay.recording.trimPrecise")}
          </label>

          <button
            type="button"
            className="overlay-btn-mini overlay-clip-trim__btn overlay-clip-trim__save"
            onClick={() => void handleTrim()}
            disabled={trimDisabled}
            aria-label={t("overlay.recording.trimSave")}
            title={t("overlay.recording.trimSave")}
          >
            {trimBusy ? (
              <Loader2 size={12} className="overlay-spin" aria-hidden="true" />
            ) : (
              <Scissors size={12} aria-hidden="true" />
            )}
            {trimBusy
              ? t("overlay.recording.trimBusy")
              : t("overlay.recording.trimSave")}
          </button>

          <span className="overlay-clip-trim__length" aria-hidden>
            {formatClock(selectionSec)}
          </span>

          <button
            type="button"
            className="overlay-btn-mini overlay-clip-trim__btn"
            onClick={() => void handleCopyPath()}
            aria-label={
              copied
                ? t("overlay.recording.copied")
                : t("overlay.recording.copyPath")
            }
            title={
              copied
                ? t("overlay.recording.copied")
                : t("overlay.recording.copyPath")
            }
          >
            {copied ? (
              <Check size={12} aria-hidden="true" />
            ) : (
              <Copy size={12} aria-hidden="true" />
            )}
            {copied
              ? t("overlay.recording.copied")
              : t("overlay.recording.copyPath")}
          </button>
        </div>

        {trimError && (
          <p className="overlay-clip-trim__error" role="alert">
            {t("overlay.recording.trimFailed")}
            {trimError ? `: ${trimError}` : ""}
          </p>
        )}

        {trimmed && (
          <div className="overlay-clip-trim__result">
            <Check size={12} aria-hidden="true" />
            <span>{t("overlay.recording.trimSaved")}</span>
            <span
              className="overlay-clip-trim__result-name"
              title={trimmed.fileName}
            >
              {trimmed.fileName}
            </span>
            <button
              type="button"
              className="overlay-btn-mini overlay-clip-trim__btn"
              onClick={() => {
                void invoke("capture_open_clip_folder", {
                  path: trimmed.filePath,
                }).catch(() => {
                  /* opening a folder is best-effort */
                });
              }}
              aria-label={t("overlay.recording.openFolder")}
              title={t("overlay.recording.openFolder")}
            >
              <FolderOpen size={12} aria-hidden="true" />
              {t("overlay.recording.openFolder")}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
