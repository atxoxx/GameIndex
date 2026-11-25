/**
 * Pure formatting for the tray's capture status.
 *
 * The tray is the only REC indicator left when the overlay HUD is hidden (the
 * controller hides it for a take, or the user disabled it), so these helpers
 * decide what the disabled first menu item and the tooltip say. They are kept
 * free of Electron imports so they can be unit tested directly.
 *
 * Elapsed time is derived from the recording's `startedAt` wall clock, exactly
 * like the HUD's `formatClock`, so the tray never depends on `capture:state`
 * duration snapshots (which only arrive on transitions).
 */

/** The subset of `capture:state` the tray cares about. */
export interface CaptureTrayState {
  recording: boolean;
  replayBuffering: boolean;
  /** Reported by the controller while a take is paused. */
  paused: boolean;
  /** Epoch ms the take began, or null when nothing is recording. */
  startedAt: number | null;
  /** Last duration the controller reported (also the frozen paused time). */
  durationMs: number;
  /** Non-zero while a pre-roll countdown is running. */
  countdownMs: number;
}

/** Optional `TrayStrings` keys that describe capture activity. */
export interface CaptureStatusStrings {
  recording?: string;
  recordingPaused?: string;
  replayArmed?: string;
}

/** English fallbacks, required so every label has something to render. */
export type CaptureStatusDefaults = Required<CaptureStatusStrings>;

/** A fresh idle state (never shared, so callers can safely hold a reference). */
export function idleCaptureState(): CaptureTrayState {
  return {
    recording: false,
    replayBuffering: false,
    paused: false,
    startedAt: null,
    durationMs: 0,
    countdownMs: 0,
  };
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Validate the `capture:state` wire payload. Anything missing or malformed
 * degrades to "not capturing" instead of throwing: the tray must stay usable
 * even if an older renderer emits a partial state.
 */
export function normalizeCaptureState(payload: unknown): CaptureTrayState {
  const value =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const startedAt =
    typeof value.startedAt === "number" && Number.isFinite(value.startedAt)
      ? value.startedAt
      : null;
  return {
    recording: value.recording === true,
    replayBuffering: value.replayBuffering === true,
    paused: value.paused === true,
    startedAt,
    durationMs: nonNegativeNumber(value.durationMs),
    countdownMs: nonNegativeNumber(value.countdownMs),
  };
}

/** A pre-roll countdown is not a take yet; the tray keeps its previous status. */
export function isCountdownState(state: CaptureTrayState): boolean {
  return state.countdownMs > 0 && !state.recording && !state.replayBuffering && !state.paused;
}

function formatDurationMs(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Format the elapsed recording time as `mm:ss`, or `h:mm:ss` past an hour —
 * the same shape the overlay HUD uses.
 */
export function formatElapsed(startedAt: number | null | undefined, now: number): string {
  return formatDurationMs(startedAt == null ? 0 : now - startedAt);
}

function captureElapsedText(state: CaptureTrayState, now: number): string {
  // A paused take reports its frozen `durationMs`; a live one is clocked from
  // `startedAt` so the label moves without waiting for another state event.
  if (state.paused) return formatDurationMs(state.durationMs);
  if (state.startedAt != null) return formatElapsed(state.startedAt, now);
  return formatDurationMs(state.durationMs);
}

function fillTime(template: string, time: string): string {
  return template.split("{time}").join(time);
}

/**
 * The tray status label while capture is active, or null when the caller
 * should fall back to playing/idle.
 */
export function captureStatusText(
  state: CaptureTrayState,
  strings: CaptureStatusStrings,
  defaults: CaptureStatusDefaults,
  now: number = Date.now(),
): string | null {
  const time = captureElapsedText(state, now);
  if (state.recording || state.paused) {
    const template = state.paused
      ? strings.recordingPaused || defaults.recordingPaused
      : strings.recording || defaults.recording;
    return fillTime(template, time);
  }
  if (state.replayBuffering) return strings.replayArmed || defaults.replayArmed;
  return null;
}

/** Whether the capture action items (stop/save) belong in the menu. */
export function stateAllowsActions(state: CaptureTrayState): boolean {
  return state.recording || state.paused || state.replayBuffering;
}
