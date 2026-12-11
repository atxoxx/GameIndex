// BigScreenGameSummary — minimal Big Screen detail summary shared by the
// itch and web-game route variants (routes that previously had no Big
// Screen variant at all and fell back to the desktop page).
//
// Deliberately small: back header (B), cover, title/subtitle, plain-text
// description, and up to two focusable actions (primary + secondary).
// Deeper parity (screenshots, tags, downloads, favourites) stays on the
// desktop pages; this only guarantees a controller-navigable landing
// surface instead of a mouse-first page in Big Screen Mode.

import type { ReactNode } from "react";
import { useFocusable } from "../../hooks/useFocusable";
import BigScreenBackHeader from "./BigScreenBackHeader";

export interface BigScreenGameSummaryProps {
  title: string;
  subtitle?: ReactNode;
  description?: string | null;
  coverUrl?: string | null;
  primaryLabel?: string;
  onPrimary?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

function SummaryAction({
  label,
  onActivate,
  primary,
}: {
  label: string;
  onActivate: () => void;
  primary?: boolean;
}) {
  const focusProps = useFocusable(onActivate);
  return (
    <button
      type="button"
      className={`bigscreen-details-btn${primary ? " bigscreen-details-btn--primary" : " bigscreen-details-btn--secondary"}`}
      {...focusProps}
    >
      {label}
    </button>
  );
}

export default function BigScreenGameSummary({
  title,
  subtitle,
  description,
  coverUrl,
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
}: BigScreenGameSummaryProps) {
  return (
    <div className="bigscreen-fallback-page">
      <BigScreenBackHeader title={title} subtitle={subtitle} />
      <div className="bigscreen-fallback-scroll">
        {coverUrl ? (
          <img
            src={coverUrl}
            alt=""
            loading="lazy"
            style={{ display: "block", maxWidth: "min(32rem, 90vw)", borderRadius: "var(--bs-radius-md)", marginBottom: "var(--bs-space-4)" }}
          />
        ) : null}
        {description ? (
          <p className="bigscreen-modal-body-text" style={{ maxWidth: "42rem" }}>
            {description}
          </p>
        ) : null}
        {primaryLabel && onPrimary ? (
          <div style={{ display: "flex", gap: "var(--bs-space-2)", marginTop: "var(--bs-space-4)", flexWrap: "wrap" }}>
            <SummaryAction label={primaryLabel} onActivate={onPrimary} primary />
            {secondaryLabel && onSecondary ? (
              <SummaryAction label={secondaryLabel} onActivate={onSecondary} />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
