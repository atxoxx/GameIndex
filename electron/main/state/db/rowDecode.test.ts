import { describe, expect, it } from "vitest";
import {
  asCount,
  asFlag,
  asJson,
  asNullableCount,
  asNullableFlag,
  asNullableNumber,
  asNumber,
  asOptionalNumber,
  asOptionalText,
  asText,
} from "./rowDecode";

describe("rowDecode", () => {
  it("asText keeps strings verbatim and replaces every other type", () => {
    expect(asText("value")).toBe("value");
    expect(asText("")).toBe("");
    expect(asText(42, "fallback")).toBe("fallback");
    expect(asText(null, "fallback")).toBe("fallback");
  });

  it("asOptionalText treats an empty string as absent", () => {
    expect(asOptionalText("notes")).toBe("notes");
    expect(asOptionalText("")).toBeUndefined();
    expect(asOptionalText(null)).toBeUndefined();
  });

  it("asNumber preserves negatives and fractions but rejects non-numeric values", () => {
    expect(asNumber(7)).toBe(7);
    expect(asNumber(-3.5)).toBe(-3.5);
    expect(asNumber("12")).toBe(12);
    expect(asNumber("12abc")).toBe(0);
    expect(asNumber(NaN, 9)).toBe(9);
    expect(asNumber("")).toBe(0);
  });

  it("asCount clamps to a non-negative integer", () => {
    expect(asCount(-4)).toBe(0);
    expect(asCount(3.9)).toBe(3);
    expect(asCount("12")).toBe(12);
    expect(asCount("bad", 5)).toBe(5);
    expect(asNullableCount(null)).toBeNull();
    expect(asNullableCount(undefined)).toBeNull();
    expect(asNullableCount(-1)).toBe(0);
    expect(asNullableCount("bad")).toBeNull();
  });

  it("asOptionalNumber accepts blank-safe numeric strings only", () => {
    expect(asOptionalNumber(3)).toBe(3);
    expect(asOptionalNumber(" 4.5 ")).toBe(4.5);
    expect(asOptionalNumber(" ")).toBeUndefined();
    expect(asOptionalNumber("nope")).toBeUndefined();
    expect(asNullableNumber(null)).toBeNull();
    expect(asNullableNumber("2")).toBe(2);
  });

  it("asFlag does not coerce strings", () => {
    expect(asFlag(true)).toBe(true);
    expect(asFlag(false)).toBe(false);
    expect(asFlag(0)).toBe(false);
    expect(asFlag(2)).toBe(true);
    expect(asFlag("1")).toBe(false);
    expect(asFlag("1", true)).toBe(true);
    expect(asNullableFlag(null)).toBeNull();
    expect(asNullableFlag(true)).toBe(1);
    expect(asNullableFlag(false)).toBe(0);
    expect(asNullableFlag(1)).toBe(0);
  });

  it("asJson returns the fallback for empty or corrupt blobs", () => {
    expect(asJson('{"a":1}', {})).toEqual({ a: 1 });
    expect(asJson("", null)).toBeNull();
    expect(asJson("{broken", [1])).toEqual([1]);
    const SKIP = Symbol("skip");
    expect(asJson("nope", SKIP)).toBe(SKIP);
  });
});
