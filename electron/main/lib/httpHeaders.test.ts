// @vitest-environment node
import { describe, expect, it } from "vitest";
import { sanitizeHttpHeaders } from "./httpHeaders";

describe("sanitizeHttpHeaders", () => {
  it("percent-encodes non-ByteString characters instead of crashing undici", () => {
    expect(
      sanitizeHttpHeaders({
        referer: "https://foo.itch.io/game–name",
        "x-title": "Pokémon — 地下城",
      }),
    ).toEqual({
      referer: "https://foo.itch.io/game%E2%80%93name",
      "x-title": "Pokémon %E2%80%94 %E5%9C%B0%E4%B8%8B%E5%9F%8E",
    });
  });

  it("keeps valid ByteString values and normal header names unchanged", () => {
    expect(
      sanitizeHttpHeaders({
        accept: "text/html, application/json",
        authorization: "Bearer abc123",
        "x-latin1": "café",
      }),
    ).toEqual({
      accept: "text/html, application/json",
      authorization: "Bearer abc123",
      "x-latin1": "café",
    });
  });

  it("encodes controls and drops invalid header names", () => {
    expect(
      sanitizeHttpHeaders({
        "x-safe": "line1\r\nline2",
        "bad header": "dropped",
        "x-emoji": "🎮",
        "x-surrogate": "\ud800",
      }),
    ).toEqual({
      "x-safe": "line1%0D%0Aline2",
      "x-emoji": "%F0%9F%8E%AE",
      "x-surrogate": "%EF%BF%BD",
    });
  });
});
