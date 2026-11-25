import React from "react";
import ReactDOM from "react-dom/client";
import { markBootStart } from "./utils/bootPerf";
import {
  installCrashReporter,
  recordBreadcrumb,
  recordFrontendCrash,
} from "./utils/crashReporter";
import {
  BootstrapErrorBoundary,
  BootstrapErrorPanel,
} from "./components/BootstrapErrorBoundary";
import { primeLibrarySummaryLoad } from "./context/game/librarySummaryBoot";
import "./index.css";
import "./styles/animations.css";
import "./styles/ui.css";
import { loadSavedUiStyle } from "./styles/uiStyleLoader";
// Shared feature stylesheets: loaded globally because the components they
// style (store cards + density toggle) render on many routes. Download UI
// styles load with the download surfaces instead of the boot sheet.
import "./styles/store-discover.css";
import "./styles/store-polish.css";

// The friends page resolves its Nostr signing key lazily via `getNostrKeys`,
// which falls back to a session-stable placeholder when the backend key
// isn't loaded yet. So hydration can run in the background instead of
// blocking the first render — a slow kv_store read must never delay the
// app shell from painting.
//
// friendsStorage is imported dynamically (not statically) so the
// nostr-tools stack (~190 KB) never lands in the startup bundle: it is
// split into its own async chunk that loads once the shell is idle; on the
// rare occasion the user opens the Friends page before it has landed,
// `getNostrKeys` degrades to the session fallback.
markBootStart();

// Install global JS error/unhandled-rejection handlers before anything else
// renders, then leave a boot breadcrumb. Best-effort no-ops in a
// frontend-only dev build.
installCrashReporter();
recordBreadcrumb("app", "frontend boot");

const root = document.getElementById("root") as HTMLElement;

/** Window discriminators set on the Tauri URL by the Rust window builder. */
const LAUNCH_SPLASH_PARAM = "launch-splash";
const OVERLAY_PARAM = "overlay";
const GAME_DETAIL_PARAM = "detail";
const AUDIO_CAPTURE_PARAM = "audio-capture";

async function bootstrap() {
  const windowParam = new URLSearchParams(window.location.search).get("window");

  // The standalone launch splash lives in its own `launch-splash` webview.
  // Boot only the splash entry there — skipping the App chunk keeps the
  // window's first paint (and therefore the reveal) fast.
  if (windowParam === LAUNCH_SPLASH_PARAM) {
    const { default: LaunchSplashWindow } = await import(
      "./components/LaunchSplashWindow"
    );
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <BootstrapErrorBoundary>
          <LaunchSplashWindow />
        </BootstrapErrorBoundary>
      </React.StrictMode>,
    );
    return;
  }

  // The in-game overlay is its own transparent webview. It mounts a reduced
  // provider tree, so never pull the full App chunk into the overlay window.
  if (windowParam === OVERLAY_PARAM) {
    const { default: OverlayWindow } = await import(
      "./components/OverlayWindow"
    );
    // The overlay imports the shared tokens but not the UI-style packs; load
    // only the active one before the HUD's first frame.
    await loadSavedUiStyle();
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <BootstrapErrorBoundary>
          <OverlayWindow />
        </BootstrapErrorBoundary>
      </React.StrictMode>,
    );
    return;
  }

  // The game-detail popout is its own reusable webview. It mounts the detail
  // pages without the shell bridges, so never pull the full App chunk there.
  if (windowParam === GAME_DETAIL_PARAM) {
    const { default: GameDetailWindow } = await import(
      "./components/GameDetailWindow"
    );
    // App.css loads with the component; append the active style pack after it
    // so its overrides keep the documented cascade position.
    await loadSavedUiStyle();
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <BootstrapErrorBoundary>
          <GameDetailWindow />
        </BootstrapErrorBoundary>
      </React.StrictMode>,
    );
    return;
  }

  // The system-audio capture surface is a hidden window the recorder opens for
  // one take: Chromium's loopback capture only exists in a renderer, so this
  // page hosts `getDisplayMedia` + `MediaRecorder` and streams the encoded
  // chunks to the main process. It paints nothing and needs no providers.
  if (windowParam === AUDIO_CAPTURE_PARAM) {
    const { default: AudioCaptureWindow } = await import(
      "./components/AudioCaptureWindow"
    );
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <BootstrapErrorBoundary>
          <AudioCaptureWindow />
        </BootstrapErrorBoundary>
      </React.StrictMode>,
    );
    return;
  }

  // Get the library read onto the wire before the App chunk is even parsed:
  // it is the one command the splash reveal waits on, and every provider mount
  // effect below queues its own boot IPC. Priming here means the read sits at
  // the head of the main-process queue instead of behind ~20 others.
  primeLibrarySummaryLoad();

  // The friends sync engine (and `friendsStorage`, which pulls in the
  // nostr-tools stack) used to be hydrated by a timer here as an "early head
  // start". `FriendsSyncProvider` performs exactly the same init on mount, so
  // the timer was a redundant second import + keychain read several seconds
  // after the provider had already done it — and it raced the boot frames.
  // The provider now defers that work until the shell is idle.
  const { default: App } = await import("./App");
  // Load the active UI style after App.css so its `[data-ui-style]` overrides
  // stay last in the cascade, then paint the first frame fully styled.
  await loadSavedUiStyle();
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <BootstrapErrorBoundary>
        <App />
      </BootstrapErrorBoundary>
    </React.StrictMode>,
  );
}

void bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("[bootstrap] Failed to load the app chunk:", err);
  const message =
    err instanceof Error ? err : new Error(String(err));
  recordFrontendCrash({
    kind: "bootstrap",
    message: message.message,
    stack: message.stack ?? null,
  });
  const rootEl = document.getElementById("root") as HTMLElement;
  ReactDOM.createRoot(rootEl).render(
    <BootstrapErrorPanel error={message} />,
  );
});
