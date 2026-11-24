import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userDataPath: vi.fn(() => ""),
  kvGetJson: vi.fn(),
  kvSetJson: vi.fn(),
  mergePluginConfigValues: vi.fn(),
}));

vi.mock("../lib/paths", () => ({ userDataPath: mocks.userDataPath }));
vi.mock("./db/sqlite", () => ({
  kvGetJson: mocks.kvGetJson,
  kvSetJson: mocks.kvSetJson,
}));
vi.mock("./db/codecs", () => ({
  mergePluginConfigValues: mocks.mergePluginConfigValues,
}));

import {
  parkLegacyJsonDocuments,
  resetParkedLegacyJson,
} from "./legacyJson";

const PARKED_KEY = "storage:legacy-json-parked";
let root = "";

function writeLegacyFile(name = "library.json", content = "{}"): string {
  const file = path.join(root, name);
  fs.writeFileSync(file, content);
  return file;
}

beforeEach(() => {
  resetParkedLegacyJson();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gi-legacy-json-"));
  mocks.userDataPath.mockReset();
  mocks.userDataPath.mockReturnValue(root);
  mocks.kvGetJson.mockReset();
  mocks.kvGetJson.mockReturnValue(null);
  mocks.kvSetJson.mockReset();
  mocks.mergePluginConfigValues.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  resetParkedLegacyJson();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("parkLegacyJsonDocuments completion marker", () => {
  it("returns only a trusted versioned completion marker without touching the filesystem", () => {
    const marker = {
      version: 2,
      complete: true,
      at: 1,
      dir: path.join(root, "json-backup-old"),
      files: ["library.json"],
      pluginConfigs: 0,
    };
    mocks.kvGetJson.mockReturnValue(marker);
    const legacy = writeLegacyFile();
    const stat = vi.spyOn(fs, "statSync");
    const readdir = vi.spyOn(fs, "readdirSync");

    expect(parkLegacyJsonDocuments()).toEqual({
      dir: marker.dir,
      files: marker.files,
      pluginConfigs: 0,
    });
    expect(mocks.kvGetJson).toHaveBeenCalledWith(PARKED_KEY);
    expect(mocks.userDataPath).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
    expect(readdir).not.toHaveBeenCalled();
    expect(mocks.kvSetJson).not.toHaveBeenCalled();
    expect(fs.existsSync(legacy)).toBe(true);
  });

  it("treats an unversioned legacy marker as untrusted and upgrades it after a fresh sweep", () => {
    const legacyMarker = {
      at: 1,
      dir: path.join(root, "json-backup-old"),
      files: ["library.json"],
      pluginConfigs: 1,
    };
    mocks.kvGetJson.mockReturnValue(legacyMarker);
    const leftover = writeLegacyFile("sources.json");

    const result = parkLegacyJsonDocuments();

    expect(result.files).toEqual(["sources.json"]);
    expect(fs.existsSync(leftover)).toBe(false);
    expect(mocks.kvSetJson).toHaveBeenCalledWith(PARKED_KEY, {
      version: 2,
      complete: true,
      at: expect.any(Number),
      dir: result.dir,
      files: ["sources.json"],
      pluginConfigs: 0,
      previous: legacyMarker,
    });
  });

  it.each([
    { version: 1, complete: true },
    { version: 2, complete: false },
  ])("does not trust an incomplete or old-version marker: %j", (markerFields) => {
    mocks.kvGetJson.mockReturnValue({
      ...markerFields,
      at: 1,
      dir: null,
      files: [],
      pluginConfigs: 0,
    });
    writeLegacyFile();

    expect(parkLegacyJsonDocuments().files).toEqual(["library.json"]);
    expect(mocks.kvSetJson).toHaveBeenCalledWith(
      PARKED_KEY,
      expect.objectContaining({ version: 2, complete: true }),
    );
  });

  it("records an empty successful sweep and skips the next launch", () => {
    expect(parkLegacyJsonDocuments()).toEqual({
      dir: null,
      files: [],
      pluginConfigs: 0,
    });
    expect(mocks.kvSetJson).toHaveBeenCalledWith(PARKED_KEY, {
      version: 2,
      complete: true,
      at: expect.any(Number),
      dir: null,
      files: [],
      pluginConfigs: 0,
    });

    const marker = mocks.kvSetJson.mock.calls[0][1];
    mocks.kvGetJson.mockReturnValue(marker);
    mocks.userDataPath.mockClear();
    resetParkedLegacyJson();
    const stat = vi.spyOn(fs, "statSync");
    const readdir = vi.spyOn(fs, "readdirSync");

    expect(parkLegacyJsonDocuments()).toEqual({ dir: null, files: [], pluginConfigs: 0 });
    expect(mocks.userDataPath).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
    expect(readdir).not.toHaveBeenCalled();
    expect(mocks.kvSetJson).toHaveBeenCalledOnce();
  });

  it("still sweeps and parks files when reading the marker fails", () => {
    mocks.kvGetJson.mockImplementation(() => {
      throw new Error("kv unavailable");
    });
    const legacy = writeLegacyFile();

    const result = parkLegacyJsonDocuments();

    expect(result.files).toEqual(["library.json"]);
    expect(fs.existsSync(legacy)).toBe(false);
    expect(fs.existsSync(path.join(result.dir as string, "library.json"))).toBe(true);
    expect(mocks.kvSetJson).toHaveBeenCalledWith(
      PARKED_KEY,
      expect.objectContaining({ files: ["library.json"], pluginConfigs: 0 }),
    );
    expect(console.error).toHaveBeenCalledWith(
      "[legacy-json] could not read the completion marker from kv.db:",
      expect.any(Error),
    );
  });

  it("does not trust a malformed marker", () => {
    mocks.kvGetJson.mockReturnValue({ dir: null, files: "library.json", pluginConfigs: 0 });
    writeLegacyFile();

    expect(parkLegacyJsonDocuments().files).toEqual(["library.json"]);
    expect(mocks.kvSetJson).toHaveBeenCalledOnce();
  });

  it("leaves a legacy marker untrusted after a partial failure and retries next launch", () => {
    const legacyMarker = {
      at: 1,
      dir: path.join(root, "json-backup-old"),
      files: ["library.json"],
      pluginConfigs: 0,
    };
    mocks.kvGetJson.mockReturnValue(legacyMarker);
    const legacy = writeLegacyFile();
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("locked"), { code: "EACCES" });
    });

    expect(parkLegacyJsonDocuments().files).toEqual([]);
    expect(mocks.kvSetJson).not.toHaveBeenCalled();
    expect(fs.existsSync(legacy)).toBe(true);

    rename.mockRestore();
    resetParkedLegacyJson();

    expect(parkLegacyJsonDocuments().files).toEqual(["library.json"]);
    expect(mocks.kvSetJson).toHaveBeenCalledWith(PARKED_KEY, {
      version: 2,
      complete: true,
      at: expect.any(Number),
      dir: expect.any(String),
      files: ["library.json"],
      pluginConfigs: 0,
      previous: legacyMarker,
    });
  });

  it("does not write a trusted marker when a legacy file cannot be inspected", () => {
    const legacy = writeLegacyFile();
    vi.spyOn(fs, "statSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("unreadable"), { code: "EACCES" });
    });

    expect(parkLegacyJsonDocuments().files).toEqual([]);
    expect(mocks.kvSetJson).not.toHaveBeenCalled();
    expect(fs.existsSync(legacy)).toBe(true);
  });

  it("keeps a successful sweep recoverable when writing the marker fails", () => {
    const legacy = writeLegacyFile();
    mocks.kvSetJson.mockImplementationOnce(() => {
      throw new Error("kv write failed");
    });

    expect(() => parkLegacyJsonDocuments()).not.toThrow();
    expect(fs.existsSync(legacy)).toBe(false);

    resetParkedLegacyJson();
    mocks.kvGetJson.mockReturnValue(null);
    expect(parkLegacyJsonDocuments().files).toEqual([]);
    expect(mocks.kvSetJson).toHaveBeenCalledTimes(2);
  });

  it("still migrates and parks plugin configs before recording completion", () => {
    const config = path.join(root, "plugins", "example", "config.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ values: { token: "ciphertext" } }));

    const result = parkLegacyJsonDocuments();

    expect(result.pluginConfigs).toBe(1);
    expect(mocks.mergePluginConfigValues).toHaveBeenCalledWith("example", {
      token: "ciphertext",
    });
    expect(fs.existsSync(config)).toBe(false);
    expect(
      fs.existsSync(path.join(result.dir as string, "plugins", "example", "config.json")),
    ).toBe(true);
    expect(mocks.kvSetJson).toHaveBeenCalledWith(
      PARKED_KEY,
      expect.objectContaining({ pluginConfigs: 1 }),
    );
  });

  it("does not mark an invalid plugin config complete", () => {
    const config = path.join(root, "plugins", "example", "config.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, "not json");

    expect(parkLegacyJsonDocuments()).toEqual({ dir: null, files: [], pluginConfigs: 0 });
    expect(mocks.mergePluginConfigValues).not.toHaveBeenCalled();
    expect(mocks.kvSetJson).not.toHaveBeenCalled();
    expect(fs.existsSync(config)).toBe(true);
  });
});
