import { type ReactNode } from "react";
import { LanguageProvider } from "./LanguageContext";
import { ToastProvider } from "./ToastContext";

/**
 * Minimal provider wrapper for isolated component tests.
 *
 * Both hooks now throw when their provider is missing instead of returning a
 * fake value, so a component under test must be mounted under at least these
 * two providers. Tests that only need a `t()` stub can keep using a `vi.mock`
 * of `useLanguage`/`useToast`; this wrapper is for tests that want the real
 * providers (and therefore the real translation / toast behaviour).
 */
export function TestProviders({ children }: { children: ReactNode }) {
  return (
    <LanguageProvider>
      <ToastProvider>{children}</ToastProvider>
    </LanguageProvider>
  );
}
