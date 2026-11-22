/**
 * Policy for recovering the main window's renderer exactly once.
 *
 * A hung or crashed renderer otherwise leaves an unresponsive window with no
 * hint that it is dead. Reloading automatically fixes the common transient
 * case, but a reload loop is worse than a visible hang, so attempts are
 * bounded. The guard is pure so the policy can be tested without Electron:
 * callers check `canRecover` and then `record`.
 */

export interface RecoveryGuardOptions {
  /** Minimum gap between two automatic recoveries. Default 10 s. */
  cooldownMs?: number;
  /** Maximum automatic recoveries inside `windowMs`. Default 2. */
  maxAttempts?: number;
  /** Sliding window for `maxAttempts`. Default 5 minutes. */
  windowMs?: number;
}

export class RendererRecoveryGuard {
  private readonly cooldownMs: number;
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private attempts: number[] = [];

  constructor(options: RecoveryGuardOptions = {}) {
    this.cooldownMs = Math.max(0, options.cooldownMs ?? 10_000);
    this.maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 2));
    this.windowMs = Math.max(1, options.windowMs ?? 5 * 60_000);
  }

  /** True when a recovery is allowed now (not too soon, budget left). */
  canRecover(now: number): boolean {
    this.prune(now);
    if (this.attempts.length >= this.maxAttempts) return false;
    const last = this.attempts[this.attempts.length - 1];
    return last === undefined || now - last >= this.cooldownMs;
  }

  /** Remember an automatic recovery that was actually performed. */
  record(now: number): void {
    this.prune(now);
    this.attempts.push(now);
  }

  /** Attempts still inside the window (diagnostics/tests). */
  get used(): number {
    return this.attempts.length;
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    this.attempts = this.attempts.filter((at) => at >= cutoff);
  }
}

export interface RecoveryBlockers {
  quitting: boolean;
}

/**
 * Why an automatic reload must wait, or `null` when it is safe.
 *
 * Only quitting blocks recovery. An active download or a tracked play session
 * lives in the main process and re-hydrates on reload, so it is not a reason
 * to leave a crashed/hung window dead; the in-flight *client* state is already
 * unreachable in that state. The attempt guard is what prevents reload loops.
 * The string is logged, not shown to the user.
 */
export function recoveryBlocker(context: RecoveryBlockers): string | null {
  if (context.quitting) return "app is quitting";
  return null;
}
