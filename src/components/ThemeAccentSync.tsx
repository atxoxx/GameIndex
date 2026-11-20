// Theme/accent side-effects, loaded only when the setting that needs them
// is active.
//
// `adaptiveTheme` + `color` + `useGameAccent` are ~100 KB of source (canvas
// sampling, median-cut quantization, contrast math). Most users run a normal
// theme with the auto game accent off, so parsing that engine at boot was
// pure waste. Both sync components are invisible; when a mode is on, the
// chunk loads after the first paint and applies the palette exactly as before.

import { Suspense, lazy, useEffect, useState } from "react";
import { useTheme } from "../context/ThemeContext";
import { useSettings } from "../context/SettingsContext";

const AdaptiveThemeSync = lazy(() =>
  import("./AdaptiveThemeSync").then((m) => ({ default: m.AdaptiveThemeSync })),
);
const GameAccentSync = lazy(() =>
  import("./GameAccentSync").then((m) => ({ default: m.GameAccentSync })),
);

export function ThemeAccentSync() {
  const { currentTheme } = useTheme();
  const { autoGameAccent } = useSettings();
  const adaptive = currentTheme === "adaptive";

  // Once a mode has been used, keep its component mounted. Both components
  // restore the non-adaptive palette in their own effect; unmounting them
  // early would leave the adaptive tokens or game accent applied.
  const [adaptiveLoaded, setAdaptiveLoaded] = useState(adaptive);
  const [accentLoaded, setAccentLoaded] = useState(autoGameAccent);

  useEffect(() => {
    if (adaptive) setAdaptiveLoaded(true);
  }, [adaptive]);
  useEffect(() => {
    if (autoGameAccent) setAccentLoaded(true);
  }, [autoGameAccent]);

  return (
    <Suspense fallback={null}>
      {adaptiveLoaded ? <AdaptiveThemeSync /> : null}
      {accentLoaded ? <GameAccentSync /> : null}
    </Suspense>
  );
}
