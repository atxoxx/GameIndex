import { useEffect, useState } from "react";
import { Skeleton } from "./ui/Skeleton";
import {
  DEFAULT_SURFACE_TIMEOUT_MS,
  StalledPanel,
} from "./AsyncSurface";

/**
 * A skeleton that can give up.
 *
 * `AsyncSurface` normally replaces this with its own retry panel at 12 s. The
 * extra 3 s here covers the one place no AsyncSurface wraps: the shell-level
 * `<Suspense>` in `App.tsx`, which is what a lazy Big Screen shell passes
 * through on first entry. Without this cap that path could still spin
 * forever on a dead chunk.
 */
const SELF_TIMEOUT_MS = DEFAULT_SURFACE_TIMEOUT_MS + 3_000;

export default function PageLoadingFallback() {
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setStalled(true), SELF_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  if (stalled) {
    return (
      <StalledPanel
        mode="page"
        onReload={() => window.location.reload()}
      />
    );
  }

  return (
    <div className="page-fallback" aria-busy="true" role="status">
      <div className="page-fallback__header">
        <Skeleton width="260px" height="2.4em" />
        <Skeleton width="150px" height="1.3em" />
      </div>
      <div className="page-fallback__grid">
        {Array.from({ length: 12 }, (_, i) => (
          <div key={i} className="page-fallback__tile">
            <Skeleton shape="rect" width="100%" height="130px" />
            <Skeleton width="82%" />
            <Skeleton width="58%" />
          </div>
        ))}
      </div>
    </div>
  );
}
