// Full-screen layout selector.
//
// Opened from the top bar (the four-square utility), the Guide and Quick
// Settings. Controller-first: D-pad walks the preset cards, A applies the
// layout and closes, B/Escape closes without changing anything. The
// active card is marked and receives initial focus. Card markup is shared
// with the inline System-hub picker through PresetGrid (`overlay` variant).

import { useEffect, useRef } from "react";
import { useLanguage } from "../../../context/LanguageContext";
import { useBigScreenPrefs } from "../../../context/BigScreenPrefsContext";
import { useFocusable } from "../../../hooks/useFocusable";
import PresetGrid from "./PresetGrid";
import "../../../styles/bigscreen/picker.css";

export default function LayoutPicker({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const { prefs, setPreset } = useBigScreenPrefs();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const selected =
        rootRef.current?.querySelector<HTMLElement>(
          '[data-layout-choice][data-selected="true"]',
        ) ??
        rootRef.current?.querySelector<HTMLElement>("[data-layout-choice]");
      selected?.focus({ preventScroll: true });
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="bst-layout-overlay"
      data-bigscreen-overlay="true"
      role="dialog"
      aria-modal="true"
      aria-label={t("bigscreen.layouts.title")}
      onClick={onClose}
    >
      <div
        className="bst-layout-panel"
        ref={rootRef}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="bst-layout-head">
          <div>
            <span className="bst-eyebrow">{t("bigscreen.layouts.eyebrow")}</span>
            <h2>{t("bigscreen.layouts.title")}</h2>
            <p>{t("bigscreen.layouts.subtitle")}</p>
          </div>
          <CloseButton onClose={onClose} />
        </header>

        <PresetGrid
          variant="overlay"
          value={prefs.preset}
          onChange={(preset) => {
            setPreset(preset);
            onClose();
          }}
        />
      </div>
    </div>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  const { t } = useLanguage();
  const props = useFocusable(onClose);
  return (
    <button
      {...props}
      type="button"
      className="bst-layout-close"
      onClick={onClose}
      aria-label={t("common.close")}
    >
      ✕
    </button>
  );
}
