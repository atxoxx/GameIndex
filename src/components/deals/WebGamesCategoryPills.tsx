import { useMemo } from "react";
import { useLanguage } from "../../context/LanguageContext";
import {
  SPAWN_GENRES,
  webGameGenreLabel,
} from "../../pages/deals/webgamesConstants";

interface WebGamesCategoryPillsProps {
  value: string;
  onChange: (value: string) => void;
}

/**
 * Horizontal genre pills for Spawn.
 *
 * Spawn has 35 genres, which is far too many for the toolbar's select and
 * useful enough to keep one click away, so they live in a scrollable strip
 * directly above the grid. The selected slug is the same `category` value the
 * shared per-source filter already persists.
 */
export default function WebGamesCategoryPills({
  value,
  onChange,
}: WebGamesCategoryPillsProps) {
  const { t } = useLanguage();
  const options = useMemo(
    () => [
      { value: "all", label: t("webgames.categoryAll") },
      ...SPAWN_GENRES.map((slug) => ({
        value: slug,
        label: webGameGenreLabel(slug, t),
      })),
    ],
    [t],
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
