/**
 * Tactile Audio Synthesizer
 * ─────────────────────────
 * Pure WebAudio API synthesizer providing subtle, satisfying mechanical
 * and tactile micro-cues without audio files, network requests, or external deps.
 *
 * All sounds are synthesized mathematically using oscillators and envelope shaping.
 * The shared AudioContext is created lazily on the first sound (browser autoplay
 * policy), suspended again once the UI has been quiet for a moment, and closed
 * when sounds are turned off so an idle library window holds no audio stream.
 */

let audioCtx: AudioContext | null = null;
/** Quiet window after which the context suspends and releases its stream. */
const IDLE_SUSPEND_MS = 2_000;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function suspendAudioContext(): void {
  const ctx = audioCtx;
  if (!ctx || ctx.state !== "running") return;
  void ctx.suspend().catch(() => {});
}

function scheduleIdleSuspend(): void {
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    suspendAudioContext();
  }, IDLE_SUSPEND_MS);
}

/**
 * Close the shared context. Safe to call at any time: the next sound rebuilds
 * it, and a disabled/muted UI should not keep an audio graph (or the mixer
 * buffers behind it) alive.
 */
export function releaseSoundEffects(): void {
  clearIdleTimer();
  const ctx = audioCtx;
  audioCtx = null;
  if (ctx && ctx.state !== "closed") {
    void ctx.close().catch(() => {});
  }
}

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  // A context closed by `releaseSoundEffects` (or discarded by the page) must
  // be rebuilt lazily instead of scheduling into a dead graph.
  if (audioCtx && audioCtx.state === "closed") audioCtx = null;
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return null;
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  scheduleIdleSuspend();
  return audioCtx;
}

// Global cached sound settings (synced with SettingsContext / localStorage).
// Default OFF: first-launch users are bootstrapped into a silent UI, and
// SettingsContext pushes the persisted choice here on mount, so returning
// users who enabled sounds get them back immediately.
let soundEnabled = false;
let soundVolume = 0.25;

export function updateSoundConfig(enabled: boolean, volume: number): void {
  soundEnabled = enabled;
  soundVolume = Math.max(0, Math.min(1, volume / 100));
  // A muted or disabled UI owns no audio graph: closing it here means a
  // library session that never plays a sound never keeps one open.
  if (!soundEnabled || soundVolume <= 0) releaseSoundEffects();
}

// Initial hydration from localStorage
if (typeof window !== "undefined") {
  try {
    const storedEnabled = localStorage.getItem("gamelib.ui_sound_enabled");
    if (storedEnabled !== null) {
      soundEnabled = storedEnabled === "true";
    }
    const storedVol = localStorage.getItem("gamelib.ui_sound_volume");
    if (storedVol !== null) {
      const parsed = Number(storedVol);
      if (!Number.isNaN(parsed)) {
        soundVolume = Math.max(0, Math.min(1, parsed / 100));
      }
    }
  } catch {
    /* non-fatal */
  }
}

// A hidden window has nothing to say: suspend on hide so the audio service can
// release the stream, and let the next real sound resume it on demand.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return;
    clearIdleTimer();
    suspendAudioContext();
  });
}

/**
 * Soft, crisp tactile click for tab navigation / switching.
 */
export function playTabSound(): void {
  if (!soundEnabled || soundVolume <= 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1800, now);
    filter.Q.setValueAtTime(3.5, now);

    osc.type = "sine";
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(380, now + 0.035);

    const peakGain = 0.08 * soundVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.035);
  } catch {
    /* non-fatal audio failure */
  }
}

/**
 * Satisfying mechanical click for buttons and toggles.
 */
export function playActionSound(): void {
  if (!soundEnabled || soundVolume <= 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(680, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.045);

    const peakGain = 0.12 * soundVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.045);
  } catch {
    /* non-fatal audio failure */
  }
}

/**
 * Ascending pleasant melodic chime for game launches and activations.
 */
export function playLaunchSound(): void {
  if (!soundEnabled || soundVolume <= 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880]; // A4, C#5, E5, A5

    notes.forEach((freq, idx) => {
      const noteTime = now + idx * 0.055;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, noteTime);

      const noteVolume = (0.1 - idx * 0.015) * soundVolume;
      gain.gain.setValueAtTime(0.0001, noteTime);
      gain.gain.linearRampToValueAtTime(noteVolume, noteTime + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, noteTime + 0.22);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(noteTime);
      osc.stop(noteTime + 0.22);
    });
  } catch {
    /* non-fatal audio failure */
  }
}

/**
 * Gentle warm double-chime for toast notifications.
 */
export function playNotificationSound(): void {
  if (!soundEnabled || soundVolume <= 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const notes = [587.33, 880]; // D5 -> A5

    notes.forEach((freq, idx) => {
      const noteTime = now + idx * 0.07;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, noteTime);

      const noteVolume = 0.07 * soundVolume;
      gain.gain.setValueAtTime(0.0001, noteTime);
      gain.gain.linearRampToValueAtTime(noteVolume, noteTime + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, noteTime + 0.18);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(noteTime);
      osc.stop(noteTime + 0.18);
    });
  } catch {
    /* non-fatal audio failure */
  }
}
