/**
 * Cover cache: URL validation, hashed file names and concurrent-request dedupe.
 *
 * Electron's `app.getPath` is pointed at a per-test temp directory and the HTTP
 * helper is mocked, so nothing here touches the network or the real userdata.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  userData: "",
  httpBuffer: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => holder.userData },
}));

vi.mock("../../lib/http", () => ({
  httpBuffer: holder.httpBuffer,
}));

type CoversModule = typeof import("./covers");

let covers: CoversModule;

beforeEach(async () => {
  vi.resetModules();
  holder.userData = fs.mkdtempSync(path.join(os.tmpdir(), "gi-covers-"));
  holder.httpBuffer.mockReset();
  covers = await import("./covers");
});

afterEach(() => {
  vi.resetModules();
  fs.rmSync(holder.userData, { recursive: true, force: true });
});

function coverDir(): string {
  return path.join(holder.userData, "cache", "webgames", "covers");
}

describe("cacheWebGameCover URL validation", () => {
  it.each([
    ["a non-URL string", "not a url"],
    ["an empty string", "   "],
    ["a non-http scheme", "ftp://example.com/cover.png"],
    ["a file scheme", "file:///tmp/cover.png"],
    ["a javascript scheme", "javascript:alert(1)"],
    ["a non-string value", 42],
  ])("resolves null for %s without downloading", async (_name, value) => {
    await expect(covers.cacheWebGameCover(value)).resolves.toBeNull();
    expect(holder.httpBuffer).not.toHaveBeenCalled();
    expect(fs.existsSync(coverDir())).toBe(false);
  });
});

/** Bytes with a real PNG signature (covers are magic-byte validated now). */
function pngBytes(fill = 7): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(56, fill),
  ]);
}

describe("cacheWebGameCover", () => {
  it("downloads once, writes a hashed file and reuses it", async () => {
    const bytes = pngBytes(7);
    holder.httpBuffer.mockResolvedValue(bytes);

    const first = await covers.cacheWebGameCover("https://cdn.example.com/cover.png");
    expect(first).not.toBeNull();
    expect(path.dirname(first as string)).toBe(coverDir());
    expect(path.basename(first as string)).toMatch(/^[0-9a-f]{64}\.png$/);
    expect(fs.readFileSync(first as string)).toEqual(bytes);

    const second = await covers.cacheWebGameCover("https://cdn.example.com/cover.png");
    expect(second).toBe(first);
    expect(holder.httpBuffer).toHaveBeenCalledTimes(1);
    expect(holder.httpBuffer).toHaveBeenCalledWith(
      "https://cdn.example.com/cover.png",
      expect.objectContaining({ maxBytes: 8 * 1024 * 1024, timeoutMs: 15_000 }),
    );
  });

  it("falls back to .jpg when the URL has no usable extension", async () => {
    holder.httpBuffer.mockResolvedValue(pngBytes(1));

    const file = await covers.cacheWebGameCover("https://foundplay.io/media/A1b2C3");
    expect(path.basename(file as string)).toMatch(/^[0-9a-f]{64}\.jpg$/);
  });

  it("dedupes concurrent requests for the same URL", async () => {
    let release: (value: Buffer) => void = () => undefined;
    holder.httpBuffer.mockImplementation(
      () =>
        new Promise<Buffer>((resolve) => {
          release = resolve;
        }),
    );

    const one = covers.cacheWebGameCover("https://cdn.example.com/same.webp");
    const two = covers.cacheWebGameCover("https://cdn.example.com/same.webp");
    // The cache probe runs before the download starts, so wait for the HTTP
    // call (which assigns `release`) instead of racing it.
    await vi.waitFor(() => expect(holder.httpBuffer).toHaveBeenCalledTimes(1));
    release(pngBytes(2));

    const [a, b] = await Promise.all([one, two]);
    expect(a).toBe(b);
    expect(holder.httpBuffer).toHaveBeenCalledTimes(1);
  });

  it("resolves null when the download fails, and does not refetch within the negative-cache window", async () => {
    holder.httpBuffer.mockRejectedValue(new Error("HTTP 404"));
    await expect(
      covers.cacheWebGameCover("https://cdn.example.com/missing.jpg"),
    ).resolves.toBeNull();

    // Negative cache (10 min): a grid re-asking must not re-hit the portal.
    await expect(
      covers.cacheWebGameCover("https://cdn.example.com/missing.jpg"),
    ).resolves.toBeNull();
    expect(holder.httpBuffer).toHaveBeenCalledTimes(1);
  });

  it("resolves null for non-image bytes (e.g. an HTML error page)", async () => {
    holder.httpBuffer.mockResolvedValue(
      Buffer.from("<!doctype html><html><body>not a cover</body></html>"),
    );
    await expect(
      covers.cacheWebGameCover("https://cdn.example.com/fake.jpg"),
    ).resolves.toBeNull();
    expect(fs.existsSync(coverDir()) && fs.readdirSync(coverDir()).length).toBe(0);
  });

  it("does not cache a suspiciously small response", async () => {
    holder.httpBuffer.mockResolvedValue(Buffer.alloc(4));
    await expect(
      covers.cacheWebGameCover("https://cdn.example.com/stub.jpg"),
    ).resolves.toBeNull();
    expect(fs.existsSync(coverDir()) && fs.readdirSync(coverDir()).length).toBe(0);
  });
});
