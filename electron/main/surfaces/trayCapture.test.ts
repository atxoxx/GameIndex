import { describe, expect, it } from "vitest";
import {
  captureStatusText,
  formatElapsed,
  idleCaptureState,
  isCountdownState,
  normalizeCaptureState,
  stateAllowsActions,
  type CaptureStatusDefaults,
  type CaptureTrayState,
} from "./trayCapture";

const DEFAULTS: CaptureStatusDefaults = {
  recording: "Recording {time}",
  recordingPaused: "Recording paused {time}",
  replayArmed: "Replay buffer armed",
};

const NOW = 1_700_000_000_000;

function recordingState(overrides: Partial<CaptureTrayState> = {}): CaptureTrayState {
  return {
    ...idleCaptureState(),
    recording: true,
    startedAt: NOW - 90_000,
    durationMs: 90_000,
    ...overrides,
  };
}

describe("formatElapsed", () => {
  it("formats seconds and minutes", () => {
    expect(formatElapsed(NOW, NOW)).toBe("00:00");
    expect(formatElapsed(NOW - 9_000, NOW)).toBe("00:09");
    expect(formatElapsed(NOW - 65_000, NOW)).toBe("01:05");
    expect(formatElapsed(NOW - (12 * 60 + 34) * 1_000, NOW)).toBe("12:34");
  });

  it("adds an hours field past 60 minutes", () => {
    expect(formatElapsed(NOW - (60 * 60 + 2 * 60 + 3) * 1_000, NOW)).toBe("1:02:03");
    expect(formatElapsed(NOW - (26 * 60 * 60) * 1_000, NOW)).toBe("26:00:00");
  });

  it("clamps missing or negative anchors", () => {
    expect(formatElapsed(null, NOW)).toBe("00:00");
    expect(formatElapsed(undefined, NOW)).toBe("00:00");
    expect(formatElapsed(NOW + 5_000, NOW)).toBe("00:00");
  });
});

describe("captureStatusText", () => {
  it("returns null for idle and for a pre-roll countdown", () => {
    expect(captureStatusText(idleCaptureState(), {}, DEFAULTS, NOW)).toBeNull();
    const countdown = normalizeCaptureState({ recording: false, countdownMs: 3_000 });
    expect(captureStatusText(countdown, {}, DEFAULTS, NOW)).toBeNull();
  });

  it("clocks a live recording from startedAt", () => {
    const state = recordingState();
    expect(captureStatusText(state, {}, DEFAULTS, NOW)).toBe("Recording 01:30");
    // Five seconds later the label moves without another state event.
    expect(captureStatusText(state, {}, DEFAULTS, NOW + 5_000)).toBe("Recording 01:35");
  });

  it("freezes the time while paused", () => {
    const state = recordingState({ paused: true, durationMs: 65_000 });
    expect(captureStatusText(state, {}, DEFAULTS, NOW)).toBe("Recording paused 01:05");
    expect(captureStatusText(state, {}, DEFAULTS, NOW + 30_000)).toBe(
      "Recording paused 01:05",
    );
  });

  it("reports an armed replay buffer", () => {
    const state = { ...idleCaptureState(), replayBuffering: true };
    expect(captureStatusText(state, {}, DEFAULTS, NOW)).toBe("Replay buffer armed");
  });

  it("prefers renderer strings over the English defaults", () => {
    const state = recordingState();
    expect(
      captureStatusText(
        state,
        { recording: "REC {time}", recordingPaused: "PAUSE {time}", replayArmed: "REPLAY" },
        DEFAULTS,
        NOW,
      ),
    ).toBe("REC 01:30");
    const paused = recordingState({ paused: true, durationMs: 5_000 });
    expect(captureStatusText(paused, { recordingPaused: "PAUSE {time}" }, DEFAULTS, NOW)).toBe(
      "PAUSE 00:05",
    );
    const replay = { ...idleCaptureState(), replayBuffering: true };
    expect(captureStatusText(replay, { replayArmed: "REPLAY" }, DEFAULTS, NOW)).toBe("REPLAY");
  });

  it("moves from a countdown to a live recording", () => {
    let state = normalizeCaptureState({ recording: false, countdownMs: 3_000 });
    expect(isCountdownState(state)).toBe(true);
    expect(captureStatusText(state, {}, DEFAULTS, NOW)).toBeNull();

    state = normalizeCaptureState({ recording: true, startedAt: NOW - 5_000, durationMs: 5_000 });
    expect(isCountdownState(state)).toBe(false);
    expect(captureStatusText(state, {}, DEFAULTS, NOW)).toBe("Recording 00:05");
  });
});

describe("stateAllowsActions", () => {
  it("is false while idle or counting down", () => {
    expect(stateAllowsActions(idleCaptureState())).toBe(false);
    expect(stateAllowsActions(normalizeCaptureState({ countdownMs: 2_000 }))).toBe(false);
  });

  it("is true for a take, a paused take and an armed buffer", () => {
    expect(stateAllowsActions(recordingState())).toBe(true);
    expect(stateAllowsActions(recordingState({ paused: true }))).toBe(true);
    expect(
      stateAllowsActions({ ...idleCaptureState(), replayBuffering: true }),
    ).toBe(true);
  });
});

describe("normalizeCaptureState", () => {
  it("degrades malformed payloads to idle", () => {
    expect(normalizeCaptureState(null)).toEqual(idleCaptureState());
    expect(normalizeCaptureState("nope")).toEqual(idleCaptureState());
    expect(normalizeCaptureState({ recording: "yes", durationMs: -4 })).toEqual(
      idleCaptureState(),
    );
  });

  it("keeps the reported values", () => {
    expect(
      normalizeCaptureState({
        recording: true,
        replayBuffering: false,
        paused: true,
        startedAt: NOW,
        durationMs: 1_500,
        countdownMs: 0,
      }),
    ).toEqual({
      recording: true,
      replayBuffering: false,
      paused: true,
      startedAt: NOW,
      durationMs: 1_500,
      countdownMs: 0,
    });
  });
});
