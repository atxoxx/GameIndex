import { memo } from "react";
import type { MatchedDownload } from "../../types/source";
import { useLanguage } from "../../context/LanguageContext";
import { isHighConfidence, matchTier } from "./statusLabels";

/**
 * Confidence warning alert. Surfaces an explicit warning when the best available
 * result is not a high-confidence match (score < 0.8) so the user double-checks
 * before downloading the wrong game.
 */
function ConfidenceWarningImpl({
  matches,
  gameName,
}: {
  matches: MatchedDownload[];
  gameName: string;
}) {
  const { t } = useLanguage();
  if (matches.length === 0) return null;
  const best = matches.reduce((acc, m) => (m.matchScore > acc ? m.matchScore : acc), 0);
  if (isHighConfidence(best)) return null;
  // The card is a sentence, not a row label, so it keeps its own two phrases.
  const label =
    matchTier(best) === "partial"
      ? t("downloadModal.partialMatch")
      : t("downloadModal.lowConfidenceMatch");

  return (
    <div className="dl-confidence-card" role="alert">
      <div className="dl-confidence-icon">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      </div>
      <div className="dl-confidence-body">
        <span className="dl-confidence-text">
          {t("downloadModal.confidenceBefore")} <strong>{label}</strong>{" "}
          {t("downloadModal.confidenceAfter", { gameName, tier: label })}
        </span>
      </div>
    </div>
  );
}

/** Memoized: `matches` identity is stable between search publishes, so a
 *  progress-tick re-render of the modal no longer re-scans every match. */
export const ConfidenceWarning = memo(ConfidenceWarningImpl);
