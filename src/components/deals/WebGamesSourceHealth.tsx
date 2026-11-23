import { useState } from "react";
import { ChevronDown, RefreshCw, AlertTriangle } from "lucide-react";
import type { WebGameSource } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { formatDate, formatNumber } from "../../utils/localeFormat";
import { formatRelative } from "../../utils/savesTime";
import { useWebGamePortalStatuses } from "../../pages/deals/webGameStatus";

interface WebGamesSourceHealthProps {
  onRetry: (source: WebGameSource) => void;
  onRefreshAll: () => void;
  /** Portals whose Retry can actually run from the current view (the one in
   *  view, or all four while the merged view is open). */
  retryable?: WebGameSource[];
}

/**
 * Collapsible portal health strip for the Web games group.
 *
 * Collapsed by default: the useful state is one line ("3 of 4 portals OK") and
 * the per-portal fetch date/error is diagnostic detail. The statuses come from
 * the shared store, so this reads the same state the single-portal feed and the
 * merged view publish.
 */
export default function WebGamesSourceHealth({
  onRetry,
  onRefreshAll,
  retryable,
}: WebGamesSourceHealthProps) {
  const { t, language } = useLanguage();
  const [open, setOpen] = useState(false);
  const statuses = useWebGamePortalStatuses();

  const total = statuses.length;
  // Only a portal that has actually answered counts as OK; a fresh visit where
  // nothing has been fetched yet must not read as "4 of 4 portals OK".
  const ok = statuses.filter(
    (status) => !status.error && status.fetchedAt !== null,
  ).length;
  const failed = statuses.filter((status) => Boolean(status.error)).length;
  const loading = statuses.some((status) => status.loading);
  // "Refresh all" only makes sense when every portal is in scope (the merged
  // view); the single-portal view retries its own portal from the row button.
  const showRefreshAll = !retryable || retryable.length > 1;

  return (
    <section className={`webgames-health${failed > 0 ? " has-failures" : ""}`}>
      <button
        type="button"
        className="webgames-health__head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="webgames-health__title">{t("webgames.health.title")}</span>
        <span className="webgames-health__summary">
          {t("webgames.health.summary", { ok, total })}
        </span>
        {loading && <span className="webgames-health__spinner" aria-hidden="true" />}
        {failed > 0 && (
          <AlertTriangle size={13} className="webgames-health__warn" aria-hidden="true" />
        )}
        <ChevronDown
          size={14}
          className={`webgames-health__chevron${open ? " is-open" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="webgames-health__rows">
          {statuses.map((status) => {
            const canRetry = retryable ? retryable.includes(status.source) : true;
            return (
              <div
                key={status.source}
                className={`webgames-health__row${status.error ? " has-error" : ""}`}
              >
                <span
                  className={`webgames-health__dot${
                    status.error
                      ? " is-error"
                      : status.loading
                        ? " is-loading"
                        : status.fetchedAt !== null
                          ? " is-ok"
                          : " is-idle"
                  }`}
                  aria-hidden="true"
                />
                <span className="webgames-health__source">
                  {t(`webgames.source.${status.source}`)}
                </span>
                <span className="webgames-health__count">
                  {formatNumber(status.count, language)}
                  {status.total !== null && status.total > status.count
                    ? ` / ${formatNumber(status.total, language)}`
                    : ""}
                </span>
                <span
                  className="webgames-health__when"
                  title={
                    status.fetchedAt !== null
                      ? formatRelative(status.fetchedAt, language)
                      : undefined
                  }
                >
                  {status.fetchedAt !== null
                    ? t("webgames.health.fetched", {
                        date: formatDate(status.fetchedAt, language),
                      })
                    : "—"}
                </span>
                {status.stale && (
                  <span className="webgames-health__badge">{t("webgames.cached")}</span>
                )}
                {status.error && (
                  <span className="webgames-health__error" title={status.error}>
                    {status.error}
                  </span>
                )}
                <button
                  type="button"
                  className="webgames-health__retry"
                  onClick={() => onRetry(status.source)}
                  disabled={!canRetry || status.loading}
                  title={t("webgames.health.retry")}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  {t("webgames.health.retry")}
                </button>
              </div>
            );
          })}

          {showRefreshAll && (
            <div className="webgames-health__foot">
              <button
                type="button"
                className="webgames-health__retry"
                onClick={onRefreshAll}
                disabled={loading}
              >
                <RefreshCw size={12} aria-hidden="true" />
                {t("deals.refreshAll")}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
