import { useMemo } from "react";
import { useLanguage } from "../../context/LanguageContext";
import {
  SPAWN_GENRES,
  webGameGenreLabel,
} from "../../pages/deals/webgamesConstants";

export interface WebGamesCategoryPillOption {
  value: string;
  label: string;
}

interface WebGamesCategoryPillsProps {
  value: string;
  onChange: (value: string) => void;
  /**
   * Options to show instead of the Spawn defaults. Single-portal views pass
   * their facet categories; the merged view passes the shared genre slugs.
   */
  options?: WebGamesCategoryPillOption[];
}

/**
 * Horizontal genre pills above the web-games grid.
 *
 * Spawn's 35 genres started this strip because they were far too many for the
 * toolbar's select; every portal now uses the same strip (its own facet
 * categories), with the selected value bound to that portal's `category`
 * filter — or, in the merged view, to the shared `genre` forwarded per portal.
 */
export default function WebGamesCategoryPills({
  value,
  onChange,
  options: optionsProp,
}: WebGamesCategoryPillsProps) {
  const { t } = useLanguage();
  const options = useMemo<WebGamesCategoryPillOption[]>(
    () =>
      optionsProp ?? [
        { value: "all", label: t("webgames.categoryAll") },
        ...SPAWN_GENRES.map((slug) => ({
          value: slug,
          label: webGameGenreLabel(slug, t),
        })),
      ],
    [optionsProp, t],
  );

  return (
    <div
      className="webgames-category-pills"
      role="group"
      aria-label={t("webgames.category")}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={`webgames-category-pill${active ? " is-active" : ""}`}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
