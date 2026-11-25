/**
 * Plugin runtime search behaviour: sandbox reuse, manifest trust and the result
 * cache. The sandbox is real QuickJS, but the plugins here never touch the
 * network — every observable goes through the injected logger.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeManifest } from "./manifest";
import { PluginRuntime, mergeDuplicates, toDownloadResult } from "./runtime";
import { sha256Hex } from "./registry";
import type { PluginDocument, PluginRecord } from "./types";

const PLUGIN_ID = "probe";

/** A plugin that logs its own evaluation and every search run. */
function pluginSource(marker: string): string {
  return `
console.log("eval:${marker}");
definePlugin({
  id: "${PLUGIN_ID}",
  name: "Probe",
  version: "1.0.0",
  allowedHosts: ["example.com"],
  search: function (query) {
    console.log("run:${marker}:" + query);
    if (query === "nothing") return [];
    return [{ id: "1", title: query + " release", size: "1 GB" }];
  },
});
`;
}

interface Harness {
  runtime: PluginRuntime;
  logs: string[];
  /** Replace the file on disk (a hash change forces a re-validation). */
  writeSource(source: string): void;
  document: PluginDocument;
}

const tempDirs: string[] = [];

function createHarness(source: string): Harness {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "gi-plugin-search-"));
  tempDirs.push(baseDir);
  const pluginDir = path.join(baseDir, PLUGIN_ID);
  fs.mkdirSync(pluginDir, { recursive: true });
  const sourceFile = path.join(pluginDir, "plugin.js");
  fs.writeFileSync(sourceFile, source, "utf8");

  const manifest = normalizeManifest({
    id: PLUGIN_ID,
    name: "Probe",
    version: "1.0.0",
    allowedHosts: ["example.com"],
  });
  const record: PluginRecord = {
    id: PLUGIN_ID,
    name: "Probe",
    version: "1.0.0",
    author: "",
    description: "",
    sourceUrl: "",
    platformCategory: "pc",
    fileHash: sha256Hex(source),
    enabled: true,
    importedAt: 1,
    lastError: null,
    manifest,
  };
  const document: PluginDocument = { version: 1, plugins: [record] };
  const logs: string[] = [];
  const runtime = new PluginRuntime({
    baseDir,
    document: {
      read: () => document,
      write: (value) => {
        document.plugins = value.plugins;
        return value;
      },
    },
    logger: (...args) => logs.push(args.map((value) => String(value)).join(" ")),
  });

  return {
    runtime,
    logs,
    document,
    writeSource(next) {
      fs.writeFileSync(sourceFile, next, "utf8");
    },
  };
}

function count(logs: string[], needle: string): number {
  return logs.filter((line) => line.includes(needle)).length;
}

describe("PluginRuntime search", () => {
  afterEach(() => {
    vi.useRealTimers();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves a browserUrl for challenge-gated downloads", async () => {
    const harness = createHarness(`
definePlugin({
  id: "${PLUGIN_ID}",
  name: "Probe",
  version: "1.0.0",
  allowedHosts: ["example.com"],
  search: function () {
    return [{
      id: "1",
      title: "Doom",
      matchTitle: "Doom",
      torrentUrl: "https://freetp.org/index.php?do=download&id=1&area=",
      browserUrl: "https://freetp.org/getfile-1",
    }];
  },
});
`);

    const rows = await harness.runtime.searchWithPlugins("doom");
    expect(rows).toHaveLength(1);
    expect(rows[0].browserUrl).toBe("https://freetp.org/getfile-1");
  });

  it("passes aliases and the release year into the search context", async () => {
    const harness = createHarness(`
console.log("eval:context");
definePlugin({
  id: "${PLUGIN_ID}",
  name: "Probe",
  version: "1.0.0",
  allowedHosts: ["example.com"],
  search: function (query, config, context) {
    return [{
      id: "1",
      title: "ctx:" + (context && context.aliases ? context.aliases.join("|") : "none") +
        ":" + (context ? context.releaseYear : "none"),
      matchTitle: "doom",
    }];
  },
});
`);

    const rows = await harness.runtime.searchWithPlugins("doom", [], {
      aliases: ["DOOM 1993", "Doom Classic"],
      releaseYear: 1993,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].title).toContain("DOOM 1993|Doom Classic");
    expect(rows[0].title).toContain(":1993");
  });

  it("probes host aliases when the exact title finds nothing", async () => {
    const harness = createHarness(`
definePlugin({
  id: "${PLUGIN_ID}",
  name: "Probe",
  version: "1.0.0",
  allowedHosts: ["example.com"],
  search: function (query) {
    if (query !== "short alias") return [];
    return [{ id: "1", title: "short alias", matchTitle: "short alias" }];
  },
});
`);

    const hits = await harness.runtime.checkAvailability({
      query: "a very long localized title",
      aliases: ["short alias"],
      releaseYear: null,
    });

    expect(hits).toHaveLength(1);
    expect(hits[0].matches).toBeGreaterThan(0);
  });

  it("evaluates the plugin once per search, not twice", async () => {
    const harness = createHarness(pluginSource("v1"));

    const rows = await harness.runtime.searchWithPlugins("doom");

    expect(rows).toHaveLength(1);
    expect(rows[0].title).toContain("doom");
    // One QuickJS context for the search; the stored manifest is trusted
    // because the file hash still matches.
    expect(count(harness.logs, "eval:v1")).toBe(1);
    expect(count(harness.logs, "run:v1:doom")).toBe(1);
  });

  it("re-validates a plugin edited on disk once, then trusts the new manifest", async () => {
    const harness = createHarness(pluginSource("v1"));
    await harness.runtime.searchWithPlugins("doom");
    expect(count(harness.logs, "eval:v1")).toBe(1);

    harness.writeSource(pluginSource("v2"));

    // Hash mismatch: validation sandbox + search sandbox for this run.
    await harness.runtime.searchWithPlugins("quake");
    expect(count(harness.logs, "eval:v2")).toBe(2);
    expect(harness.document.plugins[0].fileHash).toBe(sha256Hex(pluginSource("v2")));

    // The refreshed manifest makes the next search single-sandbox again.
    await harness.runtime.searchWithPlugins("duke");
    expect(count(harness.logs, "eval:v2")).toBe(3);
  });

  it("expires empty answers after a minute but keeps hits for the full TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const started = Date.now();
    const harness = createHarness(pluginSource("v1"));

    await harness.runtime.searchWithPlugins("nothing");
    await harness.runtime.searchWithPlugins("nothing");
    expect(count(harness.logs, "run:v1:nothing")).toBe(1);

    // A transient "no results" must not stick for the whole 15-minute TTL.
    vi.setSystemTime(started + 61_000);
    await harness.runtime.searchWithPlugins("nothing");
    expect(count(harness.logs, "run:v1:nothing")).toBe(2);

    // Non-empty results keep the long TTL.
    vi.setSystemTime(started + 122_000);
    await harness.runtime.searchWithPlugins("doom");
    expect(count(harness.logs, "run:v1:doom")).toBe(1);
    vi.setSystemTime(started + 183_000);
    await harness.runtime.searchWithPlugins("doom");
    expect(count(harness.logs, "run:v1:doom")).toBe(1);
  });

  it("preserves browser metadata when duplicate plugin rows merge", () => {
    const manifest = normalizeManifest({ id: "probe", name: "Probe", version: "1.0.0" });
    const record: PluginRecord = {
      id: "probe",
      name: "Probe",
      version: "1.0.0",
      author: "",
      description: "",
      sourceUrl: "",
      platformCategory: "pc",
      fileHash: "x",
      enabled: true,
      importedAt: 1,
      lastError: null,
      manifest,
    };
    const browserRow = toDownloadResult(
      record,
      {
        id: "1",
        title: "Portal 2",
        size: "",
        browserUrl: "https://freetp.org/getfile-874",
        referer: "https://freetp.org/po-seti/portal-2.html",
      },
      "Portal 2",
      [],
      null,
    );
    const sizedRow = toDownloadResult(
      record,
      { id: "2", title: "Portal 2", size: "6.46 GB" },
      "Portal 2",
      [],
      null,
    );

    const [merged] = mergeDuplicates([browserRow!, sizedRow!]);

    expect(merged.fileSize).toBe("6.46 GB");
    expect(merged.browserUrl).toBe("https://freetp.org/getfile-874");
    expect(merged.referer).toBe("https://freetp.org/po-seti/portal-2.html");
  });

  it("shows a size derived from bytes when the plugin only sends sizeBytes", () => {
    const manifest = normalizeManifest({ id: "probe", name: "Probe", version: "1.0.0" });
    const record: PluginRecord = {
      id: "probe",
      name: "Probe",
      version: "1.0.0",
      author: "",
      description: "",
      sourceUrl: "",
      platformCategory: "pc",
      fileHash: "x",
      enabled: true,
      importedAt: 1,
      lastError: null,
      manifest,
    };
    const row = toDownloadResult(
      record,
      { id: "1", title: "Doom", size: "", sizeBytes: 77047584118 },
      "Doom",
      [],
      null,
    );
    expect(row?.fileSize).toBe("71.8 GB");

    // An explicit display string always wins over the derived one.
    const explicit = toDownloadResult(
      record,
      { id: "2", title: "Doom", size: "70 GB", sizeBytes: 77047584118 },
      "Doom",
      [],
      null,
    );
    expect(explicit?.fileSize).toBe("70 GB");
  });
});
