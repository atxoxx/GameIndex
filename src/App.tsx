import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { Routes, Route } from "react-router-dom";
import { AppProviders } from "./AppProviders";
import TopNav from "./components/TopNav";
import Sidebar from "./components/Sidebar";
import AppHealthBanner from "./components/AppHealthBanner";
import MainContent from "./components/MainContent";
import ResizeHandlesGate from "./components/ResizeHandlesGate";
// BigScreenLayout is huge (controller shell + search overlay + virtual
// cursor) and only ever mounted when the user is actually in Big Screen
// mode, so it is lazy-loaded to keep it — and its transitive deps — out of
// the desktop initial bundle entirely.
const BigScreenLayout = lazy(() => import("./components/BigScreenLayout"));
import { BIGSCREEN_ROUTE_PAIRS } from "./routes/routePairs";
import { ShellSwitch } from "./bigscreen/routes";
import WatchdogHealBridge from "./components/WatchdogHealBridge";
import HandheldModeBridge from "./components/HandheldModeBridge";
import { useRunningIds } from "./context/GameContext";
import { useToast } from "./context/ToastContext";
import { listen } from "@tauri-apps/api/event";
import NotificationBridge from "./components/notifications/NotificationBridge";
import AppEventNotifier from "./components/notifications/AppEventNotifier";
import ActivityNotificationBridge from "./components/notifications/ActivityNotificationBridge";
import { useBigScreen } from "./context/BigScreenContext";
import {
  SidebarCollapseProvider,
  useSidebarCollapse,
} from "./context/SidebarCollapseContext";
import { GamepadProvider } from "./hooks/GamepadProvider";
import { LandingRedirect } from "./components/LandingRedirect";
import AppContextMenu from "./components/AppContextMenu";
import PageLayoutBridge from "./components/PageLayoutBridge";
import RoutePreloadBridge from "./components/RoutePreloadBridge";
import PageLoadingFallback from "./components/PageLoadingFallback";
import PerfGuard from "./components/PerfGuard";
import { scheduleIdleRoutePreloading } from "./utils/routePreload";
import { scheduleCorePrefetch } from "./utils/preloads";
import "./App.css";
import "./store.css";
import "./styles/sidebar-v2.css";
import "./styles/page.css";

function AppLayout() {
  const { isBigScreen } = useBigScreen();

  if (isBigScreen) {
    return <BigScreenLayout />;
  }

  return (
    <SidebarCollapseProvider>
      <AppShellLayout />
    </SidebarCollapseProvider>
  );
}

function AppShellLayout() {
  const { isIconRail } = useSidebarCollapse();

  return (
    <div className={`app-layout${isIconRail ? " sidebar-icon-rail" : ""}`}>
      <div className="app-topnav">
        <TopNav />
      </div>
      {/* Own grid row between the nav and the page content; collapses to zero
          height while the app is healthy (the component renders null). */}
      <AppHealthBanner />
      <div className={`app-sidebar${isIconRail ? " sidebar-icon-rail" : ""}`}>
        <Sidebar />
      </div>
      <div className="app-main">
        {/* Keep the shell mounted while a page chunk loads: the Suspense
            boundary lives around the content, not around the whole route tree. */}
        <Suspense fallback={<PageLoadingFallback />}>
          <MainContent />
        </Suspense>
      </div>
    </div>
  );
}

function AppShell() {
  const { isBigScreen } = useBigScreen();
  const runningGameIds = useRunningIds();
  // The shell only cares whether *any* game is running; keying effects and
  // props off the boolean keeps a 1→2 running-count change from tearing
  // down and re-subscribing the pause listeners below.
  const hasRunningGame = runningGameIds.length > 0;
  const { showToast } = useToast();

  // Backend database recovery (`database:recovered` {domain, quarantinedTo}).
  // Guarded: harmless when the event never fires or there is no runtime.
  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];
    const showRecovered = (raw: unknown) => {
      if (disposed) return;
      const p =
        raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const domain = typeof p.domain === "string" ? p.domain : "";
      const quarantinedTo =
        typeof p.quarantinedTo === "string" ? p.quarantinedTo : "";
      showToast(
        `Database recovered${domain ? ` (${domain})` : ""}${
          quarantinedTo ? ` — quarantined to ${quarantinedTo}` : ""
        }`,
        "warning"
      );
    };
    const track = (fn: () => void) => {
      if (disposed) fn();
      else unlistens.push(fn);
    };
    void listen<Record<string, unknown>>("database:recovered", (event) =>
      showRecovered(event.payload)
    )
      .then(track)
      .catch(() => {
        /* no Tauri runtime */
      });
    return () => {
      disposed = true;
      unlistens.forEach((fn) => fn());
    };
  }, [showToast]);

  // Warm the page chunks the user is most likely to open next, but only
  // once the app is idle — prefetching during hydration would compete with
  // the library load on the exact frames that matter. A window launched to
  // the tray stays cold until it is actually shown, since a hidden webview
  // gets no idle callbacks and should not spend CPU on page code.
  useEffect(() => {
    let cancel = () => {};
    let cancelCore = () => {};
    let started = false;
    const start = () => {
      if (started || document.hidden) return;
      started = true;
      cancel = scheduleIdleRoutePreloading();
      // Warm the command palette; heavy dialogs (download and edit-game)
      // stay intent-only so they never parse during first launch or a game
      // page's first open.
      cancelCore = scheduleCorePrefetch();
    };
    const onVisible = () => {
      if (!document.hidden) start();
    };
    document.addEventListener("visibilitychange", onVisible);
    // WebView2 does not reliably emit `visibilitychange` when the hidden
    // boot window is revealed (the shell already works around this for its
    // animation pause), so focus and a plain timer back it up.
    window.addEventListener("focus", onVisible);
    const retry = window.setTimeout(start, 3000);
    start();
    return () => {
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      cancel();
      cancelCore();
    };
  }, []);

  // Persisted across effect recreations (`hasRunningGame` flips below): an
  // effect-local flag would forget the window was ever visible when a flip
  // lands while it is hidden (minimize-on-launch, tray, second instance).
  const sawVisibleRef = useRef(false);

  useEffect(() => {
    // The main window is created hidden and revealed once the library has
    // hydrated. Tauri's WebView2 does not reliably emit `visibilitychange` for
    // that reveal, so a pause taken from the initial (hidden) reading can
    // stick — and because a paused animation holds its first keyframe, every
    // page's `opacity: 0` entrance would stay frozen and blank the route while
    // the shell (no entrance animations) keeps painting.
    //
    // So only trust `document.hidden` after the window has actually been seen
    // visible: a stale hidden reading can then never pause the UI, while a real
    // hide/restore (where visibility events do fire) still does.
    const applyPauseState = () => {
      if (!document.hidden) sawVisibleRef.current = true;
      // A genuinely hidden window is the only state where keyframe animations
      // may be frozen — a paused entrance animation holds its `opacity: 0`
      // first keyframe and would blank the page/modal/chip it belongs to. A
      // running game marks the app low-attention too, but the window can still
      // be on screen, so it must only drop the transitions/blur, never the
      // animations (see `.animations-paused` in index.css).
      const windowHidden = sawVisibleRef.current && document.hidden;
      const shouldPause = hasRunningGame || windowHidden;
      document.documentElement.classList.toggle("animations-paused", shouldPause);
      document.documentElement.toggleAttribute("data-window-hidden", windowHidden);
      if (shouldPause) {
        document.querySelectorAll("video").forEach((v) => {
          if (!v.paused) v.pause();
        });
      }
    };

    applyPauseState();
    document.addEventListener("visibilitychange", applyPauseState);
    // Focus is the one signal that reliably accompanies the reveal (Tauri
    // calls `set_focus()` when it shows the main window).
    window.addEventListener("focus", applyPauseState);
    return () => {
      document.removeEventListener("visibilitychange", applyPauseState);
      window.removeEventListener("focus", applyPauseState);
    };
  }, [hasRunningGame]);

  // The route table is module-static (BIGSCREEN_ROUTE_PAIRS never changes),
  // so build its element tree once instead of re-running every desktop /
  // bigscreen factory on each shell render (e.g. a game starting/stopping).
  // React Router still re-reads location from context on every navigation.
  const routes = useMemo(
    () => (
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<LandingRedirect />} />
          {BIGSCREEN_ROUTE_PAIRS.map(({ path, desktop, bigscreen }) => (
            <Route
              key={path}
              path={path}
              element={<ShellSwitch desktop={desktop()} bigscreen={bigscreen?.()} />}
            />
          ))}
        </Route>
      </Routes>
    ),
    [],
  );

  return (
    <GamepadProvider enabled={isBigScreen && !hasRunningGame}>
      <RoutePreloadBridge />
      <PageLayoutBridge />
      <ResizeHandlesGate />
      {!isBigScreen && <AppContextMenu />}
      <HandheldModeBridge />
      <WatchdogHealBridge />
      <NotificationBridge />
      <AppEventNotifier />
      <ActivityNotificationBridge />
      {/* Renders only itself and only while a stall hint is visible, so it
          cannot re-render the shell it is watching. Mounted once here rather
          than per page. */}
      <PerfGuard />
      <Suspense fallback={<PageLoadingFallback />}>
        {routes}
      </Suspense>
    </GamepadProvider>
  );
}

function App() {
  // All provider layering — including the router and the shell's bridges —
  // now lives in AppProviders; the shell is its only child.
  return (
    <AppProviders>
      <AppShell />
    </AppProviders>
  );
}

export default App;
