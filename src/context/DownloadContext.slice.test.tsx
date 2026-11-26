import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DownloadProvider,
  useDownloadActions,
  useDownloadLive,
  usePresenceDownloads,
  type DownloadLiveValue,
} from "./DownloadContext";
import type { TorrentDownload } from "../types/download";

const { invokeMock, listenMock, listeners } = vi.hoisted(() => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  return {
    listeners,
    invokeMock: vi.fn(async (cmd: string) => {
      if (cmd === "download_history_get") return [];
      if (cmd === "download_get_all_settings") return null;
      if (cmd === "torrent_get_all") return [];
      return undefined;
    }),
    listenMock: vi.fn(
      async (event: string, cb: (event: { payload: unknown }) => void) => {
        listeners.set(event, cb);
        return () => listeners.delete(event);
      },
    ),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("./ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("./LanguageContext", () => ({ useLanguage: () => ({ t: (key: string) => key }) }));

function makeDownload(overrides: Partial<TorrentDownload> = {}): TorrentDownload {
  return {
    id: "d1",
    name: "Portal",
    downloaded: 0,
    totalSize: 1000,
    progress: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    peers: 0,
    seeds: 0,
    status: { kind: "downloading" },
    sourceUri: "magnet:?xt=1",
    kind: "torrent",
    extracted: false,
    autoExtract: false,
    savePath: "C:/games",
    gameId: null,
    gamePoster: null,
    sourceName: "Test",
    addedAt: 1,
    completedAt: null,
    peakSpeed: 0,
    debridCached: null,
    shouldSeed: false,
    magnetUri: null,
    scheduledStartAt: null,
    priority: 0,
    uploaded: 0,
    postActionStatus: null,
    files: [],
    ...overrides,
  } as TorrentDownload;
}

function emitProgress(payload: unknown) {
  const handler = listeners.get("download-progress");
  if (!handler) throw new Error("download-progress listener was not registered");
  act(() => {
    handler({ payload });
  });
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <DownloadProvider>{children}</DownloadProvider>
);

describe("DownloadContext split surfaces", () => {
  beforeEach(() => {
    localStorage.clear();
    listeners.clear();
    invokeMock.mockClear();
    listenMock.mockClear();
  });

  it("does not re-render an actions-only consumer on a progress tick", async () => {
    let actionRenders = 0;
    const actions = renderHook(
      () => {
        actionRenders += 1;
        return useDownloadActions();
      },
      { wrapper },
    );
    const live = renderHook<DownloadLiveValue, unknown>(
      () => useDownloadLive(),
      { wrapper },
    );

    await waitFor(() => expect(actionRenders).toBeGreaterThan(0));
    await waitFor(() => expect(listeners.get("download-progress")).toBeDefined());
    const rendersBeforeTick = actionRenders;
    const removeBefore = actions.result.current.removeDownload;
    const pauseBefore = actions.result.current.pauseDownload;

    emitProgress([makeDownload({ downloaded: 500, progress: 0.5, downloadSpeed: 100 })]);

    await waitFor(() =>
      expect(live.result.current.downloads[0]?.downloaded).toBe(500),
    );
    // The actions object is identity-stable, so the progress commit never
    // touches this consumer (previously it re-rendered on every tick).
    expect(actionRenders).toBe(rendersBeforeTick);
    expect(actions.result.current.removeDownload).toBe(removeBefore);
    expect(actions.result.current.pauseDownload).toBe(pauseBefore);
    expect(typeof actions.result.current.pauseDownload).toBe("function");
  });

  it("delivers the newest snapshot to live consumers", async () => {
    const live = renderHook<DownloadLiveValue, unknown>(
      () => useDownloadLive(),
      { wrapper },
    );
    await waitFor(() => expect(listeners.get("download-progress")).toBeDefined());

    emitProgress([
      makeDownload({ id: "d1", downloaded: 100, progress: 0.1 }),
      makeDownload({ id: "d2", downloaded: 50, progress: 0.05 }),
    ]);
    await waitFor(() => expect(live.result.current.activeCount).toBe(2));

    emitProgress([
      makeDownload({ id: "d2", downloaded: 900, progress: 0.9, status: { kind: "completed" } }),
    ]);
    await waitFor(() => expect(live.result.current.completedDownloads).toHaveLength(1));
    expect(live.result.current.activeCount).toBe(0);
  });

  it("applies compact per-file progress patches to cached file rows", async () => {
    const live = renderHook<DownloadLiveValue, unknown>(
      () => useDownloadLive(),
      { wrapper },
    );
    await waitFor(() => expect(listeners.get("download-progress")).toBeDefined());

    const files = [
      { name: "setup.exe", size: 100, downloaded: 100, progress: 1, selected: true },
      { name: "Teardown-1.ftp", size: 1000, downloaded: 50, progress: 0.05, selected: true },
      { name: "Teardown-2.ftp", size: 1000, downloaded: 0, progress: 0, selected: true },
    ];
    const initial = {
      ...makeDownload({
        downloaded: 150,
        totalSize: 2100,
        progress: 150 / 2100,
        files,
      }),
      filesRevision: 0,
      fileProgressRevision: 1,
    };
    emitProgress([initial]);
    await waitFor(() => expect(live.result.current.downloads[0]?.files).toHaveLength(3));

    const update = {
      ...makeDownload({
        downloaded: 1530,
        totalSize: 2100,
        progress: 1530 / 2100,
      }),
      files: undefined,
      filesRevision: 0,
      fileProgressRevision: 2,
      fileProgress: [[1, 500, 0.5], [2, 930, 0.93]] as Array<[number, number, number]>,
    };
    emitProgress([update]);

    await waitFor(() => {
      expect(live.result.current.downloads[0]?.files.map((file) => file.progress)).toEqual([
        1,
        0.5,
        0.93,
      ]);
    });
    expect(live.result.current.downloads[0]?.files.map((file) => file.downloaded)).toEqual([
      100,
      500,
      930,
    ]);
  });

  it("keeps presence downloads narrow and ignores completed-only updates", async () => {
    let renders = 0;
    const presence = renderHook(
      () => {
        renders += 1;
        return usePresenceDownloads();
      },
      { wrapper },
    );
    await waitFor(() => expect(listeners.get("download-progress")).toBeDefined());
    const rendersWithoutWork = renders;

    emitProgress([
      makeDownload({ id: "done", status: { kind: "completed" }, progress: 1 }),
      makeDownload({ id: "error", status: { kind: "error", message: "nope" } }),
    ]);
    await Promise.resolve();
    expect(presence.result.current).toEqual([]);

    emitProgress([makeDownload({ id: "active", progress: 0.3 })]);
    await waitFor(() =>
      expect(presence.result.current.map((download) => download.id)).toEqual(["active"]),
    );
    expect(renders).toBeGreaterThan(rendersWithoutWork);
  });
});
