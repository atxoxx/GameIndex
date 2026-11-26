import { useEffect, useLayoutEffect, useRef } from "react";
import { Outlet, useLocation, useNavigationType } from "react-router-dom";
import ErrorBoundary from "./ErrorBoundary";
import AsyncSurface from "./AsyncSurface";
import PageLoadingFallback from "./PageLoadingFallback";
import { recordBreadcrumb } from "../utils/crashReporter";

/**
 * MainContent - the routed page outlet for the AppLayout shell.
 *
 * Wraps `<Outlet />` in an `<ErrorBoundary>` so a render-time crash
 * inside any page (Store, Library, Settings, etc.) preserves the
 * topnav + sidebar and surfaces a friendly error UI in the page area
 * instead of unmounting the entire React tree. Without this boundary
 * any uncaught render exception blanks the whole window - a
 * deceptively bad failure mode that has caused the "Store page goes
 * blank" symptom more than once.
 *
 * Keying the route stage on `location.pathname` is what keeps the
 * boundary useful across navigation. Without a key the `<Outlet />`
 * element identity stays the same on every route change so React
 * keeps the boundary instance alive - and its `state.error` - even
 * when the user navigates away from the crashed page. The key forces
 * a fresh stage (and boundary, and page subtree) on each pathname so
 * state always starts at `error: null`. The same keyed stage carries
 * the app's single route-transition fade (see `styles/page.css`).
 *
 * See `./ErrorBoundary.tsx` for the comprehensive rationale.
 */

/**
 * Scroll offsets per history entry, so a back/forward navigation returns the
 * reader to the row they left (opening an itch.io game from a scrolled Deals
 * grid used to land back at the top). Entries are history keys, not routes:
 * two visits to the same page have their own positions.
 */
const scrollPositions = new Map<string, number>();
const MAX_REMEMBERED_ENTRIES = 50;

function rememberScroll(key: string, top: number): void {
  if (!key) return;
  // Re-insert so the newest entry is last and falls off the cap first.
  scrollPositions.delete(key);
  if (top <= 0) return;
  scrollPositions.set(key, top);
  if (scrollPositions.size > MAX_REMEMBERED_ENTRIES) {
    const oldest = scrollPositions.keys().next().value;
    if (oldest !== undefined) scrollPositions.delete(oldest);
  }
}

/** How long a restored position may keep retrying while a page fills in. */
const RESTORE_WINDOW_MS = 2500;

function readWindowScrollTop(): number {
  return window.scrollY || window.pageYOffset || 0;
}

function maxWindowScrollTop(): number {
  const root = document.documentElement;
  const body = document.body;
  const extent = Math.max(root?.scrollHeight ?? 0, body?.scrollHeight ?? 0);
  return Math.max(0, extent - window.innerHeight);
}

export default function MainContent() {
  const location = useLocation();
  const navigationType = useNavigationType();
  // A game-detail tab is a new page surface; everything else in the query
  // string (filters, search, the selected note) is state within the page.
  const detailTab = new URLSearchParams(location.search).get("tab");

  // Track which history entry the shell is showing, and capture the outgoing
  // entry's offset as soon as its route starts to unmount (the scroll event
  // for the last wheel tick may still be in flight when a card is clicked).
  const activeKeyRef = useRef(location.key);
  const outgoingKeyRef = useRef<string | null>(null);
  const navigationTypeRef = useRef(navigationType);
  navigationTypeRef.current = navigationType;
  if (activeKeyRef.current !== location.key) {
    outgoingKeyRef.current = activeKeyRef.current;
    activeKeyRef.current = location.key;
  }

  // Record the offset of the entry being left before the reset below moves it.
  useLayoutEffect(() => {
    const outgoing = outgoingKeyRef.current;
    outgoingKeyRef.current = null;
    if (!outgoing || outgoing === location.key) return;
    const main = document.querySelector<HTMLElement>(".app-main");
    rememberScroll(outgoing, main ? main.scrollTop : window.scrollY);
  }, [location.key]);

  // Keep the current entry's offset up to date while the reader scrolls.
  useEffect(() => {
    const main = document.querySelector<HTMLElement>(".app-main");
    const target: HTMLElement | Window = main ?? window;
    let frame = 0;
    const store = () => {
      frame = 0;
      const top = main ? main.scrollTop : window.scrollY;
      rememberScroll(activeKeyRef.current, top);
    };
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(store);
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      target.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
      store();
    };
  }, []);

  // Every route change starts the page at the top, except a back/forward
  // navigation, which returns to the offset remembered for that history entry.
  // The desktop shell scrolls `.app-main` (not the window), so without this a
  // page mounts at whatever scroll offset the previous route left behind -
  // opening a game from a scrolled-down library lands mid-page.
  //
  // Two details make the reset invisible rather than a visible move:
  // - `useLayoutEffect` runs before the new page paints, so the reader never
  //   sees a frame at the old offset.
  // - `behavior: "instant"` overrides the `scroll-behavior: smooth` that
  //   `.app-main` sets for in-page anchor moves. Without it the browser
  //   animates the reset: the old page visibly flies up out of the viewport
  //   before the new one can take its place, which reads as a laggy
  //   transition instead of a cut.
  //
  // Only the pathname and the detail tab reset the scroll. Filtering, paging
  // or selecting an item writes query-string state without moving the
  // reader, which is what those in-place updates expect.
  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>(".app-main");
    // Query-string updates (filters, search, a selected note) keep the reader
    // in place; only path/detail-tab navigations and history moves apply here.
    const target =
      navigationTypeRef.current === "POP"
        ? scrollPositions.get(activeKeyRef.current)
        : undefined;

    if (target === undefined) {
      // Read both owners before either write: writing one scroll position can
      // force layout, and the other owner may already be at the top.
      const mainTop = main?.scrollTop ?? 0;
      const windowTop = readWindowScrollTop();
      if (main && mainTop !== 0) {
        main.scrollTo({ top: 0, behavior: "instant" });
      }
      if (windowTop !== 0) window.scrollTo(0, 0);
      return;
    }

    // A restored page often mounts shorter than it ends up (feeds refetch,
    // images decode). Re-apply the offset until the content can hold it, and
    // hand control back to the reader the moment they scroll themselves.
    let frame = 0;
    const started = performance.now();
    const cancel = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const step = () => {
      frame = 0;
      // Measure the current position and available extent before writing. A
      // short page clamps the requested offset, so retries must not repeatedly
      // write the same unreachable value while async content grows.
      const currentTop = main ? main.scrollTop : readWindowScrollTop();
      const maxTop = main
        ? Math.max(0, main.scrollHeight - main.clientHeight)
        : maxWindowScrollTop();
      const desiredTop = Math.min(target, maxTop);
      if (currentTop !== desiredTop) {
        if (main) {
          main.scrollTo({ top: desiredTop, behavior: "instant" });
        } else {
          window.scrollTo(0, desiredTop);
        }
      }
      if (maxTop + 1 >= target) return;
      if (performance.now() - started > RESTORE_WINDOW_MS) return;
      frame = requestAnimationFrame(step);
    };
    step();

    const onIntent = () => cancel();
    window.addEventListener("wheel", onIntent, { passive: true });
    window.addEventListener("touchstart", onIntent, { passive: true });
    window.addEventListener("keydown", onIntent);
    return () => {
      cancel();
      window.removeEventListener("wheel", onIntent);
      window.removeEventListener("touchstart", onIntent);
      window.removeEventListener("keydown", onIntent);
    };
  }, [location.pathname, detailTab]);

  // Record where the user navigated so a later crash report shows it.
  useEffect(() => {
    recordBreadcrumb("route", `${location.pathname}${location.search}`);
  }, [location.pathname, location.search]);

  return (
    <main className="main-content">
      {/* One route transition for the whole app. The wrapper is keyed on the
          pathname (the same key the boundary resets on) so every navigation
          mounts a fresh stage and plays the single `.route-stage` fade from
          `styles/page.css` — pages no longer animate themselves in on top of
          it. Query-string updates (filters, search, the selected detail tab)
          keep the same key, so in-page state changes never re-fade.

          The fade is opacity-only and `backwards`-filled: it cannot delay the
          navigation commit, cannot become the containing block for a page's
          fixed chrome, and degrades to "fully visible" when paused or under
          `prefers-reduced-motion`. Scroll restoration is untouched — the
          reset below still runs in a layout effect before this stage paints. */}
      <div className="route-stage" key={location.pathname}>
        <ErrorBoundary key={location.pathname}>
          {/* The routed page is a lazy chunk. AsyncSurface is the last line
              of defence against a chunk that never resolves: after the cap
              the skeleton becomes a retry/reload panel, so a dead import can
              no longer leave the user looking at a frozen page skeleton. */}
          <AsyncSurface fallback={<PageLoadingFallback />}>
            <Outlet />
          </AsyncSurface>
        </ErrorBoundary>
      </div>
    </main>
  );
}
