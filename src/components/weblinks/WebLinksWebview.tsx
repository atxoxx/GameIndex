import { useEffect, useRef, useState, type RefObject } from "react";
import { Webview } from "@tauri-apps/api/webview";
import { LogicalSize, LogicalPosition } from "@tauri-apps/api/dpi";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../context/LanguageContext";
import { useWebviewContentFilterEnabled } from "../../context/SettingsContext";
import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { OpenExternalIcon, SteamIcon } from "./WebLinksIcons";
import type { SourceDef, SteamSectionDef } from "./types";
import type { Game } from "../../types/game";
import { gameDisplayName } from "../../types/game";
import { currentWindowLabel } from "../../utils/windowLabel";

const PREVIEW_LABEL_PREFIX = "weblinks-preview-";

/** Tear down every preview webview, tolerating webviews that are already gone. */
async function closeAllPreviewWebviews() {
  try {
    const all = await Webview.getAll();
    for (const wv of all) {
      if (wv.label.startsWith(PREVIEW_LABEL_PREFIX)) {
        await invoke("close_preview_webview", { label: wv.label }).catch(() => {});
        await wv.close().catch(() => {});
      }
    }
  } catch {
    // ignore — Webview API unavailable outside Tauri
  }
}

interface WebLinksWebviewProps {
  url: string;
  game: Game;
  visible?: boolean;
  /** Active tab/window; false tears down the child webview to free RAM. */
  active?: boolean;
  activeSourceDef: SourceDef;
  activeSteamSection?: SteamSectionDef;
  steamSubDisabled: boolean;
  isSteamSearchFallback: boolean;
  reloadNonce: number;
  zoomLevel: number;
  /** While true the native webview is repositioned into the expanded modal frame */
  expanded?: boolean;
  expandedFrameRef?: RefObject<HTMLDivElement | null>;
  onWebviewReadyChange?: (ready: boolean) => void;
  onUrlChange?: (url: string) => void;
  onNavStateChange?: (state: { back: boolean; forward: boolean }) => void;
  onWebviewLabelChange?: (label: string | null) => void;
  onOpenExternal: (url?: string) => void;
  /** While true the native webview is hidden so DOM popovers can appear above it */
  menuOpen?: boolean;
}

export default function WebLinksWebview({
  url,
  game,
  visible = true,
  active = true,
  activeSourceDef,
  activeSteamSection,
  steamSubDisabled,
  isSteamSearchFallback,
  reloadNonce,
  zoomLevel,
  expanded = false,
  expandedFrameRef,
  onWebviewReadyChange,
  onUrlChange,
  onNavStateChange,
  onWebviewLabelChange,
  onOpenExternal,
  menuOpen = false,
}: WebLinksWebviewProps) {
  const { t } = useLanguage();
  const contentFilterEnabled = useWebviewContentFilterEnabled();
  const documentVisible = useDocumentVisible();
  const keepAlive = active && documentVisible;
  const containerRef = useRef<HTMLDivElement>(null);
  const [webviewReady, setWebviewReady] = useState(false);
  const [webviewInst, setWebviewInst] = useState<Webview | null>(null);

  const navHistoryRef = useRef<string[]>([url]);
  const navIndexRef = useRef(0);
  const visibleRef = useRef(visible);
  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);

  useEffect(() => {
    setWebviewReady(false);
    if (onWebviewReadyChange) onWebviewReadyChange(false);
  }, [url, reloadNonce]);

  // Sizing and positioning sync — targets the in-tab frame normally, or the
  // expanded-modal frame while the enlarge modal is open. The single native
  // webview is moved/reshaped between the two, which leaves the tab preview
  // blank while the modal is showing the page.
  useEffect(() => {
    const frame =
      expanded && expandedFrameRef?.current ? expandedFrameRef.current : containerRef.current;
    if (!frame || !webviewInst) return;

    const applyResize = () => {
      if (!webviewInst) return;
      const rect = frame.getBoundingClientRect();

      webviewInst
        .setPosition(new LogicalPosition(rect.left, rect.top))
        .catch((e) => console.error("Error setting webview position:", e));
      webviewInst
        .setSize(new LogicalSize(rect.width, rect.height))
        .catch((e) => console.error("Error setting webview size:", e));
      invoke("reposition_preview_webview", {
        label: webviewInst.label,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      }).catch(() => {});
    };

    // Scroll (capture phase) fires for every nested scroller on every tick.
    // Coalesce those bursts — plus window resize and ResizeObserver — into
    // one reposition per animation frame so we don't issue three native IPC
    // calls per scroll event.
    let rafId = 0;
    const scheduleResize = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        applyResize();
      });
    };

    // First placement stays synchronous so the webview is never left at the
    // wrong geometry between mount and the first frame.
    applyResize();

    const observer = new ResizeObserver(scheduleResize);
    observer.observe(frame);
    window.addEventListener("resize", scheduleResize);
    window.addEventListener("scroll", scheduleResize, true);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", scheduleResize);
      window.removeEventListener("scroll", scheduleResize, true);
    };
  }, [webviewInst, expanded, expandedFrameRef]);

  // Visibility sync — hide while a DOM popover (category menu) is open,
  // since native webviews composite above DOM content and z-index can't win.
  useEffect(() => {
    if (!webviewInst) return;
    const isVis = visible && keepAlive && !menuOpen;
    invoke("set_preview_webview_visible", {
      label: webviewInst.label,
      visible: isVis,
    }).catch(() => {});
    if (isVis) {
      webviewInst.show().catch((e) => console.error("Error showing webview:", e));
    } else {
      webviewInst.hide().catch((e) => console.error("Error hiding webview:", e));
    }
  }, [webviewInst, visible, keepAlive, menuOpen]);

  // Apply zoom level via JS evaluation
  useEffect(() => {
    if (!webviewInst || !webviewReady) return;
    const js = `
      try {
        document.body.style.zoom = "${zoomLevel}";
      } catch (e) {}
    `;
    invoke("webview_eval", {
      label: webviewInst.label,
      js,
    }).catch(() => {});
  }, [webviewInst, webviewReady, zoomLevel]);

  // Initialize and recreate native webview on url / nonce change
  useEffect(() => {
    let active = true;
    let localWebview: Webview | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    // The URL poll only exists to keep the toolbar's back/forward state in
    // sync, which nobody can use while the window is hidden. Stop the timer
    // entirely (rather than ticking into a no-op) and resume on return.
    const startPolling = () => {
      if (pollTimer !== null) return;
      pollTimer = setInterval(pollCurrentUrl, 1000);
    };
    const stopPolling = () => {
      if (pollTimer === null) return;
      clearInterval(pollTimer);
      pollTimer = null;
    };
    const onVisibility = () => {
      if (document.hidden) stopPolling();
      else startPolling();
    };

    async function pollCurrentUrl() {
      if (!localWebview || !active || !visibleRef.current) return;
      // Same skip as the shared nav hook: while the main window is minimized
      // to the tray / host game, nobody can click the toolbar, so keep the
      // IPC tick for visible sessions only.
      if (document.hidden) return;
      try {
        const current = await invoke<string>("webview_current_url", {
          label: localWebview.label,
        });
        if (!current) return;
        if (current.startsWith("about:blank")) return;

        const hist = navHistoryRef.current;
        const idx = navIndexRef.current;
        if (hist[idx] === current) return;

        const known = hist.indexOf(current);
        if (known !== -1) {
          navIndexRef.current = known;
        } else {
          const truncated = hist.slice(0, idx + 1);
          truncated.push(current);
          navHistoryRef.current = truncated;
          navIndexRef.current = truncated.length - 1;
        }

        if (onUrlChange) onUrlChange(current);
        if (onNavStateChange) {
          const curIdx = navIndexRef.current;
          const curLen = navHistoryRef.current.length;
          onNavStateChange({ back: curIdx > 0, forward: curIdx < curLen - 1 });
        }
      } catch {
        // webview closed or mid-navigation
      }
    }

    async function initWebview() {
      if (!keepAlive || steamSubDisabled || !url) {
        await closeAllPreviewWebviews();
        return;
      }

      // Close previous webviews first
      await closeAllPreviewWebviews();

      if (!active || !containerRef.current) return;

      const rect = containerRef.current.getBoundingClientRect();
      const uniqueLabel = PREVIEW_LABEL_PREFIX + Math.random().toString(36).substring(2, 9);

      try {
        await invoke("create_preview_webview", {
          label: uniqueLabel,
          url,
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
          contentFilter: contentFilterEnabled,
          window: currentWindowLabel(),
        });
        const webview = await Webview.getByLabel(uniqueLabel);
        if (!webview) throw new Error("preview webview was not created");

        if (!active) {
          invoke("close_preview_webview", { label: webview.label }).catch(() => {});
          webview.close().catch(() => {});
          return;
        }

        localWebview = webview;
        setWebviewInst(webview);
        if (onWebviewLabelChange) onWebviewLabelChange(webview.label);
        setWebviewReady(true);
        if (onWebviewReadyChange) onWebviewReadyChange(true);

        navHistoryRef.current = [url];
        navIndexRef.current = 0;
        if (onNavStateChange) onNavStateChange({ back: false, forward: false });

        stopPolling();
        // 1 Hz is plenty for keeping the back/forward buttons in sync and
        // halves the IPC round-trips of the old 500 ms tick.
        if (!document.hidden) startPolling();
        document.addEventListener("visibilitychange", onVisibility);

        webview.once("tauri://error", (e) => {
          console.error("Webview creation error:", e);
        });
      } catch (err) {
        console.error("Failed to create webview:", err);
      }
    }

    initWebview();

    return () => {
      active = false;
      setWebviewInst(null);
      setWebviewReady(false);
      if (onWebviewReadyChange) onWebviewReadyChange(false);
      if (onWebviewLabelChange) onWebviewLabelChange(null);
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibility);
      if (localWebview) {
        invoke("close_preview_webview", { label: localWebview.label }).catch(() => {});
        localWebview.close().catch(() => {});
      } else {
        closeAllPreviewWebviews();
      }
    };
  }, [url, steamSubDisabled, reloadNonce, contentFilterEnabled, keepAlive]);

  return (
    <div className="wl-preview wl-preview-standard">
      {steamSubDisabled ? (
        <div className="wl-empty">
          <div className="wl-empty-header">
            <span
              className="wl-empty-icon"
              style={{
                color: activeSourceDef.accent,
                background: activeSourceDef.iconBg,
              }}
            >
              {activeSteamSection?.icon}
            </span>
            <h3>{t("weblinks.steamAppIdNotDetected")}</h3>
          </div>
          <p>
            {t("weblinks.steamAppIdNotDetectedBody", {
              section: activeSteamSection?.label ?? "",
              game: gameDisplayName(game),
              appid: "{appid}",
            })}
          </p>
          <button
            className="wl-empty-btn primary"
            onClick={() => onOpenExternal()}
            type="button"
          >
            <OpenExternalIcon />
            {t("weblinks.steam.searchStore")}
          </button>
        </div>
      ) : isSteamSearchFallback ? (
        <div className="wl-empty subtle">
          <div className="wl-empty-header">
            <span
              className="wl-empty-icon"
              style={{
                color: activeSourceDef.accent,
                background: activeSourceDef.iconBg,
              }}
            >
              {SteamIcon}
            </span>
            <h3>{t("weblinks.steamSearchMode")}</h3>
          </div>
          <p>{t("weblinks.steamSearchModeBody", { game: gameDisplayName(game) })}</p>
        </div>
      ) : null}

      {!steamSubDisabled && (
        <div ref={containerRef} className="wl-webview-frame">
          {!webviewReady && (
            <div className="wl-webview-loader" aria-hidden>
              <div className="wl-webview-spinner" />
              <span>
                {t("weblinks.loading", {
                  source: activeSourceDef.label,
                })}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
