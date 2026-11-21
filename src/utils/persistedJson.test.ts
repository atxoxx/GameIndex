import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { parseJson, readJson, writeJson } from "./persistedJson";

const KEY = "persisted-json-test";

const isNumberArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((n) => typeof n === "number");

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readJson", () => {
  it("returns the fallback for a missing key", () => {
    expect(readJson(KEY, [1, 2])).toEqual([1, 2]);
  });

  it("returns the parsed value when no validator is given", () => {
    localStorage.setItem(KEY, JSON.stringify({ ok: true }));
    expect(readJson(KEY, { ok: false })).toEqual({ ok: true });
  });

  it("swallows malformed JSON and falls back", () => {
    localStorage.setItem(KEY, "{not json");
    expect(readJson(KEY, "fallback")).toBe("fallback");
  });

  it("accepts a value that passes the type guard", () => {
    localStorage.setItem(KEY, JSON.stringify([1, 2, 3]));
    const value = readJson(KEY, [], isNumberArray);
    expect(value).toEqual([1, 2, 3]);
  });

  it("falls back when the type guard rejects the stored shape", () => {
    localStorage.setItem(KEY, JSON.stringify(["a", "b"]));
    const value = readJson(KEY, [42], isNumberArray);
    expect(value).toEqual([42]);
  });

  it("falls back when localStorage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(readJson(KEY, "fallback")).toBe("fallback");
    expect(() => writeJson(KEY, { a: 1 })).not.toThrow();
  });
});

describe("writeJson", () => {
  it("round-trips a value written earlier", () => {
    writeJson(KEY, { a: 1, b: [2, 3] });
    expect(readJson(KEY, null)).toEqual({ a: 1, b: [2, 3] });
  });
});

describe("parseJson", () => {
  it("handles empty/nullish raw strings", () => {
    expect(parseJson(null, 0)).toBe(0);
    expect(parseJson(undefined, 0)).toBe(0);
    expect(parseJson("", 0)).toBe(0);
  });

  it("applies the validator to a parsed value", () => {
    expect(parseJson("[1,2]", [], isNumberArray)).toEqual([1, 2]);
    expect(parseJson('{"x":1}', [], isNumberArray)).toEqual([]);
  });
});
