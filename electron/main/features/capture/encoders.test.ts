import { describe, expect, it } from "vitest";
import {
  chooseVideoEncoder,
  isHardwareEncoder,
  parseAvailableEncoders,
  videoEncoderArgs,
  type VideoEncoder,
} from "./encoders";

/**
 * Trimmed but otherwise verbatim `ffmpeg -hide_banner -encoders` output,
 * including the flag legend and non-video sections.
 */
const ENCODERS_OUTPUT = `
Encoders:
 V..... = Video
 A..... = Audio
 S..... = Subtitle
 .F.... = Frame-level multithreading
 ..S... = Slice-level multithreading
 ...X.. = Codec is experimental
 ....B. = Supports draw_horiz_band
 .....D = Supports direct rendering method 1
 ------
 V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)
 V....D libx265              libx265 H.265 / HEVC (codec hevc)
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)
 V....D h264_amf             AMD AMF H.264 Encoder (codec h264)
 V....D h264_qsv             H.264 (Intel Quick Sync Video) (codec h264)
 V....D libvpx-vp9           libvpx VP9 (codec vp9)
 A....D aac                  AAC (Advanced Audio Coding)
 S..... mov_text             mov_text (codec mov_text)
`;

function valueAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

describe("parseAvailableEncoders", () => {
  it("returns just the encoder names from mixed ffmpeg output", () => {
    const available = parseAvailableEncoders(ENCODERS_OUTPUT);

    expect(available).toBeInstanceOf(Set);
    for (const name of [
      "libx264",
      "libx265",
      "h264_nvenc",
      "h264_amf",
      "h264_qsv",
      "libvpx-vp9",
      "aac",
      "mov_text",
    ]) {
      expect(available.has(name)).toBe(true);
    }
  });

  it("ignores headers, the flag legend and blank lines", () => {
    const available = parseAvailableEncoders(ENCODERS_OUTPUT);

    expect(available.has("Encoders:")).toBe(false);
    expect(available.has("=")).toBe(false);
    expect(available.has("Video")).toBe(false);
    expect(available.has("------")).toBe(false);
    expect(available.has("")).toBe(false);
    expect(available.size).toBe(8);
  });

  it("handles CRLF output and an empty probe result", () => {
    const crlf = ["Encoders:", " V....D h264_nvenc  NVIDIA NVENC H.264 encoder", ""].join(
      "\r\n",
    );
    expect(parseAvailableEncoders(crlf)).toEqual(new Set(["h264_nvenc"]));
    expect(parseAvailableEncoders("")).toEqual(new Set());
  });
});

describe("chooseVideoEncoder", () => {
  it("prefers NVENC, then AMF, then QSV", () => {
    expect(
      chooseVideoEncoder(new Set(["h264_nvenc", "h264_amf", "h264_qsv", "libx264"]), "mp4"),
    ).toBe("h264_nvenc");
    expect(
      chooseVideoEncoder(new Set(["h264_amf", "h264_qsv", "libx264"]), "mp4"),
    ).toBe("h264_amf");
    expect(chooseVideoEncoder(new Set(["h264_qsv", "libx264"]), "mp4")).toBe("h264_qsv");
    expect(chooseVideoEncoder(new Set(["libx264"]), "mp4")).toBe("libx264");
  });

  it("falls back to libx264 when no hardware encoder is listed", () => {
    expect(chooseVideoEncoder(new Set(), "mp4")).toBe("libx264");
    expect(chooseVideoEncoder(new Set(["aac", "libx265"]), "mp4")).toBe("libx264");
    expect(chooseVideoEncoder(new Set(), "mkv")).toBe("libx264");
  });

  it("always uses libvpx-vp9 for WebM, even when NVENC exists", () => {
    expect(
      chooseVideoEncoder(new Set(["h264_nvenc", "h264_amf", "h264_qsv", "libx264"]), "webm"),
    ).toBe("libvpx-vp9");
    expect(chooseVideoEncoder(new Set(), "webm")).toBe("libvpx-vp9");
  });
});

describe("isHardwareEncoder", () => {
  it("is true only for the GPU encoders", () => {
    const hardware: VideoEncoder[] = ["h264_nvenc", "h264_amf", "h264_qsv"];
    const software: VideoEncoder[] = ["libx264", "libvpx-vp9"];

    for (const encoder of hardware) expect(isHardwareEncoder(encoder)).toBe(true);
    for (const encoder of software) expect(isHardwareEncoder(encoder)).toBe(false);
  });
});

describe("videoEncoderArgs", () => {
  const base = { bitrateKbps: 12_000, fps: 60, container: "mp4" as const };

  it("keeps the libx264 argv unchanged", () => {
    const args = videoEncoderArgs(base, "libx264");
    expect(args).toEqual([
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-b:v",
      "12000k",
      "-g",
      "120",
    ]);
  });

  it("builds realtime VP9 for WebM", () => {
    const args = videoEncoderArgs({ ...base, container: "webm" }, "libvpx-vp9");
    expect(valueAfter(args, "-c:v")).toBe("libvpx-vp9");
    expect(valueAfter(args, "-deadline")).toBe("realtime");
    expect(valueAfter(args, "-cpu-used")).toBe("8");
    expect(valueAfter(args, "-row-mt")).toBe("1");
    expect(valueAfter(args, "-b:v")).toBe("12000k");
    expect(valueAfter(args, "-g")).toBe("120");
    expect(valueAfter(args, "-pix_fmt")).toBe("yuv420p");
  });

  it("builds the NVENC VBR argv without a profile flag", () => {
    const args = videoEncoderArgs(base, "h264_nvenc");
    expect(valueAfter(args, "-c:v")).toBe("h264_nvenc");
    expect(valueAfter(args, "-preset")).toBe("p4");
    expect(valueAfter(args, "-tune")).toBe("hq");
    expect(valueAfter(args, "-rc")).toBe("vbr");
    expect(valueAfter(args, "-b:v")).toBe("12000k");
    expect(valueAfter(args, "-maxrate")).toBe("18000k");
    expect(valueAfter(args, "-bufsize")).toBe("24000k");
    expect(valueAfter(args, "-g")).toBe("120");
    expect(valueAfter(args, "-pix_fmt")).toBe("yuv420p");
    expect(args).not.toContain("-profile");
  });

  it("builds the AMF VBR-peak argv", () => {
    const args = videoEncoderArgs(base, "h264_amf");
    expect(valueAfter(args, "-c:v")).toBe("h264_amf");
    expect(valueAfter(args, "-quality")).toBe("balanced");
    expect(valueAfter(args, "-rc")).toBe("vbr_peak");
    expect(valueAfter(args, "-b:v")).toBe("12000k");
    expect(valueAfter(args, "-maxrate")).toBe("18000k");
    expect(valueAfter(args, "-bufsize")).toBe("24000k");
    expect(valueAfter(args, "-g")).toBe("120");
    expect(valueAfter(args, "-pix_fmt")).toBe("yuv420p");
  });

  it("builds the QSV argv and uses nv12", () => {
    const args = videoEncoderArgs(base, "h264_qsv");
    expect(valueAfter(args, "-c:v")).toBe("h264_qsv");
    expect(valueAfter(args, "-preset")).toBe("veryfast");
    expect(valueAfter(args, "-b:v")).toBe("12000k");
    expect(valueAfter(args, "-maxrate")).toBe("18000k");
    expect(valueAfter(args, "-bufsize")).toBe("24000k");
    expect(valueAfter(args, "-g")).toBe("120");
    expect(valueAfter(args, "-pix_fmt")).toBe("nv12");
  });

  it("clamps bitrate to 1000..100000 kbps", () => {
    for (const encoder of ["libx264", "libvpx-vp9", "h264_nvenc"] as const) {
      const low = videoEncoderArgs({ ...base, bitrateKbps: 1 }, encoder);
      expect(valueAfter(low, "-b:v")).toBe("1000k");

      const high = videoEncoderArgs({ ...base, bitrateKbps: 250_000 }, encoder);
      expect(valueAfter(high, "-b:v")).toBe("100000k");
    }

    const hardware = videoEncoderArgs({ ...base, bitrateKbps: 0 }, "h264_nvenc");
    expect(valueAfter(hardware, "-maxrate")).toBe("1500k");
    expect(valueAfter(hardware, "-bufsize")).toBe("2000k");
  });

  it("clamps fps to 15..240 and keeps a GOP of at least two frames", () => {
    const slow = videoEncoderArgs({ ...base, fps: 1 }, "libx264");
    expect(valueAfter(slow, "-g")).toBe("30");

    const fast = videoEncoderArgs({ ...base, fps: 10_000 }, "libx264");
    expect(valueAfter(fast, "-g")).toBe("480");

    for (const fps of [0, 1, 15, 60, 120, 240, 500, Number.NaN]) {
      const args = videoEncoderArgs({ ...base, fps }, "h264_qsv");
      expect(Number(valueAfter(args, "-g"))).toBeGreaterThanOrEqual(2);
    }
  });

  it("rounds fractional fps and bitrate to whole numbers", () => {
    const args = videoEncoderArgs({ ...base, fps: 59.94, bitrateKbps: 12_500.4 }, "h264_nvenc");
    expect(valueAfter(args, "-g")).toBe("120");
    expect(valueAfter(args, "-b:v")).toBe("12500k");
    expect(valueAfter(args, "-maxrate")).toBe("18750k");
    expect(valueAfter(args, "-bufsize")).toBe("25000k");
  });
});
