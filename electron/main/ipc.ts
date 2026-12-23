/**
 * The main-process side of the renderer bridge.
 *
 * One IPC channel (`gi:invoke`) carries every backend command. Handlers live in
 * `electron/main/commands/*` and are registered into the map below, which is
 * intentionally the same shape the Rust `generate_handler!` list had: a flat
 * name → function table.
 *
 * Events run the other way through `gi:event`, so `listen()` in the renderer
 * keeps working for the ~30 event names the UI subscribes to.
 */
import {
  BrowserWindow,
  app,
  clipboard,
  dialog,
  ipcMain,
  screen,
  shell,
  type WebContents,
} from "electron";
import type { Args, CommandName, Result } from "../../shared/ipc-contract";
import {
  formatSlowCommand,
  isSlowCommand,
  readClockMs,
  recordSlowCommand,
} from "./lib/perf";
import { recordBreadcrumb, redactSecrets } from "./features/diagnostics/crashLog";

export interface CommandContext {
  /** Window that issued the call, when it came from a renderer. */
  window: BrowserWindow | null;
  sender: WebContents | null;
}

export type CommandArgs = Record<string, unknown>;

export type CommandHandler = (
  args: CommandArgs,
  ctx: CommandContext,
) => unknown | Promise<unknown>;

/**
 * Handler signature for a command listed in the shared contract. Arguments and
 * result are checked against the contract; the cast to `CommandHandler` happens
 * once, at registration, where type information is erased for the flat table.
 */
export type TypedCommandHandler<K extends CommandName> = (
  args: Args<K>,
  ctx: CommandContext,
) => Result<K> | Promise<Result<K>>;

/** Register a handler whose args/result are checked against the contract. */
export function registerTypedCommand<K extends CommandName>(
  name: K,
  handler: TypedCommandHandler<K>,
  options?: RegisterOptions,
): void {
  registerCommand(name, handler as CommandHandler, options);
}

const commands = new Map<string, CommandHandler>();

export interface RegisterOptions {
  /**
   * Replace an existing handler. Stub registration passes `false` (default) so
   * a real implementation installed earlier is never clobbered by a stub.
   */
  override?: boolean;
}

export function registerCommand(
  name: string,
  handler: CommandHandler,
  { override = false }: RegisterOptions = {},
): void {
  if (!override && commands.has(name)) return;
  commands.set(name, handler);
}

export function registerCommands(
  handlers: Record<string, CommandHandler>,
  options?: RegisterOptions,
): void {
  for (const [name, handler] of Object.entries(handlers)) {
    registerCommand(name, handler, options);
  }
}

export function hasCommand(name: string): boolean {
  return commands.has(name);
}

export function listCommands(): string[] {
  return [...commands.keys()].sort();
}

/** Names answered only by the generic rejecting stub (diagnostics). */
const stubbedCommandNames = new Set<string>();

export function markCommandStubbed(name: string): void {
  stubbedCommandNames.add(name);
}

export function getStubbedCommandNames(): string[] {
  return [...stubbedCommandNames].sort();
}

/**
 * Resolve a registered handler and run it. This is the single funnel for
 * `gi:invoke`: the wire supplies a plain `string` name, so it always takes the
 * untyped fallback path, while in-process callers that know a contract name can
 * use {@link invokeTyped} to get checked arguments and results.
 *
 * The timing probe around the call is diagnostic only: it reports a handler
 * whose synchronous segment blocked the main thread past the visible-jank
 * threshold, then hands back exactly the value (or rejection) the handler
 * produced. A slow handler still stalls IPC for its duration — the log is the
 * evidence for fixing it, not a mitigation. Async waiting is deliberately not
 * counted: it does not block the thread.
 */
/**
 * Commands allowed to run past the default 15 s dispatch timeout: backup /
 * restore, download starts, capture encode, launches, updater downloads,
 * plugin searches and other known multi-second jobs. Everything else is a
 * "fast" command — a renderer read/write that should answer promptly, and a
 * hang there is worth surfacing as `[TIMEOUT]` instead of a stuck spinner.
 */
const LONG_RUNNING_COMMANDS = new Set([
  "launch_game",
  "direct_download_start",
  "debrid_download_start",
  "torrent_add",
  "torrent_start_selected",
  "backup_create",
  "backup_quick_create",
  "backup_restore",
  "backup_export_archive",
  "backup_import_archive",
  "portable_update_download",
  "portable_update_apply",
  "updater_download",
  "updater_install",
  "updater_check",
  "plugins_test_search",
  "plugins_check_availability",
  "sources_search_game",
  "run_app_cleanup",
  "scan_app_cleanup",
  "download_artwork",
  "download_image",
  "capture_install_ffmpeg",
  "capture_save_replay",
  "capture_trim_clip",
  "capture_record_test_clip",
  "saves_backup_all",
  "saves_backup_game",
  "sync_local_achievements",
  // Mod scans and MO2 profile details walk whole mod libraries on disk
  // (folder sizing); a cold pass can legitimately exceed the 15 s budget.
  "mods_scan_game",
  "mo2_get_profile_details",
  // Prefix clone/duplicate copies a whole prefix tree (can be GBs); the
  // handler keeps running past a fast-command timeout, so the renderer
  // would otherwise report a spurious failure mid-copy.
  "duplicate_wine_prefix",
  "clone_wine_prefix",
]);

const LONG_RUNNING_PREFIXES = [
  "capture_start_",
  "capture_stop_",
  "capture_toggle_",
  "fetch_",
  "search_",
  "scan_",
  "sgdb_search",
  "import_",
] as const;

export function isLongRunningCommand(cmd: string): boolean {
  return (
    LONG_RUNNING_COMMANDS.has(cmd) ||
    LONG_RUNNING_PREFIXES.some((prefix) => cmd.startsWith(prefix))
  );
}

/** Default wall-clock budget for fast commands (`[TIMEOUT]` past this). */
export const FAST_COMMAND_TIMEOUT_MS = 15_000;

/**
 * Commands answered during boot before `registerCommandHandlers()` has run
 * (the readiness gate in the `gi:invoke` handler): version probe + the
 * splash page's theme reads.
 */
const BOOT_EARLY_COMMANDS = new Set([
  "__app_version",
  "get_theme",
  "get_accent_color",
  "get_adaptive_palette",
  "get_language",
]);

let commandsReady = false;

/** Called by `registerCommandHandlers()` once the full table is installed. */
export function setCommandsReady(ready: boolean): void {
  commandsReady = ready;
}

function assertPlainArgs(cmd: string, args: unknown): CommandArgs {
  if (args == null) return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new Error(`[INVALID_ARG] command "${cmd}" expects an options object`);
  }
  return args as CommandArgs;
}

/** Arg *keys* only (values redacted away) for failure logs. */
function argKeysSummary(args: CommandArgs): string {
  try {
    return redactSecrets(Object.keys(args).slice(0, 32).join(","));
  } catch {
    return "";
  }
}

/** True when a handler result is still settling asynchronously. */
function isThenable(value: unknown): boolean {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    return typeof (value as { then?: unknown }).then === "function";
  } catch {
    // A throwing `then` getter: `Promise.resolve()` already claimed the
    // value, so keep the timer path exactly as before.
    return true;
  }
}

function logCommandFailure(cmd: string, args: CommandArgs, error: unknown): void {
  const message = redactSecrets(error instanceof Error ? error.message : String(error));
  console.error(`[ipc] command "${cmd}" failed (args: ${argKeysSummary(args)}): ${message}`);
  recordBreadcrumb("ipc", `${cmd} failed (args: ${argKeysSummary(args)}): ${message}`);
}

export function dispatchCommand(
  cmd: string,
  args: CommandArgs,
  ctx: CommandContext,
): Promise<unknown> {
  const handler = commands.get(cmd);
  if (!handler) {
    throw new Error(`[gameindex] command not implemented yet: ${cmd}`);
  }
  // Sender check (where the context provides one): a real BrowserWindow
  // sender must resolve to a known window. In-process callers pass no sender
  // and are exempt; webview senders have no BrowserWindow by design.
  if (ctx.sender && ctx.window === null) {
    const senderType =
      typeof ctx.sender.getType === "function" ? ctx.sender.getType() : undefined;
    if (senderType === "window") {
      throw new Error(`[UNAUTHORIZED] command "${cmd}" from an unknown window`);
    }
  }
  const plainArgs = assertPlainArgs(cmd, args);
  const startedAt = readClockMs();
  let result: unknown;
  try {
    result = handler(plainArgs, ctx);
  } catch (error) {
    reportSlowCommand(cmd, readClockMs() - startedAt, false);
    logCommandFailure(cmd, plainArgs, error);
    throw error;
  }
  // For an async handler this measures only the segment that runs before its
  // first `await` - the part that actually blocked the thread. Timing the wall
  // clock to settlement would include network/disk waits that do not stall
  // IPC, and would mislabel ordinary I/O commands as jank. A sync handler has
  // no `await`, so this is its full duration.
  reportSlowCommand(cmd, readClockMs() - startedAt, true);

  const promise = Promise.resolve(result);
  const guarded = promise.catch((error: unknown) => {
    logCommandFailure(cmd, plainArgs, error);
    throw error;
  });
  // A synchronous handler has already settled by the time it returns, so the
  // 15 s budget below could never fire for it; skipping the timer (and the
  // `Promise.race`) changes nothing observable, it only avoids allocating a
  // timer per sync dispatch. Async results keep the budget unchanged.
  if (!isThenable(result) || isLongRunningCommand(cmd)) return guarded;

  // Fast-command wall-clock budget. The handler keeps running past the
  // deadline (a main-process handler cannot be cancelled safely); the
  // renderer gets a stable `[TIMEOUT]` instead of hanging forever.
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(
        `[TIMEOUT] command "${cmd}" did not finish within ${FAST_COMMAND_TIMEOUT_MS}ms`,
      );
      console.error(`[ipc] ${error.message} (args: ${argKeysSummary(plainArgs)})`);
      recordBreadcrumb("ipc", `${error.message} (args: ${argKeysSummary(plainArgs)})`);
      reject(error);
    }, FAST_COMMAND_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([guarded, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<unknown>;
}

function reportSlowCommand(cmd: string, ms: number, ok: boolean): void {
  if (!isSlowCommand(ms)) return;
  // Always record into the diagnostics ring buffer and log in every build
  // flavour (packaged included — it lands in the crash log file via the
  // console tee, which is the point of reporting it there). The threshold
  // (`isSlowCommand`) is what keeps this quiet, not the build flavour.
  recordSlowCommand({ cmd, ms, ok });
  console.warn(formatSlowCommand({ cmd, ms, ok }));
}

/** Type-safe in-process dispatch for commands covered by the contract. */
export function invokeTyped<K extends CommandName>(
  cmd: K,
  args: Args<K>,
  ctx: CommandContext,
): Promise<Result<K>> {
  return dispatchCommand(cmd, (args ?? {}) as CommandArgs, ctx) as Promise<Result<K>>;
}

// ── Window labels ───────────────────────────────────────────────────
// Electron's BrowserWindow has no `label`, but the renderer relies on ones like
// "main", "overlay" and "splashscreen". Keep a side table keyed by window id.
const windowLabels = new Map<number, string>();

export function setWindowLabel(win: BrowserWindow, label: string): void {
  windowLabels.set(win.id, label);
  win.once("closed", () => windowLabels.delete(win.id));
}

export function getWindowLabel(win: BrowserWindow | null): string {
  if (!win) return "main";
  return windowLabels.get(win.id) ?? "main";
}

export function getWindowByLabel(label: string): BrowserWindow | null {
  for (const win of BrowserWindow.getAllWindows()) {
    if (getWindowLabel(win) === label) return win;
  }
  return null;
}

// ── Events ──────────────────────────────────────────────────────────
type EventListener = (payload: unknown) => void;
const mainListeners = new Map<string, Set<EventListener>>();

/** Listen in the main process (mirrors the Rust `AppHandle::listen`). */
export function onEvent(event: string, listener: EventListener): () => void {
  let set = mainListeners.get(event);
  if (!set) {
    set = new Set();
    mainListeners.set(event, set);
  }
  set.add(listener);
  return () => set?.delete(listener);
}

export function emit(event: string, payload?: unknown): void {
  for (const listener of mainListeners.get(event) ?? []) {
    try {
      listener(payload);
    } catch (error) {
      console.error(`[events] main listener for "${event}" failed:`, error);
    }
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("gi:event", { event, payload });
    }
  }
}

export function emitTo(win: BrowserWindow | null, event: string, payload?: unknown): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send("gi:event", { event, payload });
  }
}

/** Push a message into a `Channel<T>` created in the renderer. */
export function sendChannel(
  sender: WebContents | null,
  channelId: number,
  message: unknown,
): void {
  sender?.send("gi:event", { event: `__gi_channel:${channelId}`, payload: message });
}

// ── Geometry helpers ────────────────────────────────────────────────
function scaleFactorFor(win: BrowserWindow): number {
  try {
    return screen.getDisplayMatching(win.getBounds()).scaleFactor || 1;
  } catch {
    return 1;
  }
}

type SizeArg = { width: number; height: number; type?: string };
type PositionArg = { x: number; y: number; type?: string };

function applySize(win: BrowserWindow, size: SizeArg): void {
  const scale = scaleFactorFor(win);
  const logical =
    size.type === "Physical"
      ? { width: size.width / scale, height: size.height / scale }
      : { width: size.width, height: size.height };
  win.setContentSize(
    Math.max(1, Math.round(logical.width)),
    Math.max(1, Math.round(logical.height)),
  );
}

function applyPosition(win: BrowserWindow, position: PositionArg): void {
  const scale = scaleFactorFor(win);
  const logical =
    position.type === "Physical"
      ? { x: position.x / scale, y: position.y / scale }
      : { x: position.x, y: position.y };
  win.setPosition(Math.round(logical.x), Math.round(logical.y));
}

function toPhysicalSize(win: BrowserWindow, size: { width: number; height: number }) {
  const scale = scaleFactorFor(win);
  return { width: Math.round(size.width * scale), height: Math.round(size.height * scale), type: "Physical" };
}

function toPhysicalPosition(win: BrowserWindow, pos: { x: number; y: number }) {
  const scale = scaleFactorFor(win);
  return { x: Math.round(pos.x * scale), y: Math.round(pos.y * scale), type: "Physical" };
}

/** Every window verb the renderer shim can ask for. */
export async function applyWindowOp(
  win: BrowserWindow,
  method: string,
  args: unknown,
): Promise<unknown> {
  const payload = (args ?? {}) as Record<string, unknown>;
  switch (method) {
    case "minimize":
      win.minimize();
      return;
    case "maximize":
      win.maximize();
      return;
    case "unmaximize":
      win.unmaximize();
      return;
    case "toggleMaximize":
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return;
    case "isMaximized":
      return win.isMaximized();
    case "isFullscreen":
      return win.isFullScreen();
    case "isVisible":
      return win.isVisible();
    case "isFocused":
      return win.isFocused();
    case "setFullscreen":
      win.setFullScreen(Boolean(payload.fullscreen));
      return;
    case "setResizable":
      win.setResizable(Boolean(payload.resizable));
      return;
    case "setAlwaysOnTop":
      win.setAlwaysOnTop(Boolean(payload.alwaysOnTop));
      return;
    case "setSkipTaskbar":
      win.setSkipTaskbar(Boolean(payload.skip));
      return;
    case "setIgnoreCursorEvents":
      win.setIgnoreMouseEvents(Boolean(payload.ignore), { forward: true });
      return;
    case "setDecorations":
      // Runtime decoration toggling is not supported by Electron; windows are
      // created frameless and stay that way.
      return;
    case "setTitle":
      win.setTitle(String(payload.title ?? ""));
      return;
    case "setSize":
      applySize(win, payload as unknown as SizeArg);
      return;
    case "setPosition":
      applyPosition(win, payload as unknown as PositionArg);
      return;
    case "setFocus":
      win.focus();
      return;
    case "center":
      win.center();
      return;
    case "show":
      win.show();
      return;
    case "hide":
      win.hide();
      return;
    case "close":
      win.close();
      return;
    case "destroy":
      win.destroy();
      return;
    case "innerSize":
      return toPhysicalSize(win, {
        width: win.getContentSize()[0],
        height: win.getContentSize()[1],
      });
    case "outerSize":
      return toPhysicalSize(win, {
        width: win.getBounds().width,
        height: win.getBounds().height,
      });
    case "innerPosition":
      return toPhysicalPosition(win, {
        x: win.getContentBounds().x,
        y: win.getContentBounds().y,
      });
    case "outerPosition":
      return toPhysicalPosition(win, { x: win.getBounds().x, y: win.getBounds().y });
    case "relaunch":
      app.relaunch();
      app.exit(0);
      return;
    case "exit":
      app.exit(0);
      return;
    default:
      if (method.startsWith("exit:")) {
        app.exit(Number(method.slice("exit:".length)) || 0);
        return;
      }
      throw new Error(`[gameindex] unknown window operation: ${method}`);
  }
}

// ── Dialogs / shell ─────────────────────────────────────────────────
interface DialogFilter {
  name?: string;
  extensions: string[];
}

async function handleDialog(
  win: BrowserWindow | null,
  kind: string,
  rawOptions: unknown,
): Promise<unknown> {
  const options = (rawOptions ?? {}) as Record<string, unknown>;
  const filters = (options.filters as DialogFilter[] | undefined)?.map((filter) => ({
    name: filter.name ?? "Files",
    extensions: filter.extensions ?? [],
  }));

  switch (kind) {
    case "open": {
      const properties: Array<
        "openFile" | "openDirectory" | "multiSelections" | "createDirectory"
      > = [];
      properties.push(options.directory ? "openDirectory" : "openFile");
      if (options.multiple) properties.push("multiSelections");
      if (options.canCreateDirectories) properties.push("createDirectory");
      const result = await dialog.showOpenDialog(win ?? undefined!, {
        title: options.title as string | undefined,
        defaultPath: options.defaultPath as string | undefined,
        filters,
        properties,
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      return options.multiple ? result.filePaths : result.filePaths[0];
    }
    case "save": {
      const result = await dialog.showSaveDialog(win ?? undefined!, {
        title: options.title as string | undefined,
        defaultPath: options.defaultPath as string | undefined,
        filters,
      });
      return result.canceled ? null : (result.filePath ?? null);
    }
    case "ask":
    case "confirm": {
      const result = await dialog.showMessageBox(win ?? undefined!, {
        type: (options.kind as "info" | "warning" | "error") ?? "question",
        title: (options.title as string) ?? "GameIndex",
        message: String(options.message ?? ""),
        buttons: [
          (options.okLabel as string) ?? "OK",
          (options.cancelLabel as string) ?? "Cancel",
        ],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      return result.response === 0;
    }
    case "message": {
      await dialog.showMessageBox(win ?? undefined!, {
        type: (options.kind as "info" | "warning" | "error") ?? "info",
        title: (options.title as string) ?? "GameIndex",
        message: String(options.message ?? ""),
        buttons: [(options.okLabel as string) ?? "OK"],
        noLink: true,
      });
      return;
    }
    default:
      throw new Error(`[gameindex] unknown dialog kind: ${kind}`);
  }
}

async function handleShell(kind: string, target: string): Promise<void> {
  switch (kind) {
    case "openUrl":
      await shell.openExternal(target);
      return;
    case "openPath": {
      const error = await shell.openPath(target);
      if (error) throw new Error(error);
      return;
    }
    case "revealItemInDir":
      shell.showItemInFolder(target);
      return;
    default:
      throw new Error(`[gameindex] unknown shell operation: ${kind}`);
  }
}

// ── Embedded webviews ───────────────────────────────────────────────
// The controller lives with the other surfaces (it owns WebContentsViews); it
// installs itself here so this module stays window-agnostic.
export type WebviewOpHandler = (
  op: string,
  args: CommandArgs,
  ctx: CommandContext,
) => unknown | Promise<unknown>;

let webviewOpHandler: WebviewOpHandler | null = null;

export function setWebviewOpHandler(handler: WebviewOpHandler): void {
  webviewOpHandler = handler;
}

// ── IPC wiring ──────────────────────────────────────────────────────
let installed = false;

export function registerIpcHandlers(): void {
  if (installed) return;
  installed = true;

  ipcMain.handle("gi:invoke", async (event, request: { cmd: string; args?: unknown }) => {
    const { cmd, args } = request ?? ({} as { cmd: string; args?: unknown });

    // Tauri plugin commands are the only names outside the flat registry. The
    // UI (and the static splash page) reaches a few raw plugin paths; everything
    // else goes through `background`/`plugin:*` commands we do not ship.
    if (cmd === "plugin:clipboard-manager|write_text") {
      const text = (args as { text?: unknown } | undefined)?.text;
      await clipboard.writeText(String(text ?? ""));
      return;
    }
    if (cmd === "plugin:app|version") {
      return app.getVersion();
    }
    if (cmd === "plugin:app|name") {
      return app.getName();
    }

    // Readiness gate: `registerIpcHandlers()` runs before the command table
    // is populated (boot order in index.ts), so an early renderer invoke
    // would hit "not implemented" stubs. Answer with a clear `[BOOTING]`
    // instead until `registerCommandHandlers()` flips the flag (the splash
    // theme/version reads stay allowed — see BOOT_EARLY_COMMANDS).
    if (!commandsReady && !BOOT_EARLY_COMMANDS.has(cmd)) {
      throw new Error(`[BOOTING] GameIndex is still starting — retry "${cmd}" in a moment`);
    }

    const win = BrowserWindow.fromWebContents(event.sender);
    return dispatchCommand(cmd, (args as CommandArgs) ?? {}, {
      window: win,
      sender: event.sender,
    });
  });

  ipcMain.handle("gi:emit", (_event, request: { event: string; payload?: unknown }) => {
    emit(request.event, request.payload);
  });

  ipcMain.handle("gi:window-op", async (event, request: { method: string; args?: unknown }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error("[gameindex] no window for this sender");
    return applyWindowOp(win, request.method, request.args);
  });

  ipcMain.handle("gi:dialog", async (event, request: { kind: string; options?: unknown }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return handleDialog(win, request.kind, request.options);
  });

  ipcMain.handle("gi:shell", async (_event, request: { kind: string; target: string }) => {
    await handleShell(request.kind, request.target);
  });

  ipcMain.handle("gi:webview-op", async (event, request: { op: string; args?: unknown }) => {
    if (!webviewOpHandler) {
      throw new Error("[gameindex] embedded webviews are not available yet");
    }
    return webviewOpHandler(request.op, (request.args ?? {}) as CommandArgs, {
      window: BrowserWindow.fromWebContents(event.sender),
      sender: event.sender,
    });
  });

  ipcMain.handle("gi:clipboard-text", (_event, text: string) => {
    return clipboard.writeText(String(text ?? ""));
  });
}
