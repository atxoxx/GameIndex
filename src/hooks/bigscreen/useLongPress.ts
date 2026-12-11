// useLongPress — press-and-hold detection for pointer / touch surfaces.
//
// Big Screen is controller-first, but the handheld preset needs the
// pointer gesture a handheld player expects: hold a game card to open
// its action sheet. The gesture does not introduce a second interaction
// model — it calls the same handlers the controller's Y button would, so
// both paths land in `BigScreenActionSheet`.
//
// Usage:
//
//   const { handlers, longPressFired } = useLongPress({
//     onLongPress: () => openSheet(game),
//   });
//   const focusable = useFocusable(() => {
//     // A long press still emits a click on most touch browsers. The
//     // caller MUST swallow that click, otherwise the sheet opens and
//     // the card's primary action fires behind it.
//     if (longPressFired.current) {
//       longPressFired.current = false;
//       return;
//     }
//     onSelect(game);
//   });
//   <div {...focusable} {...handlers} />
//
// The guard is intentionally the caller's job: only the caller knows
// which click handler is the primary action. `longPressFired` is set the
// moment the timer fires and cleared by the caller's guard (or by the
// next pointerdown, so a browser that suppresses the click entirely
// cannot leave a stale flag behind).
//
// Gesture rules:
//   • Primary pointer + primary (left) button only.
//   • Movement beyond `tolerance` cancels the press (the user is
//     scrolling, not holding).
//   • `pointercancel` cancels the press.
//   • A second pointer cancels the press.
//   • `contextmenu` is suppressed while the press is active or has just
//     fired, so the browser's own menu never covers the sheet.
//   • The timer is cleared on unmount and whenever `disabled` turns on.

import { useCallback, useEffect, useMemo, useRef } from "react";
import type {
  MouseEvent as ReactMouseEvent,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
} from "react";

export interface UseLongPressOptions {
  /** Fired once the hold reaches `delay`. */
  onLongPress: () => void;
  /** Hold duration in milliseconds. Defaults to 500. */
  delay?: number;
  /** Maximum movement in pixels before the press is cancelled. Defaults to 8. */
  tolerance?: number;
  /** Disables the gesture entirely (no timer is armed). */
  disabled?: boolean;
}

export interface UseLongPressHandlers {
  onPointerDown: (event: ReactPointerEvent) => void;
  onPointerMove: (event: ReactPointerEvent) => void;
  onPointerUp: (event: ReactPointerEvent) => void;
  onPointerCancel: (event: ReactPointerEvent) => void;
  onContextMenu: (event: ReactMouseEvent) => void;
}

export interface UseLongPressResult {
  /** Spread onto the element that should respond to the hold. */
  handlers: UseLongPressHandlers;
  /** True after the gesture fired; the caller clears it in its click guard. */
  longPressFired: MutableRefObject<boolean>;
}

export function useLongPress({
  onLongPress,
  delay = 500,
  tolerance = 8,
  disabled = false,
}: UseLongPressOptions): UseLongPressResult {
  const longPressFired = useRef(false);
  const timerRef = useRef<number | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  // Latest values without making the handlers depend on them: a new
  // `onLongPress` closure every render must not restart a running hold.
  const onLongPressRef = useRef(onLongPress);
  onLongPressRef.current = onLongPress;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    clearTimer();
    pointerIdRef.current = null;
    startRef.current = null;
  }, [clearTimer]);

  // A hold in flight when the card unmounts must not fire into a dead
  // component (or keep the timer alive).
  useEffect(() => () => clearTimer(), [clearTimer]);

  useEffect(() => {
    if (disabled) reset();
  }, [disabled, reset]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (disabledRef.current) return;
      // Ignore the non-primary touch of a multi-finger gesture, and
      // cancel a hold that is already in flight: the second finger
      // usually means "scroll", not "hold".
      if (!event.isPrimary) {
        reset();
        return;
      }
      // Only the primary (left / touch / pen tip) button starts a hold.
      if (event.button !== 0) return;
      if (pointerIdRef.current !== null) {
        reset();
        return;
      }

      pointerIdRef.current = event.pointerId;
      startRef.current = { x: event.clientX, y: event.clientY };
      // A new press starts a new decision; a stale "fired" flag from a
      // previous gesture must not swallow this gesture's click.
      longPressFired.current = false;

      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        pointerIdRef.current = null;
        startRef.current = null;
        if (disabledRef.current) return;
        longPressFired.current = true;
        onLongPressRef.current();
      }, delay);
    },
    [clearTimer, delay, reset],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent) => {
      const pointerId = pointerIdRef.current;
      if (pointerId === null || event.pointerId !== pointerId) return;
      const start = startRef.current;
      if (!start) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.hypot(dx, dy) > tolerance) reset();
    },
    [reset, tolerance],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent) => {
      if (pointerIdRef.current === null) return;
      if (event.pointerId !== pointerIdRef.current) return;
      // Released before the delay: not a long press. If the timer
      // already fired, pointerIdRef is null and this is a no-op.
      reset();
    },
    [reset],
  );

  const onPointerCancel = useCallback(
    (event: ReactPointerEvent) => {
      if (pointerIdRef.current === null) return;
      if (event.pointerId !== pointerIdRef.current) return;
      reset();
    },
    [reset],
  );

  const onContextMenu = useCallback((event: ReactMouseEvent) => {
    // Long-press on touch often raises a context menu. Swallow it while
    // the press is running and right after it fired.
    if (pointerIdRef.current !== null || longPressFired.current) {
      event.preventDefault();
    }
  }, []);

  const handlers = useMemo(
    () => ({
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onContextMenu,
    }),
    [onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onContextMenu]
  );

  return useMemo(() => ({ handlers, longPressFired }), [handlers, longPressFired]);
}
