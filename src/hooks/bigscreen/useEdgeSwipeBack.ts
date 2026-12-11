// useEdgeSwipeBack — system-style "swipe from the left edge" back
// gesture for the handheld Big Screen preset.
//
// Big Screen's Back button (gamepad B / Escape) is the canonical way
// out of a page; a handheld player also expects the platform's edge
// swipe. This hook turns that gesture into the same `onBack` callback the
// page already registers, so touch and controller share one navigation
// path.
//
// Usage:
//
//   const { handlers } = useEdgeSwipeBack({
//     enabled: isHandheldLayout,
//     onBack: () => navigate(parentPath),
//   });
//   <main className="bs-shell-content" {...handlers} />
//
// Gesture rules:
//   • The pointer must start within `edge` pixels of the frame's left
//     edge (measured against the element the handlers are spread on).
//   • The gesture must be horizontal: once vertical movement dominates,
//     the gesture is abandoned so native list scrolling survives.
//   • Back fires once, the moment horizontal travel reaches `threshold`,
//     or on release past it. Each gesture fires at most once.
//   • `pointercancel` and `enabled === false` reset the gesture.
//   • Starts on inputs, selects, editable regions or inside
//     `[data-gesture-ignore]` are ignored.
//   • `pointerdown` is never `preventDefault`ed — touch scrolling and
//     text selection keep their native behaviour.

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

export interface UseEdgeSwipeBackOptions {
  /** Gates the gesture; turning it off aborts a gesture in flight. */
  enabled: boolean;
  /** Called once per completed edge swipe. */
  onBack: () => void;
  /** Width of the start zone at the left edge, in pixels. Defaults to 20. */
  edge?: number;
  /** Horizontal travel required to fire, in pixels. Defaults to 72. */
  threshold?: number;
}

export interface UseEdgeSwipeBackHandlers {
  onPointerDown: (event: ReactPointerEvent) => void;
  onPointerMove: (event: ReactPointerEvent) => void;
  onPointerUp: (event: ReactPointerEvent) => void;
  onPointerCancel: (event: ReactPointerEvent) => void;
}

export interface UseEdgeSwipeBackResult {
  /** Spread onto the shell's content frame. */
  handlers: UseEdgeSwipeBackHandlers;
}

/** Controls and editable regions own their own pointer gestures. */
const GESTURE_IGNORE_SELECTOR =
  'input, textarea, select, [contenteditable], [data-gesture-ignore]';

export function useEdgeSwipeBack({
  enabled,
  onBack,
  edge = 20,
  threshold = 72,
}: UseEdgeSwipeBackOptions): UseEdgeSwipeBackResult {
  const pointerIdRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  // Latest values without re-arming the gesture on every render.
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const reset = useCallback(() => {
    pointerIdRef.current = null;
    startRef.current = null;
  }, []);

  useEffect(() => {
    if (!enabled) reset();
  }, [enabled, reset]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (!enabledRef.current) return;
      if (!event.isPrimary || event.button !== 0) return;

      const target = event.target;
      if (target instanceof Element && target.closest(GESTURE_IGNORE_SELECTOR)) {
        return;
      }

      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX - rect.left > edge) return;

      pointerIdRef.current = event.pointerId;
      startRef.current = { x: event.clientX, y: event.clientY };
      // Deliberately no preventDefault: the browser must stay free to
      // scroll or select if this turns out not to be a back swipe.
    },
    [edge],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent) => {
      const pointerId = pointerIdRef.current;
      if (pointerId === null || event.pointerId !== pointerId) return;
      const start = startRef.current;
      if (!start) return;

      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;

      // Vertical movement means a scroll, not a back gesture. Abandon it
      // so the rest of the drag cannot be reinterpreted later.
      if (Math.abs(dy) > Math.abs(dx)) {
        reset();
        return;
      }
      if (Math.abs(dx) < threshold) return;

      // Fire once, at the threshold; keep nothing armed for the release.
      reset();
      onBackRef.current();
    },
    [reset, threshold],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent) => {
      const pointerId = pointerIdRef.current;
      if (pointerId === null || event.pointerId !== pointerId) return;
      const start = startRef.current;
      reset();
      if (!start) return;

      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) >= threshold) {
        onBackRef.current();
      }
    },
    [reset, threshold],
  );

  const onPointerCancel = useCallback(
    (event: ReactPointerEvent) => {
      const pointerId = pointerIdRef.current;
      if (pointerId === null || event.pointerId !== pointerId) return;
      reset();
    },
    [reset],
  );

  const handlers = useMemo(
    () => ({
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    }),
    [onPointerDown, onPointerMove, onPointerUp, onPointerCancel]
  );

  return useMemo(() => ({ handlers }), [handlers]);
}
