import type { ReactNode } from "react";

import { Button } from "../../components/ui";
import { useLanguage } from "../../context/LanguageContext";
import type { StoredStoreSyncStatus } from "../../types/storeSync";

interface SyncResultBannerProps {
  /** Persisted summary of the store's last sync. */
  status: StoredStoreSyncStatus;
  /** Per-store success wording (counts differ between Steam/Epic/GOG). */
  summary?: ReactNode;
  /** Re-run the store's sync; shown after an error or cancellation. */
  onRetry?: () => void;
  /** Reconnect / re-login; shown when the error looks like a dead session. */
  onReconnect?: () => void;
}

/**
 * SyncResultBanner — the outcome of a store's last sync, rebuilt from the
 * persisted status rather than the in-memory result so it survives leaving
 * Settings. Warnings are collapsed behind a native `<details>` so a "success
 * with warnings" reads as a success first and a list only on demand.
 */
export default function SyncResultBanner({
  status,
  summary,
  onRetry,
  onReconnect,
}: SyncResultBannerProps) {
  const { t } = useLanguage();

  const cancelled = status.cancelled === true;
  const tone = cancelled ? "cancelled" : status.success ? "success" : "error";
  const icon = cancelled ? "⊘" : status.success ? "✓" : "✗";
  const line = cancelled
    ? t("storeSync.cancelled")
    : status.success
      ? summary
      : status.error || t("settings.sync.failed");

  const warnings = status.warnings;
  const showRetry = onRetry !== undefined && tone !== "success";
  const errorText = status.error ?? "";
  const showReconnect =
    onReconnect !== undefined &&
    tone === "error" &&
    /401|unauthorized|token|expired/i.test(errorText);

  return (
    <div className={`sync-result sync-result-banner ${tone}`} role="status">
      <div className="sync-result-line">
        <span className="sync-result-icon" aria-hidden>
          {icon}
        </span>
        <span>{line}</span>
        {(showRetry || showReconnect) && (
          <span className="sync-result-actions">
            {showRetry && (
              <Button variant="secondary" size="sm" onClick={() => onRetry()}>
                {t("common.retry")}
              </Button>
            )}
            {showReconnect && (
              <Button variant="secondary" size="sm" onClick={() => onReconnect()}>
                {t("settings.integrations.reconnect")}
              </Button>
            )}
          </span>
        )}
      </div>
      {warnings.length > 0 && (
        <details className="sync-result-details">
          <summary>
            {t("storeSync.warningsTitle")}
            {" · "}
            {t("storeSync.warnings", {
              count: warnings.length,
              plural: warnings.length === 1 ? "" : "s",
            })}
          </summary>
          <ul>
            {warnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
