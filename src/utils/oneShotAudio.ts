/**
 * One-shot audio cues for the overlay (shutter, record tone, achievement chime).
 *
 * These used to construct a fresh `AudioContext` per event and never close it.
 * Each context owns an audio graph and a hardware output stream, so a long
 * session of screenshots/clips/toasts accumulated native audio resources that
 * kept the out-of-process audio service busy. The cue is only a few hundred
 * milliseconds, so build it on a throwaway context and close that context once
 * the last oscillator has finished.
 *
 * Errors stay silent: a blocked or unsupported context must never break the
 * capture/toast path that triggered the cue.
 */
export function playOneShot(
  schedule: (ctx: AudioContext, now: number) => number,
): void {
  if (typeof window === "undefined") return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return;

  let ctx: AudioContext;
  try {
    ctx = new AudioCtx();
  } catch {
    return;
  }

  // Default to half a second if the schedule callback throws or reports an
  // unusable duration; the context is closed either way.
  let releaseAfterMs = 500;
  try {
    const duration = schedule(ctx, ctx.currentTime);
    if (Number.isFinite(duration) && duration > 0) {
      releaseAfterMs = Math.min(10_000, duration + 100);
    }
  } catch {
    /* keep the default release delay */
  }

  window.setTimeout(() => {
    void ctx.close().catch(() => {});
  }, releaseAfterMs);
}
