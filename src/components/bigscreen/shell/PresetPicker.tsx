// Layout preset picker for the System hub and Quick Settings.
//
// The card UI lives in PresetGrid; this wrapper keeps the small, stable
// import surface those callers already use.

import type { BigScreenPresetId } from "../../../bigscreen/presets";
import PresetGrid from "./PresetGrid";
import "../../../styles/bigscreen/picker.css";

export default function PresetPicker({
  value,
  onChange,
}: {
  value: BigScreenPresetId;
  onChange: (preset: BigScreenPresetId) => void;
}) {
  return <PresetGrid value={value} onChange={onChange} variant="compact" />;
}
