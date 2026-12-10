/**
 * The player window's host document.
 *
 * This is a static `file://` page written to the temp directory on first use
 * (a `data:` URL cannot use `localStorage`, which used to abort the whole
 * control-bar script). Game-specific values arrive as query parameters and are
 * applied with DOM APIs, never interpolated into HTML.
 *
 * Kept free of Electron imports so the generated document (and its inline
 * script) can be validated in tests.
 */
import type { WebGameSource } from "../../../../src/types/webgames";

export const PLAYER_PARTITIONS: Record<WebGameSource, string> = {
  gx: "persist:webgames-gx",
  newgrounds: "persist:webgames-newgrounds",
  browsercraft: "persist:webgames-browsercraft",
  foundplay: "persist:webgames-foundplay",
  spawn: "persist:webgames-spawn",
};

/**
 * The control-bar palette. A standalone document has no app stylesheet, so its
 * colours are defined here once, as custom properties, and referenced with
 * `var()` — the same contract as the in-app themes.
 */
const PLAYER_PALETTE: Record<string, string> = {
  "--gi-player-bg": "#000000",
  "--gi-player-fg": "#e8e8ee",
  "--gi-player-bar": "#14141a",
  "--gi-player-line": "#26262f",
  "--gi-player-muted": "#9a9aad",
  "--gi-player-accent": "#7c5cff",
  "--gi-player-border": "#33333f",
  "--gi-player-button": "#1c1c24",
  "--gi-player-button-hover": "#262633",
  "--gi-player-loading": "#8b8b9c",
};

const PLAYER_COLOR_DECLARATIONS = Object.entries(PLAYER_PALETTE)
  .map(([name, value]) => `${name}: ${value};`)
  .join(" ");

/**
 * Runs inside the game page. Kept as a string so it can be sent through
 * `executeJavaScript`; it must be self-contained and idempotent.
 */
export function volumeScript(level: number): string {
  return `(() => {
  const LEVEL = ${JSON.stringify(level)};
  const KEY = "__giPlayerVolume";
  const HOOK = "__giPlayerHooked";
  const CTX = "__giPlayerContexts";
  const CONNECT = "__giPlayerConnect";
  window[KEY] = LEVEL;

  const applyMedia = (media) => {
    try {
      media.volume = LEVEL;
      media.muted = LEVEL === 0;
    } catch {
      // Some pages expose read-only media elements; volume is best-effort.
    }
  };

  // gainFor and the original connect live at script scope, not inside
  // the first-run hook block: the apply loop below runs on every injection
  // (including value-only re-applies after the page already hooked), and
  // referencing the block-scoped gainFor there threw a ReferenceError that
  // the per-context catch swallowed — existing AudioContexts never got the
  // master gain. The original connect is stashed on window so re-injection
  // (where AudioNode.prototype.connect is already the patch) still routes
  // through the true original.
  if (!window[CTX]) window[CTX] = new Set();
  if (!window[CONNECT]) window[CONNECT] = AudioNode.prototype.connect;
  const connect = window[CONNECT];
  const gainFor = (ctx) => {
    window[CTX].add(ctx);
    let gain = ctx.__giMasterGain;
    if (!gain) {
      gain = ctx.createGain();
      gain.gain.value = window[KEY];
      connect.call(gain, ctx.destination);
      ctx.__giMasterGain = gain;
    }
    return gain;
  };

  if (!window[HOOK]) {
    window[HOOK] = true;

    const hookMedia = (media) => {
      if (!media || media.__giVolumeHooked) return;
      media.__giVolumeHooked = true;
      for (const event of ["loadedmetadata", "play", "volumechange", "canplay"]) {
        media.addEventListener(event, () => applyMedia(media));
      }
      applyMedia(media);
    };

    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      hookMedia(this);
      applyMedia(this);
      return play.apply(this, args);
    };

    AudioNode.prototype.connect = function (destination, ...rest) {
      try {
        if (destination === this.context.destination) {
          return connect.call(this, gainFor(this.context), ...rest);
        }
      } catch {
        // A node without a usable AudioContext still connects normally.
      }
      return connect.call(this, destination, ...rest);
    };

    window.__giHookMedia = hookMedia;
    const observer = new MutationObserver(() => {
      document.querySelectorAll("audio,video").forEach(hookMedia);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  document.querySelectorAll("audio,video").forEach((media) => {
    if (window.__giHookMedia) window.__giHookMedia(media);
  });

  for (const ctx of window[CTX] || []) {
    try {
      if (!ctx.__giMasterGain) gainFor(ctx);
      ctx.__giMasterGain.gain.value = LEVEL;
    } catch {
      // A context closed by the page between collection and apply is expected.
    }
  }
})();`;
}

/** The static player shell; values are filled in from `location.search`. */
export function playerShellHtml(): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Web game</title>
<style>
  :root { color-scheme: dark; ${PLAYER_COLOR_DECLARATIONS} }
  html, body { height: 100%; margin: 0; background: var(--gi-player-bg); color: var(--gi-player-fg);
    font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { display: flex; flex-direction: column; }
  .bar { display: flex; align-items: center; gap: 8px; height: 44px; flex: 0 0 44px;
    padding: 0 12px; background: var(--gi-player-bar); border-bottom: 1px solid var(--gi-player-line); user-select: none; }
  .nav { display: flex; align-items: center; gap: 4px; }
  .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .source { color: var(--gi-player-muted); font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
  .spacer { flex: 1; }
  .vol { display: flex; align-items: center; gap: 8px; }
  input[type=range] { width: 120px; accent-color: var(--gi-player-accent); }
  button { height: 28px; min-width: 28px; padding: 0 8px; border-radius: 6px;
    border: 1px solid var(--gi-player-border); background: var(--gi-player-button); color: inherit;
    cursor: pointer; font: inherit; }
  button:hover:not(:disabled) { background: var(--gi-player-button-hover); }
  button:disabled { opacity: .4; cursor: default; }
  #stage { position: relative; flex: 1; min-height: 0; display: flex; }
  #stage webview { flex: 1; width: 100%; min-height: 0; border: 0; background: var(--gi-player-bg); }
  .loading { position: absolute; inset: 0; display: flex; align-items: center;
    justify-content: center; color: var(--gi-player-loading); pointer-events: none; transition: opacity .2s; }
  .loading.done { opacity: 0; }
  .failure { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    padding: 24px; background: rgba(0, 0, 0, .82); }
  .failure[hidden] { display: none; }
  .failure-card { max-width: 460px; text-align: center; }
  .failure-title { margin: 0 0 8px; font-size: 15px; font-weight: 600; }
  .failure-detail { margin: 0 0 16px; color: var(--gi-player-muted); word-break: break-word; }
  .failure-actions { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; }
</style>
</head>
<body>
  <div class="bar">
    <div class="nav">
      <button id="back" title="Back" aria-label="Back">←</button>
      <button id="forward" title="Forward" aria-label="Forward">→</button>
      <button id="reload" title="Reload" aria-label="Reload">⟳</button>
    </div>
    <span class="title" id="title">Web game</span>
    <span class="source" id="source"></span>
    <span class="spacer"></span>
    <div class="vol">
      <button id="mute" title="Mute">🔊</button>
      <input id="level" type="range" min="0" max="100" step="1" value="70" aria-label="Volume">
    </div>
    <button id="copy" title="Copy page URL" aria-label="Copy page URL">⧉</button>
    <button id="full" title="Fullscreen (F11)">⛶</button>
    <button id="open" title="Open on the portal">↗</button>
    <button id="close" title="Close">✕</button>
  </div>
  <div id="stage">
    <div class="loading" id="loading">Loading…</div>
    <div class="failure" id="failure" hidden>
      <div class="failure-card">
        <p class="failure-title">This game could not be loaded.</p>
        <p class="failure-detail" id="failure-detail"></p>
        <div class="failure-actions">
          <button id="retry">Retry</button>
          <button id="failure-open">Open on portal</button>
          <button id="failure-copy">Copy URL</button>
        </div>
      </div>
    </div>
  </div>
<script>
  const params = new URLSearchParams(location.search);
  const source = params.get("source") || "web";
  const title = params.get("title") || "Web game";
  const playUrl = params.get("play") || "";
  const pageUrl = params.get("page") || "";
  const fallbackVolume = Number(params.get("volume"));
  const KEY = "gi.volume." + source;

  const byId = (id) => document.getElementById(id);
  const titleEl = byId("title");
  const sourceEl = byId("source");
  const level = byId("level");
  const mute = byId("mute");
  const loading = byId("loading");
  const failure = byId("failure");
  const failureDetail = byId("failure-detail");
  const back = byId("back");
  const forwardButton = byId("forward");
  const reloadButton = byId("reload");
  const copy = byId("copy");
  const openButton = byId("open");
  const failureOpen = byId("failure-open");
  const failureCopy = byId("failure-copy");

  titleEl.textContent = title;
  sourceEl.textContent = source;
  document.title = title + " — " + source;

  let volume;
  try {
    const raw = localStorage.getItem(KEY);
    const stored = raw === null ? NaN : Number(raw);
    volume = Number.isFinite(stored) && stored >= 0 && stored <= 1 ? stored : NaN;
  } catch {
    volume = NaN;
  }
  if (!Number.isFinite(volume)) volume = Number.isFinite(fallbackVolume) ? fallbackVolume : 0.7;

  // A player-pref default volume (main process, query param) wins over the
  // shell-local slider memory for this open; applyVolume() then re-stores it.
  const prefVolume = Number(params.get("defaultVolume"));
  if (Number.isFinite(prefVolume)) volume = Math.min(1, Math.max(0, prefVolume));

  const view = document.createElement("webview");
  view.setAttribute("id", "game");
  view.setAttribute("allowpopups", "");
  view.setAttribute("partition", "persist:webgames-" + source);
  view.setAttribute("src", playUrl);
  byId("stage").appendChild(view);

  const volumeScript = ${volumeScript.toString()};

  function applyVolume() {
    // Storage and webview audio APIs may be unavailable in a sandboxed page;
    // every one of these is best-effort and must not break the control bar.
    try { localStorage.setItem(KEY, String(volume)); } catch {
      // private mode / storage disabled
    }
    level.value = String(Math.round(volume * 100));
    mute.textContent = volume > 0 ? "🔊" : "🔇";
    try { view.setAudioMuted(volume === 0); } catch {
      // webview API not present yet
    }
    try {
      // Idempotent: the injected function re-applies the new level.
      view.executeJavaScript(volumeScript(volume)).catch(() => {
        // the page navigated before the script ran
      });
    } catch {
      // webview not ready yet
    }
  }

  function updateNav() {
    try { back.disabled = !view.canGoBack(); } catch { back.disabled = true; }
    try { forwardButton.disabled = !view.canGoForward(); } catch { forwardButton.disabled = true; }
  }

  function showFailure(detail) {
    failureDetail.textContent = detail || "";
    failure.hidden = false;
    loading.classList.add("done");
    updateNav();
  }

  function hideFailure() {
    failure.hidden = true;
  }

  // Main-process guest guards (crash/unresponsive/download) drive the same
  // failure panel through executeJavaScript on this host page.
  window.__giShowFailure = showFailure;
  window.__giHideFailure = hideFailure;

  // Clipboard access can be refused on a file:// document; the textarea +
  // execCommand path is the fallback rather than silently doing nothing.
  async function copyText(value) {
    if (!value) return false;
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // fall through to the legacy path
    }
    try {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "-1000px";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      area.setSelectionRange(0, value.length);
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function flash(button, label) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    const original = button.dataset.label;
    button.textContent = label;
    setTimeout(() => {
      if (button.textContent === label) button.textContent = original;
    }, 1200);
  }

  function copyPageUrl(button) {
    copyText(pageUrl || playUrl).then((ok) => {
      if (ok) flash(button, "✓");
    });
  }

  function retryGame() {
    hideFailure();
    loading.textContent = "Loading…";
    loading.classList.remove("done");
    try {
      view.reload();
    } catch {
      try { view.setAttribute("src", playUrl); } catch {
        // The stage was torn down; nothing left to reload.
      }
    }
  }

  view.addEventListener("dom-ready", () => {
    hideFailure();
    loading.classList.add("done");
    applyVolume();
    updateNav();
  });
  view.addEventListener("did-fail-load", (event) => {
    if (event.isMainFrame === false) return;
    if (event.errorCode === -3) return; // ABORTED: a navigation superseded this one.
    showFailure(event.errorDescription || "The page did not load.");
  });
  view.addEventListener("did-navigate", updateNav);
  view.addEventListener("did-navigate-in-page", updateNav);
  view.addEventListener("did-stop-loading", updateNav);

  level.addEventListener("input", () => {
    volume = Number(level.value) / 100;
    applyVolume();
  });
  mute.addEventListener("click", () => {
    volume = volume > 0 ? 0 : 0.7;
    applyVolume();
  });
  back.addEventListener("click", () => {
    try { if (view.canGoBack()) view.goBack(); } catch {
      // navigation not available yet
    }
  });
  forwardButton.addEventListener("click", () => {
    try { if (view.canGoForward()) view.goForward(); } catch {
      // navigation not available yet
    }
  });
  reloadButton.addEventListener("click", retryGame);
  copy.addEventListener("click", () => copyPageUrl(copy));
  document.getElementById("full").addEventListener("click", () => {
    // Prefer the host window's real fullscreen (44px bar stays out of the
    // game) via the preload bridge; the document fullscreen API is the
    // fallback when no bridge is present.
    const fallback = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen();
    };
    try {
      if (typeof window.giPlayer?.fullscreen === "function") {
        window.giPlayer.fullscreen();
        return;
      }
      if (typeof window.__giBridge?.invoke === "function") {
        Promise.resolve(window.__giBridge.invoke("webgame_player_fullscreen", {})).catch(fallback);
        return;
      }
    } catch {
      // fall through to the document API
    }
    fallback();
  });
  openButton.addEventListener("click", () => {
    if (pageUrl) window.open(pageUrl, "_blank");
  });
  byId("close").addEventListener("click", () => window.close());
  byId("retry").addEventListener("click", retryGame);
  failureOpen.addEventListener("click", () => {
    if (pageUrl) window.open(pageUrl, "_blank");
  });
  failureCopy.addEventListener("click", () => copyPageUrl(failureCopy));
  document.addEventListener("keydown", (event) => {
    if (event.key === "F11") {
      event.preventDefault();
      document.getElementById("full").click();
    }
  });

  // Actions that need a URL are disabled, not silently inert.
  openButton.disabled = !pageUrl;
  failureOpen.disabled = !pageUrl;
  copy.disabled = !pageUrl && !playUrl;
  failureCopy.disabled = !pageUrl && !playUrl;

  updateNav();
  applyVolume();
</script>
</body>
</html>`;
}
