import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { deferToIdle } from "../../utils/idle";
import { useSharedViewportVisibility } from "../../hooks/useSharedViewportVisibility";

interface DeferredMountProps {
  children: ReactNode;
  /** Start mounting shortly before the card enters the viewport. */
  rootMargin?: string;
  /** Upper bound before idle work is allowed to mount the card. */
  idleTimeout?: number;
}

/**
 * Mount a secondary detail card at the first of: near-viewport or idle.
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
  const mount = useCallback(() => setMounted(true), []);

  useSharedViewportVisibility({
    targetRef: anchorRef,
    enabled: !mounted,
    onVisible: mount,
    rootMargin,
  });

  useEffect(() => {
    if (mounted) return;
    return deferToIdle(mount, idleTimeout);
  }, [idleTimeout, mount, mounted]);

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
