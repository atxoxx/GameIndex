import { AlertTriangle } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { Button } from "../ui";

/**
 * CardInlineError — the shared fetch-failure row for overview rail cards.
 *
 * A card that fails to fetch renders this in place of silently vanishing
 * (which read the same as "this game has nothing here"). Genuinely empty
 * results keep returning null from the card itself; only `catch` paths
 * land here, with a Retry that re-runs the card's own fetch.
 */

interface CardInlineErrorProps {
  /** Card title shown by the host section shell is unchanged; this is the row text. */
  message?: string;
  onRetry?: () => void;
}

export default function CardInlineError({ message, onRetry }: CardInlineErrorProps) {
  const { t } = useLanguage();
  return (
    <div className="card-inline-error" role="alert">
      <AlertTriangle size={14} aria-hidden="true" className="card-inline-error__icon" />
      <span className="card-inline-error__msg">
        {message ?? "Couldn't load this section."}
      </span>
      {onRetry && (
        <Button variant="ghost" size="sm" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      )}
    </div>
  );
}
