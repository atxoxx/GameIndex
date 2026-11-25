import type { ReactNode } from "react";

interface SettingsToggleCardProps {
  /** Bold title line. */
  title: ReactNode;
  /** Muted helper description under the title. */
  desc?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  /** Optional anchor id for settings search and deep links. */
  id?: string;
  /** Yellow warning variant (e.g. the UAC bypass toggle). */
  warn?: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * SettingsToggleCard — the canonical toggle card used across the Launcher
 * tab. Renders a bold title above a muted helper description with a
 * square checkbox on the right, so every toggle reads as a real option
 * instead of a bare tick. `warn` tints the card border amber to flag
 * destructive/sensitive options.
 *
 * Presentation lives in settings.css: the root `.settings-behavior-card`
 * surface, the checkbox drawn via the shared `.settings-checkbox-label`
 * square-checkbox styles, and the `--warn` amber/danger variant.
 */
export default function SettingsToggleCard({
  title,
  desc,
  checked,
  disabled,
  id,
  warn,
  onChange,
}: SettingsToggleCardProps) {
  return (
    <div
      id={id}
      className={`settings-behavior-card${warn ? " settings-behavior-card--warn" : ""}`}
    >
      <label className="settings-checkbox-label">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-label={typeof title === "string" ? title : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <div className="settings-checkbox-text">
          <span className="settings-checkbox-title">{title}</span>
          {desc && <span className="settings-checkbox-desc">{desc}</span>}
        </div>
      </label>
    </div>
  );
}
