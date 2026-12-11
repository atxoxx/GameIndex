// useGamepad — pure-TypeScript hook that polls the Gamepad API via
// requestAnimationFrame. Handles:
//
//   • Spatial navigation (D-pad / left stick → registered focusables
//     selected by center+angular proximity with ±45° tolerance).
//   • Face buttons (A/B/X/Y) for activate / back / Escape / virtual-
//     mouse toggle.
//   • Bumpers (LB/RB) → cycle BigScreenNav tabs.
//   • Triggers (LT/RT) → press-and-hold left/right mouse for click-
//     and-drag interactions.
//   • Stick clicks (L3/R3, W3C indices 10/11) → hide cursor /
//     recenter cursor.
//   • Start (W3C index 9) → edge-triggered `bigscreen:start`
//     CustomEvent (the shell listens for it to toggle the Guide).
//   • Virtual mouse pointer (right stick → on-screen cursor with
//     non-linear acceleration + deadzone), used alongside spatial
//     navigation so non-focusable surfaces (sliders, drag handles,
//     custom controls) remain reachable from the couch.
//
// This file is deliberately `.ts` (no JSX). The React context
// provider that wraps this hook lives in `./GamepadProvider.tsx`.
//
// Consumers:
//   • `useGamepad()` from `./GamepadProvider` returns the shared
//     singleton state: `{ connected, focusedElement, registerAction,
//     virtualMouse, toggleVirtualMouse, recenterVirtualMouse,
//     registerTabCycler, registerBackHandler }`.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  nearestInDirection,
  scrollElementIntoViewControlled,
  dispatchMouse,
  dispatchKey,
  virtualMouseSpeed,
  isPointOverFocusable,
  calibrateDeadzone,
  MAGNETIC_SLOWDOWN,
  RIGHT_STICK_DEADZONE,
  STICK_DEADZONE,
  DEADZONE_CALIBRATION_MS,
  TRIGGER_THRESHOLD,
  MAX_FRAME_DT_SEC,
  FIRST_FRAME_DT_MS,
  REPEAT_DELAY_MS,
  REPEAT_INTERVAL_MS,
  CYCLER_PRIORITY_PAGE,
  isNavigable,
  entriesWithin,
  firstNavigableWithin,
} from "./gamepad/gamepadUtils";
import {
  activeOverlayRoot,
  isBigScreenOverlayOpen,
} from "../context/BigScreenContext";
import { useSettings } from "../context/SettingsContext";

// How often to re-check for a controller while none is connected. A
// desktop with no pad should not hold a 60 Hz rAF loop alive, and
// `gamepadconnected` restarts the full-rate loop the moment one appears.
const GAMEPAD_IDLE_POLL_MS = 500;

// ── Types ───────────────────────────────────────────────────────

export interface FocusableEntry {
  element: HTMLElement;
  onActivate: () => void;
}

export interface VirtualMouseState {
  /** User has the cursor visible (stick motion or Y-toggle). */
  visible: boolean;
  /** Viewport X position of the cursor (px). */
  x: number;
  /** Viewport Y position of the cursor (px). */
  y: number;
  /** RT analog trigger is past the click threshold. */
  leftDown: boolean;
  /** LT analog trigger is past the click threshold. */
  rightDown: boolean;
  /** Right stick reported motion in the last frame (drives fade). */
  moving: boolean;
  /** performance.now() of last stick motion. Drives idle fade. */
  lastInputMs: number;
  /**
   * performance.now() of the last dispatched click (A button, or a
   * trigger press). The cursor flashes its pressed state off this —
   * `leftDown`/`rightDown` only cover press-and-hold drags.
   */
  lastClickMs: number;
}

// ── Virtual-mouse external store ─────────────────────────────────
// The full-rate cursor state must NOT ride the React context: a stick
// wiggle publishes up to 60 Hz, and a context update re-renders every
// `useGamepad()` consumer in Big Screen (~20 subtrees — rails, grids,
// the shell) for a pointer only one element draws. So the full state is
// published to this module-level store, whose only subscriber is
// `VirtualCursor` (via `useVirtualMouseState()`); the GamepadState
// context keeps a coarse snapshot that changes only on the `visible`
// flip (the one field external consumers render off).

const VIRTUAL_MOUSE_IDLE: VirtualMouseState = {
  visible: false,
  x: typeof window !== "undefined" ? window.innerWidth / 2 : 0,
  y: typeof window !== "undefined" ? window.innerHeight / 2 : 0,
  leftDown: false,
  rightDown: false,
  moving: false,
  lastInputMs: 0,
  lastClickMs: 0,
};

let virtualMouseSnapshot: VirtualMouseState = { ...VIRTUAL_MOUSE_IDLE };
const virtualMouseListeners = new Set<() => void>();

function subscribeVirtualMouse(listener: () => void): () => void {
  virtualMouseListeners.add(listener);
  return () => {
    virtualMouseListeners.delete(listener);
  };
}

function getVirtualMouseSnapshot(): VirtualMouseState {
  return virtualMouseSnapshot;
}

function publishVirtualMouseToStore(next: VirtualMouseState): void {
  virtualMouseSnapshot = next;
  for (const listener of virtualMouseListeners) listener();
}

/**
 * Full-rate virtual cursor state. Changes at up to 60 Hz while the dot
 * is being steered — only render off this in cursor-drawing widgets.
 */
export function useVirtualMouseState(): VirtualMouseState {
  return useSyncExternalStore(
    subscribeVirtualMouse,
    getVirtualMouseSnapshot,
    getVirtualMouseSnapshot,
  );
}

export interface GamepadState {
  /** Whether at least one gamepad is connected. */
  connected: boolean;
  /** The currently focused element, or null if nothing is focused. */
  focusedElement: HTMLElement | null;
  /**
   * Register a focusable element. Returns an unregister function.
   */
  registerAction: (element: HTMLElement, onActivate: () => void) => () => void;
  /**
   * Move spatial focus one step in a direction. Used by the gamepad
   * loop AND by the shell's keyboard arrow handling so both input
   * methods share the exact same geometry + scrolling behavior.
   * Returns true when focus actually moved to a new element.
   *
   * `immediate` skips the smooth scroll for rapid repeats (held arrow
   * keys / sticks), so queued smooth scrolls don't lag behind focus.
   */
  navigate: (
    direction: "up" | "down" | "left" | "right",
    immediate?: boolean,
  ) => boolean;
  /**
   * Focus the first registered, navigable focusable — optionally
   * restricted to elements inside `scope`. When the scope contains an
   * element marked `data-bs-autofocus`, that element wins (it is the
   * page's declared entry point). Unlike a raw DOM query
   * (`querySelector('[tabindex="0"]')`), this only ever picks an
   * element that was registered with the engine, so the focus-ref
   * sync and therefore D-pad navigation are guaranteed to work on it.
   * Returns whether something was focused.
   */
  focusFirst: (scope?: HTMLElement) => boolean;
  /** Virtual mouse pointer state (driven by right stick + triggers). */
  virtualMouse: VirtualMouseState;
  /** Toggle the virtual mouse cursor (Y button or programmatic). */
  toggleVirtualMouse: () => void;
  /** Recenter the virtual cursor to viewport center (R3 / programmatic). */
  recenterVirtualMouse: () => void;
  /**
   * Register a BigScreenNav tab cycler (LB/RB). The handler is
   * invoked with 'forward' on RB press and 'back' on LB press.
   * Returns an unregister function. Only one cycler is active at a
   * time — among equal priorities the last-registered wins.
   */
  registerTabCycler: (
    fn: (direction: "forward" | "back") => void,
    priority?: number,
  ) => () => void;
  /**
   * Register a back handler (B button). The top-priority handler is
   * invoked on B press. Returns an unregister function. Only one
   * handler is active at a time — among equal priorities the
   * last-registered wins. If no handler is registered, or a Big
   * Screen overlay is open, B falls through to keyboard Escape.
   */
  registerBackHandler: (fn: () => void, priority?: number) => () => void;
}

// ── Constants ───────────────────────────────────────────────────
// Loop-level constants stay here (per-frame, not math-tuning):

/** Unit vectors for the four keyboard-navigable directions. */
const NAVIGATION_VECTORS: Record<
  "up" | "down" | "left" | "right",
  readonly [number, number]
> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

// ── Hook ────────────────────────────────────────────────────────

/**
 * Internal hook used by GamepadProvider. Exported so GamepadProvider
 * can consume it, but external consumers should use `useGamepad()`
 * from `./GamepadProvider` to get the shared singleton state.
 */
export function useGamepadInternal(enabled: boolean): GamepadState {
  const entriesRef = useRef<FocusableEntry[]>([]);
  const focusedRef = useRef<HTMLElement | null>(null);
  /**
   * True while `focusElement` is inside its own `focus()` call. The
   * native focus listener that every focusable installs must not run a
   * second controlled scroll for that move; it exists for restores
   * that call `.focus({preventScroll:true})` directly.
   */
  const engineFocusRef = useRef(false);
  const [connected, setConnected] = useState(false);
  const connectedRef = useRef(false);
  const [focusedElement, setFocusedElement] = useState<HTMLElement | null>(
    null,
  );

  // ── Virtual mouse references ─────────────────────────────────
  const virtualMouseRef = useRef<VirtualMouseState>({
    visible: false,
    x: typeof window !== "undefined" ? window.innerWidth / 2 : 0,
    y: typeof window !== "undefined" ? window.innerHeight / 2 : 0,
    leftDown: false,
    rightDown: false,
    moving: false,
    lastInputMs: 0,
    lastClickMs: 0,
  });
  const lastPublishedVMRef = useRef<VirtualMouseState>({ ...virtualMouseRef.current });
  const [virtualMouse, setVirtualMouse] = useState<VirtualMouseState>(
    () => ({ ...virtualMouseRef.current }),
  );
  const gamepadStateRef = useRef<GamepadState | null>(null);

  // ── Deadzone calibration / override ────────────────────────
  // `calibratedDeadzonesRef` holds the auto-calibrated values (sampled
  // from the sticks' resting drift on connect); `deadzoneOverrideRef`
  // mirrors the user's Settings sliders (null = auto). The override wins.
  const calibratedDeadzonesRef = useRef<{ left: number; right: number }>({
    left: STICK_DEADZONE,
    right: RIGHT_STICK_DEADZONE,
  });
  const calibrationRef = useRef<{
    startedAt: number;
    leftMax: number;
    rightMax: number;
    done: boolean;
  }>({ startedAt: 0, leftMax: 0, rightMax: 0, done: false });
  const deadzoneOverrideRef = useRef<{
    left: number | null;
    right: number | null;
  }>({ left: null, right: null });
  const { gamepadLeftDeadzone, gamepadRightDeadzone } = useSettings();
  deadzoneOverrideRef.current = {
    left: gamepadLeftDeadzone,
    right: gamepadRightDeadzone,
  };

  // Tab cycler subscription (BigScreenNav uses this for LB/RB).
  // Each entry carries a monotonic `seq` so that among equal
  // priorities the MOST RECENTLY registered cycler wins — this is
  // what lets a page-level cycler (e.g. a game page mounted later)
  // reliably take over from a persistent shell cycler without
  // relying on registration order.
  const tabCyclersRef = useRef<
    {
      fn: (direction: "forward" | "back") => void;
      priority: number;
      seq: number;
    }[]
  >([]);
  const tabCyclerSeqRef = useRef(0);

  // ── Polling-loop state refs ────────────────────────────────
  const holdDirectionRef = useRef<{ h: number; v: number } | null>(null);
  const holdStartRef = useRef<number>(0);
  const lastRepeatRef = useRef<number>(0);
  const prevButtonsRef = useRef<{
    a: boolean;
    b: boolean;
    x: boolean;
    y: boolean;
    lb: boolean;
    rb: boolean;
    rt: boolean;
    lt: boolean;
    r3: boolean;
    l3: boolean;
    start: boolean;
  }>({
    a: false,
    b: false,
    x: false,
    y: false,
    lb: false,
    rb: false,
    rt: false,
    lt: false,
    r3: false,
    l3: false,
    start: false,
  });
  const lastFrameTimeRef = useRef(0);

  // ── Register / unregister focusables ───────────────────────
  const registerAction = useCallback(
    (element: HTMLElement, onActivate: () => void): (() => void) => {
      const entry: FocusableEntry = { element, onActivate };
      entriesRef.current.push(entry);

      const setFocusedInRegistry = () => {
        if (!isNavigable(element)) return;
        if (focusedRef.current === element) return;
        if (focusedRef.current) {
          focusedRef.current.removeAttribute("data-focused");
        }
        focusedRef.current = element;
        element.setAttribute("data-focused", "true");
        setFocusedElement(element);
      };

      // A native focus event can come from a restore that called
      // `.focus({ preventScroll: true })` (shell route entry, grid list
      // restore) rather than from the engine, so this listener is the
      // one place that still has to bring the element into view.
      // `focusElement` sets `engineFocusRef` around its own focus() call
      // so an engine move never scrolls twice.
      const onNativeFocus = () => {
        setFocusedInRegistry();
        if (engineFocusRef.current) return;
        if (document.activeElement !== element) return;
        scrollElementIntoViewControlled(element);
      };

      // Add listeners to sync focus state when focused or hovered
      element.addEventListener("focus", onNativeFocus);
      element.addEventListener("mousedown", setFocusedInRegistry);
      element.addEventListener("mouseenter", setFocusedInRegistry);

      // Claiming focus here is only a last-resort net for a screen with
      // no route entry point. The shell/route effect is the explicit
      // focus owner, so defer a frame and claim only while the document
      // truly has no focus — otherwise two screens mounting in the same
      // commit race for the first card.
      const claimFrame = requestAnimationFrame(() => {
        if (focusedRef.current) return;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        if (!isNavigable(element)) return;
        focusedRef.current = element;
        element.setAttribute("data-focused", "true");
        setFocusedElement(element);
      });

      return () => {
        cancelAnimationFrame(claimFrame);
        element.removeEventListener("focus", onNativeFocus);
        element.removeEventListener("mousedown", setFocusedInRegistry);
        element.removeEventListener("mouseenter", setFocusedInRegistry);

        // Remove only this registration: filtering by element would
        // also drop a second live registration of the same element
        // (and clear its focus ring) when one owner unregisters.
        entriesRef.current = entriesRef.current.filter((e) => e !== entry);
        if (entriesRef.current.some((e) => e.element === element)) return;
        element.removeAttribute("data-focused");
        // Never promote a sibling on unregister: focus belongs to the
        // route effect, and picking here would yank the ring onto an
        // unrelated card as a page unmounts.
        if (focusedRef.current === element) {
          focusedRef.current = null;
          setFocusedElement(null);
        }
      };
    },
    [],
  );

  // ── Toggle virtual cursor visibility (Y button or programmatic) ─
  const toggleVirtualMouse = useCallback(() => {
    const next = {
      ...virtualMouseRef.current,
      visible: !virtualMouseRef.current.visible,
      lastInputMs: performance.now(),
    };
    virtualMouseRef.current = next;
    // Snapshot copies, never aliases of `next`: the poll loop mutates
    // `virtualMouseRef.current` in place and `publishVirtualMouse`
    // diffs it against `lastPublishedVMRef` — aliasing would make
    // every later publish a no-op and freeze the cursor/store.
    lastPublishedVMRef.current = { ...next };
    publishVirtualMouseToStore(lastPublishedVMRef.current);
    setVirtualMouse({ ...next });
  }, []);

  // ── Recenter virtual cursor (R3 button or programmatic) ─────
  const recenterVirtualMouse = useCallback(() => {
    const next = {
      ...virtualMouseRef.current,
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
      visible: true,
      lastInputMs: performance.now(),
    };
    virtualMouseRef.current = next;
    // See toggleVirtualMouse: published snapshots must be copies, not
    // aliases of the mutable ref the poll loop diffs against.
    lastPublishedVMRef.current = { ...next };
    publishVirtualMouseToStore(lastPublishedVMRef.current);
    setVirtualMouse({ ...next });
  }, []);

  // ── Register tab cycler for BigScreenNav LB/RB ─────────────
  const registerTabCycler = useCallback(
    (
      fn: (direction: "forward" | "back") => void,
      priority = CYCLER_PRIORITY_PAGE,
    ): (() => void) => {
      const entry = {
        fn,
        priority,
        seq: ++tabCyclerSeqRef.current,
      };
      tabCyclersRef.current.push(entry);
      // Sort descending by priority so the highest priority is first;
      // ties are broken by registration recency (newest wins). The
      // active cycler is always tabCyclersRef.current[0].
      tabCyclersRef.current.sort(
        (a, b) => b.priority - a.priority || b.seq - a.seq,
      );
      return () => {
        tabCyclersRef.current = tabCyclersRef.current.filter((x) => x !== entry);
      };
    },
    [],
  );

  // ── Back-handler subscription (B button) ────────────────────
  // Same sorted-registry mechanics as the tab cycler: descending
  // priority, then registration recency (newest wins). The active
  // back handler is always backHandlersRef.current[0].
  const backHandlersRef = useRef<
    {
      fn: () => void;
      priority: number;
      seq: number;
    }[]
  >([]);
  const backHandlerSeqRef = useRef(0);

  const registerBackHandler = useCallback(
    (fn: () => void, priority = CYCLER_PRIORITY_PAGE): (() => void) => {
      const entry = {
        fn,
        priority,
        seq: ++backHandlerSeqRef.current,
      };
      backHandlersRef.current.push(entry);
      backHandlersRef.current.sort(
        (a, b) => b.priority - a.priority || b.seq - a.seq,
      );
      return () => {
        backHandlersRef.current = backHandlersRef.current.filter(
          (x) => x !== entry,
        );
      };
    },
    [],
  );

  // ── Spatial focus movement (gamepad + keyboard) ─────────────
  // Shared by the rAF loop (D-pad / left stick) and the shell's
  // Arrow-key handling, so both paths pick the same next element and
  // run the same controlled scroll. Returns true when focus moved.
  //
  // Shared focus-assignment primitive: clears the previous ring,
  // marks the next element, runs the controlled scroll, publishes the
  // focused element and focuses it without native scrolling. Used by
  // spatial navigation, the overlay snap, and `focusFirst`.
  const focusElement = useCallback(
    (el: HTMLElement, immediate = false) => {
      if (focusedRef.current && focusedRef.current !== el) {
        focusedRef.current.removeAttribute("data-focused");
      }
      focusedRef.current = el;
      el.setAttribute("data-focused", "true");
      scrollElementIntoViewControlled(el, { immediate });
      setFocusedElement(el);
      // The native listener attached by `registerAction` would scroll
      // again on this focus() call; mark it as engine-driven and clear
      // the mark after the synchronous focus event has run.
      engineFocusRef.current = true;
      el.focus({ preventScroll: true });
      queueMicrotask(() => {
        engineFocusRef.current = false;
      });
    },
    [],
  );

  const navigateInDirection = useCallback(
    (dirH: number, dirV: number, immediate = false): boolean => {
      const dirAngle = Math.atan2(dirV, dirH);
      // The topmost open overlay scopes both the candidate set and
      // focus: while one is mounted, D-pad must never move focus to an
      // element behind it (which A would then activate).
      const root = activeOverlayRoot();

      if (root) {
        const focused = focusedRef.current;
        if (!focused || !root.contains(focused)) {
          // Focus is outside the overlay (or nowhere): snap to its
          // first control instead of navigating geometrically. A
          // root with no registered navigable control yet (e.g. a
          // search overlay still mounting its input) is a no-op.
          const first = firstNavigableWithin(root, entriesRef.current);
          if (!first) return false;
          focusElement(first.element, immediate);
          return true;
        }
        const scoped = entriesWithin(root, entriesRef.current);
        const next = nearestInDirection(focused, scoped, dirAngle);
        if (!next || next === focused) return false;
        focusElement(next, immediate);
        return true;
      }

      const focused = focusedRef.current;
      if (!focused) return false;
      const next = nearestInDirection(focused, entriesRef.current, dirAngle);
      if (!next || next === focused) return false;
      focusElement(next, immediate);
      return true;
    },
    [focusElement],
  );

  const navigate = useCallback(
    (
      direction: "up" | "down" | "left" | "right",
      immediate = false,
    ): boolean => {
      const [h, v] = NAVIGATION_VECTORS[direction];
      return navigateInDirection(h, v, immediate);
    },
    [navigateInDirection],
  );

  // ── Registry-scoped initial focus ───────────────────────────
  // Focus the first registered navigable entry, optionally limited to
  // a subtree. This is the shell's route-change entry point: picking
  // from `entriesRef` (registered elements only) guarantees the
  // engine's `focusedRef` syncs, whereas a raw DOM query could land
  // on an element `registerAction` never saw — leaving D-pad dead.
  const focusFirst = useCallback(
    (scope?: HTMLElement): boolean => {
      // A page can name its intended entry element (`data-bs-autofocus`)
      // so a route lands on the hero/primary card instead of the first
      // chip in the header. Only a registered element qualifies: the
      // engine must own it or D-pad would be dead on arrival.
      if (scope) {
        const marked = scope.querySelector<HTMLElement>("[data-bs-autofocus]");
        if (
          marked &&
          isNavigable(marked) &&
          entriesRef.current.some((entry) => entry.element === marked)
        ) {
          focusElement(marked);
          return true;
        }
      }
      const candidate = firstNavigableWithin(
        scope ?? null,
        entriesRef.current,
      );
      if (!candidate) return false;
      focusElement(candidate.element);
      return true;
    },
    [focusElement],
  );

  // ── Polling loop ────────────────────────────────────────────
  useEffect(() => {
    if (!enabled) {
      connectedRef.current = false;
      setConnected(false);
      return;
    }

    // Reset the per-frame timestamp so the FIRST rAF tick after a
    // reconnect (or initial mount) computes a sensible Δt. Without
    // this, `lastFrameTimeRef.current` retains a stale timestamp
    // and `dtMs` becomes a large value that a single frame would
    // then cap at MAX_FRAME_DT_SEC — teleporting the cursor ~180px
    // on the first frame after reconnect.
    lastFrameTimeRef.current = 0;

    // When the window enters/exits fullscreen (or is otherwise
    // resized) the viewport dimensions change, so the saved cursor
    // position may land outside the new viewport (e.g. below the
    // Windows taskbar area that fullscreen now covers). Re-clamp it
    // on every resize so the pointer snaps back on-screen.
    function onResize() {
      const vm = virtualMouseRef.current;
      const maxX = typeof window !== "undefined" ? window.innerWidth : vm.x;
      const maxY = typeof window !== "undefined" ? window.innerHeight : vm.y;
      const nx = Math.max(0, Math.min(maxX, vm.x));
      const ny = Math.max(0, Math.min(maxY, vm.y));
      if (nx !== vm.x || ny !== vm.y) {
        vm.x = nx;
        vm.y = ny;
        publishVirtualMouse();
      }
    }
    window.addEventListener("resize", onResize);

    let rafId = 0;
    // When no controller is connected we drop the rAF loop to a slow timer
    // so an idle machine isn't paying for a 60 Hz poll that never sees a pad.
    let idleTimer = 0;

    function startLoop(): void {
      if (idleTimer) {
        window.clearTimeout(idleTimer);
        idleTimer = 0;
      }
      cancelAnimationFrame(rafId);
      if (typeof document !== "undefined" && document.hidden) return;
      rafId = requestAnimationFrame(poll);
    }

    function publishVirtualMouse(force = false): void {
      const cur = virtualMouseRef.current;
      const prev = lastPublishedVMRef.current;
      if (
        force ||
        prev.visible !== cur.visible ||
        prev.x !== cur.x ||
        prev.y !== cur.y ||
        prev.leftDown !== cur.leftDown ||
        prev.rightDown !== cur.rightDown ||
        prev.moving !== cur.moving ||
        prev.lastClickMs !== cur.lastClickMs
      ) {
        lastPublishedVMRef.current = { ...cur };
        // Full rate → the external store (VirtualCursor only).
        publishVirtualMouseToStore(lastPublishedVMRef.current);
        // Context (≈20 consumers) re-renders only for the one field it
        // renders off. Position churn stays out of the provider tree.
        if (prev.visible !== cur.visible) {
          setVirtualMouse({ ...cur });
        }
      }
    }

    function poll(timestamp: number) {
      if (typeof document !== "undefined" && document.hidden) {
        return;
      }
      const gamepads = navigator.getGamepads?.() ?? [];
      const gp = gamepads[0];

      // ── Disconnect cleanup ─────────────────────────────────
      if (!gp || !gp.connected) {
        if (connectedRef.current) {
          connectedRef.current = false;
          setConnected(false);
          const cur = virtualMouseRef.current;
          if (cur.leftDown) {
            dispatchMouse("mouseup", cur.x, cur.y, 0, false, cur.rightDown);
          }
          if (cur.rightDown) {
            dispatchMouse("mouseup", cur.x, cur.y, 2, cur.leftDown, false);
          }
          cur.visible = false;
          cur.leftDown = false;
          cur.rightDown = false;
          cur.moving = false;
          publishVirtualMouse();
        }
        // Reset deadzone calibration so the next connect re-samples the
        // stick's (possibly different) resting position.
        calibrationRef.current = { startedAt: 0, leftMax: 0, rightMax: 0, done: false };
        lastFrameTimeRef.current = timestamp;
        idleTimer = window.setTimeout(startLoop, GAMEPAD_IDLE_POLL_MS);
        return;
      }

      if (!connectedRef.current) {
        connectedRef.current = true;
        setConnected(true);
      }

      // Δt for frame-rate-independent stick motion. Capped so a
      // stall (debugger / tab switch) doesn't fly the cursor
      // across the screen.
      const dtMs = lastFrameTimeRef.current
        ? timestamp - lastFrameTimeRef.current
        : FIRST_FRAME_DT_MS;
      lastFrameTimeRef.current = timestamp;
      const dtSec = Math.min(dtMs / 1000, MAX_FRAME_DT_SEC);
      const now = performance.now();

      // ── Deadzone resolution (auto-calibrated, user-overridable) ─
      // Sample stick rest for the first DEADZONE_CALIBRATION_MS after
      // connect, then lock the deadzone just above the measured drift.
      const override = deadzoneOverrideRef.current;
      const cal = calibrationRef.current;
      if (!cal.done) {
        if (cal.startedAt === 0) cal.startedAt = now;
        cal.leftMax = Math.max(cal.leftMax, Math.abs(gp.axes[0] ?? 0), Math.abs(gp.axes[1] ?? 0));
        cal.rightMax = Math.max(cal.rightMax, Math.abs(gp.axes[2] ?? 0), Math.abs(gp.axes[3] ?? 0));
        if (now - cal.startedAt >= DEADZONE_CALIBRATION_MS) {
          calibratedDeadzonesRef.current = {
            left: calibrateDeadzone(cal.leftMax, null),
            right: calibrateDeadzone(cal.rightMax, null),
          };
          cal.done = true;
        }
      }
      const leftDz = override.left ?? calibratedDeadzonesRef.current.left;
      const rightDz = override.right ?? calibratedDeadzonesRef.current.right;

      // ── LEFT STICK / D-PAD → spatial navigation ────────────
      // One direction per frame: the D-pad is digital and wins outright
      // when touched; otherwise the stick contributes a single dominant
      // axis. Resolving twice (raw axes, then thresholds again) let a
      // diagonal push flip axis at the deadzone edge. Axis hysteresis
      // (1.15×) keeps that flip from happening on jitter.
      const padH =
        (gp.buttons[15]?.pressed ? 1 : 0) - (gp.buttons[14]?.pressed ? 1 : 0);
      const padV =
        (gp.buttons[13]?.pressed ? 1 : 0) - (gp.buttons[12]?.pressed ? 1 : 0);

      let dirH = 0;
      let dirV = 0;

      if (padH !== 0 || padV !== 0) {
        dirH = padH;
        dirV = padV;
      } else {
        const stickH = Math.abs(gp.axes[0] ?? 0) > leftDz ? (gp.axes[0] ?? 0) : 0;
        const stickV = Math.abs(gp.axes[1] ?? 0) > leftDz ? (gp.axes[1] ?? 0) : 0;
        const absH = Math.abs(stickH);
        const absV = Math.abs(stickV);

        const previous = holdDirectionRef.current;
        // Which axis was in charge a frame ago? Only an axis that has
        // clearly overtaken may take over.
        const wasVertical = previous ? previous.v !== 0 : false;
        const vertical =
          absH === 0 && absV === 0
            ? false
            : wasVertical
              ? absH <= absV * 1.15
              : absV > absH * 1.15;

        if (vertical && stickV !== 0) dirV = stickV > 0 ? 1 : -1;
        else if (!vertical && stickH !== 0) dirH = stickH > 0 ? 1 : -1;
      }

      const hasInput = dirH !== 0 || dirV !== 0;
      let shouldNavigate = false;
      let navigateIsRepeat = false;

      if (!hasInput) {
        // Neutral state: reset hold tracking
        holdDirectionRef.current = null;
        holdStartRef.current = 0;
        lastRepeatRef.current = 0;
      } else {
        const prevHold = holdDirectionRef.current;
        const isNewDirection = !prevHold || prevHold.h !== dirH || prevHold.v !== dirV;

        if (isNewDirection) {
          shouldNavigate = true;
          holdDirectionRef.current = { h: dirH, v: dirV };
          holdStartRef.current = now;
          lastRepeatRef.current = now;
        } else {
          // Keyboard-like repeat: REPEAT_DELAY_MS delay, then repeat
          // every REPEAT_INTERVAL_MS (see gamepadUtils).
          const holdTime = now - holdStartRef.current;
          if (holdTime >= REPEAT_DELAY_MS) {
            const timeSinceLastRepeat = now - lastRepeatRef.current;
            if (timeSinceLastRepeat >= REPEAT_INTERVAL_MS) {
              shouldNavigate = true;
              navigateIsRepeat = true;
              lastRepeatRef.current = now;
            }
          }
        }
      }

      // Any spatial-navigation press (D-pad / left stick, including
      // hold-to-repeat) hides the virtual cursor — Steam behavior:
      // starting to navigate with the stick makes the pointer
      // disappear; Y re-enables it. The cursor is never revealed by
      // spatial input, only by R3 / Y / programmatic calls.
      if (shouldNavigate) {
        const curVm = virtualMouseRef.current;
        if (curVm.visible) {
          curVm.visible = false;
          curVm.moving = false;
        }
      }

      if (shouldNavigate && focusedRef.current) {
        navigateInDirection(dirH, dirV, navigateIsRepeat);
      }

      const vm = virtualMouseRef.current;

      // ── RIGHT STICK → virtual cursor movement ───────────────
      // Non-linear acceleration combines both axes for a single
      // magnitude so a diagonal push doesn't compound into faster
      // movement than a straight push.
      const rightH = gp.axes[2] ?? 0;
      const rightV = gp.axes[3] ?? 0;
      const len = Math.sqrt(rightH * rightH + rightV * rightV);
      let vx = 0;
      let vy = 0;

      if (len > rightDz) {
        const m = Math.min(1, (len - rightDz) / (1 - rightDz));
        let speed = virtualMouseSpeed(m);

        // Magnetic aim-assist: halve the cursor speed while the pointer
        // is over a registered focusable so small targets feel sticky.
        // Skipped while the cursor is hidden: the velocity below is
        // only consumed when `vm.visible`, so the registry scan would
        // be per-frame waste on every right-stick deflection.
        if (vm.visible && isPointOverFocusable(vm.x, vm.y, entriesRef.current)) {
          speed *= MAGNETIC_SLOWDOWN;
        }

        vx = (rightH / len) * speed;
        vy = (rightV / len) * speed;
      }

      // The right stick is deliberately a separate pointer mode. It
      // never steals focus navigation by revealing the cursor on its
      // own; press Y (or use the shell's pointer toggle) first.
      if (vm.visible && (vx !== 0 || vy !== 0)) {
        vm.moving = true;
        vm.lastInputMs = now;
        vm.x = Math.max(0, Math.min(window.innerWidth, vm.x + vx * dtSec));
        vm.y = Math.max(
          0,
          Math.min(window.innerHeight, vm.y + vy * dtSec),
        );
        dispatchMouse("mousemove", vm.x, vm.y, 0, vm.leftDown, vm.rightDown);
      } else {
        vm.moving = false;
      }

      // ── A button (index 0) → click at cursor (if visible) or ──
      //    activate focused element (legacy mode).
      const aPressed = gp.buttons[0]?.pressed ?? false;
      if (aPressed && !prevButtonsRef.current.a) {
        if (vm.visible) {
          const target = document.elementFromPoint(vm.x, vm.y);
          if (target) {
            dispatchMouse("mousedown", vm.x, vm.y, 0, true, vm.rightDown);
            dispatchMouse("mouseup", vm.x, vm.y, 0, false, vm.rightDown);
            dispatchMouse("click", vm.x, vm.y, 0, false, vm.rightDown);
            vm.lastClickMs = now;

            // Sync gamepad focus state to the clicked element if it is registered
            const registeredEntry = entriesRef.current.find(
              (entry) => entry.element === target || entry.element.contains(target)
            );
            if (registeredEntry) {
              if (focusedRef.current && focusedRef.current !== registeredEntry.element) {
                focusedRef.current.removeAttribute("data-focused");
              }
              focusedRef.current = registeredEntry.element;
              registeredEntry.element.setAttribute("data-focused", "true");
              setFocusedElement(registeredEntry.element);
              registeredEntry.element.focus({ preventScroll: true });
            }
          }
          vm.lastInputMs = now;
        } else {
          // No cursor: activate through the registry. While an
          // overlay is open, activation is confined to it — a stale
          // focus behind the overlay must never fire. If focus is
          // inside the overlay activate it; otherwise activate the
          // overlay's first navigable control (no-op when it has
          // none, e.g. a search overlay still mounting its input).
          const root = activeOverlayRoot();
          if (root) {
            const focused = focusedRef.current;
            const target =
              focused && root.contains(focused)
                ? entriesRef.current.find((e) => e.element === focused)
                : firstNavigableWithin(root, entriesRef.current);
            if (target && isNavigable(target.element)) target.onActivate();
          } else if (focusedRef.current) {
            const entry = entriesRef.current.find(
              (e) => e.element === focusedRef.current,
            );
            if (entry && isNavigable(entry.element)) entry.onActivate();
          }
        }
      }
      prevButtonsRef.current.a = aPressed;

      // ── B button (index 1) → back --------------------------
      // If a Big Screen overlay (role=dialog / data-bigscreen-overlay)
      // is open, it owns Back and closes itself via Escape. Otherwise
      // the top-priority registered back handler (if any) takes
      // precedence — page components register one to go back one
      // level. If nothing claimed it, dispatch Escape so the shell's
      // global handler can exit Big Screen.
      const bPressed = gp.buttons[1]?.pressed ?? false;
      if (bPressed && !prevButtonsRef.current.b) {
        if (isBigScreenOverlayOpen()) {
          dispatchKey("Escape");
        } else {
          const activeBack = backHandlersRef.current[0];
          if (activeBack) {
            activeBack.fn();
          } else {
            dispatchKey("Escape");
          }
        }
      }
      prevButtonsRef.current.b = bPressed;

      // ── X button (index 2) → keyboard Escape (overlays only) ──
      // Closes dialogs/popovers/modals that listen for Escape, even
      // when the cursor can't easily reach their corner X button.
      // Gated exactly like B: X only dispatches Escape while an
      // overlay (role=dialog / data-bigscreen-overlay) owns Back. On
      // regular pages, going back is owned by the registered back
      // handler (game page, store detail, mods, emulators, docs) or
      // the shell exit — dispatching Escape there would exit the
      // entire Big Screen instead of going back one level.
      const xPressed = gp.buttons[2]?.pressed ?? false;
      if (xPressed && !prevButtonsRef.current.x) {
        if (isBigScreenOverlayOpen()) {
          dispatchKey("Escape");
        }
      }
      prevButtonsRef.current.x = xPressed;

      // ── Y button (index 3) → toggle virtual cursor visibility
      const yPressed = gp.buttons[3]?.pressed ?? false;
      if (yPressed && !prevButtonsRef.current.y) {
        vm.visible = !vm.visible;
        vm.lastInputMs = now;
      }
      prevButtonsRef.current.y = yPressed;

      // ── LB (button 4) → BigScreenNav cycle back ────────────
      // Gated: while an overlay (dialog / search surface) is open,
      // bumpers must not cycle the tab sections behind it.
      const lbPressed = gp.buttons[4]?.pressed ?? false;
      if (lbPressed && !prevButtonsRef.current.lb) {
        if (!isBigScreenOverlayOpen()) {
          const activeCycler = tabCyclersRef.current[0];
          if (activeCycler) activeCycler.fn("back");
        }
      }
      prevButtonsRef.current.lb = lbPressed;

      // ── RB (button 5) → BigScreenNav cycle forward ─────────
      const rbPressed = gp.buttons[5]?.pressed ?? false;
      if (rbPressed && !prevButtonsRef.current.rb) {
        if (!isBigScreenOverlayOpen()) {
          const activeCycler = tabCyclersRef.current[0];
          if (activeCycler) activeCycler.fn("forward");
        }
      }
      prevButtonsRef.current.rb = rbPressed;

      // ── LT (button 6) → hold right mouse button ────────────
      // Triggers are analog: value 0..1. Use the value field when
      // present so analog-actuated clicks (light tap → right click)
      // also fire. Falls back to `pressed` boolean for digital-only
      // controllers (e.g. 8BitDo SN30).
      const ltRaw = gp.buttons[6]?.value ?? (gp.buttons[6]?.pressed ? 1 : 0);
      const ltPressed = ltRaw > TRIGGER_THRESHOLD;
      if (ltPressed && !prevButtonsRef.current.lt) {
        if (vm.visible) {
          dispatchMouse("mousedown", vm.x, vm.y, 2, vm.leftDown, true);
          dispatchMouse("contextmenu", vm.x, vm.y, 2, vm.leftDown, true);
          vm.rightDown = true;
          vm.lastInputMs = now;
        }
      } else if (!ltPressed && prevButtonsRef.current.lt) {
        if (vm.visible && vm.rightDown) {
          dispatchMouse("mouseup", vm.x, vm.y, 2, vm.leftDown, false);
          vm.rightDown = false;
        }
      }
      prevButtonsRef.current.lt = ltPressed;

      // ── RT (button 7) → hold left mouse button ─────────────
      const rtRaw = gp.buttons[7]?.value ?? (gp.buttons[7]?.pressed ? 1 : 0);
      const rtPressed = rtRaw > TRIGGER_THRESHOLD;
      if (rtPressed && !prevButtonsRef.current.rt) {
        if (vm.visible) {
          dispatchMouse("mousedown", vm.x, vm.y, 0, true, vm.rightDown);
          vm.leftDown = true;
          vm.lastInputMs = now;
        }
      } else if (!rtPressed && prevButtonsRef.current.rt) {
        if (vm.visible && vm.leftDown) {
          dispatchMouse("mouseup", vm.x, vm.y, 0, false, vm.rightDown);
          vm.leftDown = false;
        }
      }
      prevButtonsRef.current.rt = rtPressed;

      // ── L3 (left-stick click, W3C index 10) → hide cursor ──
      // Releases any held mouse buttons so drag operations don't
      // get stuck if the user hides the cursor mid-drag.
      const l3Pressed = gp.buttons[10]?.pressed ?? false;
      if (l3Pressed && !prevButtonsRef.current.l3) {
        if (vm.leftDown) dispatchMouse("mouseup", vm.x, vm.y, 0, false, vm.rightDown);
        if (vm.rightDown) dispatchMouse("mouseup", vm.x, vm.y, 2, vm.leftDown, false);
        vm.leftDown = false;
        vm.rightDown = false;
        vm.visible = false;
      }
      prevButtonsRef.current.l3 = l3Pressed;

      // ── R3 (right-stick click, W3C index 11) → recenter ─────
      const r3Pressed = gp.buttons[11]?.pressed ?? false;
      if (r3Pressed && !prevButtonsRef.current.r3) {
        vm.x = window.innerWidth / 2;
        vm.y = window.innerHeight / 2;
        vm.lastInputMs = now;
        if (!vm.visible) vm.visible = true;
      }
      prevButtonsRef.current.r3 = r3Pressed;

      // ── Start (W3C index 9) → toggle the Guide ─────────────
      // Edge-triggered once per press (no repeat). The shell
      // listens for the `bigscreen:start` CustomEvent and toggles the
      // Guide flyout (Menu and the header's Guide utility do the same).
      const startPressed = gp.buttons[9]?.pressed ?? false;
      if (startPressed && !prevButtonsRef.current.start) {
        window.dispatchEvent(new CustomEvent("bigscreen:start"));
      }
      prevButtonsRef.current.start = startPressed;

      publishVirtualMouse();
      rafId = requestAnimationFrame(poll);
    }

    // A pad can wake while we're parked on the idle timer; restart the
    // full-rate loop at once instead of waiting out the interval.
    function onGamepadConnected(): void {
      startLoop();
    }
    window.addEventListener("gamepadconnected", onGamepadConnected);

    function handleVisibility(): void {
      if (typeof document !== "undefined" && !document.hidden) {
        lastFrameTimeRef.current = 0;
        startLoop();
      } else {
        cancelAnimationFrame(rafId);
        if (idleTimer) {
          window.clearTimeout(idleTimer);
          idleTimer = 0;
        }
      }
    }
    document.addEventListener("visibilitychange", handleVisibility);

    startLoop();
    return () => {
      cancelAnimationFrame(rafId);
      if (idleTimer) window.clearTimeout(idleTimer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("gamepadconnected", onGamepadConnected);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [enabled]);

  // ── Cleanup ────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      for (const entry of entriesRef.current) {
        entry.element.removeAttribute("data-focused");
      }
    };
  }, []);

  const nextState: GamepadState = {
    connected,
    focusedElement,
    registerAction,
    navigate,
    focusFirst,
    virtualMouse,
    toggleVirtualMouse,
    recenterVirtualMouse,
    registerTabCycler,
    registerBackHandler,
  };
  const previousState = gamepadStateRef.current;
  if (
    previousState &&
    previousState.connected === nextState.connected &&
    previousState.focusedElement === nextState.focusedElement &&
    previousState.virtualMouse === nextState.virtualMouse
  ) {
    return previousState;
  }
  gamepadStateRef.current = nextState;
  return nextState;
}

// Tuning constants and types live in `./gamepad/gamepadUtils` and
// are imported by name from there when a consumer needs them — no
// re-exports here to avoid a second import surface.
