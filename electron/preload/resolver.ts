/**
 * Isolated preload for the GameIndex Browser resolver.
 *
 * This script owns the injected chrome and capture tray. It never exposes IPC
 * or Node objects to the remote page's main world.
 */
import { ipcRenderer, webFrame } from "electron";
import type {
  ResolverBrowserState,
  ResolverCaptureView,
} from "../../shared/resolver";

const invoke = (cmd: string, args?: unknown): Promise<unknown> =>
  ipcRenderer.invoke("gi:invoke", { cmd, args }).catch((error: unknown) => {
    console.error(`[resolver-ui] ${cmd} failed:`, error);
    return null;
  });

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatBytes(bytes: number | null): string {
  if (bytes == null || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

function icon(path: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

const ICONS = {
  back: icon('<path d="m15 18-6-6 6-6"/>'),
  forward: icon('<path d="m9 18 6-6-6-6"/>'),
  reload: icon('<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>'),
  external: icon('<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="m15 3 6 6-6 6"/><path d="M9 9h12v12" transform="translate(-3 -3) scale(.8)"/>'),
  tray: icon('<path d="M4 5h16v14H4z"/><path d="M15 5v14"/>'),
  folder: icon('<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  close: icon('<path d="m6 6 12 12M18 6 6 18"/>'),
  download: icon('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>'),
  retry: icon('<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>'),
  minimize: icon('<path d="M5 12h14"/>'),
  maximize: icon('<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"/>'),
};

let state: ResolverBrowserState | null = null;
let uiShadowRoot: ShadowRoot | null = null;
let trayOpen = true;
let confirmingId: string | null = null;
let notice: string | null = null;

function captureRows(captures: ResolverCaptureView[]): ResolverCaptureView[] {
  return captures.filter(
    (capture) => !capture.groupId || capture.groupId === capture.id,
  );
}

function captureProgress(capture: ResolverCaptureView): number {
  const total = capture.totalBytes ?? 0;
  if (capture.state === "staging" && total > 0) {
    return Math.min(100, (capture.receivedBytes / total) * 100);
  }
  return capture.state === "importing" ? 100 : 0;
}

function captureMeta(capture: ResolverCaptureView): string {
  const total = capture.totalBytes ?? 0;
  const size =
    capture.state === "staging"
      ? `${formatBytes(capture.receivedBytes)}${total ? ` / ${formatBytes(total)}` : ""}`
      : formatBytes(capture.totalBytes);
  const speedBytesPerSecond = capture.speedBytesPerSecond ?? 0;
  const speed =
    capture.state === "staging" && speedBytesPerSecond > 0
      ? `${formatBytes(speedBytesPerSecond)}/s`
      : "";
  return [
    capture.host,
    size,
    capture.partCount ? `${capture.partCount} parts` : "",
    speed,
  ]
    .filter(Boolean)
    .join(" · ");
}

function captureActions(capture: ResolverCaptureView): {
  canConfirm: boolean;
  canRetry: boolean;
  canReveal: boolean;
} {
  return {
    canConfirm:
      capture.state === "available" ||
      capture.state === "completed",
    canRetry: capture.state === "failed" && capture.retryable,
    canReveal: capture.state === "imported",
  };
}

function renderCapture(capture: ResolverCaptureView): string {
  const confirming = confirmingId === capture.id;
  const indeterminate = capture.state === "staging" && !capture.totalBytes;
  const { canConfirm, canRetry, canReveal } = captureActions(capture);

  return `
    <article class="capture" data-id="${escapeHtml(capture.id)}">
      <div class="capture-top">
        <span class="badge">${escapeHtml(capture.kind)}</span>
        <span class="state">${escapeHtml(capture.state)}</span>
        <button class="icon dismiss" data-action="dismiss" title="Dismiss" aria-label="Dismiss ${escapeHtml(capture.filename)}">${ICONS.close}</button>
      </div>
      <div class="filename" title="${escapeHtml(capture.filename)}">${escapeHtml(capture.filename)}</div>
      <div class="meta">${escapeHtml(captureMeta(capture))}</div>
      <div class="progress${capture.state === "staging" ? indeterminate ? " indeterminate" : "" : " hidden"}"><span style="width:${captureProgress(capture)}%"></span></div>
      <div class="error"${capture.error ? "" : " hidden"}>${escapeHtml(capture.error ?? "")}</div>
      <div class="warning"${confirming ? "" : " hidden"}>
        <strong>Download this file into GameIndex?</strong>
        <span>${escapeHtml(capture.filename)} from ${escapeHtml(capture.host)}</span>
        <div class="warning-actions">
          <button class="secondary" data-action="cancel-confirm">Cancel</button>
          <button class="primary" data-action="confirm">Confirm download</button>
        </div>
      </div>
      <div class="actions"${confirming ? " hidden" : ""}>
        <button class="primary" data-action="ask-confirm"${canConfirm ? "" : " hidden"}>${ICONS.download}<span>Download</span></button>
        <button class="secondary" data-action="retry"${canRetry ? "" : " hidden"}>${ICONS.retry}<span>Retry</span></button>
        <button class="secondary" data-action="reveal"${canReveal ? "" : " hidden"}>${ICONS.folder}<span>Show in folder</span></button>
      </div>
    </article>`;
}

const captureElements = new Map<string, HTMLElement>();
let renderedCaptures = new WeakMap<HTMLElement, string>();

function captureRenderKey(capture: ResolverCaptureView): string {
  return JSON.stringify([
    capture.id,
    capture.kind,
    capture.state,
    capture.filename,
    capture.host,
    capture.receivedBytes,
    capture.totalBytes,
    capture.partCount,
    capture.error,
    capture.retryable,
    capture.speedBytesPerSecond,
    confirmingId === capture.id,
  ]);
}

function createCaptureRow(capture: ResolverCaptureView): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = renderCapture(capture);
  const row = template.content.firstElementChild;
  if (!(row instanceof HTMLElement)) throw new Error("Capture row failed to render");
  renderedCaptures.set(row, captureRenderKey(capture));
  return row;
}

function updateCaptureRow(row: HTMLElement, capture: ResolverCaptureView): void {
  const key = captureRenderKey(capture);
  if (renderedCaptures.get(row) === key) return;

  const confirming = confirmingId === capture.id;
  const { canConfirm, canRetry, canReveal } = captureActions(capture);
  const dismiss = row.querySelector<HTMLButtonElement>(".dismiss")!;
  const progress = row.querySelector<HTMLElement>(".progress")!;
  const error = row.querySelector<HTMLElement>(".error")!;
  const warning = row.querySelector<HTMLElement>(".warning")!;
  const actions = row.querySelector<HTMLElement>(".actions")!;

  row.querySelector<HTMLElement>(".badge")!.textContent = capture.kind;
  row.querySelector<HTMLElement>(".state")!.textContent = capture.state;
  dismiss.setAttribute("aria-label", `Dismiss ${capture.filename}`);
  const filename = row.querySelector<HTMLElement>(".filename")!;
  filename.textContent = capture.filename;
  filename.title = capture.filename;
  row.querySelector<HTMLElement>(".meta")!.textContent = captureMeta(capture);
  progress.hidden = capture.state !== "staging";
  progress.classList.toggle(
    "indeterminate",
    capture.state === "staging" && !capture.totalBytes,
  );
  progress.querySelector<HTMLElement>("span")!.style.width = `${captureProgress(capture)}%`;
  error.hidden = !capture.error;
  error.textContent = capture.error ?? "";
  warning.hidden = !confirming;
  warning.querySelector<HTMLElement>("span")!.textContent =
    `${capture.filename} from ${capture.host}`;
  actions.hidden = confirming;
  row.querySelector<HTMLButtonElement>('[data-action="ask-confirm"]')!.hidden =
    confirming || !canConfirm;
  row.querySelector<HTMLButtonElement>('[data-action="retry"]')!.hidden =
    confirming || !canRetry;
  row.querySelector<HTMLButtonElement>('[data-action="reveal"]')!.hidden =
    confirming || !canReveal;
  renderedCaptures.set(row, key);
}

function renderCaptures(captures: ResolverCaptureView[]): void {
  const list = uiShadowRoot?.querySelector<HTMLElement>(".capture-list");
  if (!list) return;
  const scrollTop = list.scrollTop;
  const ids = new Set(captures.map((capture) => capture.id));

  for (const [id, row] of captureElements) {
    if (ids.has(id)) continue;
    row.remove();
    captureElements.delete(id);
  }

  let next = list.firstElementChild;
  for (const capture of captures) {
    let row = captureElements.get(capture.id);
    if (!row) {
      row = createCaptureRow(capture);
      captureElements.set(capture.id, row);
    }
    updateCaptureRow(row, capture);
    if (row !== next) list.insertBefore(row, next);
    next = row.nextElementSibling;
  }

  const empty = list.querySelector<HTMLElement>(".empty")!;
  empty.hidden = captures.length > 0;
  if (list.lastElementChild !== empty) list.append(empty);
  list.scrollTop = scrollTop;
}

function mountShell(): void {
  const shadow = uiShadowRoot;
  if (!shadow || !state || shadow.querySelector(".shell")) return;

  const host = document.createElement("div");
  host.className = "shell";
  const navButtons = `
    <button class="icon nav" data-nav="back" title="Back" ${state.canGoBack ? "" : "disabled"}>${ICONS.back}</button>
    <button class="icon nav" data-nav="forward" title="Forward" ${state.canGoForward ? "" : "disabled"}>${ICONS.forward}</button>
    <button class="icon nav" data-nav="reload" title="Reload">${ICONS.reload}</button>`;
  const windowButtons =
    navigator.platform.toLowerCase().includes("mac")
      ? ""
      : `<button class="icon window" data-window="minimize" title="Minimize">${ICONS.minimize}</button>
         <button class="icon window" data-window="maximize" title="Maximize">${ICONS.maximize}</button>
         <button class="icon window" data-window="close" title="Close">${ICONS.close}</button>`;
  host.innerHTML = `
    <style>${STYLES}</style>
    <header class="topbar">
      ${navButtons}
      <div class="address">
        <span class="security ${state.url.startsWith("https:") ? "secure" : ""}">${state.url.startsWith("https:") ? "🔒" : "⚠"}</span>
        <input aria-label="Address" value="${escapeHtml(state.url)}" spellcheck="false" />
      </div>
      <button class="icon" data-action="external" title="Open in external browser">${ICONS.external}</button>
      <button class="icon tray-toggle" data-action="toggle-tray" title="Toggle capture tray">${ICONS.tray}<span>0</span></button>
      ${windowButtons}
    </header>
    <aside class="tray ${trayOpen ? "open" : ""}">
      <div class="tray-head">
        <div><strong>Downloads</strong><span>0 captured</span></div>
        <button class="icon" data-action="toggle-tray" title="Hide tray">${ICONS.close}</button>
      </div>
      <button class="capture-current" data-action="capture-current">${ICONS.download}<span>Capture current URL</span></button>
      <button class="folder" data-action="folder">${ICONS.folder}<span>${escapeHtml(state.savePath)}</span></button>
      <div class="notice" hidden></div>
      <div class="capture-list">
        <div class="empty">Downloaded files and download links will appear here.</div>
      </div>
    </aside>`;
  shadow.append(host);
}

function render(): void {
  const shadow = uiShadowRoot;
  if (!shadow || !state) return;
  mountShell();
  const host = shadow.querySelector<HTMLElement>(".shell")!;
  const captures = captureRows(state.captures);
  const secure = state.url.startsWith("https:");
  const security = host.querySelector<HTMLElement>(".security")!;
  const address = host.querySelector<HTMLInputElement>(".address input")!;

  host.querySelector<HTMLButtonElement>('[data-nav="back"]')!.disabled =
    !state.canGoBack;
  host.querySelector<HTMLButtonElement>('[data-nav="forward"]')!.disabled =
    !state.canGoForward;
  security.classList.toggle("secure", secure);
  security.textContent = secure ? "🔒" : "⚠";
  if (shadow.activeElement !== address) address.value = state.url;
  host.querySelector<HTMLElement>(".tray-toggle span")!.textContent =
    String(captures.length);
  host.querySelector<HTMLElement>(".tray")!.classList.toggle("open", trayOpen);
  host.querySelector<HTMLElement>(".tray-head span")!.textContent =
    `${captures.length} captured`;
  const folder = host.querySelector<HTMLElement>(".folder span")!;
  folder.textContent = state.savePath;
  folder.parentElement!.title = state.savePath;
  const noticeElement = host.querySelector<HTMLElement>(".notice")!;
  noticeElement.hidden = !notice;
  noticeElement.textContent = notice ?? "";
  renderCaptures(captures);
}

/* eslint-disable gameindex/no-hardcoded-colors -- isolated native browser chrome */
const STYLES = `
:host{all:initial}
*{box-sizing:border-box}
[hidden]{display:none!important}
.shell{font-family:'Plus Jakarta Sans','Segoe UI',sans-serif;color:#f3f5fa;font-size:13px}
.topbar{position:fixed;z-index:2147483647;top:0;left:0;right:0;height:48px;display:flex;align-items:center;gap:6px;padding:0 10px;background:#0e1017;border-bottom:1px solid rgba(243,245,250,.12);box-shadow:0 4px 18px rgba(0,0,0,.25);pointer-events:auto}
button,input{font:inherit}
button{cursor:pointer}
.icon{width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;border-radius:7px;background:transparent;color:#aeb7ca;padding:0;flex:0 0 auto}
.icon:hover{background:#1b1f2e;color:#fff}
.icon:disabled{opacity:.35;cursor:default}
.icon svg{width:16px;height:16px}
.window{margin-left:2px}
.address{height:32px;flex:1;min-width:80px;display:flex;align-items:center;gap:7px;padding:0 10px;border:1px solid rgba(243,245,250,.12);border-radius:8px;background:#08090c}
.security{font-size:12px;color:#f5b942}.security.secure{color:#6ee7b7}
.address input{width:100%;border:0;outline:0;background:transparent;color:#f3f5fa;font-size:12px}
.tray-toggle{position:relative}.tray-toggle span{position:absolute;right:-2px;top:-3px;min-width:14px;height:14px;padding:0 3px;border-radius:7px;background:#635bff;color:#fff;font-size:9px;line-height:14px;font-weight:800}
.tray{position:fixed;z-index:2147483646;top:48px;left:0;bottom:0;width:340px;max-width:92vw;display:flex;flex-direction:column;background:#0e1017;border-right:1px solid rgba(243,245,250,.12);box-shadow:8px 0 24px rgba(0,0,0,.22);transform:translateX(-100%);transition:transform .18s ease;pointer-events:auto}
.tray.open{transform:translateX(0)}
.tray-head{display:flex;align-items:center;justify-content:space-between;padding:14px 14px 10px}
.tray-head strong{display:block;font-size:14px}.tray-head span{display:block;color:#8e98b0;font-size:10px;margin-top:2px}
.folder,.capture-current{display:flex;align-items:center;gap:8px;margin:0 12px 10px;padding:9px 10px;border:1px solid rgba(243,245,250,.12);border-radius:8px;background:#141722;color:#c8cede;text-align:left}
.folder svg,.capture-current svg{width:15px;height:15px;flex:0 0 auto;color:#a9a4ff}.folder span,.capture-current span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}
.notice{margin:0 12px 10px;padding:8px 10px;border-radius:7px;background:rgba(245,185,66,.1);color:#f5cd7a;font-size:11px}
.capture-list{flex:1;overflow:auto;padding:0 12px 14px;display:flex;flex-direction:column;gap:9px}
.empty{padding:26px 14px;text-align:center;color:#8e98b0;font-size:12px;line-height:1.6}
.capture{padding:11px;border:1px solid rgba(243,245,250,.12);border-radius:10px;background:#141722}
.capture-top{display:flex;align-items:center;gap:7px}.badge{padding:2px 6px;border-radius:5px;background:rgba(99,91,255,.16);color:#c7c4ff;font-size:9px;font-weight:800;text-transform:uppercase}.state{margin-left:auto;color:#8e98b0;font-size:10px}.dismiss{width:22px;height:22px}.dismiss svg{width:12px;height:12px}
.filename{margin-top:8px;font-weight:700;font-size:12px;overflow-wrap:anywhere}.meta{margin-top:4px;color:#8e98b0;font-size:10px;overflow-wrap:anywhere}
.progress{height:4px;margin-top:9px;border-radius:3px;background:#08090c;overflow:hidden}.progress span{display:block;height:100%;background:#635bff;transition:width .15s linear}
.progress.indeterminate span{width:35%;animation:resolver-indeterminate 1.15s ease-in-out infinite alternate}
@keyframes resolver-indeterminate{from{transform:translateX(-100%)}to{transform:translateX(290%)}}
.error{margin-top:8px;color:#fda4af;font-size:10px;overflow-wrap:anywhere}
.actions{display:flex;gap:7px;margin-top:10px}.actions button,.warning-actions button{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid transparent;border-radius:7px;padding:7px 9px;font-size:10px;font-weight:800}.actions svg{width:13px;height:13px}.primary{background:#635bff;color:#fff}.secondary{background:#1b1f2e;color:#c8cede;border-color:rgba(243,245,250,.12)!important}
.warning{margin-top:10px;padding:9px;border:1px solid rgba(245,185,66,.35);border-radius:8px;background:rgba(245,185,66,.08)}.warning strong{display:block;color:#f5cd7a;font-size:11px}.warning span{display:block;margin-top:4px;color:#c8cede;font-size:10px;overflow-wrap:anywhere}.warning-actions{display:flex;justify-content:flex-end;gap:7px;margin-top:9px}
`;
/* eslint-enable gameindex/no-hardcoded-colors */

function mount(): void {
  if (document.getElementById("gameindex-resolver-ui")) return;
  webFrame.insertCSS("html{scroll-padding-top:48px}body{margin-top:48px!important}");
  const root = document.createElement("div");
  root.id = "gameindex-resolver-ui";
  root.style.cssText =
    "position:fixed;z-index:2147483647;inset:0;pointer-events:none;";
  document.documentElement.append(root);
  const shadowRoot = root.attachShadow({ mode: "closed" });
  uiShadowRoot = shadowRoot;
  captureElements.clear();
  renderedCaptures = new WeakMap();

  shadowRoot.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const button = target.closest<HTMLElement>("[data-action],[data-nav],[data-window]");
    if (!button) return;
    const capture = button.closest<HTMLElement>(".capture");
    const id = capture?.dataset.id;

    if (button.dataset.nav === "back") history.back();
    else if (button.dataset.nav === "forward") history.forward();
    else if (button.dataset.nav === "reload") location.reload();
    else if (button.dataset.window) {
      void ipcRenderer.invoke("gi:window-op", {
        method: button.dataset.window,
        args: [],
      });
    } else if (button.dataset.action === "toggle-tray") {
      trayOpen = !trayOpen;
      render();
    } else if (button.dataset.action === "external" && state) {
      void ipcRenderer.invoke("gi:shell", {
        kind: "openUrl",
        target: state.url,
      });
    } else if (button.dataset.action === "capture-current" && state) {
      void invoke("resolver_request_capture", {
        url: state.url,
        assumeDownload: true,
      }).then(() => refresh());
    } else if (button.dataset.action === "folder") {
      void invoke("resolver_set_save_path", {}).then(() => refresh());
    } else if (button.dataset.action === "reveal" && state) {
      void invoke("open_folder", { path: state.savePath });
    } else if (button.dataset.action === "ask-confirm" && id) {
      confirmingId = id;
      render();
    } else if (button.dataset.action === "cancel-confirm") {
      confirmingId = null;
      render();
    } else if (button.dataset.action === "confirm" && id) {
      confirmingId = null;
      void invoke("resolver_confirm_capture", { captureId: id }).then(() => refresh());
    } else if (button.dataset.action === "dismiss" && id) {
      void invoke("resolver_dismiss_capture", { captureId: id }).then(() => refresh());
    } else if (button.dataset.action === "retry" && id) {
      void invoke("resolver_retry_capture", { captureId: id }).then(() => refresh());
    }
  });

  shadowRoot.addEventListener("keydown", (event) => {
    const keyEvent = event as KeyboardEvent;
    const target = keyEvent.target as HTMLInputElement | null;
    if (!target || target.tagName !== "INPUT" || keyEvent.key !== "Enter") return;
    const url = target.value.trim();
    if (!url) return;
    void invoke("resolver_navigate", {
      url: /^https?:\/\//i.test(url) ? url : `https://${url}`,
    });
  });

  ipcRenderer.on(
    "gi:event",
    (_event, message: { event?: string; payload?: unknown }) => {
      if (message?.event === "resolver-state-changed") {
        state = message.payload as ResolverBrowserState;
        render();
      } else if (message?.event === "resolver-error") {
        notice = String(message.payload ?? "Browser action failed");
        render();
      }
    },
  );

  void refresh();
  scanLinks();
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleScan = () => {
    if (!root.isConnected) document.documentElement.append(root);
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(scanLinks, 500);
  };
  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["href", "download"],
  });
  const onDownloadClick = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const link = event.composedPath().find(
      (node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement,
    );
    const url = link ? downloadableLinkUrl(link) : null;
    if (!link || !url) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void invoke("resolver_request_capture", {
      url,
      filename: link.download || link.textContent?.trim() || undefined,
      assumeDownload: link.hasAttribute("download"),
    });
  };
  document.addEventListener("click", onDownloadClick, true);
  window.addEventListener("pagehide", () => {
    document.removeEventListener("click", onDownloadClick, true);
    observer.disconnect();
    if (scanTimer) clearTimeout(scanTimer);
    captureElements.clear();
    renderedCaptures = new WeakMap();
    root.remove();
  }, { once: true });
}

async function refresh(): Promise<void> {
  const next = await invoke("resolver_get_state");
  if (next) {
    state = next as ResolverBrowserState;
    render();
  }
}

const seenLinks = new WeakMap<HTMLAnchorElement, string>();
function downloadableLinkUrl(link: HTMLAnchorElement): string | null {
  try {
    const url = new URL(link.href, location.href).href;
    if (!/^(?:https?|magnet):/i.test(url)) return null;
    const downloadable =
      link.hasAttribute("download") ||
      /^magnet:/i.test(url) ||
      /\.(?:torrent|zip|rar|7z|iso|exe|msi|bin|tar|gz|xz|zst|tgz|apk|nsp|nsz|xci|cia|rvz|chd|cso|wbfs|wad|img)(?:[?#]|$)/i.test(
        url,
      );
    return downloadable ? url : null;
  } catch {
    return null;
  }
}

/** Passive registrations per scan; clicks/context-menu/native stay uncapped. */
const MAX_PASSIVE_LINKS_PER_SCAN = 50;

function scanLinks(): void {
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
  let registered = 0;
  for (const link of links.slice(0, 300)) {
    if (registered >= MAX_PASSIVE_LINKS_PER_SCAN) break;
    // Never harvest the resolver's own chrome (its anchors live in the
    // closed shadow root, but guard the light-DOM host subtree too).
    if (link.closest("#gameindex-resolver-ui")) continue;
    const url = downloadableLinkUrl(link);
    if (!url) continue;
    const filename = link.download || link.textContent?.trim() || undefined;
    const signature = JSON.stringify([url, filename ?? null]);
    if (seenLinks.get(link) === signature) continue;
    seenLinks.set(link, signature);
    registered++;
    void invoke("resolver_register_link", { url, filename });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mount, { once: true });
} else {
  mount();
}
