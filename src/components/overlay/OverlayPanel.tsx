import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  Camera,
  Check,
  ChevronDown,
  Circle,
  Clapperboard,
  ExternalLink,
  Eye,
  FolderOpen,
  Gamepad2,
  HelpCircle,
  Loader2,
  Monitor,
  Save,
  Square,
  TriangleAlert,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { safeArtworkUrl, resolveGameLogo } from "../../utils/artworkUrl";
import {
  useOverlay,
  type ClipInfo,
} from "../../context/OverlayContext";
import { useLanguage } from "../../context/LanguageContext";
import OverlayPanelTabs from "./OverlayPanelTabs";
import HotkeyCheatsheet from "./HotkeyCheatsheet";
import OverlayAchievementToast from "./OverlayAchievementToast";
import { useOverlayAchievementToasts } from "./useOverlayAchievementToasts";
import { Skeleton } from "../ui";
import { useOverlayGame } from "./useOverlayGame";
import { useOverlayNotifications } from "./overlayNotifications";
import { formatClock, useSessionElapsed } from "./overlayTime";
import {
  availablePanelSections,
  type OverlayPanelSection,
} from "./panelSections";

// Every widget is its own Vite chunk: a section's code (and whatever it pulls
// in) is only fetched the first time it is opened, so the panel itself stays
// cheap to mount.
const SessionWidget = lazy(() => import("./widgets/SessionWidget"));
const PerformanceWidget = lazy(() => import("./widgets/PerformanceWidget"));
const GuidesWidget = lazy(() => import("./widgets/GuidesWidget"));
const AchievementsWidget = lazy(() => import("./widgets/AchievementsWidget"));
const DownloadsWidget = lazy(() => import("./widgets/DownloadsWidget"));
const NotificationsWidget = lazy(() => import("./widgets/NotificationsWidget"));
const NotesWidget = lazy(() => import("./widgets/NotesWidget"));
const ScreenshotsWidget = lazy(() => import("./widgets/ScreenshotsWidget"));
const RecordingWidget = lazy(() => import("./widgets/RecordingWidget"));
const TimerWidget = lazy(() => import("./widgets/TimerWidget"));
const SettingsWidget = lazy(() => import("./widgets/SettingsWidget"));

const WIDGETS: Record<string, ComponentType<{ bare?: boolean }>> = {
  session: SessionWidget,
  performance: PerformanceWidget,
  guides: GuidesWidget,
  achievements: AchievementsWidget,
  downloads: DownloadsWidget,
  notifications: NotificationsWidget,
  notes: NotesWidget,
  captures: ScreenshotsWidget,
  recording: RecordingWidget,
  timer: TimerWidget,
  settings: SettingsWidget,
};

/** Placeholder shown while a widget's chunk is still downloading. */
function WidgetFallback() {
  return <Skeleton shape="rect" width="100%" height="140px" />;
}

/** Clip length as `m:ss`; hours are folded into minutes for long takes. */
function formatClipLength(durationMs: number): string {
  const total = Math.max(0, Math.round(durationMs / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** One backend take is reported twice (command result + event); collapse both. */
function clipSignature(clip: ClipInfo): string {
  return `${clip.filePath}|${clip.timestamp}`;
}

const PANEL_UI_STORAGE_KEY = "gamelib.overlay.panelUi.v1";
const PANEL_FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [data-overlay-nav]';

function readPanelUi(): { subtabs: Record<string, string>; scroll: Record<string, number> } {
  try {
    const raw = localStorage.getItem(PANEL_UI_STORAGE_KEY);
    if (!raw) return { subtabs: {}, scroll: {} };
    const parsed = JSON.parse(raw) as { subtabs?: unknown; scroll?: unknown };
    const asRecord = (v: unknown): Record<string, never> =>
      v && typeof v === "object" ? (v as Record<string, never>) : {};
    return {
      subtabs: asRecord(parsed.subtabs) as Record<string, string>,
      scroll: asRecord(parsed.scroll) as Record<string, number>,
    };
  } catch {
    return { subtabs: {}, scroll: {} };
  }
}

function writePanelUi(value: { subtabs: Record<string, string>; scroll: Record<string, number> }): void {
  try {
    localStorage.setItem(PANEL_UI_STORAGE_KEY, JSON.stringify(value));
  } catch {
    /* private mode */
  }
}

/** Visible focusable elements inside the panel, in DOM order. */
function panelFocusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(PANEL_FOCUSABLE)).filter(
    (el) => !el.hasAttribute("disabled") && (el.offsetParent !== null || el.getClientRects().length > 0),
  );
}

/** Spatially move focus from the active element (or the first candidate). */
function movePanelFocus(root: HTMLElement, dx: number, dy: number): boolean {
  const candidates = panelFocusables(root);
  if (candidates.length === 0) return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const fromEl = active && root.contains(active) ? active : candidates[0];
  if (!root.contains(fromEl) || fromEl === candidates[0] && !active) {
    candidates[0].focus();
    return true;
  }
  const fromRect = fromEl.getBoundingClientRect();
  const cx = fromRect.left + fromRect.width / 2;
  const cy = fromRect.top + fromRect.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const el of candidates) {
    if (el === fromEl) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const ex = r.left + r.width / 2;
    const ey = r.top + r.height / 2;
    const primary = dx !== 0 ? (ex - cx) * dx : (ey - cy) * dy;
    if (primary <= 4) continue;
    const perpendicular = dx !== 0 ? Math.abs(ey - cy) : Math.abs(ex - cx);
    const score = primary + perpendicular * 2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  const target = best ?? candidates[0];
  root.querySelectorAll(".overlay-nav-focus").forEach((el) => el.classList.remove("overlay-nav-focus"));
  target.focus();
  target.classList.add("overlay-nav-focus");
  target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  return true;
}

/**
 * OverlayPanel — the expanded HUD.
 *
 * A left rail lists every enabled section, the header carries the session
 * identity plus the capture controls, and the body renders one section at a
 * time. Sections that own several widgets split them into sub-tabs instead of
 * one long scroll. The last section is remembered through overlay settings.
 */
export default function OverlayPanel() {
  const {
    settings,
    metrics,
    session,
    collapse,
    captureScreenshot,
    isCapturing,
    lastCapturedScreenshot,
    openScreenshotsFolder,
    flashScreen,
    captureSupported,
    isRecording,
    isReplayBuffering,
    recordingState,
    lastClip,
    openClipsFolder,
    stackingWarning,
    consumeStackingWarning,
    toggleRecording,
    saveReplay,
    updateSettings,
  } = useOverlay();
  const { t } = useLanguage();
  const activeGame = useOverlayGame(session);
  const { unreadCount } = useOverlayNotifications();
  const elapsed = useSessionElapsed(session?.startedAt ?? null);
  const recSeconds = useSessionElapsed(
    isRecording ? recordingState.startedAt ?? null : null,
  );
  const achievementToasts = useOverlayAchievementToasts({
    enabled: settings.achievementNotifications ?? true,
    seconds: settings.achievementToastSeconds ?? 6,
    sound: settings.achievementToastSound ?? false,
  });

  const [activeId, setActiveId] = useState<string | null>(null);
  const [subtabState, setSubtabState] = useState<Record<string, string>>(
    () => readPanelUi().subtabs,
  );
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollMapRef = useRef<Record<string, number>>(readPanelUi().scroll);
  const scrollWriteTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [helpOpen, setHelpOpen] = useState(false);
  const [openingFull, setOpeningFull] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);

  const sections = useMemo(
    () => availablePanelSections(settings.panelWidgets, settings.guidesEnabled ?? true),
    [settings.panelWidgets, settings.guidesEnabled],
  );
  const active: OverlayPanelSection =
    sections.find((section) => section.id === activeId) ??
    sections.find((section) => section.id === settings.lastPanelSection) ??
    sections[0];

  const activeSubtab = active?.subtabs?.find(
    (tab) => tab.id === subtabState[active.id],
  ) ?? active?.subtabs?.[0];

  // NOTE: opening the notifications subtab deliberately does NOT mark items
  // read — only an item click (markSeen) or the explicit Mark-all button does.

  // Persist the last subtab per section so a reopen lands where the user left.
  useEffect(() => {
    writePanelUi({ subtabs: subtabState, scroll: scrollMapRef.current });
  }, [subtabState]);

  // Restore the remembered scroll position for this section after paint.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el && active?.id) {
        el.scrollTop = scrollMapRef.current[active.id] ?? 0;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active?.id, activeSubtab?.id]);

  // Focus the remembered (or first) section tab when the panel opens,
  // honouring panelFocusMode.
  const focusOnOpenDoneRef = useRef(false);
  useEffect(() => {
    if (focusOnOpenDoneRef.current) return;
    focusOnOpenDoneRef.current = true;
    const mode = String(settings.panelFocusMode ?? "always").toLowerCase();
    if (mode === "never" || mode === "none" || mode === "off") return;
    const targetId = active?.id;
    if (!targetId) return;
    const timer = window.setTimeout(() => {
      document.getElementById(`overlay-tab-${targetId}`)?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Gamepad navigation: poll only while the panel is open (this component
  // unmounts when collapsed). Edge-detected D-pad/stick moves focus spatially;
  // A clicks the focused control, B collapses. Guarded for environments
  // without the Gamepad API (tests, headless).
  useEffect(() => {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return undefined;
    }
    const prevButtons: boolean[] = [];
    const stick = { x: false, y: false };
    const poll = () => {
      const root = panelRef.current;
      if (!root) return;
      let pad: Gamepad | null = null;
      try {
        for (const candidate of navigator.getGamepads()) {
          if (candidate) {
            pad = candidate;
            break;
          }
        }
      } catch {
        return;
      }
      if (!pad) return;
      const pressed = (index: number) => Boolean(pad?.buttons[index]?.pressed);
      const edge = (index: number) => {
        const now = pressed(index);
        const was = prevButtons[index] ?? false;
        prevButtons[index] = now;
        return now && !was;
      };
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      const stickX = ax > 0.5 ? 1 : ax < -0.5 ? -1 : 0;
      const stickY = ay > 0.5 ? 1 : ay < -0.5 ? -1 : 0;
      if (stickX !== 0 && !stick.x) movePanelFocus(root, stickX, 0);
      if (stickX === 0) stick.x = false;
      else stick.x = true;
      if (stickY !== 0 && !stick.y) movePanelFocus(root, 0, stickY);
      if (stickY === 0) stick.y = false;
      else stick.y = true;
      if (edge(14)) movePanelFocus(root, -1, 0); // D-pad left
      if (edge(15)) movePanelFocus(root, 1, 0); // D-pad right
      if (edge(12)) movePanelFocus(root, 0, -1); // D-pad up
      if (edge(13)) movePanelFocus(root, 0, 1); // D-pad down
      if (edge(0)) {
        const el = document.activeElement;
        if (el instanceof HTMLElement && root.contains(el)) {
          if (el instanceof HTMLButtonElement || el.getAttribute("role") === "button") {
            el.click();
          }
        }
      }
      if (edge(1)) collapse();
    };
    const timer = window.setInterval(poll, 120);
    return () => window.clearInterval(timer);
  }, [collapse]);

  const widgetKey = activeSubtab?.widgetKey ?? active?.widgetKeys[0];
  const Widget = widgetKey ? WIDGETS[widgetKey] : null;

  useEffect(() => {
    setThumbFailed(false);
    setLogoFailed(false);
  }, [activeGame?.id, session?.name]);

  const thumbnail = useMemo(() => {
    if (!activeGame || thumbFailed) return null;
    return safeArtworkUrl(activeGame.iconUrl || activeGame.coverArtUrl);
  }, [activeGame, thumbFailed]);

  const logo = useMemo(() => {
    if (!activeGame || logoFailed) return null;
    return resolveGameLogo(activeGame);
  }, [activeGame, logoFailed]);

  const displayName =
    activeGame?.name || session?.name || t("overlay.title");
  const headerArt = activeGame
    ? safeArtworkUrl(activeGame.bannerUrl || activeGame.coverArtUrl)
    : null;

  // The capture banner is a transient snackbar: show it when a capture lands,
  // then auto-dismiss so it can never linger over the panel content. Hovering
  // the toast stack pauses auto-dismiss; leaving resumes a fresh hold.
  const [toastVisible, setToastVisible] = useState(false);
  const [toastHold, setToastHold] = useState(false);
  useEffect(() => {
    if (!lastCapturedScreenshot) {
      setToastVisible(false);
      return;
    }
    setToastVisible(true);
    if (toastHold) return undefined;
    const timer = window.setTimeout(() => setToastVisible(false), 6000);
    return () => window.clearTimeout(timer);
  }, [lastCapturedScreenshot, toastHold]);

  // Clips, recorder failures and the covered-HUD hint share the same snackbar.
  // Each one is driven by a transition, never by hydrated state: the refs are
  // seeded with whatever the provider already holds at mount, so merely
  // opening the panel cannot replay a notice from before it was opened.
  const [clipToast, setClipToast] = useState<ClipInfo | null>(null);
  const lastClipSignatureRef = useRef<string | null>(
    lastClip ? clipSignature(lastClip) : null,
  );
  useEffect(() => {
    if (!lastClip) return;
    const signature = clipSignature(lastClip);
    if (signature === lastClipSignatureRef.current) return;
    lastClipSignatureRef.current = signature;
    setClipToast(lastClip);
    if (toastHold) return undefined;
    const timer = window.setTimeout(() => setClipToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [lastClip, toastHold]);

  const [errorToast, setErrorToast] = useState<string | null>(null);
  const lastErrorRef = useRef<string | null>(recordingState.error ?? null);
  useEffect(() => {
    const error = recordingState.error?.trim() || null;
    if (!error) {
      lastErrorRef.current = null;
      return;
    }
    if (error === lastErrorRef.current) return;
    lastErrorRef.current = error;
    setErrorToast(error);
    if (toastHold) return undefined;
    const timer = window.setTimeout(() => setErrorToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [recordingState.error, toastHold]);

  // The native stacking guard only fires while the HUD is covered, so the
  // notice may arrive while the ticker is showing. The provider keeps it
  // pending until a panel is opened; consuming it here marks it as shown for
  // this game session.
  const [coveredToast, setCoveredToast] = useState(false);
  useEffect(() => {
    if (!stackingWarning) return;
    setCoveredToast(true);
    consumeStackingWarning?.();
  }, [stackingWarning, consumeStackingWarning]);

  const selectSection = useCallback(
    (id: string) => {
      setActiveId(id);
      if (settings.lastPanelSection !== id) {
        void updateSettings({ lastPanelSection: id });
      }
    },
    [settings.lastPanelSection, updateSettings],
  );

  const closeHelp = useCallback(() => setHelpOpen(false), []);

  const viewCapture = () => {
    setToastVisible(false);
    if (sections.some((section) => section.id === "captures")) {
      selectSection("captures");
      setSubtabState((prev) => ({ ...prev, captures: "screenshots" }));
    }
  };

  const handleQuickCapture = () => {
    void captureScreenshot(activeGame?.name ?? session?.name);
  };

  const openFullSettings = async () => {
    setOpeningFull(true);
    try {
      await invoke("overlay_open_settings");
    } catch {
      /* no Tauri runtime */
    } finally {
      setOpeningFull(false);
    }
  };

  const f = metrics?.fps;
  const fpsClass =
    typeof f === "number" ? (f >= 60 ? "good" : f >= 30 ? "fair" : "low") : "low";

  return (
    <div
      ref={panelRef}
      className="overlay-panel"
      data-testid="overlay-panel"
      data-density={settings.panelDensity ?? "comfortable"}
      data-locked={settings.hudLocked ? "true" : undefined}
      style={{ opacity: `var(--overlay-opacity, ${settings.opacity})` }}
      onKeyDown={(event) => {
        // Spatial keyboard navigation for panel controls. The rail and
        // sub-tabs keep their own arrow handling, text fields keep theirs,
        // and dialogs (focus-trapped) opt out entirely.
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (!target) return;
        if (
          target.closest(
            'input, textarea, select, [contenteditable="true"], .overlay-rail, .overlay-subtabs, .overlay-modal, .overlay-screenshot-lightbox',
          )
        ) {
          return;
        }
        const dirs: Record<string, [number, number]> = {
          ArrowLeft: [-1, 0],
          ArrowRight: [1, 0],
          ArrowUp: [0, -1],
          ArrowDown: [0, 1],
        };
        const dir = dirs[event.key];
        if (!dir || !panelRef.current) return;
        event.preventDefault();
        movePanelFocus(panelRef.current, dir[0], dir[1]);
      }}
    >
      {flashScreen && <div className="overlay-screen-flash" aria-hidden />}

      {achievementToasts.current ? (
        <OverlayAchievementToast
          notice={achievementToasts.current}
          pending={achievementToasts.pending}
          onDismiss={achievementToasts.dismiss}
          floating
          fps={typeof f === "number" && f > 0 ? f : undefined}
          onPause={() => achievementToasts.pause?.()}
          onResume={() => achievementToasts.resume?.()}
        />
      ) : null}

      <header
        className="overlay-panel__head"
        data-tauri-drag-region={settings.hudLocked ? "false" : "deep"}
      >
        {headerArt ? (
          <span
            className="overlay-panel__head-art"
            style={{ backgroundImage: `url("${headerArt}")` }}
            aria-hidden
          />
        ) : null}
        <div className="overlay-panel__identity">
          {thumbnail ? (
            <img
              src={thumbnail}
              alt=""
              className="overlay-panel__game-thumb"
              onError={() => setThumbFailed(true)}
            />
          ) : (
            <span className="overlay-panel__game-icon-fallback" aria-hidden>
              <Gamepad2 size={16} />
            </span>
          )}

          <div className="overlay-panel__meta">
            {logo ? (
              <img
                src={logo}
                alt={activeGame?.name || ""}
                className="overlay-panel__game-logo"
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <span className="overlay-panel__title" title={displayName}>
                {displayName}
              </span>
            )}
            <span className="overlay-panel__session">
              {session ? (
                <>
                  <span className="overlay-panel__live-dot" aria-hidden />
                  <span className="overlay-panel__clock">
                    {formatClock(elapsed)}
                  </span>
                </>
              ) : (
                <span>{t("overlay.noSession")}</span>
              )}
            </span>
          </div>
        </div>

        <div className="overlay-panel__tools" data-tauri-drag-region="false">
          {typeof f === "number" && f > 0 && (
            <span
              className={`overlay-panel__fps-badge fps-${fpsClass}`}
              title={t("overlay.metric.fpsHint")}
            >
              {Math.round(f)} FPS
            </span>
          )}

          {isRecording && (
            <span className="overlay-panel__rec" role="status">
              <span className="overlay-panel__rec-dot" aria-hidden />
              <span>
                {t("overlay.ticker.rec")} {formatClock(recSeconds)}
              </span>
            </span>
          )}

          <button
            type="button"
            className="overlay-panel__tool"
            onClick={handleQuickCapture}
            disabled={isCapturing}
            title={t("overlay.action.screenshotHint")}
            aria-label={t("overlay.action.screenshot")}
            data-testid="overlay-panel-screenshot"
          >
            {isCapturing ? (
              <Loader2 size={14} className="overlay-spin" />
            ) : (
              <Camera size={14} />
            )}
          </button>

          {captureSupported && (
            <button
              type="button"
              className={`overlay-panel__tool${
                isRecording ? " overlay-panel__tool--recording" : ""
              }`}
              onClick={() => void toggleRecording()}
              title={
                isRecording
                  ? t("overlay.recording.stop")
                  : t("overlay.recording.start")
              }
              aria-label={
                isRecording
                  ? t("overlay.recording.stop")
                  : t("overlay.recording.start")
              }
              data-testid="overlay-panel-record"
            >
              {isRecording ? <Square size={13} /> : <Circle size={13} />}
            </button>
          )}

          {captureSupported && isReplayBuffering && (
            <button
              type="button"
              className="overlay-panel__tool overlay-panel__tool--active"
              onClick={() => void saveReplay()}
              title={t("overlay.recording.saveReplay")}
              aria-label={t("overlay.recording.saveReplay")}
              data-testid="overlay-panel-save-replay"
            >
              <Save size={14} />
            </button>
          )}

          {isReplayBuffering && !isRecording && (
            <span
              className="overlay-panel__armed"
              title={t("overlay.ticker.replayArmed")}
              aria-hidden
            >
              <Clapperboard size={13} />
            </span>
          )}

          <span className="overlay-panel__divider" aria-hidden />

          <button
            type="button"
            className="overlay-panel__tool"
            onClick={() => setHelpOpen(true)}
            title={t("overlay.help.open")}
            aria-label={t("overlay.help.open")}
            data-testid="overlay-panel-help"
          >
            <HelpCircle size={14} />
          </button>

          <button
            type="button"
            className="overlay-panel__collapse"
            onClick={collapse}
            aria-label={t("overlay.collapse")}
            title={t("overlay.collapse")}
            data-testid="overlay-panel-collapse"
          >
            <ChevronDown aria-hidden size={16} />
          </button>
        </div>
      </header>

      {(toastVisible && lastCapturedScreenshot) ||
      clipToast ||
      errorToast ||
      coveredToast ? (
        <div
          className="overlay-toast-stack"
          onMouseEnter={() => setToastHold(true)}
          onMouseLeave={() => setToastHold(false)}
          onFocus={() => setToastHold(true)}
          onBlur={() => setToastHold(false)}
        >
          {toastVisible && lastCapturedScreenshot && (
            <div className="overlay-capture-toast" role="status">
              <div className="overlay-capture-toast__left">
                <Check size={13} className="overlay-capture-toast__ok" aria-hidden />
                <span>{t("overlay.screenshot.captured")}</span>
              </div>
              <div className="overlay-capture-toast__right">
                <button type="button" className="overlay-toast-btn" onClick={viewCapture}>
                  <Eye size={12} aria-hidden />
                  <span>{t("overlay.screenshot.view")}</span>
                </button>
                <button
                  type="button"
                  className="overlay-toast-btn"
                  onClick={() => {
                    void openScreenshotsFolder(lastCapturedScreenshot.filePath);
                    setToastVisible(false);
                  }}
                  title={t("overlay.screenshot.openFolder")}
                  aria-label={t("overlay.screenshot.openFolder")}
                >
                  <FolderOpen size={12} aria-hidden />
                </button>
              </div>
            </div>
          )}

          {clipToast && (
            <div
              className="overlay-capture-toast overlay-capture-toast--clip"
              role="status"
              data-testid="overlay-clip-toast"
            >
              <div className="overlay-capture-toast__left">
                <Clapperboard
                  size={13}
                  className="overlay-capture-toast__ok"
                  aria-hidden
                />
                <span className="overlay-capture-toast__text">
                  <span className="overlay-capture-toast__title">
                    {t("overlay.recording.clipSaved")}
                  </span>
                  <span className="overlay-capture-toast__detail">
                    {t("overlay.recording.clipSavedDetail", {
                      name: clipToast.fileName,
                      duration: formatClipLength(clipToast.durationMs),
                    })}
                  </span>
                </span>
              </div>
              <div className="overlay-capture-toast__right">
                <button
                  type="button"
                  className="overlay-toast-btn"
                  onClick={() => {
                    void openClipsFolder(clipToast.filePath);
                    setClipToast(null);
                  }}
                >
                  <Eye size={12} aria-hidden />
                  <span>{t("overlay.screenshot.view")}</span>
                </button>
                <button
                  type="button"
                  className="overlay-toast-btn"
                  onClick={() => setClipToast(null)}
                  title={t("overlay.recording.dismiss")}
                  aria-label={t("overlay.recording.dismiss")}
                >
                  <X size={12} aria-hidden />
                </button>
              </div>
            </div>
          )}

          {errorToast && (
            <div
              className="overlay-capture-toast overlay-capture-toast--error"
              role="alert"
              data-testid="overlay-recording-error-toast"
            >
              <div className="overlay-capture-toast__left">
                <TriangleAlert
                  size={13}
                  className="overlay-capture-toast__icon"
                  aria-hidden
                />
                <span className="overlay-capture-toast__text">
                  <span className="overlay-capture-toast__title">
                    {t("overlay.recording.recordFailed")}
                  </span>
                  <span className="overlay-capture-toast__detail">{errorToast}</span>
                </span>
              </div>
              <div className="overlay-capture-toast__right">
                <button
                  type="button"
                  className="overlay-toast-btn"
                  onClick={() => setErrorToast(null)}
                  title={t("overlay.recording.dismiss")}
                  aria-label={t("overlay.recording.dismiss")}
                >
                  <X size={12} aria-hidden />
                </button>
              </div>
            </div>
          )}

          {coveredToast && (
            <div
              className="overlay-capture-toast overlay-capture-toast--warning"
              role="status"
              data-testid="overlay-stacking-warning"
            >
              <div className="overlay-capture-toast__left">
                <Monitor
                  size={13}
                  className="overlay-capture-toast__icon"
                  aria-hidden
                />
                <span className="overlay-capture-toast__message">
                  {t("overlay.recording.overlayCovered")}
                </span>
              </div>
              <div className="overlay-capture-toast__right">
                <button
                  type="button"
                  className="overlay-toast-btn"
                  onClick={() => setCoveredToast(false)}
                  title={t("overlay.recording.dismiss")}
                  aria-label={t("overlay.recording.dismiss")}
                >
                  <X size={12} aria-hidden />
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      <div className="overlay-panel__body">
        <nav
          className="overlay-rail"
          role="tablist"
          aria-orientation="vertical"
          aria-label={t("overlay.tabs.aria")}
          data-tauri-drag-region="false"
          data-testid="overlay-rail"
          onKeyDown={(event) => {
            const index = sections.findIndex(
              (section) => section.id === active?.id,
            );
            if (index === -1) return;
            let next: OverlayPanelSection | undefined;
            if (event.key === "ArrowDown") {
              next = sections[(index + 1) % sections.length];
            } else if (event.key === "ArrowUp") {
              next = sections[(index - 1 + sections.length) % sections.length];
            } else if (event.key === "Home") {
              next = sections[0];
            } else if (event.key === "End") {
              next = sections[sections.length - 1];
            }
            if (!next) return;
            event.preventDefault();
            selectSection(next.id);
            document.getElementById(`overlay-tab-${next.id}`)?.focus();
          }}
        >
          {sections.map((section) => {
            const selected = section.id === active?.id;
            return (
              <button
                key={section.id}
                type="button"
                role="tab"
                id={`overlay-tab-${section.id}`}
                aria-selected={selected}
                aria-controls={`overlay-tabpanel-${section.id}`}
                tabIndex={selected ? 0 : -1}
                className={[
                  "overlay-rail__item",
                  selected ? "overlay-rail__item--active" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-testid={`overlay-panel-tab-${section.id}`}
                data-overlay-nav=""
                onClick={() => selectSection(section.id)}
              >
                <span className="overlay-rail__icon" aria-hidden>
                  {section.icon}
                </span>
                <span className="overlay-rail__label">{t(section.labelKey)}</span>
                {section.id === "activity" && unreadCount > 0 && (
                  <span
                    className="overlay-rail__badge"
                    aria-label={t("overlay.notifications.unread", {
                      count: unreadCount,
                    })}
                    data-testid="overlay-rail-badge-activity"
                  >
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {active && (
          <section
            className="overlay-section"
            role="tabpanel"
            id={`overlay-tabpanel-${active.id}`}
            aria-labelledby={`overlay-tab-${active.id}`}
            data-testid="overlay-panel-tabbody"
          >
            <div className="overlay-section__head">
              <div className="overlay-section__heading">
                <h2 className="overlay-section__title">{t(active.labelKey)}</h2>
                <p className="overlay-section__desc">{t(active.descKey)}</p>
              </div>
              {active.id === "captures" && lastCapturedScreenshot && (
                <span className="overlay-section__meta">
                  {t("overlay.screenshot.savedTo")}
                </span>
              )}
              {active.id === "settings" && (
                <button
                  type="button"
                  className="overlay-section__action"
                  onClick={() => void openFullSettings()}
                  disabled={openingFull}
                  title={t("overlay.settings.openFullDesc")}
                  data-testid="overlay-open-full-settings"
                >
                  {openingFull ? (
                    <Loader2 size={12} className="overlay-spin" />
                  ) : (
                    <ExternalLink size={12} />
                  )}
                  <span>{t("overlay.settings.openFull")}</span>
                </button>
              )}
            </div>

            {active.subtabs && active.subtabs.length > 1 && (
              <OverlayPanelTabs
                tabs={active.subtabs.map((tab) => ({
                  id: tab.id,
                  label: t(tab.labelKey),
                  icon: tab.icon,
                }))}
                active={activeSubtab?.id ?? active.subtabs[0].id}
                onSelect={(id) =>
                  setSubtabState((prev) => ({ ...prev, [active.id]: id }))
                }
                ariaLabel={t(active.labelKey)}
              />
            )}

            <div
              ref={scrollRef}
              className="overlay-section__scroll"
              id={`overlay-subtabpanel-${activeSubtab?.id ?? active.id}`}
              onScroll={(event) => {
                const el = event.currentTarget;
                scrollMapRef.current[active.id] = el.scrollTop;
                if (scrollWriteTimerRef.current) clearTimeout(scrollWriteTimerRef.current);
                scrollWriteTimerRef.current = setTimeout(() => {
                  writePanelUi({ subtabs: subtabState, scroll: scrollMapRef.current });
                }, 250);
              }}
            >
              {Widget ? (
                <Suspense fallback={<WidgetFallback />}>
                  <Widget bare={Boolean(active.subtabs?.length)} />
                </Suspense>
              ) : (
                <WidgetFallback />
              )}
            </div>
          </section>
        )}
      </div>

      {helpOpen && (
        <HotkeyCheatsheet settings={settings} onClose={closeHelp} />
      )}
    </div>
  );
}
