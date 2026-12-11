// GamepadProvider — React context + provider that wraps
// `useGamepadInternal` into a shared singleton for Big Screen Mode.
//
// As of PR 1, this provider is mounted at the App root (see
// `App.tsx`), NOT inside `BigScreenLayout` — and accepts an
// `enabled` prop that gates the rAF polling loop. This means:
//
//   • `useGamepad()` is safe to call from anywhere in the tree,
//     on Big Screen or on desktop. No try/catch fallback needed.
//   • When `enabled={false}` (i.e. Big Screen Mode is off), the
//     rAF loop sleeps — zero per-frame work on desktop.
//   • The focus registry + virtual mouse are still reachable but
//     inert until `enabled` flips to true.
//
// Consumers should use `useGamepad()` (renamed from `useGamepadCtx`
// for clarity) — `useGamepadCtx` is kept as a deprecated alias for
// one release to ease migration.

import { createContext, useContext, useMemo, type ReactNode } from "react";
import {
  useGamepadInternal,
  type GamepadState,
} from "./useGamepad";

/**
 * The stable half of {@link GamepadState}: everything except
 * `focusedElement`. Its identity only changes when the pad connects /
 * disconnects or the virtual cursor's visibility flips — never on a
 * focus move — so subscribers do not re-render on every D-pad step.
 */
export type GamepadActions = Omit<GamepadState, "focusedElement">;

// Persist the React context instance across Vite HMR module re-evaluations so
// lazy-loaded page chunks never lose their Provider instance.
const globalGamepadObj = globalThis as unknown as {
  __gamelib_gamepad_context__?: React.Context<GamepadState | null>;
  __gamelib_gamepad_actions_context__?: React.Context<GamepadActions | null>;
  __gamelib_gamepad_focused_context__?: React.Context<HTMLElement | null | undefined>;
};
const GamepadCtx =
  globalGamepadObj.__gamelib_gamepad_context__ ??
  (globalGamepadObj.__gamelib_gamepad_context__ = createContext<GamepadState | null>(null));
const GamepadActionsCtx =
  globalGamepadObj.__gamelib_gamepad_actions_context__ ??
  (globalGamepadObj.__gamelib_gamepad_actions_context__ =
    createContext<GamepadActions | null>(null));
// `undefined` default distinguishes "no provider" from a provider whose
// focused element is legitimately `null`.
const GamepadFocusedCtx =
  globalGamepadObj.__gamelib_gamepad_focused_context__ ??
  (globalGamepadObj.__gamelib_gamepad_focused_context__ =
    createContext<HTMLElement | null | undefined>(undefined));

export interface GamepadProviderProps {
  children: ReactNode;
  /**
   * When `false`, the rAF polling loop sleeps and the returned
   * `GamepadState` reports `connected: false` with no registered
   * focusables. Safe default for desktop mode — flipping to
   * `true` wakes the loop on the next animation frame.
   */
  enabled?: boolean;
}

export function GamepadProvider({
  children,
  enabled = true,
}: GamepadProviderProps) {
  const gamepad = useGamepadInternal(enabled);
  // Stable across focus moves: every field here is a stable callback or
  // changes only on connect / cursor-visibility flips (the coarse
  // `virtualMouse` snapshot already only re-publishes then).
  const actions = useMemo<GamepadActions>(
    () => ({
      connected: gamepad.connected,
      registerAction: gamepad.registerAction,
      navigate: gamepad.navigate,
      focusFirst: gamepad.focusFirst,
      virtualMouse: gamepad.virtualMouse,
      toggleVirtualMouse: gamepad.toggleVirtualMouse,
      recenterVirtualMouse: gamepad.recenterVirtualMouse,
      registerTabCycler: gamepad.registerTabCycler,
      registerBackHandler: gamepad.registerBackHandler,
    }),
    [
      gamepad.connected,
      gamepad.virtualMouse,
      gamepad.registerAction,
      gamepad.navigate,
      gamepad.focusFirst,
      gamepad.toggleVirtualMouse,
      gamepad.recenterVirtualMouse,
      gamepad.registerTabCycler,
      gamepad.registerBackHandler,
    ],
  );
  return (
    <GamepadCtx.Provider value={gamepad}>
      <GamepadActionsCtx.Provider value={actions}>
        <GamepadFocusedCtx.Provider value={gamepad.focusedElement}>
          {children}
        </GamepadFocusedCtx.Provider>
      </GamepadActionsCtx.Provider>
    </GamepadCtx.Provider>
  );
}

/**
 * Read the shared gamepad state. Throws if no `<GamepadProvider>`
 * ancestor is mounted — same idiom as React's built-in `useContext`.
 *
 * This replaces the old `useBigScreenHook().gamepad` accessor AND
 * the old `useGamepadCtx` name (kept as a deprecated alias).
 */
export function useGamepad(): GamepadState {
  const ctx = useContext(GamepadCtx);
  if (!ctx) {
    throw new Error(
      "useGamepad must be used within a GamepadProvider. " +
        "If you're seeing this on a non-big-screen page, the " +
        "GamepadProvider mount moved to App.tsx in PR 1 — check " +
        "that App.tsx still wraps Routes in <GamepadProvider>.",
    );
  }
  return ctx;
}

/**
 * @deprecated Use `useGamepad` from this same file. Kept as an
 * alias for one release so existing imports don't break mid-PR.
 */
export const useGamepadCtx = useGamepad;

/**
 * Read only the stable half of the gamepad state (registration,
 * navigation, cyclers, back handlers, connection and cursor
 * visibility). Unlike `useGamepad()`, subscribers do NOT re-render
 * when spatial focus moves — prefer this hook whenever
 * `focusedElement` is not needed.
 */
export function useGamepadActions(): GamepadActions {
  const ctx = useContext(GamepadActionsCtx);
  if (!ctx) {
    throw new Error(
      "useGamepadActions must be used within a GamepadProvider. " +
        "If you're seeing this on a non-big-screen page, the " +
        "GamepadProvider mount moved to App.tsx in PR 1 — check " +
        "that App.tsx still wraps Routes in <GamepadProvider>.",
    );
  }
  return ctx;
}

/**
 * Read only the currently focused element. Subscribers re-render on
 * every focus move (that is the point of the value), but they no
 * longer also subscribe to the actions context.
 */
export function useFocusedElement(): HTMLElement | null {
  const ctx = useContext(GamepadFocusedCtx);
  if (ctx === undefined) {
    throw new Error(
      "useFocusedElement must be used within a GamepadProvider. " +
        "If you're seeing this on a non-big-screen page, the " +
        "GamepadProvider mount moved to App.tsx in PR 1 — check " +
        "that App.tsx still wraps Routes in <GamepadProvider>.",
    );
  }
  return ctx;
}