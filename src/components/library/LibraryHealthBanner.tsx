import { ShieldAlert } from "lucide-react";
import { Button } from "../ui";
import { useLanguage } from "../../context/LanguageContext";
import type { QuickHealthSummary } from "../../pages/storage/quickHealth";

interface LibraryHealthBannerProps {
  summary: QuickHealthSummary;
  /** Open the Storage health centre. */
  onReview: () => void;
  /** Hide the banner until the issue picture changes. */
  onDismiss: () => void;
}

/**
 * LibraryHealthBanner — a quiet nudge towards the Storage health centre.
 *
 * The library page only runs the pure checks, so this is deliberately
 * informational: it names how many rows are worth reviewing, links to the
 * full scan, and gets out of the way. It never covers the grid.
 */
export default function LibraryHealthBanner({
  summary,
  onReview,
  onDismiss,
}: LibraryHealthBannerProps) {
  const { t } = useLanguage();

  if (summary.total <= 0) return null;

  return (
    <div className="library-health-banner" role="status">
      <span className="library-health-banner__icon" aria-hidden="true">
        <ShieldAlert size={18} />
      </span>

      <div className="library-health-banner__text">
        <p className="library-health-banner__title">
          {t("libraryHealth.issuesFound", {
            count: summary.total,
            plural: summary.total === 1 ? "" : "s",
          })}
        </p>
        <p className="library-health-banner__hint">{t("libraryHealth.issuesFoundHint")}</p>
      </div>

      <div className="library-health-banner__actions">
        <Button size="sm" onClick={onReview}>
          {t("libraryHealth.review")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("libraryHealth.dismiss")}
          onClick={onDismiss}
        >
          {t("libraryHealth.dismiss")}
        </Button>
      </div>
    </div>
  );
}
