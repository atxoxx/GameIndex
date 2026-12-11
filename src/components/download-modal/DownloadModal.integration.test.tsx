import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";

const { invokeMock, results, pluginResults, ctx, eventListeners, startSelectedDownload } = vi.hoisted(() => {
  const results = [
    {
      sourceName: "AlphaSource",
      sourceId: "alpha",
      title: "Alpha Title",
      fileSize: "10 GB",
      uris: ["magnet:?xt=urn:btih:aaa"],
      magnet: "magnet:?xt=urn:btih:aaa",
      uploadDate: "2020-01-01T00:00:00Z",
      matchScore: 0.9,
      isNew: false,
      seeds: 5,
      peers: 1,
      provider: "source" as const,
    },
    {
      sourceName: "BetaSource",
      sourceId: "beta",
      title: "Beta Title",
      fileSize: "50 GB",
      uris: ["magnet:?xt=urn:btih:bbb"],
      magnet: "magnet:?xt=urn:btih:bbb",
      uploadDate: "2024-01-01T00:00:00Z",
      matchScore: 0.8,
      isNew: false,
      seeds: 50,
      peers: 2,
      provider: "source" as const,
    },
    {
      sourceName: "GammaSource",
      sourceId: "gamma",
      title: "Gamma Title",
      fileSize: "1 GB",
      uris: ["magnet:?xt=urn:btih:ccc"],
      magnet: "magnet:?xt=urn:btih:ccc",
      uploadDate: "2022-01-01T00:00:00Z",
      matchScore: 0.7,
      isNew: false,
      seeds: 1,
      peers: 1,
      provider: "source" as const,
    },
  ];
  const invokeMock = vi.fn((cmd: string) => {
    if (cmd === "check_ownership" || cmd === "check_ownership_for_ids") {
      return Promise.resolve({
        owned: false,
        stores: [],
      });
    }
    if (cmd === "debrid_check_cache") {
      return Promise.resolve({ cached: true });
    }
    if (cmd === "open_download_resolver") {
      return Promise.resolve({ sessionId: "resolver-test", ok: true });
    }
    if (cmd === "resolver_set_session_save_path") {
      return Promise.resolve("C:/Downloads");
    }
    return Promise.resolve(null);
  });
  const pluginResults = [
    {
      sourceName: "PluginA",
      sourceId: "plugina",
      pluginId: "plugina",
      title: "Plugin Alpha",
      fileSize: "2 GB",
      uris: ["magnet:?xt=urn:btih:pa"],
      magnet: "magnet:?xt=urn:btih:pa",
      uploadDate: "2023-01-01T00:00:00Z",
      matchScore: 0.9,
      isNew: false,
      seeds: 10,
      peers: 1,
      provider: "plugin" as const,
    },
    {
      sourceName: "PluginB",
      sourceId: "pluginb",
      pluginId: "pluginb",
      title: "Plugin Beta",
      fileSize: "30 GB",
      uris: ["magnet:?xt=urn:btih:pb"],
      magnet: "magnet:?xt=urn:btih:pb",
      uploadDate: "2021-01-01T00:00:00Z",
      matchScore: 0.7,
      isNew: false,
      seeds: 20,
      peers: 1,
      provider: "plugin" as const,
    },
  ];
  const ctx = {
    debridProvider: "none",
    debridApiKey: "",
  };
  const eventListeners = new Map<string, Set<(payload: unknown) => void>>();
  const startSelectedDownload = vi.fn(async () => undefined);
  return { invokeMock, results, pluginResults, ctx, eventListeners, startSelectedDownload };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (payload: unknown) => void) => {
    let handlers = eventListeners.get(event);
    if (!handlers) {
      handlers = new Set();
      eventListeners.set(event, handlers);
    }
    handlers.add(handler);
    return Promise.resolve(() => {
      handlers?.delete(handler);
    });
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (k: string) => k, language: "en" }),
}));

vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock("../../context/GameContext", () => ({
  useGames: () => ({ games: [] }),
}));

vi.mock("../../context/DownloadContext", () => ({
  useDownloadActions: () => ({
    addDownload: vi.fn(),
    addDirectDownload: vi.fn(),
    addDebridDownload: vi.fn(),
    startSelectedDownload,
    selectSavePath: vi.fn(),
  }),
  useDownloadLive: () => ({ activeDownloads: [], completedDownloads: [] }),
  // `useSourceReliability` still reads the merged hook for history.
  useDownloads: () => ({ history: [] }),
  useDownloadSettings: () => ({
    defaultDownloadPath: "C:/Downloads",
    debridProvider: ctx.debridProvider,
    debridApiKey: ctx.debridApiKey,
  }),
}));

vi.mock("../../hooks/useGameUpdateCheck", () => ({
  useGameUpdateCheck: () => ({ installedVersion: null }),
}));

vi.mock("../../context/SourceContext", () => ({
  searchDownloadsStream: vi.fn(
    async (
      _q: string,
      _id: number | undefined,
      onProgress?: (e: unknown) => void,
    ) => {
      onProgress?.({
        searchId: "s1",
        sourceName: "AlphaSource",
        completedSources: 3,
        totalSources: 3,
        newResults: results,
        isDone: true,
      });
      return results;
    },
  ),
}));

vi.mock("../ui/ConfirmModal", () => ({
  ConfirmModal: () => null,
}));

import DownloadModal from "./DownloadModal";
import { clearSessionCache } from "./cacheCheck";
import { searchDownloadsStream } from "../../context/SourceContext";

const streamMock = searchDownloadsStream as unknown as ReturnType<typeof vi.fn>;
let searchProgressSink: ((event: unknown) => void) | undefined;

afterEach(() => {
  cleanup();
  searchProgressSink = undefined;
});

function titlesInOrder(): string[] {
  return Array.from(document.querySelectorAll(".dl-result-title")).map(
    (el) => el.textContent ?? "",
  );
}

function emitSearch(newResults: unknown[]) {
  streamMock.mockImplementation(
    async (
      _q: string,
      _id: number | undefined,
      onProgress?: (e: unknown) => void,
    ) => {
      searchProgressSink = onProgress;
      onProgress?.({
        searchId: "s1",
        sourceName: "Source",
        completedSources: 1,
        totalSources: 1,
        newResults,
        isDone: true,
      });
      return newResults;
    },
  );
}

function emitLateSearch(newResults: unknown[]): void {
  searchProgressSink?.({
    searchId: "s1",
    sourceName: "LateSource",
    completedSources: 1,
    totalSources: 1,
    newResults,
    isDone: true,
  });
}

function emitResolverEvent(event: string, payload: unknown): void {
  eventListeners.get(event)?.forEach((handler) => handler({ event, payload }));
}

const browserResult = {
  sourceName: "FreeTP",
  sourceId: "freetp",
  pluginId: "freetp",
  title: "Portal 2",
  fileSize: "6.46 GB",
  uris: [],
  magnet: null,
  detailUrl: "https://freetp.org/po-seti/portal-2.html",
  browserUrl: "https://freetp.org/getfile-874",
  matchScore: 0.95,
  isNew: false,
  provider: "plugin" as const,
};

async function openBrowserResolver(onClose = () => {}) {
  emitSearch([browserResult]);
  const view = render(<DownloadModal gameName="Portal 2" onClose={onClose} />);
  await waitFor(() => expect(titlesInOrder()).toEqual(["Portal 2"]));
  const openButtons = screen.getAllByRole("button", {
    name: "downloadModal.openInBrowserResolver",
  });
  fireEvent.click(openButtons[openButtons.length - 1]);
  await screen.findByRole("button", { name: "downloadModal.resolverClose" });
  return view;
}

function directCaptureRequest(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: "resolver-test",
    capture: {
      id: "capture-file",
      url: "https://freetp.org/files/Portal2.zip",
      filename: "Portal2.zip",
      host: "freetp.org",
      kind: "file",
      state: "available",
      receivedBytes: 0,
      totalBytes: 1000,
      retryable: true,
      confirmed: false,
      sourcePage: "https://freetp.org/po-seti/portal-2.html",
      speedBytesPerSecond: 0,
      ...overrides,
    },
    savePath: "C:/Downloads",
    gameName: "Portal 2",
    autoExtract: false,
    paused: false,
    started: false,
  };
}

describe("DownloadModal sorting", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockClear();
    eventListeners.clear();
    startSelectedDownload.mockClear();
    emitSearch(results);
  });

  it("reorders source results when a sort option is chosen", async () => {
    render(<DownloadModal gameName="Test Game" onClose={() => {}} />);

    await waitFor(() => {
      expect(titlesInOrder().length).toBe(3);
    });

    // Default (recommended): Beta (recent + many seeds), then Alpha, then Gamma
    expect(titlesInOrder()).toEqual(["Beta Title", "Alpha Title", "Gamma Title"]);

    // Sort via the sticky table header (the old sort <select> is gone):
    // the Release header sorts by name ascending.
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.columnRelease" }));
    await waitFor(() => {
      expect(titlesInOrder()).toEqual(["Alpha Title", "Beta Title", "Gamma Title"]);
    });
  });

  it("reorders plugin results when a sort option is chosen", async () => {
    emitSearch(pluginResults);

    render(<DownloadModal gameName="Test Game" onClose={() => {}} />);

    await waitFor(() => {
      expect(titlesInOrder().length).toBe(2);
    });

    // Default (recommended): Plugin Alpha scores higher.
    expect(titlesInOrder()).toEqual(["Plugin Alpha", "Plugin Beta"]);

    // Sort via the sticky Size table header (large -> small):
    // Plugin Beta 30, Plugin Alpha 2.
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.detailSize" }));
    await waitFor(() => {
      expect(titlesInOrder()).toEqual(["Plugin Beta", "Plugin Alpha"]);
    });
  });

  it("groups versions of one source and switches them from the detail panel", async () => {
    const versions = [
      {
        sourceName: "KNABEN",
        sourceId: "knaben",
        pluginId: "knaben",
        title: "Paint the Town Red v0.14.10",
        version: "0.14.10",
        fileSize: "2.2 GB",
        uris: ["magnet:?xt=urn:btih:newer"],
        magnet: "magnet:?xt=urn:btih:newer",
        uploadDate: "2021-07-17T00:00:00Z",
        matchScore: 0.95,
        isNew: false,
        seeds: 0,
        peers: 0,
        provider: "plugin" as const,
      },
      {
        sourceName: "KNABEN",
        sourceId: "knaben",
        pluginId: "knaben",
        title: "Paint the Town Red v0.14.7",
        version: "0.14.7",
        fileSize: "2.2 GB",
        uris: ["magnet:?xt=urn:btih:older"],
        magnet: "magnet:?xt=urn:btih:older",
        uploadDate: "2021-07-03T00:00:00Z",
        matchScore: 0.9,
        isNew: false,
        seeds: 0,
        peers: 0,
        provider: "plugin" as const,
      },
    ];
    emitSearch(versions);

    render(<DownloadModal gameName="Paint the Town Red" onClose={() => {}} />);

    // One representative row for the collapsed source group.
    await waitFor(() => expect(titlesInOrder()).toHaveLength(1));
    fireEvent.click(
      screen.getByRole("button", { name: /downloadModal\.versionCount/ }),
    );
    await waitFor(() => expect(titlesInOrder()).toHaveLength(2));

    const versionSelect = screen.getByRole("combobox", {
      name: "downloadModal.detailVersion",
    }) as HTMLSelectElement;
    const olderOption = screen.getByRole("option", {
      name: "0.14.7",
    }) as HTMLOptionElement;
    fireEvent.change(versionSelect, { target: { value: olderOption.value } });

    await waitFor(() => {
      expect(document.querySelector(".dl-dossier-title")?.textContent).toBe(
        "Paint the Town Red v0.14.7",
      );
    });
  });
});

describe("DownloadModal browser-gated plugin rows", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockClear();
    clearSessionCache();
  });

  it("opens the existing torrent file picker when the browser hands off a torrent", async () => {
    emitSearch([
      {
        sourceName: "FreeTP",
        sourceId: "freetp",
        pluginId: "freetp",
        title: "Portal 2",
        fileSize: "6.46 GB",
        uris: [],
        magnet: null,
        detailUrl: "https://freetp.org/po-seti/portal-2.html",
        browserUrl: "https://freetp.org/getfile-874",
        matchScore: 0.95,
        isNew: false,
        provider: "plugin",
      },
    ]);

    render(<DownloadModal gameName="Portal 2" onClose={() => {}} />);
    await waitFor(() => expect(titlesInOrder()).toEqual(["Portal 2"]));
    const openButtons = screen.getAllByRole("button", {
      name: "downloadModal.openInBrowserResolver",
    });
    fireEvent.click(openButtons[openButtons.length - 1]);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "open_download_resolver",
        expect.objectContaining({ url: "https://freetp.org/getfile-874" }),
      ),
    );
    await screen.findByRole("button", { name: "downloadModal.resolverClose" });

    act(() => {
      emitResolverEvent("resolver-torrent-selection-requested", {
        sessionId: "resolver-test",
        captureId: "capture-1",
        downloadId: "resolver-torrent",
        sourceUri: "magnet:?xt=urn:btih:" + "a".repeat(40),
        title: "Portal 2",
        fileSize: "6.46 GB",
        files: [{ name: "game.bin", size: 1000 }],
        savePath: "C:/Downloads",
        gameId: null,
        gameName: "Portal 2",
        sourceName: "GameIndex Browser",
        autoExtract: false,
      });
    });

    expect(await screen.findByText("game.bin")).toBeInTheDocument();
    act(() => {
      emitLateSearch([{
        sourceName: "LateSource",
        sourceId: "late",
        title: "Unrelated late result",
        fileSize: "1 GB",
        uris: ["magnet:?xt=urn:btih:late"],
        magnet: "magnet:?xt=urn:btih:late",
        uploadDate: null,
        matchScore: 0.5,
        isNew: false,
        provider: "source",
      }]);
    });
    fireEvent.click(
      screen.getByRole("button", { name: "downloadModal.confirmDownload" }),
    );
    await waitFor(() =>
      expect(startSelectedDownload).toHaveBeenCalledWith(
        "resolver-torrent",
        [0],
        false,
        null,
      ),
    );
  });

  it("opens the supplied browserUrl instead of sending a gated endpoint to the torrent engine", async () => {
    emitSearch([
      {
        sourceName: "FreeTP",
        sourceId: "freetp",
        pluginId: "freetp",
        title: "Portal 2",
        fileSize: "6.46 GB",
        uris: [],
        magnet: null,
        detailUrl: "https://freetp.org/po-seti/portal-2.html",
        browserUrl: "https://freetp.org/getfile-874",
        matchScore: 0.95,
        isNew: false,
        provider: "plugin",
      },
    ]);

    render(<DownloadModal gameName="Portal 2" onClose={() => {}} />);
    await waitFor(() => expect(titlesInOrder()).toEqual(["Portal 2"]));

    const openButtons = screen.getAllByRole("button", {
      name: "downloadModal.openInBrowserResolver",
    });
    fireEvent.click(openButtons[openButtons.length - 1]);

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "open_download_resolver",
        expect.objectContaining({ url: "https://freetp.org/getfile-874" }),
      ),
    );
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "torrent_add")).toBe(false);
  });

  it("confirms a direct browser capture in GameIndex and shows live progress", async () => {
    const onClose = vi.fn();
    const { unmount } = await openBrowserResolver(onClose);

    act(() => {
      emitResolverEvent(
        "resolver-capture-confirmation-requested",
        directCaptureRequest(),
      );
    });

    expect((await screen.findAllByText("downloadModal.resolverFileConfirmTitle")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Portal2.zip").length).toBeGreaterThan(0);
    expect(screen.getByText("C:/Downloads")).toBeInTheDocument();
    expect(invokeMock.mock.calls.some(
      ([cmd]) => cmd === "resolver_confirm_session_capture",
    )).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "downloadModal.startDownload" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_confirm_session_capture",
      { sessionId: "resolver-test", captureId: "capture-file" },
    ));

    act(() => {
      emitResolverEvent("resolver-capture-updated", {
        sessionId: "resolver-test",
        captures: [{
          ...directCaptureRequest().capture,
          state: "staging",
          confirmed: true,
          receivedBytes: 500,
        }],
      });
    });
    expect(screen.getByText("50%")).toBeInTheDocument();

    act(() => {
      emitResolverEvent("resolver-capture-updated", {
        sessionId: "resolver-test",
        captures: [{
          ...directCaptureRequest().capture,
          state: "imported",
          receivedBytes: 1000,
        }],
      });
    });
    expect((await screen.findAllByText("downloadModal.resolverCompleteTitle")).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "settings.backup.showInFolder" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "open_folder",
      { path: "C:/Downloads" },
    ));
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.resolverDone" }));
    // Twice in this test only because the mock onClose does not unmount the
    // modal: handleResolverConfirm's detach branch closes at confirm (1),
    // then Done closes again (2). In the real app the parent unmounts on the
    // first call, so the Done click can't happen after a file confirm.
    expect(onClose).toHaveBeenCalledTimes(2);
    unmount();
    // The confirm above took the detach branch: the session is kept alive
    // (hidden) so staging finishes in the background, so unmount must NOT
    // close it (the cleanup effect skips detached sessions). The plain
    // "closes its owned browser on unmount" case is covered separately.
    expect(invokeMock).toHaveBeenCalledWith(
      "resolver_detach_session",
      { sessionId: "resolver-test" },
    );
    expect(invokeMock.mock.calls.some(
      ([cmd]) => cmd === "close_download_resolver",
    )).toBe(false);
  });

  it("dismisses a browser capture when confirmation is cancelled", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent(
        "resolver-capture-confirmation-requested",
        directCaptureRequest(),
      );
    });
    await screen.findAllByText("downloadModal.resolverFileConfirmTitle");

    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_dismiss_session_capture",
      { sessionId: "resolver-test", captureId: "capture-file" },
    ));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_focus_session",
      { sessionId: "resolver-test" },
    ));
  });

  it("confirms a native download that was already started and paused", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", {
        ...directCaptureRequest({ state: "staging" }),
        started: true,
        paused: true,
      });
    });

    expect((await screen.findAllByText("downloadModal.resolverFileConfirmTitle")).length).toBeGreaterThan(0);
    expect(screen.getByText("downloadModal.resolverPausedBody")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.startDownload" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_confirm_session_capture",
      { sessionId: "resolver-test", captureId: "capture-file" },
    ));
  });

  it("updates the resolver destination and extraction option from the confirmation panel", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", directCaptureRequest());
    });

    fireEvent.click(screen.getByRole("button", { name: "downloadModal.changeFolder" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_set_session_save_path",
      { sessionId: "resolver-test" },
    ));

    fireEvent.click(screen.getByRole("checkbox", { name: "downloadModal.autoExtract" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_set_session_auto_extract",
      { sessionId: "resolver-test", autoExtract: true },
    ));
  });

  it("keeps simultaneous captures in a selectable queue", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", directCaptureRequest());
      emitResolverEvent("resolver-capture-confirmation-requested", directCaptureRequest({
        id: "capture-second",
        filename: "Second.zip",
      }));
    });

    expect(screen.getByRole("button", { name: /Portal2\.zip/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Second\.zip/ }));
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.startDownload" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_confirm_session_capture",
      { sessionId: "resolver-test", captureId: "capture-second" },
    ));
  });

  it("warns before closing when another queued capture is still active", async () => {
    const onClose = vi.fn();
    await openBrowserResolver(onClose);
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", directCaptureRequest({
        state: "imported",
        confirmed: true,
      }));
      emitResolverEvent("resolver-capture-confirmation-requested", directCaptureRequest({
        id: "capture-active",
        filename: "Active.zip",
        state: "staging",
        confirmed: true,
      }));
    });

    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("serializes ordinary actions while a resolver session is open", async () => {
    await openBrowserResolver();
    fireEvent.click(screen.getByRole("button", {
      name: "downloadModal.resolverBackToWebsite",
    }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_focus_session",
      { sessionId: "resolver-test" },
    ));
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "download_add")).toBe(false);
  });

  it("shows importing state even when the native request already started", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", {
        ...directCaptureRequest({ state: "importing", confirmed: true }),
        started: true,
        paused: false,
      });
    });

    expect((await screen.findAllByText("downloadModal.resolverImporting")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "downloadModal.startDownload" })).toBeNull();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuetext",
      "downloadModal.resolverImporting",
    );
  });

  it("disables retry for non-replayable failures", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", {
        ...directCaptureRequest({ state: "failed", retryable: false }),
        started: true,
      });
    });

    expect(screen.getByRole("button", { name: "downloadModal.tryAgain" })).toBeDisabled();
  });

  it("reports an ineligible retry instead of silently doing nothing", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", {
        ...directCaptureRequest({ state: "failed", retryable: true }),
        started: true,
      });
    });
    invokeMock.mockReturnValueOnce(Promise.resolve(null) as never);
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.tryAgain" }));

    expect(await screen.findByText("downloadModal.resolverNotRetryable")).toBeInTheDocument();
  });

  it("keeps the retried capture when its backend ID changes before the retry resolves", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", {
        ...directCaptureRequest({ state: "failed", retryable: true }),
        started: true,
      });
    });
    let resolveRetry!: (value: unknown) => void;
    invokeMock.mockReturnValueOnce(new Promise((resolve) => {
      resolveRetry = resolve;
    }) as never);
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.tryAgain" }));
    const retried = {
      ...directCaptureRequest().capture,
      id: "capture-retried",
      state: "staging",
      confirmed: true,
    };
    act(() => {
      emitResolverEvent("resolver-capture-updated", {
        sessionId: "resolver-test",
        captures: [retried],
      });
    });
    await act(async () => resolveRetry(retried));

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.queryByText("downloadModal.resolverNotRetryable")).toBeNull();
  });

  it("uses indeterminate progress when the total size is unknown", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent("resolver-capture-confirmation-requested", directCaptureRequest({
        totalBytes: null,
      }));
    });
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.startDownload" }));
    act(() => {
      emitResolverEvent("resolver-capture-updated", {
        sessionId: "resolver-test",
        captures: [{
          ...directCaptureRequest().capture,
          state: "staging",
          confirmed: true,
          totalBytes: null,
          receivedBytes: 500,
        }],
      });
    });

    const progress = screen.getByRole("progressbar");
    expect(progress).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText("8%")).toBeNull();
  });

  it("confirms torrent captures before opening file selection", async () => {
    await openBrowserResolver();
    act(() => {
      emitResolverEvent(
        "resolver-capture-confirmation-requested",
        directCaptureRequest({
          id: "capture-magnet",
          url: "magnet:?xt=urn:btih:" + "a".repeat(40),
          filename: "Portal 2",
          kind: "magnet",
          totalBytes: null,
        }),
      );
    });

    expect((await screen.findAllByText("downloadModal.resolverTorrentConfirmTitle")).length).toBeGreaterThan(0);
    expect(screen.queryByText("game.bin")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "downloadModal.selectFiles" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "resolver_confirm_session_capture",
      { sessionId: "resolver-test", captureId: "capture-magnet" },
    ));

    act(() => {
      emitResolverEvent("resolver-torrent-selection-requested", {
        sessionId: "resolver-test",
        captureId: "capture-magnet",
        downloadId: "resolver-torrent",
        sourceUri: "magnet:?xt=urn:btih:" + "a".repeat(40),
        title: "Portal 2",
        fileSize: "6.46 GB",
        files: [{ name: "game.bin", size: 1000 }],
        savePath: "C:/Downloads",
        gameId: null,
        gameName: "Portal 2",
        sourceName: "GameIndex Browser",
        autoExtract: false,
      });
    });
    expect(await screen.findByText("game.bin")).toBeInTheDocument();
  });

  it("queues concurrent torrent handoffs instead of overwriting the active file picker", async () => {
    await openBrowserResolver();
    const handoff = (captureId: string, downloadId: string, filename: string) => ({
      sessionId: "resolver-test",
      captureId,
      downloadId,
      sourceUri: "magnet:?xt=urn:btih:" + captureId,
      title: captureId,
      fileSize: "1 GB",
      files: [{ name: filename, size: 1000 }],
      savePath: "C:/Downloads",
      gameId: null,
      gameName: "Portal 2",
      sourceName: "GameIndex Browser",
      autoExtract: false,
    });
    act(() => {
      emitResolverEvent("resolver-torrent-selection-requested", handoff("first", "torrent-first", "first.bin"));
      emitResolverEvent("resolver-torrent-selection-requested", handoff("second", "torrent-second", "second.bin"));
    });

    expect(await screen.findByText("first.bin")).toBeInTheDocument();
    expect(screen.queryByText("second.bin")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(await screen.findByText("second.bin")).toBeInTheDocument();
  });

  it("closes its owned browser when the Download modal unmounts", async () => {
    const { unmount } = await openBrowserResolver();
    unmount();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      "close_download_resolver",
      { sessionId: "resolver-test" },
    ));
  });
});

describe("DownloadModal debrid activation gating", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockClear();
    eventListeners.clear();
    startSelectedDownload.mockClear();
    emitSearch(results);
    ctx.debridProvider = "alldebrid";
    ctx.debridApiKey = "staging-key";
    clearSessionCache();
  });

  const cacheProbes = () =>
    invokeMock.mock.calls.filter(([cmd]) => cmd === "debrid_check_cache");

  it("probes every result as soon as the modal opens, toggle off", async () => {
    render(<DownloadModal gameName="Test Game" onClose={() => {}} />);
    await waitFor(() => {
      expect(titlesInOrder().length).toBe(3);
    });

    await waitFor(() => {
      expect(cacheProbes().length).toBe(3);
    });
    await waitFor(() => {
      expect(document.querySelectorAll(".dl-flag--cache-cached").length).toBe(3);
    });
  });

  it("keeps the probe running once the download toggle is switched on", async () => {
    render(<DownloadModal gameName="Test Game" onClose={() => {}} />);
    await waitFor(() => {
      expect(titlesInOrder().length).toBe(3);
    });

    const card = screen.getByText("downloadModal.useDebrid").closest("label");
    const toggle = card!.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(
        invokeMock.mock.calls.some(
          (call) =>
            call[0] === "debrid_check_cache" &&
            (call as unknown as [string, { provider: string }])[1].provider ===
              "alldebrid",
        ),
      ).toBe(true);
    });
  });
});
