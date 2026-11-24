import { lazy, Suspense } from "react";

/**
 * Platform gate for the frameless-window resize handles.
 *
 * `ResizeHandles` only exists for Linux/WebKitGTK windows, which have no
 * native resize border. In Electron it is a visual no-op, but a static import
 * still pulls the component (and the window-controls shim graph it touches)
 * into the startup bundle. Loading it through `React.lazy` keeps that graph in
 * an async chunk that Electron never requests, while Tauri/Linux still mounts
 * the handles on the next microtask.
 *
 * The fallback is a real (empty) resize container: it keeps the same fixed,
 * `pointer-events: none` layout box as the mounted component, so the delayed
 * chunk cannot shift focus or layout. A bare `null` fallback is deliberately
 * avoided.
 */
export function isElectronHost(
  hostWindow: Window | null | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  return Boolean(
    hostWindow && (hostWindow as { __giBridge?: unknown }).__giBridge,
  );
}

const ResizeHandles = lazy(() =>
  import("./ResizeHandles").catch((error) => {
    // The handles are an optional Linux-only affordance. A missing chunk must
    // never take the shell down: degrade to "no handles" (Electron's shape).
    console.warn("Resize-handle chunk could not be loaded:", error);
    return { default: () => null };
  }),
);

export default function ResizeHandlesGate() {
  if (isElectronHost()) return null;

  return (
    <Suspense fallback={<div className="window-resize-container" aria-hidden="true" />}>
      <ResizeHandles />
    </Suspense>
  );
}
