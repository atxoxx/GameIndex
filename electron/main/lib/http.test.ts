// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { httpText, ResponseTooLargeError } from "./http";

describe("httpText streaming byte caps", () => {
  it("rejects a declared oversized body before acquiring a body reader", async () => {
    const response = new Response("abcdef", {
      headers: { "content-length": "6" },
    });
    const getReader = vi.spyOn(response.body as ReadableStream<Uint8Array>, "getReader");
    const fetchImpl = vi.fn(async () => response);

    const error = await httpText("https://example.test/feed", {
      fetchImpl,
      maxBytes: 5,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ResponseTooLargeError);
    expect(error).toMatchObject({ message: "response too large (6 > 5 bytes)" });
    expect(getReader).not.toHaveBeenCalled();
  });

  it("counts streamed bytes, cancels on overshoot, and never calls response.text()", async () => {
    const encoder = new TextEncoder();
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("abc"));
          controller.enqueue(encoder.encode("def"));
        },
        cancel,
      }),
    );
    const text = vi.spyOn(response, "text");
    const fetchImpl = vi.fn(async () => response);

    await expect(
      httpText("https://example.test/feed", { fetchImpl, maxBytes: 5 }),
    ).rejects.toThrow("response too large (> 5 bytes)");

    expect(cancel).toHaveBeenCalledOnce();
    expect(text).not.toHaveBeenCalled();
  });

  it("accepts a body exactly at the cap", async () => {
    const fetchImpl = vi.fn(async () => new Response("hello"));

    await expect(
      httpText("https://example.test/feed", { fetchImpl, maxBytes: 5 }),
    ).resolves.toMatchObject({ text: "hello" });
  });

  it("uses encoded byte length rather than JavaScript character length", async () => {
    const fetchImpl = vi.fn(async () => new Response("éé"));

    await expect(
      httpText("https://example.test/feed", { fetchImpl, maxBytes: 3 }),
    ).rejects.toThrow("response too large (> 3 bytes)");
  });
});
