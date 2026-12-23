import { useEffect, useState } from "react";

function isDocumentVisible(): boolean {
  return typeof document === "undefined" || !document.hidden;
}

/**
 * Tracks whether this Electron window is currently visible to the user.
 *
 * Hidden/minimized renderers keep their DOM, media and child webviews alive by
 * default. Components that own heavyweight resources (embedded previews,
 * caches) use this to tear them down while the window is in the tray or behind
 * a game, then rebuild lazily when it returns.
 */
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(isDocumentVisible);

  useEffect(() => {
    const sync = () => setVisible(isDocumentVisible());
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  return visible;
}
