import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  httpText: vi.fn(),
  read: vi.fn(),
  update: vi.fn(),
}));

vi.mock("../../lib/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/http")>();
  return { ...actual, httpText: mocks.httpText };
});

vi.mock("../../state/db/codecs", () => ({ sourcesCodec: {} }));
vi.mock("../../state/db/documents", () => ({
  readDocumentText: vi.fn(() => ""),
  writeDocumentText: vi.fn(),
}));
vi.mock("../../state/sqliteStore", () => ({
  createSqliteStore: () => ({ read: mocks.read, update: mocks.update }),
}));

import { ResponseTooLargeError } from "../../lib/http";
import { addSource, refreshSource } from "./sources";

function sourceResponse(body: unknown, contentType = "application/json") {
  return {
    status: 200,
    ok: true,
    url: "https://example.test/source.json",
    text: JSON.stringify(body),
    headers: new Headers({ "content-type": contentType }),
  };
}

beforeEach(() => {
  mocks.httpText.mockReset();
  mocks.read.mockReset();
  mocks.update.mockReset();
  mocks.read.mockReturnValue({ version: 1, sources: [], cache: {} });
});

describe("source HTTP downloads", () => {
  it("caps add-source downloads while preserving timeout, retries, and headers", async () => {
    mocks.httpText.mockResolvedValue(
      sourceResponse({
        name: "Example",
        downloads: [{ title: "Game", fileSize: "1 GB", uris: ["https://example.test/game"] }],
      }),
    );

    const source = await addSource("https://example.test/source.json", "");

    expect(source.gameCount).toBe(1);
    expect(mocks.httpText).toHaveBeenCalledWith("https://example.test/source.json", {
      timeoutMs: 15_000,
      retries: 1,
      maxBytes: 10 * 1024 * 1024,
      headers: { accept: "application/json,text/plain,*/*" },
    });
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it("uses the same streaming cap when refreshing a source", async () => {
    mocks.read.mockReturnValue({
      version: 1,
      sources: [
        {
          id: "src_1",
          url: "https://example.test/source.json",
          name: "Example",
          enabled: true,
          lastFetched: 1,
          gameCount: 0,
        },
      ],
      cache: {},
    });
    mocks.httpText.mockResolvedValue(sourceResponse({ name: "Example", downloads: [] }));

    await refreshSource("src_1");

    expect(mocks.httpText).toHaveBeenCalledWith(
      "https://example.test/source.json",
      expect.objectContaining({ maxBytes: 10 * 1024 * 1024, timeoutMs: 15_000, retries: 1 }),
    );
  });

  it("does not persist a source when the streamed byte cap rejects it", async () => {
    mocks.httpText.mockRejectedValue(
      new ResponseTooLargeError("response too large (> 10485760 bytes)"),
    );

    await expect(addSource("https://example.test/source.json", "")).rejects.toThrow(
      "response too large (> 10485760 bytes)",
    );
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("preserves the existing HTTP and HTML error messages", async () => {
    mocks.httpText.mockResolvedValueOnce({
      status: 403,
      ok: false,
      text: "forbidden",
      headers: new Headers(),
    });
    await expect(addSource("https://example.test/source.json", "")).rejects.toThrow(
      "HTTP 403 from the source URL.",
    );

    mocks.httpText.mockResolvedValueOnce(sourceResponse({}, "text/html"));
    await expect(addSource("https://example.test/source.json", "")).rejects.toThrow(
      "The source URL returned HTML (likely a Cloudflare challenge) instead of JSON.",
    );
  });
});
