import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  insertCSS: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcRenderer: { invoke: h.invoke, on: h.on },
  webFrame: { insertCSS: h.insertCSS },
}));

let attachedShadow: ShadowRoot | null = null;

const initialState = {
  sessionId: "resolver-1",
  url: "https://example.com/download",
  title: "Download",
  canGoBack: false,
  canGoForward: false,
  loading: false,
  savePath: "C:/Downloads",
  autoExtract: false,
  captures: [
    {
      id: "capture-1",
      url: "https://example.com/Game.zip",
      filename: "Game.zip",
      host: "example.com",
      kind: "file",
      state: "completed",
      receivedBytes: 1000,
      totalBytes: 1000,
      retryable: true,
      confirmed: false,
      sourcePage: "https://example.com/download",
    },
  ],
};

function emitResolverEvent(event: string, payload?: unknown): void {
  const registration = h.on.mock.calls.find(([channel]) => channel === "gi:event");
  const listener = registration?.[1] as
    | ((_event: unknown, message: { event?: string; payload?: unknown }) => void)
    | undefined;
  if (!listener) throw new Error("resolver event listener was not registered");
  listener(null, { event, payload });
}

async function loadUi(): Promise<ShadowRoot> {
  vi.resetModules();
  await import("./resolver");
  await vi.waitFor(() => expect(attachedShadow?.querySelector(".filename")).not.toBeNull());
  const root = document.getElementById("gameindex-resolver-ui");
  if (!root || !attachedShadow) throw new Error("resolver UI did not mount");
  return attachedShadow;
}

describe("GameIndex Browser preload UI", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    attachedShadow = null;
    Object.defineProperty(document, "readyState", {
      value: "complete",
      configurable: true,
    });
    const originalAttachShadow = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init,
    ) {
      const shadow = originalAttachShadow.call(this, init);
      attachedShadow = shadow;
      return shadow;
    });
    h.invoke.mockReset().mockImplementation(async (_channel, message) => {
      if (message?.cmd === "resolver_get_state") return initialState;
      return null;
    });
    h.on.mockReset();
    h.insertCSS.mockReset();
  });

  afterEach(() => {
    window.dispatchEvent(new Event("pagehide"));
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("renders the tray and requires confirmation before queuing a capture", async () => {
    const shadow = await loadUi();
    expect(shadow.querySelector(".filename")?.textContent).toBe("Game.zip");
    expect(shadow.querySelector(".tray")?.classList.contains("open")).toBe(true);

    (shadow.querySelector('[data-action="ask-confirm"]') as HTMLButtonElement).click();
    expect(shadow.querySelector(".warning")?.textContent).toContain(
      "Download this file into GameIndex?",
    );

    (shadow.querySelector('[data-action="confirm"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(h.invoke).toHaveBeenCalledWith("gi:invoke", {
      cmd: "resolver_confirm_capture",
      args: { captureId: "capture-1" },
    });
  });

  it("hands a recognized site download click to GameIndex instead of navigating", async () => {
    await loadUi();
    const link = document.createElement("a");
    link.href = "https://example.com/download?id=123";
    link.download = "Game.zip";
    link.textContent = "Download Game";
    document.body.append(link);
    const siteClick = vi.fn();
    link.addEventListener("click", siteClick);
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });

    link.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(siteClick).not.toHaveBeenCalled();
    expect(h.invoke).toHaveBeenCalledWith("gi:invoke", {
      cmd: "resolver_request_capture",
      args: {
        url: "https://example.com/download?id=123",
        filename: "Game.zip",
        assumeDownload: true,
      },
    });
  });

  it("leaves ordinary links and modified clicks alone", async () => {
    await loadUi();
    const link = document.createElement("a");
    link.href = "https://example.com/next-page";
    document.body.append(link);
    const ordinary = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(ordinary);
    expect(ordinary.defaultPrevented).toBe(false);

    const download = document.createElement("a");
    download.href = "https://example.com/Game.zip";
    document.body.append(download);
    const modified = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    download.dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);

    const blob = document.createElement("a");
    blob.href = "blob:https://example.com/download-id";
    blob.download = "Game.zip";
    document.body.append(blob);
    const blobClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    blob.dispatchEvent(blobClick);
    expect(blobClick.defaultPrevented).toBe(false);
  });

  it("navigates from the address bar and opens the folder picker", async () => {
    const shadow = await loadUi();
    const address = shadow.querySelector<HTMLInputElement>(".address input")!;
    address.value = "example.org/files";
    address.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Promise.resolve();
    expect(h.invoke).toHaveBeenCalledWith("gi:invoke", {
      cmd: "resolver_navigate",
      args: { url: "https://example.org/files" },
    });

    (shadow.querySelector('[data-action="folder"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(h.invoke).toHaveBeenCalledWith("gi:invoke", {
      cmd: "resolver_set_save_path",
      args: {},
    });
  });

  it("captures the current browser URL from the tray", async () => {
    const shadow = await loadUi();
    const button = shadow.querySelector<HTMLButtonElement>(
      '[data-action="capture-current"]',
    )!;

    expect(button.textContent).toContain("Capture current URL");
    button.click();

    expect(h.invoke).toHaveBeenCalledWith("gi:invoke", {
      cmd: "resolver_request_capture",
      args: {
        url: initialState.url,
        assumeDownload: true,
      },
    });
  });

  it("reveals imported captures in the configured folder", async () => {
    const shadow = await loadUi();
    emitResolverEvent("resolver-state-changed", {
      ...initialState,
      savePath: "D:/Imported",
      captures: [
        {
          ...initialState.captures[0],
          state: "imported",
          confirmed: true,
          downloadId: "download-1",
        },
      ],
    });
    const reveal = shadow.querySelector<HTMLButtonElement>(
      '[data-action="reveal"]',
    )!;

    expect(reveal.hidden).toBe(false);
    expect(reveal.textContent).toContain("Show in folder");
    reveal.click();

    expect(h.invoke).toHaveBeenCalledWith("gi:invoke", {
      cmd: "open_folder",
      args: { path: "D:/Imported" },
    });
  });

  it("preserves address focus, list scroll, and unaffected rows during progress updates", async () => {
    const shadow = await loadUi();
    const staging = {
      ...initialState.captures[0],
      state: "staging",
      totalBytes: 10000,
      confirmed: true,
      speedBytesPerSecond: 2048,
    };
    const untouched = {
      ...initialState.captures[0],
      id: "capture-2",
      url: "https://example.com/Other.zip",
      filename: "Other.zip",
      confirmed: true,
    };
    emitResolverEvent("resolver-state-changed", {
      ...initialState,
      captures: [staging, untouched],
    });

    const address = shadow.querySelector<HTMLInputElement>(".address input")!;
    const list = shadow.querySelector<HTMLElement>(".capture-list")!;
    const untouchedRow = shadow.querySelector<HTMLElement>(
      '.capture[data-id="capture-2"]',
    )!;
    const untouchedDismiss = untouchedRow.querySelector(".dismiss");
    address.value = "https://example.com/draft";
    address.focus();
    list.scrollTop = 160;

    for (const receivedBytes of [1500, 2000, 2500]) {
      emitResolverEvent("resolver-state-changed", {
        ...initialState,
        captures: [{ ...staging, receivedBytes }, untouched],
      });
    }

    expect(shadow.activeElement).toBe(address);
    expect(address.value).toBe("https://example.com/draft");
    expect(list.scrollTop).toBe(160);
    expect(
      shadow.querySelector('.capture[data-id="capture-2"]'),
    ).toBe(untouchedRow);
    expect(untouchedRow.querySelector(".dismiss")).toBe(untouchedDismiss);
    expect(
      shadow.querySelector('.capture[data-id="capture-1"] .progress span'),
    ).toHaveProperty("style.width", "25%");
    expect(
      shadow.querySelector('.capture[data-id="capture-1"] .meta')?.textContent,
    ).toContain("2.05 KB/s");
  });

  it("keeps resolver notices visible across routine state updates", async () => {
    const shadow = await loadUi();
    emitResolverEvent("resolver-error", "Capture could not be started");
    const notice = shadow.querySelector<HTMLElement>(".notice")!;
    expect(notice.textContent).toBe("Capture could not be started");

    emitResolverEvent("resolver-state-changed", initialState);

    expect(shadow.querySelector(".notice")).toBe(notice);
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toBe("Capture could not be started");
  });

  it("rediscovers changed link URLs and filenames on the same anchor", async () => {
    const first = document.createElement("a");
    first.href = "https://example.com/Game.zip";
    first.download = "Game.zip";
    const second = document.createElement("a");
    second.href = first.href;
    second.download = first.download;
    document.body.append(first, second);
    await loadUi();
    const registrations = () =>
      h.invoke.mock.calls.filter(
        ([, message]) => message?.cmd === "resolver_register_link",
      );

    expect(registrations()).toHaveLength(2);
    first.href = "https://example.com/Other.zip";
    await vi.waitFor(() => expect(registrations()).toHaveLength(3), {
      timeout: 1500,
    });
    expect(registrations()[2][1]).toEqual({
      cmd: "resolver_register_link",
      args: {
        url: "https://example.com/Other.zip",
        filename: "Game.zip",
      },
    });

    first.download = "Renamed.zip";
    await vi.waitFor(() => expect(registrations()).toHaveLength(4), {
      timeout: 1500,
    });
    expect(registrations()[3][1]).toEqual({
      cmd: "resolver_register_link",
      args: {
        url: "https://example.com/Other.zip",
        filename: "Renamed.zip",
      },
    });
  });
});
