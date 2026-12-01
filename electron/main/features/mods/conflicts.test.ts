import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeConflicts, normalizeConflictPath } from "./conflicts";

const roots: string[] = [];

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-conflicts-"));
  roots.push(dir);
  return dir;
}

function files(root: string, entries: Record<string, string>): string {
  for (const [relative, content] of Object.entries(entries)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

function folder(id: string, root: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    path: root,
    kind: "folder",
    enabled: true,
    loadOrder: 0,
    ...overrides,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("computeConflicts", () => {
  it("normalizes deployment prefixes and case before comparing", () => {
    expect(normalizeConflictPath("Data\\Textures\\A.DDS")).toBe("textures/a.dds");
    expect(normalizeConflictPath("BepInEx/plugins/Mod/Plugin.dll")).toBe("mod/plugin.dll");
    expect(normalizeConflictPath("Content/Paks/pakchunk0.pak")).toBe("pakchunk0.pak");
    // Project Zomboid items wrap each mod in mods/<Name>/.
    expect(normalizeConflictPath("mods/Alpha/media/lua/shared/x.lua")).toBe(
      "media/lua/shared/x.lua",
    );
    expect(normalizeConflictPath("mods/Alpha/common/media/lua/shared/x.lua")).toBe(
      "media/lua/shared/x.lua",
    );
  });

  it("compares Project Zomboid media trees across Workshop items", async () => {
    const a = files(tmpRoot(), {
      "mods/Alpha/media/lua/shared/x.lua": "a",
      "mods/Alpha/common/media/lua/shared/y.lua": "a",
      "mods/Alpha/42/mod.info": "a",
      "mods/Alpha/42/poster.png": "a",
    });
    const b = files(tmpRoot(), {
      "mods/Beta/media/lua/shared/x.lua": "b",
      "mods/Beta/media/lua/shared/y.lua": "b",
      "mods/Beta/42/mod.info": "b",
      "mods/Beta/42/poster.png": "b",
    });

    const conflicts = await computeConflicts([folder("a", a), folder("b", b)]);

    expect(conflicts.map((c) => c.relativePath)).toEqual([
      "media/lua/shared/x.lua",
      "media/lua/shared/y.lua",
    ]);
  });

  it("reports a shared file and picks the highest enabled order", async () => {
    const a = files(tmpRoot(), { "Data/Textures/A.dds": "a" });
    const b = files(tmpRoot(), { "textures/a.dds": "b" });

    const conflicts = await computeConflicts([
      folder("a", a, { loadOrder: 0 }),
      folder("b", b, { loadOrder: 1 }),
    ]);

    expect(conflicts).toEqual([
      {
        relativePath: "textures/a.dds",
        modIds: ["a", "b"],
        winnerModId: "b",
        disabledModIds: [],
      },
    ]);
  });

  it("ignores workshop metadata that every item ships", async () => {
    const a = files(tmpRoot(), {
      "About/About.xml": "<about />",
      "preview.png": "png",
      "Maps/Shared.map": "a",
    });
    const b = files(tmpRoot(), {
      "About/About.xml": "<about />",
      "preview.png": "png",
      "Maps/Shared.map": "b",
    });

    const conflicts = await computeConflicts([folder("a", a), folder("b", b)]);

    expect(conflicts.map((c) => c.relativePath)).toEqual(["maps/shared.map"]);
  });

  it("reports no conflict when only metadata overlaps", async () => {
    const a = files(tmpRoot(), { "About/About.xml": "a", "README.md": "a" });
    const b = files(tmpRoot(), { "About/About.xml": "b", "README.md": "b" });

    expect(await computeConflicts([folder("a", a), folder("b", b)])).toEqual([]);
  });

  it("covers single-file providers such as plugins and DLLs", async () => {
    const a = files(tmpRoot(), { "Foo.esp": "a" });
    const b = files(tmpRoot(), { "Foo.esp": "b" });
    const loose = files(tmpRoot(), { "mods/Foo.esp": "c" });

    const conflicts = await computeConflicts([
      folder("folder-a", a),
      { id: "plugin-a", path: path.join(a, "Foo.esp"), kind: "plugin", enabled: true, loadOrder: 1 },
      { id: "plugin-b", path: path.join(b, "Foo.esp"), kind: "plugin", enabled: true, loadOrder: 2 },
      { id: "plugin-c", path: path.join(loose, "mods/Foo.esp"), kind: "plugin", enabled: true, loadOrder: 3 },
    ]);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].relativePath).toBe("foo.esp");
    expect(conflicts[0].modIds).toEqual([
      "folder-a",
      "plugin-a",
      "plugin-b",
      "plugin-c",
    ]);
    expect(conflicts[0].winnerModId).toBe("plugin-c");
  });

  it("leaves the winner empty when every provider is disabled", async () => {
    const a = files(tmpRoot(), { "shared/x.bin": "a" });
    const b = files(tmpRoot(), { "shared/x.bin": "b" });

    const [conflict] = await computeConflicts([
      folder("a", a, { enabled: false, loadOrder: 0 }),
      folder("b", b, { enabled: false, loadOrder: 1 }),
    ]);

    expect(conflict.winnerModId).toBeUndefined();
    expect(conflict.disabledModIds).toEqual(["a", "b"]);
  });

  it("skips mods whose folder no longer exists", async () => {
    const a = files(tmpRoot(), { "shared/x.bin": "a" });
    const missing = path.join(tmpRoot(), "gone");

    expect(
      await computeConflicts([folder("a", a), folder("missing", missing)]),
    ).toEqual([]);
  });

  it("deduplicates providers of the same path", async () => {
    const a = files(tmpRoot(), { "shared/x.bin": "a" });
    const b = files(tmpRoot(), { "shared/x.bin": "b" });

    const [conflict] = await computeConflicts([
      folder("a", a, { loadOrder: 0 }),
      folder("b", b, { loadOrder: 1 }),
    ]);

    expect(conflict.modIds).toEqual(["a", "b"]);
  });
});
