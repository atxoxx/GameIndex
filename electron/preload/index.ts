/**
 * Electron preload: the only place the renderer's privileged capabilities are
 * declared.
 *
 * The exposed `window.__giBridge` object is what the `src/shims/tauri-*.ts`
 * modules consume. `__TAURI__` / `__TAURI_INTERNALS__` are also published as
 * inert markers because a number of feature gates in the UI still check
 * `"__TAURI__" in window` to decide whether native commands exist.
 */
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import type { DropState, GiBridge } from "../../src/shims/bridge";

interface WindowInfo {
  label: string;
  id: number;
}

function readWindowInfo(): WindowInfo {
  try {
    // `loadRenderer` already passes the window kind as a query param, so the
    // label is available without a synchronous IPC round-trip on the critical
    // path of every window. Keep the fallback cheap.
    const params = new URLSearchParams(window.location.search);
    return { label: params.get("window") ?? "main", id: 0 };
  } catch {
    return { label: "main", id: 0 };
  }
}

/** Strip Electron's IPC wrapper so renderers see the backend's own message. */
function cleanError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*/, "")
    .replace(/^Error:\s*/, "");
  return new Error(cleaned || "backend command failed");
}

const invokeRaw = (cmd: string, args?: unknown): Promise<unknown> =>
  ipcRenderer.invoke("gi:invoke", { cmd, args }).catch((error: unknown) => {
    throw cleanError(error);
  });

/**
 * The packaged renderer is a file:// page. YouTube needs the player wrapper to
 * live on an http origin, and the port is only known to the main process, so
 * read it once before the page scripts run. A missing handler (web/dev shell,
 * failed start) degrades to null and direct embedding.
 */
function readYoutubeEmbedOrigin(): string | null {
  try {
    const value = ipcRenderer.sendSync("gi:youtube-embed-origin") as unknown;
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

let dragDepth = 0;

/**
 * One IPC listener for every renderer subscription.
 *
 * Attaching a fresh `ipcRenderer.on("gi:event")` per `listen()` call tripped
 * Node's MaxListeners warning (the UI legitimately subscribes to a dozen
 * events). Fanning out from a single listener keeps the count at one and lets
 * handlers be added/removed without touching the Electron emitter.
 */
type EventHandler = (payload: unknown) => void;
const eventHandlers = new Map<string, Set<EventHandler>>();
let eventDispatcherInstalled = false;

// Memory purge from the main process (`lib/memoryPurge.ts`): the preload is the
// only place with `webFrame`, so Blink's decoded image / script / CSS caches are
// dropped from here. Static listener — no renderer code has to opt in, and it
// also covers pages (splash, popouts) that never subscribe to events.
ipcRenderer.on(
  "gi:event",
  (_event: Electron.IpcRendererEvent, message: { event?: string } | undefined) => {
    if (message?.event !== "gi:purge-memory") return;
    try {
      webFrame.clearCache();
    } catch {
      /* nothing to free / unsupported */
    }
  },
);

function ensureEventDispatcher(): void {
  if (eventDispatcherInstalled) return;
  eventDispatcherInstalled = true;
  ipcRenderer.on(
    "gi:event",
    (_event: Electron.IpcRendererEvent, message: { event: string; payload: unknown }) => {
      const name = message?.event;
      if (!name) return;
      for (const handler of eventHandlers.get(name) ?? []) {
        try {
          handler(message.payload);
        } catch (error) {
          console.error(`[bridge] event handler for "${name}" failed:`, error);
        }
      }
    },
  );
}

function installDragDrop(handler: (state: DropState) => void): () => void {
  const pathsOf = (event: DragEvent): string[] => {
    const files = Array.from(event.dataTransfer?.files ?? []);
    return files
      .map((file) => {
        try {
          return webUtils.getPathForFile(file);
        } catch {
          return "";
        }
      })
      .filter((value): value is string => value.length > 0);
  };

  const onDragEnter = (event: DragEvent) => {
    event.preventDefault();
    dragDepth += 1;
    if (dragDepth === 1) handler({ type: "enter", paths: pathsOf(event) });
  };
  const onDragOver = (event: DragEvent) => {
    event.preventDefault();
    handler({ type: "over", paths: pathsOf(event) });
  };
  const onDragLeave = (event: DragEvent) => {
    event.preventDefault();
    dragDepth -= 1;
    if (dragDepth <= 0) {
      dragDepth = 0;
      handler({ type: "leave", paths: [] });
    }
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    dragDepth = 0;
    handler({ type: "drop", paths: pathsOf(event) });
  };

  window.addEventListener("dragenter", onDragEnter, true);
  window.addEventListener("dragover", onDragOver, true);
  window.addEventListener("dragleave", onDragLeave, true);
  window.addEventListener("drop", onDrop, true);

  return () => {
    window.removeEventListener("dragenter", onDragEnter, true);
    window.removeEventListener("dragover", onDragOver, true);
    window.removeEventListener("dragleave", onDragLeave, true);
    window.removeEventListener("drop", onDrop, true);
  };
}

const bridge: GiBridge = {
  isElectron: true,
  windowInfo: readWindowInfo(),
  youtubeEmbedOrigin: readYoutubeEmbedOrigin(),

  // The preload is the trust boundary where contract types are erased over
  // IPC; the cast lets the single untyped implementation satisfy the typed
  // overloads exposed to the renderer.
  invoke: ((cmd: string, args?: unknown) => invokeRaw(cmd, args)) as GiBridge["invoke"],

  listen: async (event, handler) => {
    ensureEventDispatcher();
    let handlers = eventHandlers.get(event);
    if (!handlers) {
      handlers = new Set();
      eventHandlers.set(event, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers?.delete(handler);
      if (handlers && handlers.size === 0) eventHandlers.delete(event);
    };
  },

  emit: (event, payload) => ipcRenderer.invoke("gi:emit", { event, payload }),

  windowOp: (method, args) =>
    ipcRenderer.invoke("gi:window-op", { method, args }).catch((error: unknown) => {
      throw cleanError(error);
    }),

  dialog: (kind, options) =>
    ipcRenderer.invoke("gi:dialog", { kind, options }).catch((error: unknown) => {
      throw cleanError(error);
    }),

  shell: (kind, target) =>
    ipcRenderer.invoke("gi:shell", { kind, target }).catch((error: unknown) => {
      throw cleanError(error);
    }),

  webviewOp: (op, args) =>
    ipcRenderer.invoke("gi:webview-op", { op, args }).catch((error: unknown) => {
      throw cleanError(error);
    }),

  onDragDrop: (handler) => installDragDrop(handler),

  writeClipboardText: async (text) => {
    await ipcRenderer.invoke("gi:clipboard-text", text);
  },
};

contextBridge.exposeInMainWorld("__giBridge", bridge);

// Feature-gate markers. Deliberately minimal: the shims above do the real
// work, these only keep `isTauriRuntime()`-style checks truthful.
contextBridge.exposeInMainWorld("__TAURI_INTERNALS__", {
  metadata: { currentWindow: { label: bridge.windowInfo.label } },
});

contextBridge.exposeInMainWorld("__TAURI__", {
  core: { invoke: invokeRaw },
  metadata: { currentWindow: { label: bridge.windowInfo.label } },
  app: {
    getVersion: () => invokeRaw("__app_version"),
  },
});
