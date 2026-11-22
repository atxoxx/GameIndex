import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DownloadProvider,
  useDownloadActions,
  useDownloadLive,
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

    emitProgress([makeDownload({ downloaded: 500, progress: 0.5, downloadSpeed: 100 })]);

    await waitFor(() =>
      expect(live.result.current.downloads[0]?.downloaded).toBe(500),
    );
    // The actions object is identity-stable, so the progress commit never
    // touches this consumer (previously it re-rendered on every tick).
    expect(actionRenders).toBe(rendersBeforeTick);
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
});
