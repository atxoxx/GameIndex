import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bell,
  Camera,
  Circle,
  Clapperboard,
  Clock,
  Cpu,
  Download,
  Gauge,
  Gamepad2,
  Loader2,
  Maximize2,
  MemoryStick,
  Mic,
  Monitor,
  MousePointerClick,
  Save,
  Square,
  Thermometer,
  ThermometerSun,
  TriangleAlert,
} from "lucide-react";
import { useOverlay } from "../../context/OverlayContext";
import * as DownloadContextModule from "../../context/DownloadContext";
import { useLanguage } from "../../context/LanguageContext";
import { useVisibleInterval } from "../../hooks/useVisibleInterval";
import { Badge } from "../ui";
import OverlaySparkline from "./OverlaySparkline";
import OverlayGauge from "./OverlayGauge";
import OverlayAchievementToast from "./OverlayAchievementToast";
import { useOverlayAchievementToasts } from "./useOverlayAchievementToasts";
import { normalizeTickerLayout, tickerWidgetEnabled } from "./overlayLayout";
import { useOverlayGame } from "./useOverlayGame";
import { useOverlayNotifications } from "./overlayNotifications";
import { formatClock, useSessionElapsed } from "./overlayTime";
import { fpsSourceHint, tempSourceHint, formatVram } from "./overlayStats";

function formatPercent(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${Math.round(value)}%`
    : "—";
}

function formatTemp(value: number | undefined): string {
  // A non-positive reading means "no sensor reported"; never show a fake 0°.
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? `${Math.round(value)}°`
    : "—";
}

/** Coerce an unknown (non-positive) temperature to `undefined` for gauges. */
function knownTemp(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/** Accent ramp shared by the metric chips and the gauge cluster. */
function fpsIntent(
  fps: number | undefined,
): "good" | "fair" | "low" | "default" {
  if (typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0) {
    return "default";
  }
  return fps >= 60 ? "good" : fps >= 30 ? "fair" : "low";
}

/**
 * Keep the overlay window sized to the ticker's rendered content. The HUD is
 * content-driven (elements come and go with the settings), so whenever its
 * box changes we ask the backend to resize the window to match.
 */
function useTickerAutoFit() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    // A trailing debounce (not just a rAF coalesce): on mixed-DPI monitors a
    // each window resize fires another layout pass, and fitting immediately
    // turned pass → resize → next pass into a continuous resize/fit ping.
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fit = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      void invoke("overlay_fit_ticker", {
        width: Math.ceil(rect.width) + 2,
        height: Math.ceil(rect.height) + 2,
      }).catch(() => {
        /* no Tauri runtime */
      });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
      if (timer) clearTimeout(timer);
      timer = setTimeout(fit, 150);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    fit();

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, []);

  return ref;
}

/**
 * The collapsed HUD. Two presets share one data pipeline:
 *   • strip  — a single condensed row: metrics, capture controls, expand
 *   • gauges — a ring cluster for the headline numbers plus a control row
 * Every element is opt-in via `settings.tickerWidgets` and the window grows
 * to fit whatever is enabled.
 */
export default function OverlayTicker() {
  const {
    settings,
    metrics,
    history,
    session,
    corner,
    expand,
    captureScreenshot,
    isCapturing,
    flashScreen,
    captureSupported,
    recordingState,
    isRecording,
    isReplayBuffering,
    lastClip,
    toggleRecording,
    startReplay,
    stopReplay,
    saveReplay,
    hudCovered,
    stackingWarning,
    providerReady,
  } = useOverlay() as ReturnType<typeof useOverlay> & {
    hudCovered?: boolean;
    stackingWarning?: boolean;
    providerReady?: boolean;
  };
  const activeCount =
    typeof DownloadContextModule.useActiveDownloadCount === "function"
      ? DownloadContextModule.useActiveDownloadCount()
      : 0;
  // Live download rows for the aggregate-rate chip. Guarded so narrow test
  // doubles that only provide the count hook keep working.
  const downloadLive =
    typeof DownloadContextModule.useDownloadLive === "function"
      ? DownloadContextModule.useDownloadLive()
      : null;
  const { unreadCount } = useOverlayNotifications();
  const { t } = useLanguage();
  const activeGame = useOverlayGame(session);
  const elapsed = useSessionElapsed(session?.startedAt ?? null);
  const fitRef = useTickerAutoFit();
  const achievementToasts = useOverlayAchievementToasts({
    enabled: settings.achievementNotifications ?? true,
    seconds: settings.achievementToastSeconds ?? 6,
    sound: settings.achievementToastSound ?? false,
  });

  const layout = normalizeTickerLayout(settings.tickerLayout);

  // Live REC timer, ticked locally so the chip updates between state pushes.
  const [recSeconds, setRecSeconds] = useState(0);
  const startedAt = recordingState.startedAt;
  const recActive = isRecording && startedAt !== undefined;
  useVisibleInterval(
    () => setRecSeconds((Date.now() - (startedAt ?? Date.now())) / 1000),
    500,
    recActive
  );
  useEffect(() => {
    if (!recActive) setRecSeconds(0);
  }, [recActive]);

  // Transient capture notices. The chips are absolutely positioned so the
  // auto-fit window never grows for them, and each is driven by a transition
  // from the value the ticker mounted with — never by hydrated state.
  const [clipNotice, setClipNotice] = useState(false);
  const clipSignatureRef = useRef<string | null>(
    lastClip ? `${lastClip.filePath}|${lastClip.timestamp}` : null,
  );
  useEffect(() => {
    if (!lastClip) return;
    const signature = `${lastClip.filePath}|${lastClip.timestamp}`;
    if (signature === clipSignatureRef.current) return;
    clipSignatureRef.current = signature;
    setClipNotice(true);
    const timer = window.setTimeout(() => setClipNotice(false), 2800);
    return () => window.clearTimeout(timer);
  }, [lastClip]);

  const [errorNotice, setErrorNotice] = useState(false);
  const lastErrorRef = useRef<string | null>(recordingState.error ?? null);
  useEffect(() => {
    const error = recordingState.error?.trim() || null;
    if (!error) {
      lastErrorRef.current = null;
      return;
    }
    if (error === lastErrorRef.current) return;
    lastErrorRef.current = error;
    setErrorNotice(true);
    const timer = window.setTimeout(() => setErrorNotice(false), 3000);
    return () => window.clearTimeout(timer);
  }, [recordingState.error]);

  const show = (key: string) => {
    if (!tickerWidgetEnabled(settings.tickerWidgets, key)) return false;
    // Temperature chips are second-gated by the documented "Show CPU/GPU
    // temperatures" master toggle.
    if (key === "cpuTemp" || key === "gpuTemp") return settings.showTemps;
    return true;
  };

  // Display order follows the persisted tickerWidgets array (legacy combined
  // `session` expands in place to the pill + clock pair).
  const orderedKeys = useMemo(() => {
    const out: string[] = [];
    for (const key of settings.tickerWidgets) {
      if (key === "session") {
        if (!out.includes("gameName")) out.push("gameName");
        if (!out.includes("sessionClock")) out.push("sessionClock");
      } else if (!out.includes(key)) {
        out.push(key);
      }
    }
    return out;
  }, [settings.tickerWidgets]);

  const fps = metrics?.fps;
  const fpsClass = `overlay-ticker__chip--${fpsIntent(fps)}`;

  const fpsSeries = useMemo(
    () =>
      history
        .map((sample) => sample.fps)
        .filter(
          (value): value is number =>
            typeof value === "number" && Number.isFinite(value),
        ),
    [history],
  );

  const micOn = settings.videoMicrophone && (isRecording || isReplayBuffering);
  const clickThrough = Boolean(settings.tickerClickThrough);

  // Wall-clock chip (current local time), ticked once a second when enabled.
  const [wallClock, setWallClock] = useState("");
  const wallClockOn = tickerWidgetEnabled(settings.tickerWidgets, "wallClock");
  useVisibleInterval(
    () =>
      setWallClock(
        new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      ),
    1000,
    wallClockOn,
  );
  useEffect(() => {
    if (wallClockOn && !wallClock) {
      setWallClock(
        new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      );
    }
  }, [wallClockOn, wallClock]);

  const frametimeValue: number | undefined =
    typeof metrics?.frametimeMs === "number" && Number.isFinite(metrics.frametimeMs)
      ? metrics.frametimeMs
      : typeof metrics?.frametime === "number" && Number.isFinite(metrics.frametime)
        ? metrics.frametime
        : typeof fps === "number" && fps > 0
          ? 1000 / fps
          : undefined;
  const vramPct =
    typeof metrics?.vramUsedMb === "number" &&
    typeof metrics?.vramTotalMb === "number" &&
    metrics.vramTotalMb > 0
      ? (metrics.vramUsedMb / metrics.vramTotalMb) * 100
      : undefined;
  const downloadRate = (downloadLive?.activeDownloads ?? []).reduce(
    (sum, d) => sum + (typeof d.downloadSpeed === "number" && Number.isFinite(d.downloadSpeed) ? d.downloadSpeed : 0),
    0,
  );
  const formatRate = (bytesPerSec: number): string => {
    if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
    if (bytesPerSec >= 1024) return `${Math.round(bytesPerSec / 1024)} KB/s`;
    return `${Math.round(bytesPerSec)} B/s`;
  };

  const fpsHintText = fpsSourceHint(metrics);
  const tempHintText = tempSourceHint(metrics);
  const covered = Boolean(hudCovered ?? stackingWarning);

  const handleSnap = () => {
    void captureScreenshot(activeGame?.name ?? session?.name);
  };

  const chip = (
    key: string,
    icon: ReactNode,
    tag: string | null,
    value: string,
    title?: string,
  ) => (
    <span
      key={key}
      className="overlay-ticker__chip"
      data-testid={`overlay-ticker-${key}`}
      title={title}
      aria-label={`${tag ?? key} ${value}`}
    >
      <span className="overlay-ticker__chip-icon" aria-hidden>
        {icon}
      </span>
      {tag && <span className="overlay-ticker__chip-tag">{tag}</span>}
      {tag ? " " : null}
      <span className="overlay-ticker__chip-value">{value}</span>
    </span>
  );

  const fpsChip = show("fps") && (
    <span
      className={`overlay-ticker__chip overlay-ticker__chip--fps ${fpsClass}`}
      data-testid="overlay-ticker-fps"
      title={t("overlay.metric.fpsHint")}
      aria-label={`FPS ${typeof fps === "number" && Number.isFinite(fps) ? Math.round(fps) : "—"} (${fpsIntent(fps)})`}
    >
      <Gauge size={12} aria-hidden />
      <span className="overlay-ticker__chip-tag">{t("overlay.metric.fps")}</span>{" "}
      <span className="overlay-ticker__chip-value">
        {typeof fps === "number" && Number.isFinite(fps) ? Math.round(fps) : "—"}
      </span>
    </span>
  );

  const spark = show("sparkline") && fpsSeries.length > 1 && (
    <span className="overlay-ticker__spark" data-testid="overlay-ticker-sparkline">
      <OverlaySparkline
        values={fpsSeries}
        max={Math.max(120, ...(fpsSeries.length ? fpsSeries : [0]))}
        testId="overlay-ticker-spark"
      />
    </span>
  );

  const micChip = show("mic") && (
    <span
      className={`overlay-ticker__chip overlay-ticker__chip--icon${
        micOn ? " is-on" : ""
      }`}
      data-testid="overlay-ticker-mic"
      title={micOn ? t("overlay.ticker.micOn") : t("overlay.ticker.micOff")}
      role="img"
      aria-label={micOn ? t("overlay.ticker.micOn") : t("overlay.ticker.micOff")}
    >
      <Mic size={12} aria-hidden />
    </span>
  );

  const recChips = (
    <>
      {isRecording && (
        <span
          className="overlay-ticker__rec-chip"
          data-testid="overlay-ticker-rec-timer"
          role="status"
        >
          <span className="overlay-ticker__rec-dot" aria-hidden />
          <span>
            {t("overlay.ticker.rec")} {formatClock(recSeconds)}
          </span>
        </span>
      )}
      {!isRecording && isReplayBuffering && (
        <span
          className="overlay-ticker__rec-chip overlay-ticker__rec-chip--replay"
          data-testid="overlay-ticker-replay-chip"
        >
          <Clapperboard size={11} aria-hidden />
          <span>{t("overlay.ticker.replayArmed")}</span>
        </span>
      )}
    </>
  );

  const actionButtons = (
    <div className="overlay-ticker__actions" data-tauri-drag-region="false">
      {show("record") && captureSupported && (
        <button
          type="button"
          className={`overlay-ticker__action-btn${
            isRecording ? " overlay-ticker__action-btn--recording" : ""
          }`}
          onClick={() => void toggleRecording()}
          title={isRecording ? t("overlay.recording.stop") : t("overlay.recording.start")}
          aria-label={isRecording ? t("overlay.recording.stop") : t("overlay.recording.start")}
          data-testid="overlay-ticker-record"
        >
          {isRecording ? <Square size={12} /> : <Circle size={12} />}
        </button>
      )}

      {show("replay") && captureSupported && (
        <button
          type="button"
          className={`overlay-ticker__action-btn${
            isReplayBuffering ? " overlay-ticker__action-btn--active" : ""
          }`}
          onClick={() => (isReplayBuffering ? void stopReplay() : void startReplay())}
          title={
            isReplayBuffering
              ? t("overlay.recording.disableReplay")
              : t("overlay.recording.enableReplay")
          }
          aria-label={
            isReplayBuffering
              ? t("overlay.recording.disableReplay")
              : t("overlay.recording.enableReplay")
          }
          data-testid="overlay-ticker-replay-arm"
        >
          <Clapperboard size={12} />
        </button>
      )}

      {show("replay") && captureSupported && isReplayBuffering && (
        <button
          type="button"
          className="overlay-ticker__action-btn"
          onClick={() => void saveReplay()}
          title={t("overlay.recording.saveReplay")}
          aria-label={t("overlay.recording.saveReplay")}
          data-testid="overlay-ticker-replay-save"
        >
          <Save size={12} />
        </button>
      )}

      {show("screenshot") && (
        <button
          type="button"
          className="overlay-ticker__action-btn"
          onClick={handleSnap}
          disabled={isCapturing}
          title={t("overlay.action.screenshotHint")}
          aria-label={t("overlay.action.screenshot")}
          data-testid="overlay-ticker-screenshot"
        >
          {isCapturing ? (
            <Loader2 size={13} className="overlay-spin" />
          ) : (
            <Camera size={13} />
          )}
        </button>
      )}
    </div>
  );

  const activityBadges = (
    <div className="overlay-ticker__activity" data-tauri-drag-region="false">
      {activeCount > 0 && (
        <Badge variant="info" className="overlay-ticker__badge">
          <Download aria-hidden size={11} />
          {activeCount}
        </Badge>
      )}

      {unreadCount > 0 && (
        <Badge
          variant="warning"
          className="overlay-ticker__badge"
          data-testid="overlay-ticker-notifications"
        >
          <Bell aria-hidden size={11} />
          {unreadCount > 9 ? "9+" : unreadCount}
        </Badge>
      )}
    </div>
  );

  const expandControl = clickThrough ? (
    // The ticker ignores the mouse in click-through mode, so the expand button
    // would be dead; show the toggle hotkey instead.
    <span
      className="overlay-ticker__clickthrough-hint"
      data-testid="overlay-ticker-clickthrough"
      title={t("overlay.settings.clickThroughDesc")}
    >
      <MousePointerClick aria-hidden size={12} />
      <kbd>{settings.hotkey}</kbd>
    </span>
  ) : (
    <button
      type="button"
      className="overlay-ticker__expand"
      data-testid="overlay-ticker-expand"
      data-tauri-drag-region="false"
      onClick={expand}
      aria-label={t("overlay.ticker.expand")}
      title={t("overlay.ticker.expand")}
    >
      <Maximize2 aria-hidden size={14} />
    </button>
  );

  const gaugeForKey = (key: string): ReactNode => {
    switch (key) {
      case "fps":
        return show("fps") ? (
          <OverlayGauge
            label={t("overlay.metric.fps")}
            value={typeof fps === "number" && fps > 0 ? fps : undefined}
            max={240}
            intent={fpsIntent(fps)}
            hint={t("overlay.metric.fpsHint")}
            testId="overlay-gauge-fps"
          />
        ) : null;
      case "cpu":
        return show("cpu") ? (
          <OverlayGauge label={t("overlay.metric.cpu")} value={metrics?.cpu} unit="%" intent="accent" hint={t("overlay.metric.cpuHint")} testId="overlay-gauge-cpu" />
        ) : null;
      case "gpu":
        return show("gpu") ? (
          <OverlayGauge label={t("overlay.metric.gpu")} value={metrics?.gpu} unit="%" intent="accent" hint={t("overlay.metric.gpuHint")} testId="overlay-gauge-gpu" />
        ) : null;
      case "ram":
        return show("ram") ? (
          <OverlayGauge label={t("overlay.metric.ram")} value={metrics?.ram} unit="%" intent="accent" hint={t("overlay.metric.ramHint")} testId="overlay-gauge-ram" />
        ) : null;
      case "cpuTemp":
        return show("cpuTemp") ? (
          <OverlayGauge label={t("overlay.metric.cpuTemp")} value={knownTemp(metrics?.cpuTemp)} unit="°" max={100} intent="default" size={46} hint={t("overlay.metric.cpuTempHint")} testId="overlay-gauge-cpuTemp" />
        ) : null;
      case "gpuTemp":
        return show("gpuTemp") ? (
          <OverlayGauge label={t("overlay.metric.gpuTemp")} value={knownTemp(metrics?.gpuTemp)} unit="°" max={100} intent="default" size={46} hint={t("overlay.metric.gpuTempHint")} testId="overlay-gauge-gpuTemp" />
        ) : null;
      default:
        return null;
    }
  };
  const GAUGE_KEYS = new Set(["fps", "cpu", "gpu", "ram", "cpuTemp", "gpuTemp"]);
  const gaugeCluster = (
    <div className="overlay-ticker__gauges" data-testid="overlay-ticker-gauges">
      {orderedKeys.filter((key) => GAUGE_KEYS.has(key)).map((key) => (
        <span key={key} style={{ display: "contents" }}>
          {gaugeForKey(key)}
        </span>
      ))}
    </div>
  );

  const classes = [
    "overlay-ticker",
    `overlay-ticker--${layout}`,
    isRecording ? "overlay-ticker--recording" : "",
    achievementToasts.current ? "overlay-ticker--achievement" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const gamePill =
    show("gameName") && session ? (
      <span
        className="overlay-ticker__game"
        data-testid="overlay-ticker-game"
        title={activeGame?.name || session.name || t("overlay.group.session")}
      >
        <Gamepad2 size={12} aria-hidden />
        <span className="overlay-ticker__game-name">
          {activeGame?.name || session.name || t("overlay.group.session")}
        </span>
      </span>
    ) : null;

  const sessionClockChip = show("sessionClock")
    ? chip(
        "sessionClock",
        <Clock size={12} />,
        null,
        session ? formatClock(elapsed) : "—",
        t("overlay.group.session"),
      )
    : null;

  // One factory for every metric-area element, keyed by ticker widget key so
  // the strip (and the gauges extra row) render in the persisted order.
  const chipForKey = (key: string): ReactNode => {
    switch (key) {
      case "fps":
        return fpsChip;
      case "sparkline":
        return spark;
      case "gameName":
        return gamePill;
      case "sessionClock":
        return sessionClockChip;
      case "wallClock":
        return show("wallClock")
          ? chip("wallClock", <Clock size={12} />, null, wallClock || "—", "Current time")
          : null;
      case "cpu":
        return show("cpu") ? chip("cpu", <Cpu size={12} />, "CPU", formatPercent(metrics?.cpu), t("overlay.metric.cpu")) : null;
      case "gpu":
        return show("gpu") ? chip("gpu", <Monitor size={12} />, "GPU", formatPercent(metrics?.gpu), t("overlay.metric.gpu")) : null;
      case "cpuTemp":
        return show("cpuTemp") ? chip("cpuTemp", <Thermometer size={12} />, "CPU°", formatTemp(metrics?.cpuTemp), t("overlay.metric.cpuTemp")) : null;
      case "gpuTemp":
        return show("gpuTemp") ? chip("gpuTemp", <ThermometerSun size={12} />, "GPU°", formatTemp(metrics?.gpuTemp), t("overlay.metric.gpuTemp")) : null;
      case "ram":
        return show("ram") ? chip("ram", <MemoryStick size={12} />, "RAM", formatPercent(metrics?.ram), t("overlay.metric.ram")) : null;
      case "frametime":
        return show("frametime")
          ? chip(
              "frametime",
              <Clock size={12} />,
              "FT",
              frametimeValue !== undefined ? `${frametimeValue.toFixed(1)} ms` : "—",
              "Frametime",
            )
          : null;
      case "vram":
        return show("vram")
          ? chip(
              "vram",
              <MemoryStick size={12} />,
              "VRAM",
              vramPct !== undefined
                ? `${Math.round(vramPct)}%`
                : (formatVram(metrics?.vramUsedMb, metrics?.vramTotalMb) ?? "—"),
              "VRAM",
            )
          : null;
      case "downloadSpeed":
        return show("downloadSpeed") && activeCount > 0
          ? chip("downloadSpeed", <Download size={12} />, "DL", formatRate(downloadRate), "Download speed")
          : null;
      case "mic":
        return micChip;
      default:
        return null;
    }
  };

  const hintChips = (
    <>
      {covered && (
        <span
          className="overlay-ticker__chip overlay-ticker__hint overlay-ticker__hint--covered"
          data-testid="overlay-ticker-covered"
          role="status"
        >
          Covered by game — use borderless
        </span>
      )}
      {show("fps") && fpsHintText && (
        <span
          className="overlay-ticker__chip overlay-ticker__hint"
          data-testid="overlay-ticker-fps-hint"
          role="status"
        >
          {fpsHintText}
        </span>
      )}
      {(show("cpuTemp") || show("gpuTemp")) && tempHintText && (
        <span
          className="overlay-ticker__chip overlay-ticker__hint"
          data-testid="overlay-ticker-temp-hint"
          role="status"
        >
          {tempHintText}
        </span>
      )}
    </>
  );

  if (providerReady === false) {
    return (
      <div
        ref={fitRef}
        className={classes}
        data-testid="overlay-ticker-loading"
        data-layout={layout}
        data-corner={corner}
        role="status"
      >
        <span className="overlay-ticker__chip">Loading…</span>
      </div>
    );
  }

  return (
    <div
      ref={fitRef}
      className={classes}
      data-testid="overlay-ticker"
      data-layout={layout}
      data-locked={settings.hudLocked ? "true" : undefined}
      data-corner={corner}
      data-density={settings.panelDensity ?? "comfortable"}
      data-tauri-drag-region="deep"
      style={{ opacity: `var(--overlay-opacity, ${settings.opacity})` }}
    >
      {flashScreen && <div className="overlay-screen-flash" aria-hidden />}

      {(errorNotice || clipNotice) && (
        <span
          className={`overlay-ticker__notice${
            errorNotice ? " overlay-ticker__notice--error" : ""
          }`}
          role="status"
          data-testid={
            errorNotice
              ? "overlay-ticker-capture-error"
              : "overlay-ticker-clip-saved"
          }
        >
          {errorNotice ? (
            <TriangleAlert size={11} aria-hidden />
          ) : (
            <Clapperboard size={11} aria-hidden />
          )}
          <span>
            {errorNotice
              ? t("overlay.recording.recordFailed")
              : t("overlay.recording.clipSaved")}
          </span>
        </span>
      )}

      {achievementToasts.current ? (
        <OverlayAchievementToast
          notice={achievementToasts.current}
          pending={achievementToasts.pending}
          onDismiss={achievementToasts.dismiss}
          fps={typeof fps === "number" && fps > 0 ? fps : undefined}
          onPause={() => achievementToasts.pause?.()}
          onResume={() => achievementToasts.resume?.()}
        />
      ) : layout === "gauges" ? (
        <>
          <div className="overlay-ticker__row overlay-ticker__row--gauges">
            {gaugeCluster}
            {orderedKeys
              .filter((key) => !GAUGE_KEYS.has(key))
              .map((key) => (
                <span key={key} style={{ display: "contents" }}>
                  {chipForKey(key)}
                </span>
              ))}
            {hintChips}
          </div>
          <div className="overlay-ticker__row overlay-ticker__row--gauges-actions">
            {gamePill}
            {recChips}
            {actionButtons}
            {activityBadges}
            {expandControl}
          </div>
        </>
      ) : (
        <>
          <div className="overlay-ticker__group overlay-ticker__group--metrics">
            {hintChips}
            {orderedKeys.map((key) => (
              <span key={key} style={{ display: "contents" }}>
                {chipForKey(key)}
              </span>
            ))}
          </div>

          <div className="overlay-ticker__group overlay-ticker__group--capture">
            {recChips}
            {activityBadges}
            {actionButtons}
            {expandControl}
          </div>
        </>
      )}
    </div>
  );
}
