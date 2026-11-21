/**
 * The legacy-import guard must not permanently skip a domain when the kv flag
 * read itself fails: only a *successful* read makes the attempt final.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { on: vi.fn(), getPath: vi.fn(() => process.cwd()) },
}));

vi.mock("../../../electron/main/state/db/sqlite", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../electron/main/state/db/sqlite")
  >();
  return { ...actual, kvGet: vi.fn() };
});

import { kvGet } from "../../../electron/main/state/db/sqlite";
import {
  importDomainIfNeeded,
  isImportAttempted,
  migrationKey,
  resetImportAttempts,
} from "../../../electron/main/state/db/importLegacy";

const kvGetMock = vi.mocked(kvGet);

beforeEach(() => {
  resetImportAttempts();
  kvGetMock.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("importDomainIfNeeded()", () => {
  it("does not mark the domain attempted when the flag read throws", () => {
    kvGetMock.mockImplementation(() => {
      throw new Error("kv unavailable");
    });

    importDomainIfNeeded("games");

    expect(isImportAttempted("games")).toBe(false);
    expect(kvGetMock).toHaveBeenCalledWith(migrationKey("games"));
  });

  it("marks the domain attempted after a successful flag read", () => {
    kvGetMock.mockReturnValue("already-imported");

    importDomainIfNeeded("games");

    expect(isImportAttempted("games")).toBe(true);
  });

  it("retries on the next call after a transient kv failure", () => {
    kvGetMock.mockImplementationOnce(() => {
      throw new Error("transient");
    });
    importDomainIfNeeded("games");
    expect(isImportAttempted("games")).toBe(false);

    kvGetMock.mockReturnValueOnce("flag");
    importDomainIfNeeded("games");

    expect(isImportAttempted("games")).toBe(true);
    expect(kvGetMock).toHaveBeenCalledTimes(2);
  });

  it("keys the flag per domain", () => {
    expect(migrationKey("games")).toBe("migration:games-v1");
    expect(migrationKey("saves")).toBe("migration:saves-v1");
  });
});
