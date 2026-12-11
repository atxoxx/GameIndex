import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CaptureConfig } from "./types";
import {
  audioDevices,
  buildRecordingArgs,
  buildReplayArgs,
  clipFileName,
  even,
  ffmpegCandidates,
  ffprobeSibling,
  isLinuxCapture,
  isLoopbackEndpointName,
  pulseDeviceName,
  replaySegmentSeconds,
  uniqueOutputPath,
  x11Display,
} from "./args";

function makeConfig(overrides: Partial<CaptureConfig> = {}): CaptureConfig {
  return {
    fps: 60,
    bitrateKbps: 12_000,
    resolutionScale: 1,
    captureWidth: 1920,
    captureHeight: 1080,
    offsetX: 0,
    offsetY: 0,
    outputWidth: 1920,
    outputHeight: 1080,
    showCursor: false,
    maxClipSeconds: 0,
    replaySeconds: 30,
    gameAudioDevice: null,
    micDevice: null,
    container: "mp4",
    folder: os.tmpdir(),
    gameTitle: "Test Game",
    ...overrides,
  };
}

function valueAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function countOf(args: string[], token: string): number {
  return args.filter((arg) => arg === token).length;
}

// The builders choose grabber/audio by platform (explicit config platform,
// else the host): Windows uses gdigrab+dshow, Linux uses x11grab+pulse.
// Derive every expectation from the same helpers the production code uses so
// the suite passes on both Windows and Linux hosts.
const IS_LINUX = isLinuxCapture(makeConfig());
const GRABBER = IS_LINUX ? "x11grab" : "gdigrab";
const AUDIO_FORMAT = IS_LINUX ? "pulse" : "dshow";
function audioInput(device: string): string {
  return IS_LINUX ? pulseDeviceName(device) : `audio=${device}`;
}

describe("buildRecordingArgs", () => {
  it("starts with the quiet, overwrite-friendly ffmpeg preamble", () => {
    const args = buildRecordingArgs(makeConfig(), "C:/tmp/rec.tmp");
    expect(args[0]).toBe("-hide_banner");
    expect(args).toContain("-loglevel");
    expect(args).toContain("-y");
  });

  it(`captures the configured desktop region with ${GRABBER}`, () => {
    const config = makeConfig({ offsetX: 1920, offsetY: 40, showCursor: true });
    const args = buildRecordingArgs(config, "C:/tmp/rec.tmp");

    expect(valueAfter(args, "-f")).toBe(GRABBER);
    expect(valueAfter(args, "-framerate")).toBe("60");
    expect(valueAfter(args, "-video_size")).toBe("1920x1080");
    if (IS_LINUX) {
      // x11grab has no -draw_mouse/-offset_x/-offset_y: the rectangle travels
      // as `-video_size` plus a `<display>+<x>,<y>` input URL.
      expect(args).not.toContain("-draw_mouse");
      expect(args).not.toContain("-offset_x");
      expect(args).not.toContain("-offset_y");
      expect(args).toContain(`${x11Display(config)}+1920,40`);
    } else {
      expect(valueAfter(args, "-draw_mouse")).toBe("1");
      expect(valueAfter(args, "-offset_x")).toBe("1920");
      expect(valueAfter(args, "-offset_y")).toBe("40");
    }
  });

  it("hides the cursor when showCursor is off", () => {
    const args = buildRecordingArgs(makeConfig({ showCursor: false }), "C:/tmp/rec.tmp");
    if (IS_LINUX) {
      expect(args).not.toContain("-draw_mouse");
    } else {
      expect(valueAfter(args, "-draw_mouse")).toBe("0");
    }
  });

  it("rounds the video size down to even numbers", () => {
    const args = buildRecordingArgs(
      makeConfig({ captureWidth: 1921, captureHeight: 1079 }),
      "C:/tmp/rec.tmp",
    );
    expect(valueAfter(args, "-video_size")).toBe("1920x1078");
  });

  it("ends the video input with `-i desktop` (or the x11grab display URL)", () => {
    const config = makeConfig();
    const args = buildRecordingArgs(config, "C:/tmp/rec.tmp");
    const input = IS_LINUX ? `${x11Display(config)}+0,0` : "desktop";
    const desktop = args.lastIndexOf(input);
    expect(desktop).toBeGreaterThan(0);
    expect(args[desktop - 1]).toBe("-i");
    expect(args.slice(0, desktop)).toEqual(
      expect.arrayContaining(["-f", GRABBER, "-video_size", "1920x1080"]),
    );
  });

  it("uses x11grab and bare pulse sources on Linux", () => {
    const args = buildRecordingArgs(
      makeConfig({
        platform: "linux",
        display: ":99",
        offsetX: 1920,
        offsetY: 40,
        gameAudioDevice: '"alsa_output.test.monitor"',
      }),
      "/tmp/rec.tmp",
    );

    expect(valueAfter(args, "-f")).toBe("x11grab");
    expect(args).not.toContain("-draw_mouse");
    expect(args).toContain(":99+1920,40");
    expect(args).toContain("pulse");
    expect(args).toContain("alsa_output.test.monitor");
    expect(args).not.toContain("desktop");
  });

  it("writes mp4 to a raw mpegts temp file", () => {
    const args = buildRecordingArgs(makeConfig({ container: "mp4" }), "C:/tmp/rec.tmp");
    expect(args.slice(-3)).toEqual(["-f", "mpegts", "C:/tmp/rec.tmp"]);
    expect(args).toContain("libx264");
  });

  it("writes mkv straight to the final matroska file", () => {
    const args = buildRecordingArgs(makeConfig({ container: "mkv" }), "C:/tmp/final.mkv");
    expect(args.slice(-3)).toEqual(["-f", "matroska", "C:/tmp/final.mkv"]);
  });

  it("writes webm with the VP9/Opus codecs", () => {
    const args = buildRecordingArgs(
      makeConfig({ container: "webm", gameAudioDevice: '"CABLE Output"' }),
      "C:/tmp/final.webm",
    );
    expect(args.slice(-3)).toEqual(["-f", "webm", "C:/tmp/final.webm"]);
    expect(valueAfter(args, "-c:v")).toBe("libvpx-vp9");
    expect(valueAfter(args, "-c:a")).toBe("libopus");
    expect(args).not.toContain("libx264");
  });

  it("adds a scale filter when the resolution is reduced", () => {
    const scaled = buildRecordingArgs(
      makeConfig({ resolutionScale: 0.5 }),
      "C:/tmp/rec.tmp",
    );
    expect(valueAfter(scaled, "-vf")).toMatch(/^scale=trunc\(/);

    const unscaled = buildRecordingArgs(makeConfig(), "C:/tmp/rec.tmp");
    expect(unscaled).not.toContain("-vf");
  });

  it("caps the clip with -t only when maxClipSeconds is positive", () => {
    const capped = buildRecordingArgs(makeConfig({ maxClipSeconds: 45 }), "C:/tmp/rec.tmp");
    expect(valueAfter(capped, "-t")).toBe("45");

    const uncapped = buildRecordingArgs(makeConfig({ maxClipSeconds: 0 }), "C:/tmp/rec.tmp");
    expect(uncapped).not.toContain("-t");
  });

  it("adds a single game audio input and maps it", () => {
    const args = buildRecordingArgs(
      makeConfig({ gameAudioDevice: '"CABLE Output"' }),
      "C:/tmp/rec.tmp",
    );

    // One video input plus one audio input (dshow on Windows, pulse on Linux).
    expect(countOf(args, "-i")).toBe(2);
    expect(args).toContain(AUDIO_FORMAT);
    expect(args).toContain(audioInput('"CABLE Output"'));
    expect(args).toContain("-map");
    expect(args).toContain("1:a:0");
    expect(args).not.toContain("-filter_complex");
    expect(valueAfter(args, "-c:a")).toBe("aac");
  });

  it("mixes mic and game audio with amix and maps [aout]", () => {
    const args = buildRecordingArgs(
      makeConfig({ micDevice: '"Microphone"', gameAudioDevice: '"CABLE Output"' }),
      "C:/tmp/rec.tmp",
    );

    expect(countOf(args, "-i")).toBe(3);
    // Microphone first, then game audio.
    expect(args.indexOf(audioInput('"Microphone"'))).toBeLessThan(
      args.indexOf(audioInput('"CABLE Output"')),
    );

    const graph = valueAfter(args, "-filter_complex") ?? "";
    expect(graph).toContain("amix=inputs=2");
    expect(graph).toContain("[aout]");
    expect(graph).not.toContain("scale=");
    expect(args).toContain("[aout]");
    expect(args).toContain("0:v:0");
  });

  it("routes the scaled video through the filter graph when mixing audio", () => {
    const args = buildRecordingArgs(
      makeConfig({
        resolutionScale: 0.75,
        micDevice: '"Microphone"',
        gameAudioDevice: '"CABLE Output"',
      }),
      "C:/tmp/rec.tmp",
    );

    const graph = valueAfter(args, "-filter_complex") ?? "";
    expect(graph).toContain("[0:v]scale=trunc(");
    expect(graph).toContain("[vout]");
    expect(graph).toContain("amix=inputs=2");
    expect(args).toContain("[vout]");
    expect(args).toContain("[aout]");
  });

  it("dedupes the same device selected for both mic and game audio", () => {
    const args = buildRecordingArgs(
      makeConfig({ micDevice: '"Same"', gameAudioDevice: '"Same"' }),
      "C:/tmp/rec.tmp",
    );

    expect(countOf(args, "-i")).toBe(2);
    expect(countOf(args, audioInput('"Same"'))).toBe(1);
    expect(args).toContain("1:a:0");
    expect(args).not.toContain("-filter_complex");
  });

  it("never builds more than two audio inputs", () => {
    const config = makeConfig({
      micDevice: '"Microphone"',
      gameAudioDevice: '"CABLE Output"',
    });
    expect(audioDevices(config)).toHaveLength(2);
    expect(audioDevices(config).length).toBeLessThanOrEqual(2);

    const args = buildRecordingArgs(config, "C:/tmp/rec.tmp");
    expect(countOf(args, "-f")).toBe(4); // grabber + 2× audio format + output format
    expect(countOf(args, "-i")).toBe(3); // desktop + 2 audio inputs
  });
});

describe("buildReplayArgs", () => {
  it("records a strftime segment buffer of mpegts segments", () => {
    const dir = "C:/tmp/replay";
    const args = buildReplayArgs(makeConfig({ replaySeconds: 30 }), dir);

    expect(args[0]).toBe("-hide_banner");
    const muxer = args.lastIndexOf("-f");
    expect(args[muxer + 1]).toBe("segment");
    expect(valueAfter(args, "-segment_format")).toBe("mpegts");
    expect(valueAfter(args, "-strftime")).toBe("1");
    expect(valueAfter(args, "-segment_time")).toBe("5");
    expect(args.at(-1)).toBe(path.join(dir, "buf_%Y%m%d_%H%M%S.ts"));
  });

  it("maps replaySeconds 2..10 onto the segment length", () => {
    expect(replaySegmentSeconds(1)).toBe(2);
    expect(replaySegmentSeconds(12)).toBe(2);
    expect(replaySegmentSeconds(18)).toBe(3);
    expect(replaySegmentSeconds(30)).toBe(5);
    expect(replaySegmentSeconds(60)).toBe(10);
    expect(replaySegmentSeconds(600)).toBe(10);

    for (const replaySeconds of [0, 1, 6, 12, 18, 24, 30, 42, 60, 120]) {
      const args = buildReplayArgs(makeConfig({ replaySeconds }), "C:/tmp/replay");
      const segmentTime = Number(valueAfter(args, "-segment_time"));
      expect(segmentTime).toBeGreaterThanOrEqual(2);
      expect(segmentTime).toBeLessThanOrEqual(10);
      expect(segmentTime).toBe(replaySegmentSeconds(replaySeconds));
    }
  });

  it("forces H.264/aac and a segment muxer even for webm settings", () => {
    const args = buildReplayArgs(
      makeConfig({ container: "webm", gameAudioDevice: '"CABLE Output"' }),
      "C:/tmp/replay",
    );

    expect(valueAfter(args, "-c:v")).toBe("libx264");
    expect(valueAfter(args, "-c:a")).toBe("aac");
    expect(args).not.toContain("libvpx-vp9");
    expect(args).not.toContain("libopus");
    const muxer = args.lastIndexOf("-f");
    expect(args[muxer + 1]).toBe("segment");
    expect(args).not.toContain("webm");
  });

  it("carries the audio inputs into the buffer", () => {
    const args = buildReplayArgs(
      makeConfig({ gameAudioDevice: '"CABLE Output"' }),
      "C:/tmp/replay",
    );
    expect(args).toContain(audioInput('"CABLE Output"'));
    expect(args).toContain("1:a:0");
  });
});

describe("clipFileName", () => {
  it("uses the Record_/Replay_ prefix and chosen extension", () => {
    expect(clipFileName("record", "mp4")).toMatch(/^Record_\d{8}_\d{6}\.mp4$/);
    expect(clipFileName("replay", "mkv")).toMatch(/^Replay_\d{8}_\d{6}\.mkv$/);
    expect(clipFileName("record", "webm")).toMatch(/^Record_\d{8}_\d{6}\.webm$/);
    expect(clipFileName("replay", "webm")).toMatch(/^Replay_\d{8}_\d{6}\.webm$/);
  });
});

describe("uniqueOutputPath", () => {
  it("adds _2 and _3 suffixes instead of overwriting", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-unique-"));
    try {
      const fileName = "Record_20260101_120000.mp4";
      const first = path.join(dir, fileName);
      expect(uniqueOutputPath(dir, fileName)).toBe(first);

      fs.writeFileSync(first, "");
      const second = path.join(dir, "Record_20260101_120000_2.mp4");
      expect(uniqueOutputPath(dir, fileName)).toBe(second);

      fs.writeFileSync(second, "");
      expect(uniqueOutputPath(dir, fileName)).toBe(
        path.join(dir, "Record_20260101_120000_3.mp4"),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ffmpegCandidates", () => {
  it("orders candidates settings → managed → bundled → PATH", () => {
    const candidates = ffmpegCandidates({
      configured: "C:\\tools\\ffmpeg\\bin\\ffmpeg.exe",
      managedDir: "C:\\app\\ffmpeg",
      bundledDir: "C:\\app\\resources\\ffmpeg",
      platform: "win32",
    });

    expect(candidates.map((candidate) => candidate.source)).toEqual([
      "settings",
      "managed",
      "bundled",
      "path",
    ]);
    expect(candidates[0].command).toBe("C:\\tools\\ffmpeg\\bin\\ffmpeg.exe");
    expect(candidates[1].command).toBe(path.join("C:\\app\\ffmpeg", "ffmpeg.exe"));
    expect(candidates[2].command).toBe(
      path.join("C:\\app\\resources\\ffmpeg", "ffmpeg.exe"),
    );
    expect(candidates[3].command).toBe("ffmpeg.exe");
  });

  it("skips an empty configured path", () => {
    for (const configured of [null, "", "   "]) {
      const candidates = ffmpegCandidates({
        configured,
        managedDir: null,
        bundledDir: null,
        platform: "win32",
      });
      expect(candidates).toEqual([{ command: "ffmpeg.exe", source: "path" }]);
    }
  });

  it("uses extension-less names off Windows", () => {
    const candidates = ffmpegCandidates({
      configured: null,
      managedDir: "/opt/gameindex/ffmpeg",
      bundledDir: null,
      platform: "linux",
    });

    expect(candidates.map((candidate) => candidate.command)).toEqual([
      path.join("/opt/gameindex/ffmpeg", "ffmpeg"),
      "ffmpeg",
    ]);
  });
});

describe("ffprobeSibling", () => {
  it("returns the bare command for a PATH lookup", () => {
    expect(ffprobeSibling("ffmpeg", "win32")).toBe("ffprobe");
    expect(ffprobeSibling("ffmpeg", "linux")).toBe("ffprobe");
  });

  it("finds ffprobe.exe next to an absolute ffmpeg on win32", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-probe-"));
    try {
      const ffmpegPath = path.join(dir, "ffmpeg.exe");
      fs.writeFileSync(ffmpegPath, "");
      const probePath = path.join(dir, "ffprobe.exe");
      fs.writeFileSync(probePath, "");

      expect(ffprobeSibling(ffmpegPath, "win32")).toBe(probePath);
      expect(ffprobeSibling(ffmpegPath, "linux")).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns null when no sibling probe exists", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gameindex-probe-"));
    try {
      expect(ffprobeSibling(path.join(dir, "ffmpeg.exe"), "win32")).toBeNull();
      expect(ffprobeSibling(path.join(dir, "ffmpeg"), "linux")).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("even", () => {
  it("never returns an odd value and never drops below 2", () => {
    for (let value = -4; value <= 100; value += 1) {
      const result = even(value);
      expect(result % 2).toBe(0);
      expect(result).toBeGreaterThanOrEqual(2);
    }
  });

  it("rounds to the nearest even number", () => {
    expect(even(1920)).toBe(1920);
    expect(even(1921)).toBe(1920);
    expect(even(1079)).toBe(1078);
    expect(even(3)).toBe(2);
    expect(even(0)).toBe(2);
    expect(even(-10)).toBe(2);
  });
});

describe("isLoopbackEndpointName", () => {
  it("recognises real playback loopback endpoints", () => {
    expect(isLoopbackEndpointName("Stereo Mix (Realtek(R) Audio)")).toBe(true);
    expect(isLoopbackEndpointName("CABLE Output (VB-Audio Virtual Cable)")).toBe(true);
    expect(isLoopbackEndpointName("VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)")).toBe(true);
    expect(isLoopbackEndpointName("What U Hear (Sound Blaster)")).toBe(true);
  });

  it("never classifies microphones as game audio", () => {
    expect(isLoopbackEndpointName("Headset Microphone (Oculus Virtual Audio Device)")).toBe(false);
    expect(isLoopbackEndpointName("Microphone sur casque (Rift S)")).toBe(false);
    expect(isLoopbackEndpointName("Microphone (2- USB PnP Audio Device)")).toBe(false);
    expect(isLoopbackEndpointName("Camera (NVIDIA Broadcast)")).toBe(false);
  });
});
