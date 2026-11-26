import { useMemo, useState } from "react";
import { Check, Search } from "lucide-react";
import {
  APP_FONTS,
  APP_FONT_CATEGORIES,
  type AppFontCategory,
  type AppFontId,
} from "../../context/ThemeContext";
import { useLanguage } from "../../context/LanguageContext";

type CategoryFilter = AppFontCategory | "all";

interface FontPickerProps {
  value: AppFontId;
  onChange: (font: AppFontId) => void;
}

/**
 * Card grid for the app-wide typeface. Every card draws its specimen with the
 * font it offers, so the choice is made by looking instead of decoding names.
 * Families are bundled (scripts/build-app-fonts.mjs), so this never fetches.
 */
export default function FontPicker({ value, onChange }: FontPickerProps) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");

  const visibleFonts = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return APP_FONTS.filter((font) => {
      if (category !== "all" && font.category !== category) return false;
      if (!needle) return true;
      const label = t(font.nameKey).toLowerCase();
      return label.includes(needle) || font.id.includes(needle);
    });
  }, [category, query, t]);

  const filters: CategoryFilter[] = ["all", ...APP_FONT_CATEGORIES];

  return (
    <div className="settings-font-picker">
      <div className="settings-font-toolbar">
        <label className="settings-font-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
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
              className={`settings-font-filter ${category === filter ? "active" : ""}`}
              onClick={() => setCategory(filter)}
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
        <div className="settings-font-grid" role="radiogroup" aria-label={t("settings.font.label")}>
          {visibleFonts.map((font) => {
            const active = font.id === value;
            return (
              <button
                key={font.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`settings-font-card ${active ? "active" : ""}`}
                onClick={() => onChange(font.id)}
              >
                <span className="settings-font-card-top">
                  <span
                    className="settings-font-specimen"
                    style={{ fontFamily: font.stack }}
                    aria-hidden="true"
                  >
                    Aa
                  </span>
                  {active ? (
                    <span className="settings-font-card-check" aria-hidden="true">
                      <Check size={12} strokeWidth={3} />
                    </span>
                  ) : null}
                </span>
                <span className="settings-font-card-name" style={{ fontFamily: font.stack }}>
                  {t(font.nameKey)}
                </span>
                <span className="settings-font-card-foot">
                  {font.mostPopular || font.popular ? (
                    <span
                      className={`settings-font-card-badge ${
                        font.mostPopular ? "is-top" : ""
                      }`}
                    >
                      {t(font.mostPopular ? "settings.font.mostPopular" : "settings.font.popular")}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
