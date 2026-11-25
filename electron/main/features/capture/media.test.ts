import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  clampTrimRange,
  clipThumbKey,
  clipThumbPath,
  parseDurationSeconds,
  thumbnailArgs,
  trimArgs,
  trimmedFileName,
} from "./media";

function valueAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

describe("clampTrimRange", () => {
  it("keeps a usable range untouched", () => {
    expect(clampTrimRange({ startMs: 1_000, endMs: 4_000 }, 10_000)).toEqual({
      startMs: 1_000,
      endMs: 4_000,
    });
  });

  it("starts an end-only request at the beginning", () => {
    expect(clampTrimRange({}, 5_000)).toEqual({ startMs: 0, endMs: 5_000 });
    expect(clampTrimRange({ startMs: 1_000 }, 5_000)).toEqual({ startMs: 0, endMs: 5_000 });
    expect(clampTrimRange({ endMs: 4_000 }, 5_000)).toEqual({ startMs: 0, endMs: 4_000 });
  });

  it("treats non-finite and negative values as zero", () => {
    expect(clampTrimRange({ startMs: -500, endMs: 2_000 }, 5_000)).toEqual({
      startMs: 0,
      endMs: 2_000,
    });
    expect(clampTrimRange({ startMs: Number.NaN, endMs: 2_000 }, 5_000)).toEqual({
      startMs: 0,
      endMs: 2_000,
    });
    expect(clampTrimRange({ startMs: 500, endMs: Number.NaN }, 5_000)).toEqual({
      startMs: 0,
      endMs: 5_000,
    });
    expect(clampTrimRange({ startMs: 500, endMs: -1 }, 5_000)).toEqual({
      startMs: 0,
      endMs: 5_000,
    });
  });

  it("returns the whole clip when the end is at or before the start", () => {
    expect(clampTrimRange({ startMs: 2_000, endMs: 2_000 }, 5_000)).toEqual({
      startMs: 0,
      endMs: 5_000,
    });
    expect(clampTrimRange({ startMs: 3_000, endMs: 2_000 }, 5_000)).toEqual({
      startMs: 0,
      endMs: 5_000,
    });
  });

  it("clamps an end past the duration", () => {
    expect(clampTrimRange({ startMs: 1_000, endMs: 99_000 }, 5_000)).toEqual({
      startMs: 1_000,
      endMs: 5_000,
    });
  });

  it("returns the whole clip when the start is past the duration", () => {
    expect(clampTrimRange({ startMs: 8_000, endMs: 9_000 }, 5_000)).toEqual({
      startMs: 0,
      endMs: 5_000,
    });
  });

  it("grows a too-short range forward to 250 ms", () => {
    expect(clampTrimRange({ startMs: 1_000, endMs: 1_100 }, 10_000)).toEqual({
      startMs: 1_000,
      endMs: 1_250,
    });
    expect(clampTrimRange({ startMs: 0, endMs: 10 }, 10_000)).toEqual({
      startMs: 0,
      endMs: 250,
    });
  });

  it("grows backward when the range is pinned to the end", () => {
    expect(clampTrimRange({ startMs: 9_900, endMs: 10_000 }, 10_000)).toEqual({
      startMs: 9_750,
      endMs: 10_000,
    });
  });

  it("keeps a clip shorter than 250 ms whole instead of padding it", () => {
    expect(clampTrimRange({ startMs: 50, endMs: 120 }, 200)).toEqual({ startMs: 0, endMs: 200 });
    expect(clampTrimRange({ startMs: 0, endMs: 250 }, 250)).toEqual({ startMs: 0, endMs: 250 });
  });

  it("does not enforce the minimum on an unusable duration", () => {
    for (const durationMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(clampTrimRange({ startMs: 100, endMs: 200 }, durationMs)).toEqual({
        startMs: 0,
        endMs: 0,
      });
    }
  });
});

describe("trimArgs", () => {
  const range = { startMs: 1_500, endMs: 3_750 };

  it("stream-copies an mp4 with an exact argv", () => {
    expect(trimArgs("C:/clips/in.mp4", "C:/clips/out.mp4", range, {
      container: "mp4",
      reencode: false,
    })).toEqual([
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      "1.500",
      "-i",
      "C:/clips/in.mp4",
      "-t",
      "2.250",
      "-map",
      "0",
      "-c",
      "copy",
      "-avoid_negative_ts",
      "make_zero",
      "-movflags",
      "+faststart",
      "C:/clips/out.mp4",
    ]);
  });

  it("drops the mp4-only movflags for mkv and webm", () => {
    for (const container of ["mkv", "webm"] as const) {
      const args = trimArgs("in.mkv", `out.${container}`, range, {
        container,
        reencode: false,
      });
      expect(args).not.toContain("-movflags");
      expect(args).not.toContain("+faststart");
      expect(args.slice(-1)).toEqual([`out.${container}`]);
      expect(valueAfter(args, "-c")).toBe("copy");
    }
  });

  it("seeks before the input in both modes", () => {
    for (const reencode of [false, true]) {
      const args = trimArgs("in.mp4", "out.mp4", range, { container: "mp4", reencode });
      expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
      expect(args.indexOf("-i")).toBeLessThan(args.indexOf("-t"));
      expect(valueAfter(args, "-ss")).toBe("1.500");
      expect(valueAfter(args, "-t")).toBe("2.250");
    }
  });

  it("formats timestamps with three decimals and clamps negatives", () => {
    const args = trimArgs("in.mp4", "out.mp4", { startMs: -50, endMs: 2_000 }, {
      container: "mp4",
      reencode: false,
    });
    expect(valueAfter(args, "-ss")).toBe("0.000");
    expect(valueAfter(args, "-t")).toBe("2.000");
  });

  it("re-encodes mp4/mkv to H.264 + AAC", () => {
    for (const container of ["mp4", "mkv"] as const) {
      const args = trimArgs("in", `out.${container}`, range, { container, reencode: true });
      expect(valueAfter(args, "-c:v")).toBe("libx264");
      expect(valueAfter(args, "-preset")).toBe("veryfast");
      expect(valueAfter(args, "-pix_fmt")).toBe("yuv420p");
      expect(valueAfter(args, "-c:a")).toBe("aac");
      expect(valueAfter(args, "-b:a")).toBe("160k");
      expect(args).not.toContain("copy");
      expect(args).not.toContain("libvpx-vp9");
      expect(args).not.toContain("libopus");
    }
  });

  it("re-encodes webm to VP9 + Opus", () => {
    const args = trimArgs("in.webm", "out.webm", range, {
      container: "webm",
      reencode: true,
    });
    expect(valueAfter(args, "-c:v")).toBe("libvpx-vp9");
    expect(valueAfter(args, "-c:a")).toBe("libopus");
    expect(valueAfter(args, "-b:a")).toBe("160k");
    expect(args).not.toContain("libx264");
    expect(args).not.toContain("aac");
    expect(args).not.toContain("-movflags");
  });

  it("only adds movflags to mp4 in re-encode mode", () => {
    expect(
      trimArgs("in", "out.mp4", range, { container: "mp4", reencode: true }),
    ).toContain("-movflags");
    expect(
      trimArgs("in", "out.mkv", range, { container: "mkv", reencode: true }),
    ).not.toContain("-movflags");
  });
});

describe("thumbnailArgs", () => {
  it("seeks before the input and writes one JPEG frame", () => {
    expect(thumbnailArgs("C:/clips/in.mp4", "C:/cache/out.jpg", 8_000)).toEqual([
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      "8.000",
      "-i",
      "C:/clips/in.mp4",
      "-frames:v",
      "1",
      "-vf",
      "scale='min(480,iw)':-2",
      "-q:v",
      "3",
      "C:/cache/out.jpg",
    ]);
  });

  it("honours a custom width and formats the seek", () => {
    const args = thumbnailArgs("in.mp4", "out.jpg", 1_234, 320);
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(valueAfter(args, "-ss")).toBe("1.234");
    expect(valueAfter(args, "-vf")).toBe("scale='min(320,iw)':-2");
    expect(valueAfter(args, "-frames:v")).toBe("1");
    // The expression is single-quoted for ffmpeg's filter parser (avoids the
    // comma being read as a filter separator), not for a shell.
    expect(valueAfter(args, "-vf")).toContain("'min(320,iw)'");
  });

  it("falls back to 480 for an unusable width", () => {
    for (const width of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(valueAfter(thumbnailArgs("in", "out", 0, width), "-vf")).toBe(
        "scale='min(480,iw)':-2",
      );
    }
  });

  it("clamps a negative or non-finite seek to zero", () => {
    for (const atMs of [-1, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(valueAfter(thumbnailArgs("in", "out", atMs), "-ss")).toBe("0.000");
    }
  });
});

describe("clipThumbKey", () => {
  const file = "C:/clips/Record_20260101_120000.mp4";

  it("is a stable 40-char sha1 hex digest", () => {
    const first = clipThumbKey(file, 1_700_000_000_000, 123_456);
    const second = clipThumbKey(file, 1_700_000_000_000, 123_456);
    expect(first).toMatch(/^[a-f0-9]{40}$/);
    expect(second).toBe(first);
  });

  it("changes for a new revision (mtime or size)", () => {
    const base = clipThumbKey(file, 1_700_000_000_000, 123_456);
    expect(clipThumbKey(file, 1_700_000_000_001, 123_456)).not.toBe(base);
    expect(clipThumbKey(file, 1_700_000_000_000, 123_457)).not.toBe(base);
  });

  it("differs by path", () => {
    const base = clipThumbKey(file, 1_700_000_000_000, 123_456);
    expect(clipThumbKey("C:/clips/other.mp4", 1_700_000_000_000, 123_456)).not.toBe(base);
  });
});

describe("clipThumbPath", () => {
  it("shards by the first two key characters", () => {
    const cacheDir = path.join("C:", "cache", "clip-thumbs");
    const key = "a1b2c3d4e5".repeat(4);
    expect(clipThumbPath(cacheDir, key)).toBe(
      path.join(cacheDir, "a1", `${key}.jpg`),
    );
  });

  it("keeps the cache dir and extension explicit", () => {
    const out = clipThumbPath("/tmp/thumbs", "ffee");
    expect(path.dirname(out)).toBe(path.join("/tmp/thumbs", "ff"));
    expect(path.basename(out)).toBe("ffee.jpg");
  });
});

describe("parseDurationSeconds", () => {
  it("parses ffprobe's numeric stdout", () => {
    expect(parseDurationSeconds("12.345000\n")).toBe(12.345);
    expect(parseDurationSeconds("  0.5  ")).toBe(0.5);
    expect(parseDurationSeconds("3600")).toBe(3600);
    expect(parseDurationSeconds("0")).toBe(0);
    expect(parseDurationSeconds("1.5e2")).toBe(150);
  });

  it("returns null for garbage", () => {
    for (const stdout of ["", "   ", "abc", "12.3s", "NaN", "Infinity", "0x10", "1,5", "--1"]) {
      expect(parseDurationSeconds(stdout)).toBeNull();
    }
  });

  it("returns null for negative durations", () => {
    expect(parseDurationSeconds("-0.001")).toBeNull();
    expect(parseDurationSeconds("-3600")).toBeNull();
  });
});

describe("trimmedFileName", () => {
  it("uses <base>.trim.<ext> when free", () => {
    expect(trimmedFileName("C:/clips/Record_1.mp4", () => false)).toBe("Record_1.trim.mp4");
    expect(trimmedFileName("/clips/Record_1.mkv", () => false)).toBe("Record_1.trim.mkv");
  });

  it("adds _2, _3, ... until the name is free", () => {
    const taken = new Set(["Record_1.trim.mp4", "Record_1.trim_2.mp4"]);
    const seen: string[] = [];
    const name = trimmedFileName("C:/clips/Record_1.mp4", (candidate) => {
      seen.push(candidate);
      return taken.has(candidate);
    });

    expect(name).toBe("Record_1.trim_3.mp4");
    expect(seen).toEqual([
      "Record_1.trim.mp4",
      "Record_1.trim_2.mp4",
      "Record_1.trim_3.mp4",
    ]);
  });

  it("passes bare names, not full paths, to exists", () => {
    let asked = "";
    trimmedFileName("C:/clips/deep/Record.mp4", (candidate) => {
      asked = candidate;
      return false;
    });
    expect(asked).toBe("Record.trim.mp4");
  });

  it("keeps an extension-less file extension-less", () => {
    expect(trimmedFileName("C:/clips/recording", () => false)).toBe("recording.trim");
  });
});
