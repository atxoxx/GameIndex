// @vitest-environment node
import AdmZip from "adm-zip";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { ReadableStream } from "node:stream/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkForUpdate,
  clearDownloadMarker,
  downloadMarkerPath,
  downloadWithResume,
  promoteDownload,
  readDownloadMarker,
  verifyZipEntries,
  writeDownloadMarker,
  type DownloadMarker,
} from "./download";

let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-download-"));
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeMarker(overrides: Partial<DownloadMarker> = {}): DownloadMarker {
  return {
    url: "https://example.com/ffmpeg.zip",
    etag: '"v1"',
    lastModified: "Wed, 01 Jan 2025 00:00:00 GMT",
    totalBytes: 10,
    receivedBytes: 5,
    version: "7.0",
    updatedAt: Date.now(),
    ...overrides,
  };
}

function fakeHeaders(values: Record<string, string> = {}): Headers {
  const lower = new Map(Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]));
  return { get: (name: string) => lower.get(name.toLowerCase()) ?? null } as unknown as Headers;
}

function fakeResponse(options: {
  status?: number;
  headers?: Record<string, string>;
  chunks?: Array<string | Buffer>;
  body?: ReadableStream<Uint8Array>;
}): Response {
  const status = options.status ?? 200;
  const body =
    options.body ??
    (Readable.toWeb(
      Readable.from((options.chunks ?? []).map((chunk) => Buffer.from(chunk))),
    ) as ReadableStream<Uint8Array>);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: fakeHeaders(options.headers),
    body,
  } as unknown as Response;
}

function readPart(file: string): string {
  return fs.readFileSync(file, "utf8");
}

describe("download markers", () => {
  it("round-trips a marker through disk", () => {
    const markerPath = path.join(dir, "nested", ".ffmpeg.zip.json");
    const marker = makeMarker();
    writeDownloadMarker(markerPath, marker);

    expect(fs.existsSync(markerPath)).toBe(true);
    expect(readDownloadMarker(markerPath)).toEqual(marker);
  });

  it("returns null for a missing or corrupt marker", () => {
    const missing = path.join(dir, "absent.json");
    expect(readDownloadMarker(missing)).toBeNull();

    const corrupt = path.join(dir, "corrupt.json");
    fs.writeFileSync(corrupt, "{ not json");
    expect(readDownloadMarker(corrupt)).toBeNull();

    const shapeless = path.join(dir, "shapeless.json");
    fs.writeFileSync(shapeless, JSON.stringify({ etag: "x" }));
    expect(readDownloadMarker(shapeless)).toBeNull();
  });

  it("clears a marker", () => {
    const markerPath = path.join(dir, "ffmpeg.zip.json");
    writeDownloadMarker(markerPath, makeMarker());
    clearDownloadMarker(markerPath);
    expect(readDownloadMarker(markerPath)).toBeNull();
    expect(fs.existsSync(markerPath)).toBe(false);
    // Clearing twice is a no-op.
    expect(() => clearDownloadMarker(markerPath)).not.toThrow();
  });

  it("derives the sidecar path from the part path", () => {
    expect(downloadMarkerPath("/tmp/.ffmpeg.zip.part")).toBe("/tmp/.ffmpeg.zip.part.json");
  });
});

describe("promoteDownload", () => {
  it("renames the part file into place and reports its size", () => {
    const part = path.join(dir, "download.part");
    const final = path.join(dir, "nested", "ffmpeg.zip");
    fs.writeFileSync(part, Buffer.alloc(1234, 0x61));

    expect(promoteDownload(part, final)).toBe(1234);
    expect(fs.existsSync(part)).toBe(false);
    expect(fs.statSync(final).size).toBe(1234);
  });

  it("refuses an empty download instead of publishing it", () => {
    const part = path.join(dir, "empty.part");
    fs.writeFileSync(part, "");
    expect(() => promoteDownload(part, path.join(dir, "out.zip"))).toThrow(/empty/);
  });
});

describe("downloadWithResume", () => {
  it("streams a fresh download, reports progress and leaves a marker", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        headers: { "content-length": "10", etag: '"v1"' },
        chunks: ["hello", "world"],
      }),
    );

    const progress: Array<{ receivedBytes: number; totalBytes: number | null; percent: number | null; resumedFrom: number }> = [];
    const result = await downloadWithResume(
      "https://example.com/ffmpeg.zip",
      part,
      null,
      (event) => progress.push(event),
    );

    expect(readPart(part)).toBe("helloworld");
    expect(result).toMatchObject({
      path: part,
      bytes: 10,
      resumedFrom: 0,
      etag: '"v1"',
      totalBytes: 10,
    });
    expect(progress[0]).toMatchObject({ receivedBytes: 0, resumedFrom: 0 });
    expect(progress.at(-1)).toMatchObject({ receivedBytes: 10, percent: 100, totalBytes: 10 });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "follow" });

    const marker = readDownloadMarker(downloadMarkerPath(part));
    expect(marker).toMatchObject({
      url: "https://example.com/ffmpeg.zip",
      etag: '"v1"',
      receivedBytes: 10,
      totalBytes: 10,
    });
  });

  it("continues a part file with a 206 and the stored validator", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fs.writeFileSync(part, "hello");
    const marker = makeMarker({ receivedBytes: 5 });

    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        status: 206,
        headers: {
          "content-range": "bytes 5-9/10",
          "content-length": "5",
          etag: '"v1"',
        },
        chunks: ["world"],
      }),
    );

    const progress: Array<{ receivedBytes: number; percent: number | null; resumedFrom: number }> = [];
    const result = await downloadWithResume(
      marker.url,
      part,
      marker,
      (event) => progress.push(event),
    );

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.headers).toMatchObject({ Range: "bytes=5-", "If-Range": '"v1"' });
    expect(readPart(part)).toBe("helloworld");
    expect(result).toMatchObject({ bytes: 10, resumedFrom: 5, totalBytes: 10 });
    expect(progress[0]).toMatchObject({ receivedBytes: 5, resumedFrom: 5, percent: 50 });
    expect(progress.at(-1)).toMatchObject({ receivedBytes: 10, percent: 100 });
  });

  it("trusts the part file size over a stale marker", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fs.writeFileSync(part, "hello"); // 5 bytes on disk
    const marker = makeMarker({ receivedBytes: 2 });

    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        status: 206,
        headers: { "content-range": "bytes 5-9/10", etag: '"v1"' },
        chunks: ["world"],
      }),
    );

    const result = await downloadWithResume(marker.url, part, marker, () => {});

    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Range: "bytes=5-" });
    expect(result.resumedFrom).toBe(5);
    expect(readPart(part)).toBe("helloworld");
  });

  it("restarts when the server ignores the range with a 200", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fs.writeFileSync(part, "STALE");
    const marker = makeMarker({ receivedBytes: 5 });

    fetchMock.mockResolvedValueOnce(
      fakeResponse({ headers: { "content-length": "5" }, chunks: ["fresh"] }),
    );

    const result = await downloadWithResume(marker.url, part, marker, () => {});

    expect(readPart(part)).toBe("fresh");
    expect(result.resumedFrom).toBe(0);
    expect(result.bytes).toBe(5);
  });

  it("restarts when the part file exists without a matching marker", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fs.writeFileSync(part, "STALE");
    const marker = makeMarker({ url: "https://other.example.com/ffmpeg.zip" });

    fetchMock.mockResolvedValueOnce(
      fakeResponse({ headers: { "content-length": "5" }, chunks: ["fresh"] }),
    );

    await downloadWithResume("https://example.com/ffmpeg.zip", part, marker, () => {});

    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toEqual({});
    expect(readPart(part)).toBe("fresh");
  });

  it("restarts when a 206 answers the wrong range", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fs.writeFileSync(part, "hello");
    const marker = makeMarker({ receivedBytes: 5 });

    fetchMock
      .mockResolvedValueOnce(
        fakeResponse({
          status: 206,
          headers: { "content-range": "bytes 2-9/10" },
          chunks: ["ignored!"],
        }),
      )
      .mockResolvedValueOnce(
        fakeResponse({ headers: { "content-length": "5" }, chunks: ["fresh"] }),
      );

    const result = await downloadWithResume(marker.url, part, marker, () => {});

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.resumedFrom).toBe(0);
    expect(readPart(part)).toBe("fresh");
  });

  it("restarts after a 416", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fs.writeFileSync(part, "hello");
    const marker = makeMarker({ receivedBytes: 5 });

    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 416 }))
      .mockResolvedValueOnce(
        fakeResponse({ headers: { "content-length": "5" }, chunks: ["fresh"] }),
      );

    const result = await downloadWithResume(marker.url, part, marker, () => {});

    expect(result.resumedFrom).toBe(0);
    expect(readPart(part)).toBe("fresh");
  });

  it("returns an already complete part file without a request", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fs.writeFileSync(part, "helloworld");
    const marker = makeMarker({ receivedBytes: 10, totalBytes: 10 });

    const progress: Array<{ receivedBytes: number; percent: number | null; resumedFrom: number }> = [];
    const result = await downloadWithResume(marker.url, part, marker, (event) => progress.push(event));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ bytes: 10, resumedFrom: 10, totalBytes: 10 });
    expect(progress).toEqual([{ receivedBytes: 10, totalBytes: 10, percent: 100, resumedFrom: 10 }]);
  });

  it("throws on an HTTP error response", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    fetchMock.mockResolvedValueOnce(fakeResponse({ status: 404 }));
    await expect(downloadWithResume("https://example.com/x.zip", part, null, () => {})).rejects.toThrow(
      /HTTP 404/,
    );
  });

  it("rejects before requesting when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      downloadWithResume("https://example.com/x.zip", path.join(dir, "x.part"), null, () => {}, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops mid-stream when aborted", async () => {
    const part = path.join(dir, "ffmpeg.zip.part");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("abc"));
        // Never closes: the abort below has to tear the pipeline down.
      },
    });
    fetchMock.mockResolvedValueOnce(fakeResponse({ status: 200, body }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20);
    try {
      await expect(
        downloadWithResume("https://example.com/x.zip", part, null, () => {}, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      clearTimeout(timer);
    }
  });
});

describe("checkForUpdate", () => {
  it("reports an update when the remote size and etag differ", async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        status: 200,
        headers: { "content-length": "200", etag: '"v2"' },
      }),
    );

    const result = await checkForUpdate("https://example.com/ffmpeg.zip", makeMarker());

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "HEAD", cache: "no-store" });
    expect(result).toEqual({
      updateAvailable: true,
      remoteBytes: 200,
      remoteEtag: '"v2"',
      remoteLastModified: null,
    });
  });

  it("reports no update when the remote matches the marker", async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        status: 200,
        headers: { "content-length": "10", etag: '"v1"' },
      }),
    );

    const result = await checkForUpdate("https://example.com/ffmpeg.zip", makeMarker());

    expect(result.updateAvailable).toBe(false);
    expect(result.remoteBytes).toBe(10);
  });

  it("falls back to Last-Modified when no etag is exposed", async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        status: 200,
        headers: { "content-length": "10", "last-modified": "Thu, 02 Jan 2025 00:00:00 GMT" },
      }),
    );

    const result = await checkForUpdate(
      "https://example.com/ffmpeg.zip",
      makeMarker({ etag: null, lastModified: "Wed, 01 Jan 2025 00:00:00 GMT" }),
    );

    expect(result.updateAvailable).toBe(true);
    expect(result.remoteLastModified).toBe("Thu, 02 Jan 2025 00:00:00 GMT");
  });

  it("leaves the no-marker decision to the caller", async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse({ status: 200, headers: { "content-length": "300", etag: '"v3"' } }),
    );

    const result = await checkForUpdate("https://example.com/ffmpeg.zip", null);

    expect(result.updateAvailable).toBe(false);
    expect(result).toMatchObject({ remoteBytes: 300, remoteEtag: '"v3"' });
  });

  it("falls back to a ranged GET when HEAD is rejected", async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 405 }))
      .mockResolvedValueOnce(
        fakeResponse({
          status: 206,
          headers: { "content-range": "bytes 0-0/500", etag: '"v2"' },
        }),
      );

    const result = await checkForUpdate("https://example.com/ffmpeg.zip", makeMarker());

    const fallbackInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(fallbackInit.headers).toEqual({ Range: "bytes=0-0" });
    expect(result).toMatchObject({ updateAvailable: true, remoteBytes: 500, remoteEtag: '"v2"' });
  });

  it("throws when both HEAD and the ranged GET fail", async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 404 }))
      .mockResolvedValueOnce(fakeResponse({ status: 500 }));

    await expect(checkForUpdate("https://example.com/ffmpeg.zip", makeMarker())).rejects.toThrow(/404|500/);
  });
});

describe("verifyZipEntries", () => {
  function buildZip(): string {
    const zipPath = path.join(dir, "archive.zip");
    const zip = new AdmZip();
    zip.addFile("bin/ffmpeg.exe", Buffer.from("pretend ffmpeg bytes"));
    zip.addFile("bin/ffprobe.exe", Buffer.from("pretend ffprobe bytes"));
    zip.addFile("README.txt", Buffer.from("docs"));
    zip.writeZip(zipPath);
    return zipPath;
  }

  it("accepts entries whose CRC matches", () => {
    const zipPath = buildZip();
    const result = verifyZipEntries(zipPath, ["bin/ffmpeg.exe", "bin/ffprobe.exe"]);

    expect(result).toEqual({ ok: true, entries: ["bin/ffmpeg.exe", "bin/ffprobe.exe"], error: null });
  });

  it("matches entry names case-insensitively", () => {
    const zipPath = buildZip();
    const result = verifyZipEntries(zipPath, ["BIN/FFMPEG.EXE"]);

    expect(result.ok).toBe(true);
    expect(result.entries).toEqual(["bin/ffmpeg.exe"]);
  });

  it("matches entries inside a versioned top-level folder", () => {
    const zipPath = path.join(dir, "nested.zip");
    const zip = new AdmZip();
    zip.addFile("ffmpeg-9.1-essentials_build/bin/ffmpeg.exe", Buffer.from("ffmpeg"));
    zip.addFile("ffmpeg-9.1-essentials_build/bin/ffprobe.exe", Buffer.from("ffprobe"));
    zip.writeZip(zipPath);

    const result = verifyZipEntries(zipPath, ["bin/ffmpeg.exe", "bin/ffprobe.exe"]);

    expect(result.ok).toBe(true);
    expect(result.entries).toEqual([
      "ffmpeg-9.1-essentials_build/bin/ffmpeg.exe",
      "ffmpeg-9.1-essentials_build/bin/ffprobe.exe",
    ]);
  });

  it("reports a missing entry without throwing", () => {
    const zipPath = buildZip();
    const result = verifyZipEntries(zipPath, ["bin/ffmpeg.exe", "bin/missing.exe"]);

    expect(result.ok).toBe(false);
    expect(result.entries).toEqual(["bin/ffmpeg.exe"]);
    expect(result.error).toMatch(/missing\.exe/);
  });

  it("reports a corrupt archive without throwing", () => {
    const zipPath = path.join(dir, "broken.zip");
    fs.writeFileSync(zipPath, "this is not a zip");

    const result = verifyZipEntries(zipPath, ["bin/ffmpeg.exe"]);

    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("detects a corrupted CRC in an entry", () => {
    const zipPath = buildZip();
    const buffer = fs.readFileSync(zipPath);
    // Rewrite the CRC field of the first local header and of the first central
    // directory record, the two places adm-zip consults.
    const local = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const central = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(local).toBeGreaterThanOrEqual(0);
    expect(central).toBeGreaterThanOrEqual(0);
    buffer.writeUInt32LE(0xdeadbeef, local + 14);
    buffer.writeUInt32LE(0xdeadbeef, central + 16);
    fs.writeFileSync(zipPath, buffer);

    const result = verifyZipEntries(zipPath, ["bin/ffmpeg.exe"]);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/CRC|could not read/i);
  });
});
