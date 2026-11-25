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
    },
  ],
};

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
});
