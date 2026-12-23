/**
 * In-app preview for one repository/website link, embedded in the port modal.
 *
 * The page itself is a native child webview (a `WebContentsView` in Electron),
 * so it composites above the DOM and cannot be styled or clipped from React.
 * That means the component owns the whole lifecycle: it asks the main process
 * to create the view at the frame's device-independent rectangle, keeps that
 * rectangle glued to the frame while the modal scrolls/resizes, hides the view
 * when its panel is not the active tab, and always tears it down on unmount.
 *
 * Only one port-link preview may exist at a time: the module-level label is
 * torn down before a new view is created, so a fast click on another link can
 * never leave two previews stacked on top of each other.
 */
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { Webview } from "@tauri-apps/api/webview";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Globe, X } from "lucide-react";

import { Button } from "../../components/ui/Button";
import { useLanguage } from "../../context/LanguageContext";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { currentWindowLabel } from "../../utils/windowLabel";
import "./PortLinkPreview.css";

const PREVIEW_LABEL_PREFIX = "port-link-preview-";

/** Label of the single live preview, shared across modal instances. */
let activePreviewLabel: string | null = null;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Close a preview view, tolerating labels that are already gone. */
function disposePreview(label: string, instance?: Webview | null): void {
  void invoke("close_preview_webview", { label }).catch(() => {});
  if (instance) void instance.close().catch(() => {});
}

type PreviewPhase = "loading" | "ready" | "failed";

interface PortLinkPreviewProps {
  url: string;
  /** Human label of the link ("Repository", "PCGamingWiki", ...). */
  label: string;
  /** Native webviews must be hidden (not just covered) when their tab is not active. */
  visible?: boolean;
  onClose: () => void;
}

export default function PortLinkPreview({
  url,
  label,
  visible = true,
  onClose,
}: PortLinkPreviewProps) {
  const { t } = useLanguage();
  const documentVisible = useDocumentVisible();
  const keepAlive = visible && documentVisible;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [webview, setWebview] = useState<Webview | null>(null);
  const [phase, setPhase] = useState<PreviewPhase>("loading");
  const host = hostOf(url);

  const openExternal = () => {
    void openUrl(url);
  };

  // Creation. Hidden tabs and minimized windows tear the native view down so
  // an unread preview never pins a Chromium renderer in memory; showing the
  // panel again lazily recreates it.
  useEffect(() => {
    if (!url || !keepAlive) {
      setPhase("loading");
      setWebview(null);
      return;
    }

    let active = true;
    let created: Webview | null = null;
    let unlistenError: (() => void) | null = null;

    setPhase("loading");
    setWebview(null);

    const boot = async () => {
      // One live preview at a time — close the previous one before creating.
      if (activePreviewLabel) {
        const previous = activePreviewLabel;
        activePreviewLabel = null;
        disposePreview(previous);
      }
      if (!active) return;

      const rect = frameRef.current?.getBoundingClientRect();
      const bounds = {
        x: rect?.left ?? 0,
        y: rect?.top ?? 0,
        width: rect && rect.width > 0 ? rect.width : 1,
        height: rect && rect.height > 0 ? rect.height : 1,
      };
      const nextLabel = `${PREVIEW_LABEL_PREFIX}${Math.random().toString(36).slice(2, 9)}`;

      try {
        await invoke("create_preview_webview", {
          label: nextLabel,
          url,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          contentFilter: true,
          window: currentWindowLabel(),
        });

        const instance = await Webview.getByLabel(nextLabel);
        if (!instance) throw new Error("preview webview was not created");
        if (!active) {
          disposePreview(nextLabel, instance);
          return;
        }

        created = instance;
        activePreviewLabel = nextLabel;
        setWebview(instance);
        setPhase("ready");

        void instance
          .once("tauri://error", () => {
            if (!active) return;
            // Hide the native layer so the friendly failure panel is visible.
            setPhase("failed");
            void invoke("set_preview_webview_visible", {
              label: instance.label,
              visible: false,
            }).catch(() => {});
            void instance.hide().catch(() => {});
          })
          .then((unlisten) => {
            if (!active) unlisten();
            else unlistenError = unlisten;
          })
          .catch(() => {});
      } catch {
        // A rejected create can still have produced a view (e.g. a failed
        // label lookup); make sure nothing is left behind.
        disposePreview(nextLabel);
        if (active) setPhase("failed");
      }
    };

    void boot();

    return () => {
      active = false;
      unlistenError?.();
      unlistenError = null;
      setWebview(null);
      if (created) {
        if (activePreviewLabel === created.label) activePreviewLabel = null;
        disposePreview(created.label, created);
        created = null;
      }
      // If creation is still in flight, `boot` closes the view itself once it
      // resolves; the label must stay reserved until then so a replacement
      // never races it.
    };
  }, [url, keepAlive]);

  // Visibility. `set_preview_webview_visible` also flips the native view's
  // flag in the main process; show/hide keep the API-level state in sync.
  useEffect(() => {
    if (!webview) return;
    void invoke("set_preview_webview_visible", {
      label: webview.label,
      visible: keepAlive,
    }).catch(() => {});
    if (keepAlive) void webview.show().catch(() => {});
    else void webview.hide().catch(() => {});
  }, [webview, keepAlive]);

  // Geometry: keep the native view on the frame's rectangle. The modal body is
  // a nested scroller, so scroll events are heard in the capture phase; bursts
  // are coalesced into one IPC round per animation frame.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !webview || !keepAlive) return;

    let raf = 0;
    const apply = () => {
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      void webview
        .setPosition(new LogicalPosition(rect.left, rect.top))
        .catch(() => {});
      void webview
        .setSize(new LogicalSize(rect.width, rect.height))
        .catch(() => {});
      void invoke("reposition_preview_webview", {
        label: webview.label,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      }).catch(() => {});
    };
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        apply();
      });
    };

    // First placement stays synchronous so the view is never left at stale
    // geometry between mount and the first frame (or after re-showing).
    apply();

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(schedule);
    observer?.observe(frame);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [webview, keepAlive]);

  return (
    <section className="ports-preview" aria-label={t("ports.preview.title")}>
      <header className="ports-preview__bar">
        <span className="ports-preview__identity">
          <span className="ports-preview__icon" aria-hidden>
            <Globe size={14} />
          </span>
          <span className="ports-preview__labels">
            <span className="ports-preview__label">{label}</span>
            <span className="ports-preview__host" title={url}>
              {host}
            </span>
          </span>
        </span>
        <div className="ports-preview__actions">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<ArrowUpRight size={13} />}
            onClick={openExternal}
          >
            {t("ports.openInBrowser")}
          </Button>
          <button
            type="button"
            className="ports-modal__icon-btn"
            onClick={onClose}
            aria-label={t("ports.close")}
            title={t("ports.close")}
          >
            <X size={16} />
          </button>
        </div>
      </header>

      <div className="ports-preview__frame" ref={frameRef}>
        {phase === "failed" ? (
          <div className="ports-preview__failed" role="alert">
            <Globe size={26} strokeWidth={1.4} aria-hidden />
            <p>{t("ports.preview.failed")}</p>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<ArrowUpRight size={13} />}
              onClick={openExternal}
            >
              {t("ports.openInBrowser")}
            </Button>
          </div>
        ) : null}

        {phase === "loading" ? (
          <div className="ports-preview__loading" role="status">
            <span className="ports-preview__spinner" aria-hidden />
            <span>{t("ports.preview.loading")}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
