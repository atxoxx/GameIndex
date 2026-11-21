import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import ImportModal from "./ImportModal";
import { getTasksSnapshot, resetTasksForTest } from "../state/taskStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

const invokeMock = vi.mocked(invoke);

describe("ImportModal import task", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    resetTasksForTest();
  });

  it("reports a completed import task and keeps the confirmed rows", async () => {
    const onConfirm = vi.fn();
    render(
      <ImportModal
        exeInfos={[{ path: "C:\\Games\\Alpha\\Alpha.exe", size: 1024, modifiedAt: 1 }]}
        rootPath="C:\\Games"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );

    fireEvent.click(screen.getByText("common.next"));

    const importButton = await screen.findByText("import.confirm.importButton");
    await waitFor(() => expect(importButton.closest("button")).toBeEnabled());
    fireEvent.click(importButton);

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toHaveLength(1);

    expect(getTasksSnapshot()[0]).toMatchObject({
      area: "import",
      title: "tasks.import",
      status: "done",
      total: 1,
      completed: 1,
    });
  });

  it("stops after the in-flight item, keeps it, and cancels the task", async () => {
    let resolveDetail!: (value: unknown) => void;
    let detailCalls = 0;
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "search_store_games") {
        return Promise.resolve([
          {
            id: 1,
            name: "Alpha Relinked",
            slug: "alpha-relinked",
            summary: null,
            rating: null,
            aggregatedRating: null,
            coverUrl: null,
            logoUrl: null,
            genres: [],
            platforms: [],
            firstReleaseDate: null,
            totalRatingCount: 0,
            hypes: 0,
          },
        ]);
      }
      if (cmd === "get_store_game_detail") {
        detailCalls += 1;
        // The link preview fails (shows the fallback card), the import lookup
        // then stays in flight so cancel can land on a running item.
        if (detailCalls === 1) return Promise.resolve(null);
        return new Promise((resolve) => {
          resolveDetail = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const onConfirm = vi.fn();
    render(
      <ImportModal
        exeInfos={[
          { path: "C:\\Games\\Alpha\\Alpha.exe", size: 1024, modifiedAt: 1 },
          { path: "C:\\Games\\Beta\\Beta.exe", size: 2048, modifiedAt: 2 },
        ]}
        rootPath="C:\\Games"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );

    const next = await screen.findByText("common.next");
    await waitFor(() => expect(next.closest("button")).toBeEnabled());
    fireEvent.click(next);

    fireEvent.click(await screen.findByText("Alpha Relinked", {}, { timeout: 2000 }));
    fireEvent.click(screen.getByText("common.next"));

    const importButton = await screen.findByText("import.confirm.importButton");
    fireEvent.click(importButton);

    fireEvent.click(await screen.findByText("tasks.cancel"));
    expect(getTasksSnapshot()[0].status).toBe("cancelling");

    resolveDetail({
      title: "Alpha Relinked",
      description: null,
      developer: null,
      publisher: null,
      releaseDate: null,
      genres: [],
      images: { icon: null, cover: null, hero: null, banner: null, logo: null },
      sourceUrl: null,
      sourceName: "IGDB",
    });

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toHaveLength(1);

    expect(getTasksSnapshot()[0]).toMatchObject({
      area: "import",
      status: "cancelled",
      total: 2,
      completed: 1,
    });
  });
});
