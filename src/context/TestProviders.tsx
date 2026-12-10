import { useMemo, type ReactNode } from "react";
import { LanguageProvider } from "./LanguageContext";
import { ToastProvider } from "./ToastContext";
import { SettingsContext, type SettingsContextValue } from "./SettingsContext";
import { createTestSettings } from "../test/settingsFixture";

/**
 * Minimal provider wrapper for isolated component tests.
 *
 * Both hooks now throw when their provider is missing instead of returning a
 * fake value, so a component under test must be mounted under at least these
 * two providers. Tests that only need a `t()` stub can keep using a `vi.mock`
 * of `useLanguage`/`useToast`; this wrapper is for tests that want the real
 * providers (and therefore the real translation / toast behaviour).
 *
 * Settings are provided from the shared fixture (`createTestSettings`) so
 * `useSettings()` consumers get a complete factory default instead of
 * crashing on missing fields; pass `settings` to override individual fields.
 * Note the split sub-contexts (card display, layout, ...) keep their own
 * built-in defaults and are not covered here.
 */
export function TestProviders({
  children,
  settings,
}: {
  children: ReactNode;
  settings?: Partial<SettingsContextValue>;
}) {
  const settingsValue = useMemo(
    () => createTestSettings(settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return (
    <LanguageProvider>
      <SettingsContext.Provider value={settingsValue}>
        <ToastProvider>{children}</ToastProvider>
      </SettingsContext.Provider>
    </LanguageProvider>
  );
}

export { createTestSettings };
