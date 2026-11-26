import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  games: [] as Array<{
    id: string;
    name: string;
    installed: boolean;
    steamAppId?: number;
    epicNamespace?: string;
    epicCatalogItemId?: string;
  }>,
  steamManifestPaths: vi.fn(async () => new Map<number, string>()),
  epicManifestsDir: vi.fn(() => path.join(process.cwd(), "missing-epic-manifests")),
}));

vi.mock("../../ipc", () => ({ emit: vi.fn() }));
vi.mock("../../state/libraryStore", () => ({ listStoreWatcherGames: () => h.games }));
vi.mock("./steam", () => ({
  steamManifestPaths: h.steamManifestPaths,
  steamManifestFor: vi.fn(async () => null),
}));
vi.mock("./epic", () => ({
  epicManifestsDir: h.epicManifestsDir,
  parseEpicItem: vi.fn(() => null),
}));
vi.mock("./exe", () => ({ measureFolder: vi.fn(), resolveExecutable: vi.fn() }));

let watcher: typeof import("./watcher") | null = null;

describe("store watcher Steam inventory", () => {
  beforeEach(() => {
    vi.resetModules();
    h.games = [];
    h.steamManifestPaths.mockClear();
    h.epicManifestsDir.mockClear();
  });

  afterEach(() => {
    watcher?.stopStoreWatchers();
    watcher = null;
    vi.resetModules();
  });

  it("skips the Steam manifest inventory when there are no targets", async () => {
    watcher = await import("./watcher");
    watcher.nudgeStoreInstalls();

    await vi.waitFor(() => expect(h.epicManifestsDir).toHaveBeenCalledOnce());
    expect(h.steamManifestPaths).not.toHaveBeenCalled();
  });

  it("skips the Steam manifest inventory for Epic-only targets", async () => {
    h.games = [{
      id: "epic-1",
      name: "Epic Game",
      installed: false,
      epicNamespace: "namespace",
      epicCatalogItemId: "item",
    }];
    watcher = await import("./watcher");
    watcher.nudgeStoreInstalls();

    await vi.waitFor(() => expect(h.epicManifestsDir).toHaveBeenCalledOnce());
    expect(h.steamManifestPaths).not.toHaveBeenCalled();
  });

  it("still inventories Steam manifests when a Steam target is enabled", async () => {
    h.games = [{ id: "steam-1", name: "Steam Game", installed: false, steamAppId: 730 }];
    watcher = await import("./watcher");
    watcher.nudgeStoreInstalls();

    await vi.waitFor(() => expect(h.epicManifestsDir).toHaveBeenCalledOnce());
    expect(h.steamManifestPaths).toHaveBeenCalledOnce();
  });
});
