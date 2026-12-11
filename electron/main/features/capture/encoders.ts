/**
 * Hardware-encoder selection for the ffmpeg recorder.
 *
 * ffmpeg compiled with NVENC/AMF/QSV/VAAPI support still *lists* those encoders on
 * machines without the matching GPU driver, and the encoder only fails when the
 * muxer opens it at spawn time. So this module stays pure: the caller probes
 * once (`ffmpeg -hide_banner -encoders`), picks a candidate here, and retries
 * the next candidate down the list if the spawn fails. Everything falls back to
 * libx264 (or libvpx-vp9 for WebM), which every ffmpeg build ships.
 */
import type { CaptureContainer } from "./types";

export type VideoEncoder =
  | "h264_nvenc"
  | "h264_amf"
  | "h264_qsv"
  | "h264_vaapi"
  | "libx264"
  | "libvpx-vp9";

/**
 * Hardware candidates in preference order; libx264 is the software fallback.
 * VAAPI is Linux-only and last: on Windows it is never chosen (its
 * `-vaapi_device`/`hwupload` plumbing lives in `args.ts`, Linux branch).
 */
const H264_PREFERENCE: readonly VideoEncoder[] = [
  "h264_nvenc",
  "h264_amf",
  "h264_qsv",
  "h264_vaapi",
];

/**
 * Parse `ffmpeg -hide_banner -encoders` output into encoder names.
 *
 * Real lines look like:
 *   ` V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)`
 *   ` A....D aac                  AAC (Advanced Audio Coding)`
 * Headers, the flag legend (` V..... = Video`) and blank lines are ignored.
 */
export function parseAvailableEncoders(stdout: string): Set<string> {
  const names = new Set<string>();
  // ` V`/` A`/` S` + five capability flags, then the encoder name.
  // The legend lines cannot match because their next token is `=`.
  const line = /^\s*[VAS][FSXBD.]{5}\s+([A-Za-z0-9_.-]+)/;
  for (const raw of stdout.split(/\r?\n/)) {
    const match = line.exec(raw);
    if (match) names.add(match[1]);
  }
  return names;
}

/**
 * Preference: NVENC -> AMF -> QSV -> VAAPI (Linux only) -> libx264. WebM is
 * always libvpx-vp9, because VP9 has no hardware encoder in the shipped
 * builds. `platform` defaults to the host so existing callers/tests that do
 * not pass it keep the pre-VAAPI answers on Windows/macOS.
 */
export function chooseVideoEncoder(
  available: Set<string>,
  container: CaptureContainer,
  platform: NodeJS.Platform = process.platform,
): VideoEncoder {
  if (container === "webm") return "libvpx-vp9";
  for (const encoder of H264_PREFERENCE) {
    if (encoder === "h264_vaapi" && platform !== "linux") continue;
    if (available.has(encoder)) return encoder;
  }
  return "libx264";
}

/** True when the chosen encoder is not libx264/libvpx-vp9. */
export function isHardwareEncoder(encoder: VideoEncoder): boolean {
  return encoder !== "libx264" && encoder !== "libvpx-vp9";
}

/** Clamp the encoder settings once so every builder sees the same numbers. */
function qualitySettings(options: { bitrateKbps: number; fps: number }): {
  bitrate: number;
  gop: string;
} {
  const bitrate = Math.min(
    Math.max(Number.isFinite(options.bitrateKbps) ? Math.round(options.bitrateKbps) : 1_000, 1_000),
    100_000,
  );
  const rawFps = Number.isFinite(options.fps) ? Math.round(options.fps) : 15;
  const fps = Math.min(Math.max(rawFps, 15), 240);
  return { bitrate, gop: String(Math.max(2, fps * 2)) };
}

/**
 * Encoder argv for the given quality settings (bitrate in kbps, fps).
 *
 * The caller owns input/filter/map/output flags; this is only the `-c:v` block.
 */
export function videoEncoderArgs(
  options: { bitrateKbps: number; fps: number; container: CaptureContainer },
  encoder: VideoEncoder,
): string[] {
  const { bitrate, gop } = qualitySettings(options);
  const rate = `${bitrate}k`;

  switch (encoder) {
    case "libvpx-vp9":
      return [
        "-c:v",
        "libvpx-vp9",
        "-deadline",
        "realtime",
        "-cpu-used",
        "8",
        "-row-mt",
        "1",
        "-b:v",
        rate,
        "-g",
        gop,
        "-pix_fmt",
        "yuv420p",
      ];
    case "h264_nvenc":
      return [
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p4",
        "-tune",
        "hq",
        "-rc",
        "vbr",
        "-b:v",
        rate,
        "-maxrate",
        `${Math.round(bitrate * 1.5)}k`,
        "-bufsize",
        `${bitrate * 2}k`,
        "-g",
        gop,
        "-pix_fmt",
        "yuv420p",
      ];
    case "h264_amf":
      return [
        "-c:v",
        "h264_amf",
        "-quality",
        "balanced",
        "-rc",
        "vbr_peak",
        "-b:v",
        rate,
        "-maxrate",
        `${Math.round(bitrate * 1.5)}k`,
        "-bufsize",
        `${bitrate * 2}k`,
        "-g",
        gop,
        "-pix_fmt",
        "yuv420p",
      ];
    case "h264_qsv":
      return [
        "-c:v",
        "h264_qsv",
        "-preset",
        "veryfast",
        "-b:v",
        rate,
        "-maxrate",
        `${Math.round(bitrate * 1.5)}k`,
        "-bufsize",
        `${bitrate * 2}k`,
        "-g",
        gop,
        "-pix_fmt",
        "nv12",
      ];
    case "h264_vaapi":
      // Frames arrive as hardware surfaces (`format=nv12,hwupload` in
      // `streamArgs`, device from `-vaapi_device` in `buildInputArgs`), so
      // there is deliberately no `-pix_fmt` here.
      return [
        "-c:v",
        "h264_vaapi",
        "-b:v",
        rate,
        "-maxrate",
        `${Math.round(bitrate * 1.5)}k`,
        "-bufsize",
        `${bitrate * 2}k`,
        "-g",
        gop,
      ];
    case "libx264":
      return [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-b:v",
        rate,
        "-g",
        gop,
      ];
  }
}
