import { useEffect } from "react";
import { preloadRoute } from "../utils/routePreload";

const ROUTE_TARGET_SELECTOR = "a[href], [data-route], [data-game-detail-route]";

/** Resolve the same-origin route carried by the nearest navigation target. */
function routeFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const routeTarget = target.closest<HTMLElement>(ROUTE_TARGET_SELECTOR);
  if (!routeTarget) return null;

  const explicitRoute = routeTarget.dataset.route ?? routeTarget.dataset.gameDetailRoute;
  if (explicitRoute) return explicitRoute;

  const href = routeTarget.getAttribute("href");
  if (!href) return null;
  try {
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return null;
    // HashRouter keeps the route after `#`; everything following `#/` belongs
    // to the route, including its own query string and fragment.
    if (url.hash.startsWith("#/")) return url.hash.slice(1);
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/**
 * Shell-wide route intent bridge. Mount once from App.tsx so links and custom
 * navigation rows outside TopNav get the same hover/focus/press warming without
 * each surface owning another listener.
 */
export default function RoutePreloadBridge() {
  useEffect(() => {
    const handleIntent = (event: Event) => {
      const route = routeFromTarget(event.target);
      if (route) preloadRoute(route);
    };

    document.addEventListener("pointerover", handleIntent, { capture: true, passive: true });
    document.addEventListener("focusin", handleIntent, { capture: true, passive: true });
    document.addEventListener("pointerdown", handleIntent, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerover", handleIntent, true);
      document.removeEventListener("focusin", handleIntent, true);
      document.removeEventListener("pointerdown", handleIntent, true);
    };
  }, []);

  return null;
}
