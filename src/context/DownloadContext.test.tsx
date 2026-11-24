import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import {
  DownloadProvider,
  useActiveDownloadCount,
  useDownloads,
} from "./DownloadContext";
import type { DownloadHistory, TorrentDownload } from "../types/download";

const { invokeMock, listenMock, listeners, showToastMock, tMock, revealTasks, afterShellRevealedMock } = vi.hoisted(() => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  const revealTasks: Array<() => void> = [];
  return {
    invokeMock: vi.fn(),
    listenMock: vi.fn(
      async (event: string, cb: (event: { payload: unknown }) => void) => {
        listeners.set(event, cb);
        return () => listeners.delete(event);
      },
    ),
    listeners,
    showToastMock: vi.fn(),
    tMock: vi.fn((key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}:${JSON.stringify(vars)}` : key,
    ),
    revealTasks,
    afterShellRevealedMock: vi.fn((task: () => void) => {
      revealTasks.push(task);
      return () => {
        const index = revealTasks.indexOf(task);
        if (index >= 0) revealTasks.splice(index, 1);
      };
    }),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("./ToastContext", () => ({
  useToast: () => ({ showToast: showToastMock }),
}));
vi.mock("./LanguageContext", () => ({ useLanguage: () => ({ t: tMock }) }));
vi.mock("../utils/reveal", () => ({ afterShellRevealed: afterShellRevealedMock }));

const consoleSpies: Array<{ mockRestore: () => void }> = [];

function makeDownload(overrides: Partial<TorrentDownload> = {}): TorrentDownload {
  return {
    id: "d1",
    kind: "torrent",
    name: "Sample",
    sourceUri: "magnet:?xt=urn:btih:abc",
    savePath: "C:/downloads",
    downloaded: 0,
    totalSize: 1000,
    progress: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    peers: 0,
    seeds: 0,
    status: { kind: "downloading" },
    gameId: null,
    sourceName: "Test",
    addedAt: 1,
    files: [],
    ...overrides,
  };
}

function makeHistory(overrides: Partial<DownloadHistory> = {}): DownloadHistory {
  return {
    id: 1,
    downloadId: "d-done",
    kind: "torrent",
    name: "Done",
    sourceName: "Test",
    savePath: "C:/downloads",
    downloaded: 1000,
    totalSize: 1000,
    status: { kind: "completed" },
    debridCached: null,
    autoExtract: null,
    extracted: null,
    addedAt: 1,
    completedAt: 2,
    peakSpeed: 0,
    ...overrides,
  };
}

function installInvoke(handlers: Record<string, (args?: unknown) => unknown> = {}) {
  const table: Record<string, (args?: unknown) => unknown> = {
    torrent_get_all: () => [],
    download_history_get: () => [],
    ...handlers,
  };
  invokeMock.mockImplementation(async (cmd: string, args?: unknown) => {
    const handler = table[cmd];
    return handler ? handler(args) : undefined;
  });
}

function emitProgress(payload: unknown) {
  const handler = listeners.get("download-progress");
  if (!handler) throw new Error("download-progress listener was not registered");
  act(() => {
    handler({ payload });
  });
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <DownloadProvider>{children}</DownloadProvider>
);

function renderDownloadsHook() {
  return renderHook(() => useDownloads(), { wrapper });
}

beforeEach(() => {
  localStorage.clear();
  listeners.clear();
  invokeMock.mockReset();
  listenMock.mockClear();
  revealTasks.length = 0;
  afterShellRevealedMock.mockReset();
  afterShellRevealedMock.mockImplementation((task: () => void) => {
    task();
    return () => {};
  });
  showToastMock.mockReset();
  tMock.mockClear();
  consoleSpies.push(vi.spyOn(console, "error").mockImplementation(() => {}));
  consoleSpies.push(vi.spyOn(console, "warn").mockImplementation(() => {}));
  consoleSpies.push(vi.spyOn(console, "debug").mockImplementation(() => {}));
  installInvoke();
});

afterEach(() => {
  setHidden(false);
  consoleSpies.splice(0).forEach((spy) => spy.mockRestore());
});

describe("DownloadProvider queue state", () => {
  it("hydrates from torrent_get_all and sorts active downloads before completed (happy path)", async () => {
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "d-active-old", addedAt: 1, status: { kind: "downloading" } }),
        makeDownload({ id: "d-done", addedAt: 2, status: { kind: "completed" } }),
        makeDownload({ id: "d-active-new", addedAt: 3, status: { kind: "paused" } }),
      ],
      download_history_get: () => [makeHistory()],
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.downloads.map((d) => d.id)).toEqual([
      "d-active-new",
      "d-active-old",
      "d-done",
    ]);
    expect(result.current.activeDownloads.map((d) => d.id)).toEqual([
      "d-active-new",
      "d-active-old",
    ]);
    expect(result.current.completedDownloads.map((d) => d.id)).toEqual(["d-done"]);
    expect(result.current.activeCount).toBe(2);
    expect(result.current.history).toHaveLength(1);
  });

  it("keeps unchanged rows at their previous identity across progress ticks", async () => {
    // Regression for the re-render storm: the engine emits fresh row
    // objects every second, so without identity reuse a single moving
    // download handed every memoized row (and all ~30 useDownloads
    // subscribers) a new object identity per tick even though their
    // content never changed.
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "a", addedAt: 1, status: { kind: "downloading" } }),
        makeDownload({ id: "b", addedAt: 2, status: { kind: "downloading" } }),
      ],
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // One engine event: only "b" progresses; "a" is byte-identical.
    emitProgress([
      makeDownload({ id: "a", addedAt: 1, status: { kind: "downloading" } }),
      makeDownload({ id: "b", addedAt: 2, status: { kind: "downloading" }, downloaded: 100, progress: 0.1 }),
    ]);

    const before = result.current.downloads.map((d) => ({ id: d.id, ref: d }));
    // A later event where nothing changed at all must not swap identities.
    emitProgress([
      makeDownload({ id: "a", addedAt: 1, status: { kind: "downloading" } }),
      makeDownload({ id: "b", addedAt: 2, status: { kind: "downloading" }, downloaded: 100, progress: 0.1 }),
    ]);
    const after = result.current.downloads.map((d) => ({ id: d.id, ref: d }));
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    for (let i = 0; i < before.length; i++) {
      expect(after[i].ref).toBe(before[i].ref); // rows stay reference-stable
    }
    expect(result.current.downloads.find((d) => d.id === "b")!.downloaded).toBe(100);
  });

  it("hands an untouched row its previous identity when a sibling row progresses", async () => {
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "a", addedAt: 1, status: { kind: "downloading" } }),
        makeDownload({ id: "b", addedAt: 2, status: { kind: "downloading" } }),
      ],
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    emitProgress([
      makeDownload({ id: "a", addedAt: 1, status: { kind: "downloading" } }),
      makeDownload({ id: "b", addedAt: 2, status: { kind: "downloading" }, downloaded: 100 }),
    ]);
    const rowA = result.current.downloads.find((d) => d.id === "a")!;

    // "b" keeps moving; "a" stays byte-identical and must keep its ref.
    emitProgress([
      makeDownload({ id: "a", addedAt: 1, status: { kind: "downloading" } }),
      makeDownload({ id: "b", addedAt: 2, status: { kind: "downloading" }, downloaded: 200 }),
    ]);
    const rowAAfter = result.current.downloads.find((d) => d.id === "a")!;
    expect(rowAAfter).toBe(rowA);
    expect(rowAAfter.downloaded).toBe(0);
  });

  it("keeps the cached file list when a summary-only tick omits files (happy path)", async () => {
    // The engine ships `files` only when the list changed. A routine byte tick
    // omits it entirely (not as an empty array), so the renderer must carry
    // the previous list forward instead of blanking the expanded file view.
    const initialFiles = [
      { name: "a.bin", size: 500, downloaded: 0, progress: 0, selected: true },
      { name: "b.bin", size: 500, downloaded: 0, progress: 0, selected: false },
    ];
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "d1", downloaded: 0, files: initialFiles }),
      ],
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));
    const filesBefore = result.current.downloads[0].files;
    expect(filesBefore).toHaveLength(2);

    const wireRow = makeDownload({
      id: "d1",
      downloaded: 400,
      progress: 0.4,
      downloadSpeed: 100,
    });
    delete (wireRow as { files?: unknown }).files;
    emitProgress([wireRow]);

    await waitFor(() => expect(result.current.downloads[0].downloaded).toBe(400));
    expect(result.current.downloads[0].files).toBe(filesBefore);
    expect(result.current.downloads[0].files.map((f) => f.name)).toEqual([
      "a.bin",
      "b.bin",
    ]);
  });

  it("merges files for a row inserted by a command before its first event (happy path)", async () => {
    // `addDownload` inserts the command's full record straight into state, so
    // it never passes through `smoothSnapshot`. A summary-only tick that
    // arrives before the next full row must still find its file list.
    const addedFiles = [
      { name: "new.bin", size: 800, downloaded: 0, progress: 0, selected: true },
    ];
    installInvoke({
      torrent_add: () => makeDownload({ id: "new-1", files: addedFiles }),
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.addDownload("magnet:x", "C:/dl");
    });
    expect(result.current.downloads.find((d) => d.id === "new-1")!.files).toHaveLength(1);

    const wire = makeDownload({ id: "new-1", downloaded: 10, progress: 0.01 });
    delete (wire as { files?: unknown }).files;
    emitProgress([wire]);

    await waitFor(() =>
      expect(result.current.downloads.find((d) => d.id === "new-1")!.downloaded).toBe(10),
    );
    expect(result.current.downloads.find((d) => d.id === "new-1")!.files).toEqual(
      addedFiles,
    );
  });

  it("adopts a changed file list carried by a progress row (happy path)", async () => {
    installInvoke({
      torrent_get_all: () => [
        makeDownload({
          id: "d1",
          files: [
            { name: "a.bin", size: 500, downloaded: 0, progress: 0, selected: true },
            { name: "b.bin", size: 500, downloaded: 0, progress: 0, selected: false },
          ],
        }),
      ],
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));

    const updatedFiles = [
      { name: "a.bin", size: 500, downloaded: 500, progress: 1, selected: true },
      { name: "b.bin", size: 500, downloaded: 100, progress: 0.2, selected: true },
      { name: "c.bin", size: 500, downloaded: 0, progress: 0, selected: true },
    ];
    emitProgress([
      makeDownload({
        id: "d1",
        downloaded: 600,
        totalSize: 1500,
        progress: 0.4,
        files: updatedFiles,
      }),
    ]);

    await waitFor(() => expect(result.current.downloads[0].files).toHaveLength(3));
    expect(result.current.downloads[0].files).toEqual(updatedFiles);
    expect(result.current.downloads[0].files[1].selected).toBe(true);
  });

  it("keeps several active downloads side by side (single-active enforcement is backend-owned)", async () => {
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "a", addedAt: 1, status: { kind: "downloading" } }),
        makeDownload({ id: "b", addedAt: 2, status: { kind: "queued" } }),
        makeDownload({ id: "c", addedAt: 3, status: { kind: "fetchingMetadata" } }),
      ],
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.activeCount).toBe(3);
    expect(result.current.completedDownloads).toHaveLength(0);
  });

  it("inserts a newly added download at the top and dedupes by id (happy path)", async () => {
    const created = makeDownload({ id: "new-1", name: "New", addedAt: 99 });
    installInvoke({ torrent_add: () => created });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.addDownload("magnet:x", "C:/dl", "game-9", "Source");
    });
    expect(result.current.downloads.map((d) => d.id)).toEqual(["new-1"]);

    await act(async () => {
      await result.current.addDownload("magnet:x", "C:/dl");
    });
    expect(result.current.downloads).toHaveLength(1);

    expect(invokeMock).toHaveBeenCalledWith(
      "torrent_add",
      expect.objectContaining({
        magnetUri: "magnet:x",
        savePath: "C:/dl",
        gameId: "game-9",
        sourceName: "Source",
      }),
    );
  });

  it("removes a download immediately and reloads history (happy path)", async () => {
    installInvoke({
      torrent_get_all: () => [makeDownload({ id: "d1" })],
      torrent_remove: () => undefined,
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));
    invokeMock.mockClear();

    await act(async () => {
      await result.current.removeDownload("d1", true);
    });

    expect(result.current.downloads).toHaveLength(0);
    expect(invokeMock).toHaveBeenCalledWith("torrent_remove", {
      id: "d1",
      deleteFiles: true,
    });
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "download_history_get"),
    ).toHaveLength(1);
  });

  it("flips status optimistically on pause and resume (happy path)", async () => {
    installInvoke({
      torrent_get_all: () => [makeDownload({ id: "d1", status: { kind: "downloading" } })],
      torrent_pause: () => undefined,
      torrent_resume: () => undefined,
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));

    await act(async () => {
      await result.current.pauseDownload("d1");
    });
    expect(result.current.downloads[0].status).toEqual({ kind: "paused" });
    expect(result.current.downloads[0].downloadSpeed).toBe(0);

    await act(async () => {
      await result.current.resumeDownload("d1");
    });
    expect(result.current.downloads[0].status).toEqual({ kind: "downloading" });

    expect(invokeMock).toHaveBeenCalledWith("torrent_pause", { id: "d1" });
    expect(invokeMock).toHaveBeenCalledWith("torrent_resume", { id: "d1" });
  });

  it("returns the backend counts from pauseAll and resumeAll (happy path)", async () => {
    installInvoke({ torrent_pause_all: () => 3, torrent_resume_all: () => 1 });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      expect(await result.current.pauseAll()).toBe(3);
      expect(await result.current.resumeAll()).toBe(1);
    });

    expect(invokeMock).toHaveBeenCalledWith("torrent_pause_all");
    expect(invokeMock).toHaveBeenCalledWith("torrent_resume_all");
  });

  it("persists the seed-after-complete preference to localStorage and the backend (happy path)", async () => {
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.setSeedConfig(true);
    });

    expect(result.current.seedAfterComplete).toBe(true);
    expect(localStorage.getItem("gamelib-seed-after-complete")).toBe("true");
    expect(invokeMock).toHaveBeenCalledWith("download_set_seed_config", {
      seedAfterComplete: true,
    });
  });

  it("sets priority, retries failures, and persists seed limits (happy path)", async () => {
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "d1", status: { kind: "error", message: "boom" } }),
      ],
      download_retry_all: () => 1,
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));

    await act(async () => {
      await result.current.setPriority("d1", 3);
    });
    expect(invokeMock).toHaveBeenCalledWith("download_set_priority", {
      id: "d1",
      priority: 3,
    });
    expect(result.current.downloads[0].priority).toBe(3);

    await act(async () => {
      await result.current.retryDownload("d1");
    });
    expect(invokeMock).toHaveBeenCalledWith("download_retry", { id: "d1" });

    let retried = 0;
    await act(async () => {
      retried = await result.current.retryAllFailed();
    });
    expect(retried).toBe(1);
    expect(invokeMock).toHaveBeenCalledWith("download_retry_all");

    await act(async () => {
      await result.current.setSeedLimits({ ratio: 2, minutes: 60 });
    });
    expect(localStorage.getItem("gamelib-seed-ratio-limit")).toBe("2");
    expect(invokeMock).toHaveBeenCalledWith("download_set_seed_limits", {
      ratio: 2,
      minutes: 60,
    });
  });

  it("rejects when a retry fails and reconciles from the engine (error path)", async () => {
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "d1", status: { kind: "error", message: "boom" } }),
      ],
      download_retry: () => {
        throw new Error("retry failed");
      },
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));

    await act(async () => {
      await expect(result.current.retryDownload("d1")).rejects.toThrow("retry failed");
    });
  });

  it("restores engine truth and rejects when pause fails (error path)", async () => {
    installInvoke({
      torrent_get_all: () => [makeDownload({ id: "d1", status: { kind: "downloading" } })],
      torrent_pause: () => {
        throw new Error("pause failed");
      },
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));
    const refreshesBefore = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === "torrent_get_all",
    ).length;

    await act(async () => {
      await expect(result.current.pauseDownload("d1")).rejects.toThrow("pause failed");
    });

    await waitFor(() =>
      expect(result.current.downloads[0].status.kind).toBe("downloading"),
    );
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "torrent_get_all").length,
    ).toBeGreaterThan(refreshesBefore);
  });

  it("reconciles from the engine and rejects when removal fails (error path)", async () => {
    installInvoke({
      torrent_get_all: () => [makeDownload({ id: "d1" })],
      torrent_remove: () => {
        throw new Error("remove failed");
      },
    });

    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));

    await act(async () => {
      await expect(result.current.removeDownload("d1")).rejects.toThrow("remove failed");
    });

    await waitFor(() => expect(result.current.downloads).toHaveLength(1));
  });

  it("applies download-progress snapshots and tolerates malformed payloads (error path)", async () => {
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    emitProgress("not-an-array");
    emitProgress({ unexpected: true });
    expect(result.current.downloads).toHaveLength(0);

    emitProgress([
      makeDownload({ id: "d1", progress: 0.25, status: { kind: "downloading" } }),
    ]);
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));
    expect(result.current.downloads[0].progress).toBe(0.25);

    emitProgress([
      { id: "partial", status: { kind: "downloading" } } as unknown as TorrentDownload,
    ]);
    await waitFor(() =>
      expect(result.current.downloads.map((d) => d.id)).toEqual(["partial"]),
    );
    expect(result.current.activeCount).toBe(1);
  });

  it("ignores progress entries without a status and still renders (error path)", async () => {
    function Probe() {
      const { downloads, activeCount, completedDownloads } = useDownloads();
      return (
        <span data-testid="probe">
          {`${activeCount}:${completedDownloads.length}:${downloads.map((d) => d.id).join(",")}`}
        </span>
      );
    }

    render(
      <DownloadProvider>
        <Probe />
      </DownloadProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("probe")).toHaveTextContent("0:0:"));

    emitProgress([
      { id: "ghost", name: "Ghost", progress: 0.5 } as unknown as TorrentDownload,
      makeDownload({ id: "d1", status: { kind: "downloading" } }),
    ]);
    await waitFor(() => expect(screen.getByTestId("probe")).toHaveTextContent("1:0:d1"));

    emitProgress([{ id: "ghost-only" } as unknown as TorrentDownload]);
    expect(screen.getByTestId("probe")).toHaveTextContent("1:0:d1");
  });

  it("skips byte-identical progress ticks via the fingerprint (happy path)", async () => {
    const renders = { n: 0 };
    function Probe() {
      const { downloads } = useDownloads();
      renders.n += 1;
      return <span data-testid="progress">{downloads.map((d) => d.progress).join(",")}</span>;
    }

    render(
      <DownloadProvider>
        <Probe />
      </DownloadProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("progress")).toHaveTextContent(""));

    const payload = [
      makeDownload({ id: "d1", progress: 0.4, status: { kind: "downloading" } }),
    ];
    emitProgress(payload);
    await waitFor(() => expect(screen.getByTestId("progress")).toHaveTextContent("0.4"));

    const rendersAfterTick = renders.n;
    emitProgress([
      makeDownload({ id: "d1", progress: 0.4, status: { kind: "downloading" } }),
    ]);
    expect(renders.n).toBe(rendersAfterTick);
  });

  it("smooths bursty speed samples so a one-second gap doesn't read as zero (happy path)", async () => {
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // A fast burst: raw 1 MB/s should be smoothed (alpha 0.4 → ~400 kB/s).
    emitProgress([
      makeDownload({
        id: "d1",
        downloadSpeed: 1_000_000,
        status: { kind: "downloading" },
      }),
    ]);
    await waitFor(() =>
      expect(result.current.downloads[0]!.downloadSpeed).toBeGreaterThan(0),
    );
    const afterBurst = result.current.downloads[0]!.downloadSpeed;
    expect(afterBurst).toBeGreaterThan(300_000);
    expect(afterBurst).toBeLessThan(500_000);

    // A one-second raw gap must decay the speed, not snap it to zero — the
    // transfer is still alive between pieces.
    emitProgress([
      makeDownload({
        id: "d1",
        downloadSpeed: 0,
        status: { kind: "downloading" },
      }),
    ]);
    await waitFor(() =>
      expect(result.current.downloads[0]!.downloadSpeed).toBeLessThan(afterBurst),
    );
    expect(result.current.downloads[0]!.downloadSpeed).toBeGreaterThan(0);

    // Paused downloads show exactly 0 and drop their smoothed state.
    emitProgress([
      makeDownload({ id: "d1", downloadSpeed: 500_000, status: { kind: "paused" } }),
    ]);
    await waitFor(() =>
      expect(result.current.downloads[0]!.downloadSpeed).toBe(0),
    );
  });

  it("toasts once on the not-completed to completed transition (happy path)", async () => {
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    emitProgress([makeDownload({ id: "d1", status: { kind: "downloading" } })]);
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));
    expect(showToastMock).not.toHaveBeenCalled();

    emitProgress([
      makeDownload({ id: "d1", status: { kind: "completed" }, addedAt: 2 }),
    ]);
    await waitFor(() =>
      expect(result.current.downloads[0].status.kind).toBe("completed"),
    );
    expect(showToastMock).toHaveBeenCalledTimes(1);
    expect(showToastMock.mock.calls[0][1]).toBe("success");
    expect(String(showToastMock.mock.calls[0][0])).toContain("download.complete");

    emitProgress([
      makeDownload({ id: "d1", status: { kind: "completed" }, addedAt: 2 }),
    ]);
    expect(showToastMock).toHaveBeenCalledTimes(1);
  });
});

describe("DownloadProvider deferred hydration", () => {
  it("subscribes immediately but hydrates settings, key, queue and history once under StrictMode", async () => {
    afterShellRevealedMock.mockImplementation((task: () => void) => {
      revealTasks.push(task);
      return () => {
        const index = revealTasks.indexOf(task);
        if (index >= 0) revealTasks.splice(index, 1);
      };
    });
    installInvoke({
      download_get_all_settings: () => ({
        settings: {},
        scheduler: {},
        seedAfterComplete: true,
        seedRatioLimit: 2,
        seedTimeLimitMinutes: 30,
        speedLimits: { downloadKbps: 100, uploadKbps: null, disableUpload: false },
        transportUtp: true,
        debridProvider: "none",
      }),
      download_get_debrid_key: () => null,
      torrent_get_all: () => [makeDownload({ id: "done", status: { kind: "completed" } })],
      download_history_get: () => [makeHistory()],
    });
    const strictWrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <DownloadProvider>{children}</DownloadProvider>
      </StrictMode>
    );

    const { result } = renderHook(() => useDownloads(), { wrapper: strictWrapper });
    await act(async () => {
      await Promise.resolve();
    });

    expect(listeners.get("download-progress")).toBeDefined();
    expect(revealTasks).toHaveLength(1);
    for (const command of [
      "download_get_all_settings",
      "download_get_debrid_key",
      "torrent_get_all",
      "download_history_get",
    ]) {
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === command)).toHaveLength(0);
    }

    act(() => {
      revealTasks[0]();
    });
    await waitFor(() => expect(result.current.loading).toBe(false));

    for (const command of [
      "download_get_all_settings",
      "download_get_debrid_key",
      "torrent_get_all",
      "download_history_get",
    ]) {
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === command)).toHaveLength(1);
    }
    expect(result.current.downloads.map((download) => download.id)).toEqual(["done"]);
    expect(result.current.history).toHaveLength(1);
    expect(result.current.seedAfterComplete).toBe(true);
    expect(result.current.seedLimits).toEqual({ ratio: 2, minutes: 30 });
    expect(result.current.speedLimits.downloadValue).toBe(100);
    expect(result.current.transportUtp).toBe(true);
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it("keeps progress and completion notifications live before deferred hydration", async () => {
    afterShellRevealedMock.mockImplementation((task: () => void) => {
      revealTasks.push(task);
      return () => {};
    });
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(listeners.get("download-progress")).toBeDefined());

    emitProgress([makeDownload({ id: "d1", status: { kind: "downloading" } })]);
    await waitFor(() => expect(result.current.downloads).toHaveLength(1));
    emitProgress([makeDownload({ id: "d1", status: { kind: "completed" }, addedAt: 2 })]);
    await waitFor(() =>
      expect(result.current.downloads[0].status.kind).toBe("completed"),
    );
    expect(showToastMock).toHaveBeenCalledTimes(1);
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "torrent_get_all")).toBe(false);

    act(() => {
      revealTasks[0]();
    });
    await waitFor(() =>
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "download_history_get")).toBe(true),
    );
    // The live event is newer than the deferred one-shot queue read.
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "torrent_get_all")).toBe(false);
    expect(result.current.downloads[0].status.kind).toBe("completed");
  });

  it("coalesces hidden-window progress while keeping completion toasts immediate", async () => {
    setHidden(true);
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    emitProgress([makeDownload({ id: "d1", status: { kind: "downloading" } })]);
    emitProgress([makeDownload({ id: "d1", status: { kind: "completed" }, addedAt: 2 })]);
    expect(result.current.downloads).toHaveLength(0);
    expect(showToastMock).toHaveBeenCalledTimes(1);

    setHidden(false);
    await waitFor(() =>
      expect(result.current.downloads[0].status.kind).toBe("completed"),
    );
    expect(result.current.downloads).toHaveLength(1);
  });

  it("does not let an older settings response overwrite a user edit", async () => {
    afterShellRevealedMock.mockImplementation((task: () => void) => {
      revealTasks.push(task);
      return () => {};
    });
    const remote = deferred<Record<string, unknown>>();
    localStorage.setItem("gamelib-dl-limit-download-value", "999");
    installInvoke({
      download_get_all_settings: () => remote.promise,
      download_set_seed_config: () => undefined,
    });
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(listeners.get("download-progress")).toBeDefined());

    act(() => {
      revealTasks[0]();
    });
    await waitFor(() =>
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "download_get_all_settings")).toBe(true),
    );
    await act(async () => {
      await result.current.setSeedConfig(true);
    });
    await act(async () => {
      remote.resolve({
        settings: {},
        scheduler: {},
        seedAfterComplete: false,
        seedRatioLimit: 0,
        seedTimeLimitMinutes: 0,
        speedLimits: { downloadKbps: 100, uploadKbps: null, disableUpload: false },
        transportUtp: true,
        debridProvider: "none",
      });
      await remote.promise;
    });

    await waitFor(() =>
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "download_history_get")).toBe(true),
    );
    expect(result.current.seedAfterComplete).toBe(true);
    expect(result.current.speedLimits.downloadValue).toBe(100);
    expect(result.current.transportUtp).toBe(true);
  });

  it("invalidates a stale keychain response when the key is edited during the settings await", async () => {
    afterShellRevealedMock.mockImplementation((task: () => void) => {
      revealTasks.push(task);
      return () => {};
    });
    const settings = deferred<Record<string, unknown>>();
    let keyReads = 0;
    installInvoke({
      download_get_all_settings: () => settings.promise,
      download_set_debrid_key: () => undefined,
      // First read verifies the user's new key; the later startup read returns
      // the older keychain value that must not overwrite that edit.
      download_get_debrid_key: () => (++keyReads === 1 ? "new-key" : "stale-key"),
      download_set_debrid_config: () => undefined,
    });
    const { result } = renderDownloadsHook();
    await waitFor(() => expect(listeners.get("download-progress")).toBeDefined());

    act(() => {
      revealTasks[0]();
    });
    await waitFor(() =>
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "download_get_all_settings")).toBe(true),
    );
    act(() => {
      result.current.setDebridApiKey("new-key");
    });
    await waitFor(() =>
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "download_set_debrid_config")).toBe(true),
    );
    expect(result.current.debridApiKey).toBe("new-key");

    await act(async () => {
      settings.resolve({
        settings: {},
        scheduler: {},
        seedAfterComplete: false,
        seedRatioLimit: 0,
        seedTimeLimitMinutes: 0,
        speedLimits: { downloadKbps: null, uploadKbps: null, disableUpload: false },
        transportUtp: false,
        debridProvider: "none",
      });
      await settings.promise;
    });
    await waitFor(() =>
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === "download_history_get")).toBe(true),
    );

    expect(keyReads).toBe(2);
    expect(result.current.debridApiKey).toBe("new-key");
  });
});

describe("ActiveDownloadCountContext", () => {
  it("returns 0 when no provider is mounted (happy path)", () => {
    const { result } = renderHook(() => useActiveDownloadCount());
    expect(result.current).toBe(0);
  });

  it("updates only on real active-count changes, not progress churn (happy path)", async () => {
    installInvoke({
      torrent_get_all: () => [
        makeDownload({ id: "d1", status: { kind: "downloading" }, progress: 0.1 }),
      ],
    });

    const countRenders = { n: 0 };
    function CountProbe() {
      const count = useActiveDownloadCount();
      countRenders.n += 1;
      return <span data-testid="count">{count}</span>;
    }
    function FullProbe() {
      const { downloads, activeCount } = useDownloads();
      return (
        <span data-testid="full">
          {`${activeCount}:${downloads.map((d) => d.progress).join(",")}`}
        </span>
      );
    }

    render(
      <DownloadProvider>
        <CountProbe />
        <FullProbe />
      </DownloadProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));
    expect(screen.getByTestId("full")).toHaveTextContent("1:0.1");

    const rendersAfterHydrate = countRenders.n;

    emitProgress([
      makeDownload({
        id: "d1",
        status: { kind: "downloading" },
        progress: 0.5,
        downloadSpeed: 2048,
      }),
    ]);
    await waitFor(() => expect(screen.getByTestId("full")).toHaveTextContent("1:0.5"));
    expect(countRenders.n).toBe(rendersAfterHydrate);
    expect(screen.getByTestId("count")).toHaveTextContent("1");

    emitProgress([
      makeDownload({
        id: "d1",
        status: { kind: "downloading" },
        progress: 0.5,
        downloadSpeed: 2048,
      }),
      makeDownload({ id: "d2", status: { kind: "completed" }, addedAt: 5 }),
    ]);
    await waitFor(() => expect(screen.getByTestId("full")).toHaveTextContent("1:0.5,"));
    expect(countRenders.n).toBe(rendersAfterHydrate);

    emitProgress([
      makeDownload({
        id: "d1",
        status: { kind: "downloading" },
        progress: 0.5,
        downloadSpeed: 2048,
      }),
      makeDownload({ id: "d3", status: { kind: "downloading" }, addedAt: 6 }),
    ]);
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("2"));
    expect(countRenders.n).toBeGreaterThan(rendersAfterHydrate);
  });
});
