// The one preset card + grid primitive.
//
// The System hub's inline picker and the full-screen layout overlay used
// to carry two copies of the same card markup, each resolving a preset
// with `PRESETS.find(...)!`. This module owns that UI once; the only
// difference is the visual variant, expressed through the `variant` prop.
// Preset lookup always goes through the safe `getPreset()` helper.

import { PRESETS, getPreset, type BigScreenPresetId } from "../../../bigscreen/presets";
import { useLanguage } from "../../../context/LanguageContext";
import { useFocusable } from "../../../hooks/useFocusable";
import LayoutPreview from "./LayoutPreview";

export type PresetCardVariant = "compact" | "overlay";

export interface PresetCardProps {
  presetId: BigScreenPresetId;
  selected: boolean;
  onSelect: () => void;
  /** `compact` for the System hub, `overlay` for the full-screen picker. */
  variant?: PresetCardVariant;
  /**
   * Value of `data-layout-choice` on the overlay card. The overlay's
   * initial-focus pass queries that marker; compact cards leave it off.
   */
  choiceMarker?: string;
}

/** A single preset card. Safe for unknown ids: `getPreset` falls back. */
export function PresetCard({
  presetId,
  selected,
  onSelect,
  variant = "compact",
  choiceMarker = "true",
}: PresetCardProps) {
  const { t } = useLanguage();
  const preset = getPreset(presetId);
  const props = useFocusable(onSelect);
  const overlay = variant === "overlay";

  return (
    <button
      {...props}
      type="button"
      className={overlay ? "bst-layout-choice" : "bs-preset"}
      data-preset-preview={preset.id}
      data-selected={selected ? "true" : undefined}
      {...(overlay
        ? {
            "data-layout-choice": choiceMarker,
            "data-layout-id": preset.id,
          }
        : {})}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <LayoutPreview id={preset.id} />
      <span className={overlay ? "bst-layout-choice-copy" : "bs-preset-copy"}>
        <span className={overlay ? "bst-layout-choice-name" : "bs-preset-name"}>
          {t(preset.labelKey)}
          {selected ? (
            overlay ? (
              <span className="bst-layout-current">
                {t("bigscreen.layouts.active")}
              </span>
            ) : (
              <span className="bs-preset-check" aria-hidden="true">
                ✓
              </span>
            )
          ) : null}
        </span>
        <span className={overlay ? "bst-layout-choice-blurb" : "bs-preset-blurb"}>
          {t(preset.blurbKey)}
        </span>
        {overlay ? (
          <span className="bst-layout-choice-meta">
            {t("bigscreen.layouts.home")}: {t(`bigscreen.layouts.homeStyle.${preset.home}`)}
          </span>
        ) : null}
      </span>
    </button>
  );
}

export interface PresetGridProps {
  value: BigScreenPresetId;
  onChange: (preset: BigScreenPresetId) => void;
  variant?: PresetCardVariant;
}

/** Grid of every preset, in the canonical `PRESETS` order. */
export default function PresetGrid({
  value,
  onChange,
  variant = "compact",
}: PresetGridProps) {
  return (
    <div
      className={variant === "overlay" ? "bst-layout-grid" : "bs-preset-grid"}
      role="group"
    >
      {PRESETS.map((preset) => (
        <PresetCard
          key={preset.id}
          presetId={preset.id}
          selected={preset.id === value}
          onSelect={() => onChange(preset.id)}
          variant={variant}
        />
      ))}
    </div>
  );
}
