import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { deferToIdle } from "../../utils/idle";
import { useSharedViewportVisibility } from "../../hooks/useSharedViewportVisibility";

interface DeferredMountProps {
  children: ReactNode;
  /** Start mounting shortly before the card enters the viewport. */
  rootMargin?: string;
  /**
   * Upper bound before idle work is allowed to mount the card. `null` skips the
   * idle fallback entirely, so the card mounts only when it nears the viewport.
   */
  idleTimeout?: number | null;
}

interface MountJob {
  run: () => void;
  cancelled: boolean;
  queued: boolean;
}

/**
 * All visible secondary cards used to call setState in the same observer
 * frame. React then mounted the whole rail in one commit, laid it out once,
 * and started every card's IPC/network work together — a game-switch stall
 * amplifier. Drain one card per animation frame instead, and cancel queued
 * cards when a rapid navigation unmounts them.
 */
const mountQueue: MountJob[] = [];
let mountFrame: number | null = null;

function scheduleMountFrame(): void {
  if (mountFrame !== null || mountQueue.length === 0) return;
  mountFrame =
    typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame(flushMountQueue)
      : window.setTimeout(flushMountQueue, 16);
}

function flushMountQueue(): void {
  mountFrame = null;
  let job = mountQueue.shift();
  while (job?.cancelled) job = mountQueue.shift();
  job?.run();
  scheduleMountFrame();
}

function enqueueMount(job: MountJob): void {
  mountQueue.push(job);
  scheduleMountFrame();
}

function cancelMount(job: MountJob): void {
  job.cancelled = true;
  job.queued = false;
  const index = mountQueue.indexOf(job);
  if (index >= 0) mountQueue.splice(index, 1);
  if (mountQueue.length === 0 && mountFrame !== null) {
    if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(mountFrame);
    window.clearTimeout(mountFrame);
    mountFrame = null;
  }
}

/**
 * Mount a secondary detail card at the first of: near-viewport or idle.
 * Passing `idleTimeout={null}` removes the idle fallback and mounts only when
 * the anchor nears the viewport.
 *
 * The anchor is absolutely positioned and takes no space in the rail. Once
 * mounted, children stay mounted for the lifetime of this wrapper, so a fast
 * card can display its cached/partial result while slower neighbours load.
 */
export default function DeferredMount({
  children,
  rootMargin = "400px",
  idleTimeout = 1_500,
}: DeferredMountProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [mounted, setMounted] = useState(false);
  const jobRef = useRef<MountJob | null>(null);
  if (!jobRef.current) {
    jobRef.current = {
      run: () => {
        if (jobRef.current) jobRef.current.queued = false;
        setMounted(true);
      },
      cancelled: false,
      queued: false,
    };
  }

  const mount = useCallback(() => {
    const job = jobRef.current;
    if (job && !job.queued) {
      // React StrictMode runs setup → cleanup → setup. A visibility callback
      // from the second setup must be allowed to revive the cancelled job.
      job.cancelled = false;
      job.queued = true;
      enqueueMount(job);
    }
  }, []);

  useSharedViewportVisibility({
    targetRef: anchorRef,
    enabled: !mounted,
    onVisible: mount,
    rootMargin,
  });

  useEffect(() => {
    if (mounted || idleTimeout == null) return;
    return deferToIdle(mount, idleTimeout);
  }, [idleTimeout, mount, mounted]);

  useEffect(() => {
    const job = jobRef.current;
    if (job) job.cancelled = false;
    return () => {
      if (jobRef.current) cancelMount(jobRef.current);
    };
  }, []);

  return (
    <>
      {!mounted && (
        <span
          ref={anchorRef}
          aria-hidden="true"
          data-deferred-mount=""
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            opacity: 0,
            pointerEvents: "none",
          }}
        />
      )}
      {mounted ? children : null}
    </>
  );
}
