import {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { recordBreadcrumb, recordFrontendCrash } from "../utils/crashReporter";
import { isChunkLoadError } from "./asyncSurfaceCore";
import { Button } from "./ui/Button";

/** A hung chunk/import gets a recovery panel after this long. */
export const DEFAULT_SURFACE_TIMEOUT_MS = 12_000;

interface StalledPanelProps {
  error?: Error;
  label?: string;
  mode: "page" | "overlay";
  onRetry?: () => void;
  onReload: () => void;
}

/**
 * Recovery card for a surface that never finished loading.
 *
 * Reuses the existing `.page-error` classes so the treatment matches a page
 * render crash exactly; only the overlay positioning is new. No spinner is
 * shown after the cap: the user gets something they can act on instead of an
 * animation that proves nothing.
 */
export function StalledPanel({
  error,
  label,
  mode,
  onRetry,
  onReload,
}: StalledPanelProps) {
  const { t } = useLanguage();
  const pageLabel = label ?? t("error.thisPage");
  const chunkError = error ? isChunkLoadError(error) : false;
  const title = error
    ? mode === "overlay"
      ? t("perf.surfaceTitle")
      : t("error.somethingWentWrong", { label: pageLabel })
    : mode === "overlay"
      ? t("perf.surfaceTitle")
      : t("perf.slowTitle", { label: pageLabel });
  const message = error ? error.message : t("perf.slowHint");

  const card = (
    <div className="page-error" role="alert">
      <div className="page-error-card">
        <div className="page-error-icon" aria-hidden="true">
          <AlertTriangle size={28} strokeWidth={1.5} />
        </div>
        <h2 className="page-error-title">{title}</h2>
        <p className="page-error-message">{message}</p>
        <div className="page-error-actions">
          {/* A failed dynamic import cannot resolve from a React re-render
              alone, so retrying means re-fetching the chunk: the reload
              button is the real retry there. A timeout has no cached
              rejection, so remounting the subtree is worth offering. */}
          {onRetry && !chunkError && (
            <Button variant="primary" size="md" onClick={onRetry}>
              {t("error.tryAgain")}
            </Button>
          )}
          <Button variant="ghost" size="md" onClick={onReload}>
            {t("error.reloadPage")}
          </Button>
        </div>
      </div>
    </div>
  );

  return mode === "overlay" && typeof document !== "undefined" ? (
    createPortal(
      <div className="async-surface-overlay">{card}</div>,
      document.body,
    )
  ) : (
    card
  );
}

interface TimedFallbackProps {
  fallback: ReactNode;
  label?: string;
  mode: "page" | "overlay";
  timeoutMs: number;
  active: boolean;
  onRetry: () => void;
  onReload: () => void;
}

/**
 * Renders the normal fallback, then swaps to the recovery panel once the cap
 * expires. The one-shot timer is cleared the moment the suspended child
 * resolves (the fallback unmounts), so there is no polling and no retained
 * work after a healthy load. While `active` is false (a closed popover whose
 * chunk is merely warmed) no timer runs and no panel can appear.
 */
function TimedFallback({
  fallback,
  label,
  mode,
  timeoutMs,
  active,
  onRetry,
  onReload,
}: TimedFallbackProps) {
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    if (!active || timeoutMs <= 0) return;
    const timer = window.setTimeout(() => {
      setStalled(true);
      // Compact breadcrumb through the existing crash-log path: a release
      // build otherwise has no way to tell "slow chunk" from "dead button".
      recordBreadcrumb("async", `timeout ${label ?? "page"} ${timeoutMs}ms`);
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [active, timeoutMs, label]);

  if (!active || !stalled) return <>{fallback}</>;
  return (
    <StalledPanel mode={mode} label={label} onRetry={onRetry} onReload={onReload} />
  );
}

interface SurfaceErrorBoundaryProps {
  children: ReactNode;
  mode: "page" | "overlay";
  active: boolean;
  renderError: (error: Error) => ReactNode;
}

interface SurfaceErrorBoundaryState {
  error: Error | null;
}

/**
 * Local boundary for a lazy surface.
 *
 * - Chunk-load failures are contained here so a failed dialog chunk does not
 *   blank the page; the panel offers a reload (the only real retry).
 * - In `page` mode an ordinary render error is re-thrown so the page-level
 *   `ErrorBoundary` keeps ownership and shows its richer fallback.
 */
class SurfaceErrorBoundary extends Component<
  SurfaceErrorBoundaryProps,
  SurfaceErrorBoundaryState
> {
  state: SurfaceErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): SurfaceErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // eslint-disable-next-line no-console
    console.error("[AsyncSurface] Lazy surface failed:", error);
    const chunkError = isChunkLoadError(error);
    if (chunkError || this.props.mode === "overlay") {
      recordFrontendCrash({
        kind: chunkError ? "chunk-load-error" : "react-error",
        message: error.message,
        stack: error.stack ?? null,
        componentStack: info.componentStack ?? null,
      });
    }
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!this.props.active) return null;
    if (this.props.mode === "page" && !isChunkLoadError(error)) throw error;
    return this.props.renderError(error);
  }
}

export interface AsyncSurfaceProps {
  children: ReactNode;
  /** Normal loading UI (a skeleton, or `null` for immediate modals). */
  fallback?: ReactNode;
  /** Inline page recovery or a fixed modal overlay. */
  mode?: "page" | "overlay";
  /** Cap before the recovery panel replaces the spinner. */
  timeoutMs?: number;
  /**
   * False while the surface is mounted but not visible (for example a closed
   * popover whose chunk is only being warmed). An inactive surface shows no
   * timeout panel and no error panel; a failure is kept in the boundary and
   * appears when the surface is next activated.
   */
  active?: boolean;
  /** Human label for the "still loading {label}" copy. */
  label?: string;
}

/**
 * AsyncSurface — a Suspense boundary that cannot spin forever.
 *
 * Every lazy page, tab and dialog funnels through this: while the chunk is
 * healthy it behaves exactly like `<Suspense>`; after the cap (or on a chunk
 * load error) it shows a retry/reload panel instead of a dead skeleton or a
 * blank overlay. Retrying remounts the subtree by bumping a key; reloading
 * re-fetches the chunk from the route that is already in the hash.
 */
export default function AsyncSurface({
  children,
  fallback = null,
  mode = "page",
  timeoutMs = DEFAULT_SURFACE_TIMEOUT_MS,
  active = true,
  label,
}: AsyncSurfaceProps) {
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  // User-initiated recovery only. The hash route survives, so this returns
  // to the same page instead of restarting into the library.
  const reload = useCallback(() => window.location.reload(), []);

  return (
    <SurfaceErrorBoundary
      key={attempt}
      mode={mode}
      active={active}
      renderError={(error) => (
        <StalledPanel
          error={error}
          label={label}
          mode={mode}
          onReload={reload}
        />
      )}
    >
      <Suspense
        key={attempt}
        fallback={
          <TimedFallback
            fallback={fallback}
            label={label}
            mode={mode}
            timeoutMs={timeoutMs}
            active={active}
            onRetry={retry}
            onReload={reload}
          />
        }
      >
        {children}
      </Suspense>
    </SurfaceErrorBoundary>
  );
}
