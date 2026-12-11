// Tracks whether the in-app guide strings (`docs.*`) for the active
// language are loaded. The Docs pages gate on this so the guide never
// flashes raw `docs.*` keys while its per-locale pack loads.
//
// The English pack is always loaded alongside a non-English locale so
// `translate()`'s English fallback (and the "not translated yet" badge
// comparison) works everywhere, including Big Screen. `switching` is
// true while the new locale's pack is still loading — callers keep the
// previous article mounted (with a veil) instead of blanking the page.

import { useEffect, useMemo, useState } from "react";
import { useLanguage } from "../context/LanguageContext";
import { ensureDocsLoaded, isDocsLoaded } from "../i18n";

interface DocsDictionaryState {
  /** True once the active locale's docs pack has loaded. */
  ready: boolean;
  /** True while switching to a locale whose pack has not loaded yet. */
  switching: boolean;
}

export function useDocsDictionary(): DocsDictionaryState {
  const { language } = useLanguage();
  const [readyLang, setReadyLang] = useState<string | null>(() =>
    isDocsLoaded(language) ? language : null,
  );

  useEffect(() => {
    if (isDocsLoaded(language)) {
      setReadyLang(language);
      return;
    }
    let cancelled = false;
    const loads: Promise<unknown>[] = [ensureDocsLoaded(language)];
    // English fallback must work for missing translations in this locale.
    if (language !== "en") loads.push(ensureDocsLoaded("en"));
    Promise.allSettled(loads)
      .then(() => {
        if (!cancelled) setReadyLang(language);
      });
    return () => {
      cancelled = true;
    };
  }, [language]);

  const ready = readyLang === language;
  return useMemo(() => ({ ready, switching: !ready }), [ready]);
}
