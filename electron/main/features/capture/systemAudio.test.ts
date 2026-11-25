/**
 * Pure helpers of the system-audio module: take-file naming and the stale-file
 * cutoff. The module wires its cleanup into `app.whenReady()` at import time,
 * so Electron is stubbed just enough to load it — no window is constructed and
 * no desktop capture is attempted here.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => ""),
    on: vi.fn(),
    whenReady: vi.fn(() => new Promise(() => {})),
  },
  BrowserWindow: class {},
  desktopCapturer: { getSources: vi.fn(async () => []) },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
}));

import {
  SYSTEM_AUDIO_STALE_MS,
  isStaleSystemAudioFile,
  systemAudioFileName,
} from "./systemAudio";

describe("systemAudioFileName", () => {
  it("keeps a generated take id intact", () => {
    expect(systemAudioFileName("1732118400000-k3f9a2b1")).toBe(
      "audio-1732118400000-k3f9a2b1.webm",
    );
  });

  it("strips separators and traversal out of the id", () => {
    expect(systemAudioFileName("../../evil")).toBe("audio-evil.webm");
    expect(systemAudioFileName("a/b\\c:d")).toBe("audio-abcd.webm");
  });

  it("falls back when nothing usable is left", () => {
    expect(systemAudioFileName("")).toBe("audio-take.webm");
    expect(systemAudioFileName("../..")).toBe("audio-take.webm");
  });

  it("caps an absurdly long id so the name stays valid on Windows", () => {
    const name = systemAudioFileName("x".repeat(300));
    expect(name).toBe(`audio-${"x".repeat(80)}.webm`);
  });
});

describe("isStaleSystemAudioFile", () => {
  const now = 1_732_118_400_000;

  it("keeps a take that is younger than the cutoff", () => {
    expect(isStaleSystemAudioFile(now - 23 * 60 * 60 * 1_000, now)).toBe(false);
  });

  it("removes a take older than the cutoff", () => {
    expect(isStaleSystemAudioFile(now - 25 * 60 * 60 * 1_000, now)).toBe(true);
  });

  it("treats exactly 24 h as still usable", () => {
    expect(isStaleSystemAudioFile(now - SYSTEM_AUDIO_STALE_MS, now)).toBe(false);
  });
});
