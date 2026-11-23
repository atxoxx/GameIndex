import type { ReactNode } from "react";
import { AlertTriangle, Copy, RefreshCw } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";

/**
 * Shared failure/empty surfaces.
 *
 * `title`, `hint`, `details`, `onCopy` are optional so the older call sites
 * (ITAD, Game Pass, giveaways, playtests) keep the one-line state they had.
 * The Web games group fills them in: a friendly title, the portal's own
 * explanation, and the raw adapter message behind a disclosure instead of in
 * the reader's face.
 */
interface DealsStateExtras {
  title?: string;
  hint?: string;
  /** Raw diagnostics, shown behind "Details". */
  details?: string | null;
  onCopy?: () => void;
  retryDisabled?: boolean;
  retryLabel?: string;
}

interface DealsEmptyStateProps extends DealsStateExtras {
  icon: ReactNode;
  message: string;
  onRetry?: () => void;
}

function StateActions({
  onRetry,
  onCopy,
  retryDisabled,
  retryLabel,
}: {
  onRetry?: () => void;
  onCopy?: () => void;
  retryDisabled?: boolean;
  retryLabel?: string;
}) {
  const { t } = useLanguage();
  if (!onRetry && !onCopy) return null;

  return (
    <div className="deals-state__actions">
      {onRetry && (
        <button
          type="button"
          className="deals-state__action"
          onClick={onRetry}
          disabled={retryDisabled}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {retryLabel ?? t("deals.retryButton")}
        </button>
      )}
      {onCopy && (
        <button type="button" className="deals-state__action" onClick={onCopy}>
          <Copy size={14} aria-hidden="true" />
          {t("ports.error.copyDetails")}
        </button>
      )}
    </div>
  );
}

function StateDetails({ details }: { details?: string | null }) {
  const { t } = useLanguage();
  if (!details) return null;
  return (
    <details className="deals-state__details">
      <summary>{t("common.details")}</summary>
      <pre className="deals-state__raw">{details}</pre>
    </details>
  );
}

/** Neutral state for "nothing here" — tonal surface, not a warning box. */
export default function DealsEmptyState({
  icon,
  message,
  onRetry,
  title,
  hint,
  details,
  onCopy,
  retryDisabled,
  retryLabel,
}: DealsEmptyStateProps) {
  return (
    <div className="deals-state" role="status">
      <span className="deals-state__icon" aria-hidden="true">
        {icon}
      </span>
      {title && <p className="deals-state__title">{title}</p>}
      <p className="deals-state__message">{message}</p>
      {hint && <p className="deals-state__hint">{hint}</p>}
      <StateActions
        onRetry={onRetry}
        onCopy={onCopy}
        retryDisabled={retryDisabled}
        retryLabel={retryLabel}
      />
      <StateDetails details={details} />
    </div>
  );
}

interface DealsErrorStateProps extends DealsStateExtras {
  message: string;
  onRetry?: () => void;
}

/** Failure state — the same shape as the empty state, tinted with danger. */
export function DealsErrorState({
  message,
  onRetry,
  title,
  hint,
  details,
  onCopy,
  retryDisabled,
  retryLabel,
}: DealsErrorStateProps) {
  return (
    <div className="deals-state deals-state--error" role="alert">
      <span className="deals-state__icon" aria-hidden="true">
        <AlertTriangle size={22} strokeWidth={1.6} />
      </span>
      {title && <p className="deals-state__title">{title}</p>}
      <p className="deals-state__message">{message}</p>
      {hint && <p className="deals-state__hint">{hint}</p>}
      <StateActions
        onRetry={onRetry}
        onCopy={onCopy}
        retryDisabled={retryDisabled}
        retryLabel={retryLabel}
      />
      <StateDetails details={details} />
    </div>
  );
}
