import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { recordBreadcrumb } from "../utils/crashReporter";
import {
  isMainThreadStalled,
  STALL_COOLDOWN_MS,
  totalBlockedMs,
  trimLongTasks,
  type LongTaskSample,
} from "./perfGuardCore";

/** How long the non-blocking hint stays up once it appears. */
const HINT_DISMISS_MS = 8_000;

/**
 * PerfGuard — one tiny, global main-thread stall detector.
 *
 * Why it exists
 * ─────────────
 * A renderer freeze (a runaway render, a synchronous IPC burst, a 700 ms
 * layout) currently looks exactly like a dead app: the spinner stops, clicks
 * do nothing, and there is no breadcrumb to prove what happened. This guard
 * watches Chromium's `longtask` entries and, when the main thread is
 * genuinely blocked, leaves one compact breadcrumb in the existing crash log
 * and shows a small, auto-dismissing hint so the user knows the UI is busy
 * rather than broken.
 *
 * Rules it must keep
 * ──────────────────
 * - `PerformanceObserver` only: no `setInterval`, no polling, no timer while
 *   the app is healthy (the only timeout is the one-shot auto-dismiss).
 * - It never wraps children or lifts state: a stall re-renders this component
 *   alone, so the guard can never amplify the freeze it detects.
 * - No auto-reload. Recovery is always a user action (the AsyncSurface and
 *   ErrorBoundary panels own that).
 * - In production the only output is `recordBreadcrumb` (the existing
 *   diagnostics path); the console line is dev-only and stripped by Vite.
 */
export default function PerfGuard() {
  const { t } = useLanguage();
  const [hintVisible, setHintVisible] = useState(false);
  const samplesRef = useRef<LongTaskSample[]>([]);
  const lastFlaggedAtRef = useRef(0);
  const dismissTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || typeof PerformanceObserver === "undefined") {
      return;
    }

    let observer: PerformanceObserver | null = null;

    const clearDismissTimer = () => {
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
    };

    const flagStall = (now: number) => {
      // One hint per cooldown window: a genuinely busy import should not
      // flash the message on every long task it produces.
      if (now - lastFlaggedAtRef.current < STALL_COOLDOWN_MS) return;
      lastFlaggedAtRef.current = now;

      const blocked = Math.round(totalBlockedMs(samplesRef.current, now));
      const count = samplesRef.current.length;
      recordBreadcrumb(
        "perf",
        `main-thread stall: ${blocked}ms blocked across ${count} long task(s)`,
      );

      if (import.meta.env.DEV) {
        // Dev-only; production bundles drop console.* (see vite.config.ts).
        // eslint-disable-next-line no-console
        console.warn(`[PerfGuard] main-thread stall: ${blocked}ms / ${count} tasks`);
      }

      setHintVisible(true);
      clearDismissTimer();
      dismissTimerRef.current = window.setTimeout(() => {
        dismissTimerRef.current = null;
        setHintVisible(false);
      }, HINT_DISMISS_MS);
    };

    try {
      observer = new PerformanceObserver((list) => {
        // A background window gets throttled timers and suspended frames;
        // its long tasks are not something the user can perceive.
        if (document.hidden) return;

        const now = performance.now();
        samplesRef.current = trimLongTasks(samplesRef.current, now);
        for (const entry of list.getEntries()) {
          samplesRef.current.push({
            start: entry.startTime,
            duration: entry.duration,
          });
        }

        if (isMainThreadStalled(samplesRef.current, now)) flagStall(now);
      });
      // No `buffered: true`: startup parse/hydration long tasks happen before
      // the shell settles and would raise a spurious "busy" hint on a healthy
      // cold boot. Only stalls observed while the app is already interactive
      // are actionable.
      observer.observe({ type: "longtask" });
    } catch {
      // Firefox/WebKitGTK builds without the longtask entry type: the guard
      // simply stays inert instead of throwing during boot.
      observer = null;
    }

    return () => {
      observer?.disconnect();
      clearDismissTimer();
    };
  }, []);

  if (!hintVisible) return null;

  const dismiss = () => {
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setHintVisible(false);
  };

  return (
    <div className="perf-hint" role="status" aria-live="polite">
      <span className="perf-hint__dot" aria-hidden="true" />
      <span className="perf-hint__message">{t("perf.stalledHint")}</span>
      <button
        type="button"
        className="perf-hint__close"
        onClick={dismiss}
        aria-label={t("common.close")}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}
