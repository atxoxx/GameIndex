import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  httpText: vi.fn(),
}));

vi.mock("../../lib/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/http")>();
  return { ...actual, httpText: mocks.httpText };
});

vi.mock("../stores/sources", () => ({
  loadSourceCacheRaw: vi.fn(() => ""),
  saveSourceCacheRaw: vi.fn(),
}));

vi.mock("../stores/storeCache", () => ({
  loadStoreCacheRaw: vi.fn(() => "{}"),
  saveStoreCacheRaw: vi.fn(),
}));

import { ResponseTooLargeError } from "../../lib/http";
import { fetchUrlText } from "./stores";

beforeEach(() => {
  mocks.httpText.mockReset();
});

describe("fetchUrlText", () => {
  it("passes the 10 MiB streaming cap without changing timeout or retry behavior", async () => {
    const target = "https://example.test/feed.xml";
    mocks.httpText.mockResolvedValue({
      status: 200,
      ok: true,
      url: target,
      text: "<rss />",
      headers: new Headers(),
    });

    await expect(fetchUrlText(target)).resolves.toBe("<rss />");
    expect(mocks.httpText).toHaveBeenCalledWith(target, {
      headers: {
        Accept:
          "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*",
      },
      timeoutMs: 15_000,
      retries: 1,
      maxBytes: 10 * 1024 * 1024,
    });
  });

  it("preserves the existing user-facing feed size error", async () => {
    mocks.httpText.mockRejectedValue(
      new ResponseTooLargeError("response too large (> 10485760 bytes)"),
    );

    await expect(fetchUrlText("https://example.test/feed.xml")).rejects.toThrow(
      "Feed is larger than the 10 MB limit.",
    );
  });

  it("preserves HTTP status errors", async () => {
    mocks.httpText.mockResolvedValue({
      status: 503,
      ok: false,
      url: "https://example.test/feed.xml",
      text: "unavailable",
      headers: new Headers(),
    });

    await expect(fetchUrlText("https://example.test/feed.xml")).rejects.toThrow(
      "HTTP 503 for https://example.test/feed.xml",
    );
  });

  it("propagates non-size network failures unchanged", async () => {
    const failure = new Error("Network error (example.test: ECONNRESET)");
    mocks.httpText.mockRejectedValue(failure);

    await expect(fetchUrlText("https://example.test/feed.xml")).rejects.toBe(failure);
  });

  it("rejects non-http URLs before starting a request", async () => {
    await expect(fetchUrlText("file:///tmp/feed.xml")).rejects.toThrow(
      "Only http(s) feed URLs can be fetched.",
    );
    expect(mocks.httpText).not.toHaveBeenCalled();
  });
});
