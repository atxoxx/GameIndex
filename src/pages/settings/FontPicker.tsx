import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import {
  APP_FONTS,
  APP_FONT_CATEGORIES,
  DEFAULT_APP_FONT,
  type AppFontCategory,
  type AppFontId,
} from "../../context/ThemeContext";
import { useLanguage } from "../../context/LanguageContext";

type CategoryFilter = AppFontCategory | "all";

interface FontPickerProps {
  value: AppFontId;
  onChange: (font: AppFontId) => void;
}

const CATEGORY_ORDER = new Map(APP_FONT_CATEGORIES.map((category, index) => [category, index]));

/** Default first, then grouped by category, keeping the registry order inside. */
const ORDERED_FONTS = [...APP_FONTS].sort((a, b) => {
  if (a.id === DEFAULT_APP_FONT) return -1;
  if (b.id === DEFAULT_APP_FONT) return 1;
  return (CATEGORY_ORDER.get(a.category) ?? 99) - (CATEGORY_ORDER.get(b.category) ?? 99);
});

const ALPHABET_SAMPLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789";

/**
 * Live specimen for the selected face. It sets the family explicitly, so it
 * shows the choice being made even before the app-wide font has repainted.
 */
export function FontPreview({ value }: { value: AppFontId }) {
  const { t } = useLanguage();
  const font = APP_FONTS.find((entry) => entry.id === value) ?? ORDERED_FONTS[0];
  return (
    <div
      className="settings-font-preview"
      role="group"
      aria-label={t("settings.font.previewLabel")}
      style={{ fontFamily: font.stack }}
    >
      <div className="settings-font-preview-head">
        <span className="settings-font-preview-label">{t("settings.font.previewLabel")}</span>
        <span className="settings-font-preview-name">{t(font.nameKey)}</span>
      </div>
      <p className="settings-font-preview-title">{t("settings.font.previewTitle")}</p>
      <p className="settings-font-preview-sample">{t("settings.font.previewBody")}</p>
      <p className="settings-font-preview-alphabet" aria-hidden="true">
        {ALPHABET_SAMPLE}
      </p>
      <div className="settings-font-preview-weights" aria-hidden="true">
        <span className="settings-font-preview-weight settings-font-preview-weight--regular">Aa</span>
        <span className="settings-font-preview-weight settings-font-preview-weight--semibold">Aa</span>
        <span className="settings-font-preview-weight settings-font-preview-weight--bold">Aa</span>
      </div>
    </div>
  );
}

interface PanelPosition {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

/**
 * Dropdown for the app-wide typeface. The closed trigger and every option in
 * the open list are drawn with the face they offer, so the choice is made by
 * looking instead of decoding names. Families are bundled
 * (scripts/build-app-fonts.mjs), so this never fetches.
 */
export default function FontPicker({ value, onChange }: FontPickerProps) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [panelPosition, setPanelPosition] = useState<PanelPosition | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeFont = APP_FONTS.find((font) => font.id === value) ?? ORDERED_FONTS[0];

  // Localized font names lowercased once per language, so each keystroke
  // doesn't re-translate + re-lowercase every font in the registry.
  const labelByFontId = useMemo(
    () =>
      new Map(
        ORDERED_FONTS.map((font) => [font.id, t(font.nameKey).toLowerCase()]),
      ),
    [t],
  );

  const deferredQuery = useDeferredValue(query);
  const visibleFonts = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    return ORDERED_FONTS.filter((font) => {
      if (category !== "all" && font.category !== category) return false;
      if (!needle) return true;
      const label = labelByFontId.get(font.id) ?? "";
      return label.includes(needle) || font.id.includes(needle);
    });
  }, [category, deferredQuery, labelByFontId]);

  const filters: CategoryFilter[] = ["all", ...APP_FONT_CATEGORIES];

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    setQuery("");
    setCategory("all");
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // The panel is portaled to <body> so neighboring settings sections can
  // never paint over it. Fixed coordinates come from the trigger, and the
  // panel flips above the trigger when there is not enough room below.
  const positionPanel = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const spaceBelow = window.innerHeight - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const openUp = spaceBelow < 280 && spaceAbove > spaceBelow;
    const width = Math.min(rect.width, window.innerWidth - margin * 2);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    setPanelPosition({
      left,
      width,
      maxHeight: Math.max(Math.min(openUp ? spaceAbove : spaceBelow, 440), 180),
      top: openUp ? undefined : rect.bottom + gap,
      bottom: openUp ? window.innerHeight - rect.top + gap : undefined,
    });
  }, []);

  const openPicker = () => {
    const index = ORDERED_FONTS.findIndex((font) => font.id === value);
    setActiveIndex(index >= 0 ? index : 0);
    setQuery("");
    setCategory("all");
    positionPanel();
    setOpen(true);
  };

  const select = (fontId: AppFontId) => {
    onChange(fontId);
    close(true);
  };

  // Click outside and Escape close the panel. Escape returns focus to the
  // trigger so the control keeps its place in the tab order.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  // Follow the trigger while the settings page scrolls or the window resizes.
  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", positionPanel, true);
    window.addEventListener("resize", positionPanel);
    return () => {
      window.removeEventListener("scroll", positionPanel, true);
      window.removeEventListener("resize", positionPanel);
    };
  }, [open, positionPanel]);

  // The search field takes focus as the panel opens, so typing filters at once.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Keep the highlighted row visible while moving with the keyboard.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const item = list?.children[activeIndex] as HTMLElement | undefined;
    if (!list || !item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [activeIndex, open, visibleFonts]);

  // A filter change can shorten the list under the highlighted index.
  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(visibleFonts.length - 1, 0)));
  }, [visibleFonts]);

  // Tabbing out of the portaled panel should dismiss it like a native select.
  const onPanelBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    // A null target means the click landed on plain panel chrome, not a
    // focusable element outside the picker.
    if (!next || panelRef.current?.contains(next) || rootRef.current?.contains(next)) {
      return;
    }
    close();
  };

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, visibleFonts.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(Math.max(visibleFonts.length - 1, 0));
    } else if (event.key === "Enter") {
      const font = visibleFonts[activeIndex];
      if (font) {
        event.preventDefault();
        select(font.id);
      }
    }
  };

  return (
    <div ref={rootRef} className={`settings-font-picker${open ? " open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className="settings-font-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls="settings-font-listbox"
        aria-label={t("settings.font.label")}
        onClick={() => (open ? close(true) : openPicker())}
      >
        <span
          className="settings-font-trigger-specimen"
          style={{ fontFamily: activeFont.stack }}
          aria-hidden="true"
        >
          Aa
        </span>
        <span className="settings-font-trigger-info">
          <span
            className="settings-font-trigger-name"
            style={{ fontFamily: activeFont.stack }}
          >
            {t(activeFont.nameKey)}
          </span>
          <span className="settings-font-trigger-meta">
            {t(`settings.font.category.${activeFont.category}`)}
          </span>
        </span>
        <ChevronDown className="settings-font-trigger-chevron" size={15} aria-hidden="true" />
      </button>

      {open && panelPosition
        ? createPortal(
            <div
              ref={panelRef}
              className="settings-font-panel"
              style={{
                left: panelPosition.left,
                width: panelPosition.width,
                maxHeight: panelPosition.maxHeight,
                top: panelPosition.top,
                bottom: panelPosition.bottom,
              }}
              onKeyDown={onPanelKeyDown}
              onBlur={onPanelBlur}
            >
          <div className="settings-font-panel-head">
            <label className="settings-font-search">
              <Search size={14} aria-hidden="true" />
              <input
                ref={searchRef}
                type="search"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls="settings-font-listbox"
                aria-activedescendant={`settings-font-option-${visibleFonts[activeIndex]?.id ?? ""}`}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                placeholder={t("settings.font.search")}
                aria-label={t("settings.font.search")}
              />
            </label>
            <div
              className="settings-font-filters"
              role="group"
              aria-label={t("settings.font.label")}
            >
              {filters.map((filter) => (
                <button
                  key={filter}
                  type="button"
                  tabIndex={-1}
                  className={`settings-font-filter ${category === filter ? "active" : ""}`}
                  onClick={() => {
                    setCategory(filter);
                    setActiveIndex(0);
                    searchRef.current?.focus();
                  }}
                  aria-pressed={category === filter}
                >
                  {t(`settings.font.category.${filter}`)}
                </button>
              ))}
            </div>
          </div>

          {visibleFonts.length === 0 ? (
            <p className="settings-font-empty">{t("settings.font.noResults")}</p>
          ) : (
            <div
              ref={listRef}
              id="settings-font-listbox"
              className="settings-font-options"
              role="listbox"
              aria-label={t("settings.font.label")}
            >
              {visibleFonts.map((font, index) => {
                const selected = font.id === value;
                const highlighted = index === activeIndex;
                return (
                  <button
                    key={font.id}
                    type="button"
                    id={`settings-font-option-${font.id}`}
                    role="option"
                    aria-selected={selected}
                    tabIndex={-1}
                    className={`settings-font-option${selected ? " is-selected" : ""}${
                      highlighted ? " is-highlighted" : ""
                    }`}
                    onClick={() => select(font.id)}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    <span
                      className="settings-font-option-specimen"
                      style={{ fontFamily: font.stack }}
                      aria-hidden="true"
                    >
                      Aa
                    </span>
                    <span className="settings-font-option-info">
                      <span
                        className="settings-font-option-name"
                        style={{ fontFamily: font.stack }}
                      >
                        {t(font.nameKey)}
                      </span>
                      <span className="settings-font-option-meta">
                        {t(`settings.font.category.${font.category}`)}
                      </span>
                    </span>
                    {font.mostPopular || font.popular ? (
                      <span
                        className={`settings-font-badge${
                          font.mostPopular ? " is-top" : ""
                        }`}
                      >
                        {t(
                          font.mostPopular
                            ? "settings.font.mostPopular"
                            : "settings.font.popular"
                        )}
                      </span>
                    ) : null}
                    {selected ? (
                      <Check
                        className="settings-font-option-check"
                        size={15}
                        strokeWidth={3}
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
