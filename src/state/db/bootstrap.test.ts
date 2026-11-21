/**
 * Bootstrap ordering: the domain and kv connections must be opened before any
 * legacy document is parked or imported, and open errors must propagate from
 * the explicit entry point while the legacy `ensureStorage()` shim stays quiet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => process.cwd()) },
}));

vi.mock("../../../electron/main/state/db/sqlite", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../electron/main/state/db/sqlite")
  >();
  return { ...actual, openDb: vi.fn() };
});

vi.mock("../../../electron/main/state/db/importLegacy", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../electron/main/state/db/importLegacy")
  >();
  return { ...actual, importDomainIfNeeded: vi.fn() };
});

vi.mock("../../../electron/main/state/legacyJson", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../electron/main/state/legacyJson")
  >();
  return { ...actual, parkLegacyJsonDocuments: vi.fn(() => ({ dir: null, files: [], pluginConfigs: 0 })) };
});

import {
  bootstrapStorage,
  ensureStorage,
} from "../../../electron/main/state/db/index";
import { openDb } from "../../../electron/main/state/db/sqlite";
import { importDomainIfNeeded } from "../../../electron/main/state/db/importLegacy";
import { parkLegacyJsonDocuments } from "../../../electron/main/state/legacyJson";

const openDbMock = vi.mocked(openDb);
const importMock = vi.mocked(importDomainIfNeeded);
const parkMock = vi.mocked(parkLegacyJsonDocuments);

beforeEach(() => {
  vi.clearAllMocks();
  openDbMock.mockImplementation(() => ({} as never));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bootstrapStorage()", () => {
  it("propagates a typed open error before parking or importing anything", () => {
    const failure = new Error("disk unavailable");
    openDbMock.mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => bootstrapStorage("games")).toThrow(failure);
    expect(parkMock).not.toHaveBeenCalled();
    expect(importMock).not.toHaveBeenCalled();
  });

  it("opens the domain and kv first, then parks and imports both domains", () => {
    bootstrapStorage("games");

    expect(openDbMock.mock.calls).toEqual([["games"], ["kv"]]);
    expect(parkMock).toHaveBeenCalledTimes(1);
    expect(importMock.mock.calls).toEqual([["games"], ["kv"]]);
    expect(openDbMock.mock.invocationCallOrder[0]).toBeLessThan(
      parkMock.mock.invocationCallOrder[0],
    );
    expect(parkMock.mock.invocationCallOrder[0]).toBeLessThan(
      importMock.mock.invocationCallOrder[0],
    );
  });

  it("keeps the legacy ensureStorage() shim harmless on failure", () => {
    openDbMock.mockImplementation(() => {
      throw new Error("kv down");
    });

    expect(() => ensureStorage("games")).not.toThrow();
    expect(openDbMock).toHaveBeenCalledWith("games");
  });
});
