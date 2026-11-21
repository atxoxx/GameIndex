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
};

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
  window[KEY] = LEVEL;

  const applyMedia = (media) => {
    try {
      media.volume = LEVEL;
      media.muted = LEVEL === 0;
    } catch {
      // Some pages expose read-only media elements; volume is best-effort.
    }
  };

  if (!window[HOOK]) {
    window[HOOK] = true;
    window[CTX] = new Set();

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

    const connect = AudioNode.prototype.connect;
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
  :root { color-scheme: dark; }
  html, body { height: 100%; margin: 0; background: #000; color: #e8e8ee;
    font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { display: flex; flex-direction: column; }
  .bar { display: flex; align-items: center; gap: 12px; height: 44px; flex: 0 0 44px;
    padding: 0 12px; background: #14141a; border-bottom: 1px solid #26262f; user-select: none; }
  .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .source { color: #9a9aad; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
  .spacer { flex: 1; }
  .vol { display: flex; align-items: center; gap: 8px; }
  input[type=range] { width: 120px; accent-color: #7c5cff; }
  button { height: 28px; min-width: 28px; padding: 0 8px; border-radius: 6px;
    border: 1px solid #33333f; background: #1c1c24; color: inherit; cursor: pointer; font: inherit; }
  button:hover { background: #262633; }
  #stage { position: relative; flex: 1; min-height: 0; display: flex; }
  #stage webview { flex: 1; width: 100%; min-height: 0; border: 0; background: #000; }
  .loading { position: absolute; inset: 0; display: flex; align-items: center;
    justify-content: center; color: #8b8b9c; pointer-events: none; transition: opacity .2s; }
  .loading.done { opacity: 0; }
</style>
</head>
<body>
  <div class="bar">
    <span class="title" id="title">Web game</span>
    <span class="source" id="source"></span>
    <span class="spacer"></span>
    <div class="vol">
      <button id="mute" title="Mute">🔊</button>
      <input id="level" type="range" min="0" max="100" step="1" value="70" aria-label="Volume">
    </div>
    <button id="full" title="Fullscreen (F11)">⛶</button>
    <button id="open" title="Open on the portal">↗</button>
    <button id="close" title="Close">✕</button>
  </div>
  <div id="stage">
    <div class="loading" id="loading">Loading…</div>
  </div>
<script>
  const params = new URLSearchParams(location.search);
  const source = params.get("source") || "web";
  const title = params.get("title") || "Web game";
  const playUrl = params.get("play") || "";
  const pageUrl = params.get("page") || "";
  const fallbackVolume = Number(params.get("volume"));
  const KEY = "gi.volume." + source;

  const titleEl = document.getElementById("title");
  const sourceEl = document.getElementById("source");
  const level = document.getElementById("level");
  const mute = document.getElementById("mute");
  const loading = document.getElementById("loading");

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

  const view = document.createElement("webview");
  view.setAttribute("id", "game");
  view.setAttribute("allowpopups", "");
  view.setAttribute("partition", "persist:webgames-" + source);
  view.setAttribute("src", playUrl);
  document.getElementById("stage").appendChild(view);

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

  view.addEventListener("dom-ready", () => {
    loading.classList.add("done");
    applyVolume();
  });
  view.addEventListener("did-fail-load", () => {
    loading.textContent = "This game could not be loaded.";
    loading.classList.remove("done");
  });

  level.addEventListener("input", () => {
    volume = Number(level.value) / 100;
    applyVolume();
  });
  mute.addEventListener("click", () => {
    volume = volume > 0 ? 0 : 0.7;
    applyVolume();
  });
  document.getElementById("full").addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  });
  document.getElementById("open").addEventListener("click", () => {
    if (pageUrl) window.open(pageUrl, "_blank");
  });
  document.getElementById("close").addEventListener("click", () => window.close());
  document.addEventListener("keydown", (event) => {
    if (event.key === "F11") {
      event.preventDefault();
      document.getElementById("full").click();
    }
  });

  applyVolume();
</script>
</body>
</html>`;
}
