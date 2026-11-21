import { createContext, useContext, type Context } from "react";

/**
 * Create a React context whose identity survives Vite HMR module
 * re-evaluations.
 *
 * Lazy-loaded page chunks capture the `Context` object from whichever module
 * instance they imported. Without this carrier, an HMR update creates a fresh
 * Context, the (unchanged) Provider keeps rendering the old one, and the new
 * chunk silently reads `null` — "provider missing" errors that only appear
 * during development. The same `key` must always be paired with the same
 * value type; keys are the legacy `__gamelib_*_context__` names so existing
 * lazy chunks keep sharing the exact instance they captured before.
 */
export function createPersistentContext<T>(
  key: string,
  defaultValue: T,
): Context<T> {
  const carrier = globalThis as unknown as Record<string, Context<T> | undefined>;
  return (carrier[key] ??= createContext<T>(defaultValue));
}

/**
 * The strict half of the unified hook contract: throw with a readable message
 * when a required provider is absent instead of handing back a fake value.
 */
export function useRequiredContext<T>(
  context: Context<T | null>,
  hookName: string,
): T {
  const value = useContext(context);
  if (value === null) {
    throw new Error(`${hookName} must be used within its provider`);
  }
  return value;
}

/**
 * The forgiving half of the unified hook contract: `null` when no provider
 * is mounted, for code that legitimately works both inside and outside one
 * (tests, optional integrations, leaf utilities).
 */
export function useOptionalContext<T>(context: Context<T | null>): T | null {
  return useContext(context);
}
